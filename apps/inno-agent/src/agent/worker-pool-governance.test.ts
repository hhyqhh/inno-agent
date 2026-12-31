import { describe, expect, it, vi } from "vitest";
import type { InnoConfig } from "../config.js";
import { isQueueTaskCancelled, type ExecutionLane, type PromptRunOutcome } from "./prompt-queue.js";
import { executePoolTurn } from "./worker-pool-ipc.js";
import {
	canDispatchLane,
	dispatchWorkerWaiters,
	waitForAvailableWorker,
} from "./worker-pool-maintenance.js";
import {
	sanitizeConfigForWorker,
	WorkerPoolBackpressureError,
	type WorkerRecord,
	type WorkerWaiter,
} from "./worker-pool-types.js";

function fakeWorker(id: string, overrides: Partial<WorkerRecord> = {}): WorkerRecord {
	return {
		id,
		child: { connected: true, killed: false } as WorkerRecord["child"],
		ready: true,
		readyPromise: Promise.resolve(),
		busy: false,
		activeLane: null,
		stale: false,
		lastSessionId: null,
		lastUsedAt: 0,
		idleTimer: null,
		activeTurn: null,
		pendingOps: new Map(),
		pendingSteers: new Map(),
		exited: false,
		...overrides,
	};
}

describe("worker-pool P0 governance (lanes + backpressure)", () => {
	it("enforces maxWaiters with WorkerPoolBackpressureError and exempts crash-rescue writes", async () => {
		const waiters: WorkerWaiter[] = [];
		const first = waitForAvailableWorker(waiters, "s1", "t1", undefined, { maxWaiters: 1 });
		expect(waiters).toHaveLength(1);

		await expect(
			waitForAvailableWorker(waiters, "s2", "t2", undefined, { maxWaiters: 1 }),
		).rejects.toMatchObject({
			name: "WorkerPoolBackpressureError",
			reason: "queue_full",
		});

		const rescue = waitForAvailableWorker(waiters, "s-rescue", undefined, undefined, {
			maxWaiters: 1,
			exemptFromQueueLimit: true,
		});
		expect(waiters).toHaveLength(2);

		waiters.shift()!.resolve(fakeWorker("w1"));
		waiters.shift()!.resolve(fakeWorker("w2"));
		expect((await first).id).toBe("w1");
		expect((await rescue).id).toBe("w2");
	});

	it("times out stale waiters with wait_timeout and removes them from the queue", async () => {
		const waiters: WorkerWaiter[] = [];
		const pending = waitForAvailableWorker(waiters, "s-timeout", "t-timeout", undefined, {
			waitTimeoutMs: 25,
		});
		expect(waiters).toHaveLength(1);

		let caught: unknown;
		try {
			await pending;
		} catch (err) {
			caught = err;
		}
		expect(caught).toBeInstanceOf(WorkerPoolBackpressureError);
		expect((caught as WorkerPoolBackpressureError).reason).toBe("wait_timeout");
		expect(isQueueTaskCancelled(caught)).toBe(false);
		expect(waiters).toHaveLength(0);
	});

	it("reserves one interactive slot when cap >= 2 without head-of-line blocking, and shares slot when cap = 1", () => {
		const w1 = fakeWorker("w1", { busy: true, activeLane: "background" });
		const w2 = fakeWorker("w2", { busy: true, activeLane: "background" });
		const w3 = fakeWorker("w3", { busy: false, lastSessionId: "bg-affinity" });
		const workers = new Map<string, WorkerRecord>([
			[w1.id, w1],
			[w2.id, w2],
			[w3.id, w3],
		]);

		expect(canDispatchLane(workers.values(), "background", 3)).toBe(false);
		expect(canDispatchLane(workers.values(), "interactive", 3)).toBe(true);

		const dispatched: Array<{ workerId: string; sessionId: string; lane: ExecutionLane }> = [];
		const waiters: WorkerWaiter[] = [
			{
				sessionId: "bg-affinity",
				lane: "background",
				resolve: vi.fn(),
				reject: vi.fn(),
			},
			{
				sessionId: "web-1",
				lane: "interactive",
				resolve: vi.fn(),
				reject: vi.fn(),
			},
		];

		const didDispatch = dispatchWorkerWaiters({
			workers,
			waiters,
			cap: 3,
			isShuttingDown: () => false,
			spawnWorker: () => fakeWorker("unused"),
			markBusy: (worker, sessionId, lane) => {
				worker.busy = true;
				worker.activeLane = lane;
				worker.lastSessionId = sessionId;
				dispatched.push({ workerId: worker.id, sessionId, lane });
			},
		});

		expect(didDispatch).toBe(true);
		expect(dispatched).toEqual([{ workerId: "w3", sessionId: "web-1", lane: "interactive" }]);
		expect(waiters.map((w) => w.sessionId)).toEqual(["bg-affinity"]);

		// Now release w3 so only the blocked background waiter remains; it must NOT dispatch.
		w3.busy = false;
		w3.activeLane = null;
		const didDispatchBlockedBg = dispatchWorkerWaiters({
			workers,
			waiters,
			cap: 3,
			isShuttingDown: () => false,
			spawnWorker: () => fakeWorker("unused-2"),
			markBusy: () => {
				throw new Error("Blocked background waiter must not take the reserved interactive slot");
			},
		});
		expect(didDispatchBlockedBg).toBe(false);
		expect(waiters.map((w) => w.sessionId)).toEqual(["bg-affinity"]);

		// When capacity is 1, background still acquires the single idle slot.
		const single = new Map<string, WorkerRecord>([["solo", fakeWorker("solo")]]);
		expect(canDispatchLane(single.values(), "background", 1)).toBe(true);
	});

	it("classifies backpressure rejections as outcome=error rather than aborted", async () => {
		let capturedOutcome: PromptRunOutcome | undefined;
		await expect(
			executePoolTurn({
				mode: "prompt",
				sessionId: "s-bp",
				sessionPath: "/tmp/s-bp.jsonl",
				prompt: "hi",
				onEvent: () => {},
				lifecycle: {
					token: "tok-bp",
					lane: "background",
					onFinish: (outcome) => {
						capturedOutcome = outcome;
					},
					onFinalizeFailure: () => {},
				},
				acquireWorker: async (_sid, _tid, _sig, lane) => {
					expect(lane).toBe("background");
					throw new WorkerPoolBackpressureError("queue_full", "queue full");
				},
				releaseWorker: () => {},
				resolveTargetModel: () => undefined,
				registerActiveTurn: () => {},
				unregisterActiveTurn: () => {},
			}),
		).rejects.toBeInstanceOf(WorkerPoolBackpressureError);

		expect(capturedOutcome?.type).toBe("error");
	});

	it("releases an acquired worker exactly once before finalization even when setup and onFinish fail", async () => {
		const worker = fakeWorker("only");
		const setupError = new Error("workspace snapshot failed");
		const finishError = new Error("persistence confirmation failed");
		const releaseWorker = vi.fn();
		const registerActiveTurn = vi.fn();
		const onFinish = vi.fn(async () => { throw finishError; });
		const onFinalizeFailure = vi.fn();

		await expect(executePoolTurn({
			mode: "prompt",
			sessionId: "setup.jsonl",
			sessionPath: "/tmp/setup.jsonl",
			prompt: "never sent",
			onEvent: () => {},
			lifecycle: { onFinish, onFinalizeFailure },
			acquireWorker: async () => worker,
			releaseWorker,
			resolveWorkspaceSnapshot: async () => { throw setupError; },
			resolveTargetModel: () => undefined,
			registerActiveTurn,
			unregisterActiveTurn: vi.fn(),
		})).rejects.toBe(setupError);

		expect(registerActiveTurn).not.toHaveBeenCalled();
		expect(releaseWorker).toHaveBeenCalledExactlyOnceWith(worker);
		expect(releaseWorker).toHaveBeenCalledBefore(onFinish);
		const outcome = expect.objectContaining({ type: "error", error: setupError });
		expect(onFinish).toHaveBeenCalledExactlyOnceWith(outcome);
		expect(onFinalizeFailure).toHaveBeenCalledExactlyOnceWith(outcome, finishError);
	});
});

describe("sanitizeConfigForWorker", () => {
	const baseConfig = {
		defaultProvider: "openai",
		defaultModel: "gpt-4o",
		providers: [{ name: "openai", apiKey: "sk-worker" }],
		tavily: { apiKey: "tvly-key" },
		ocrApi: { token: "ocr-tok" },
		plugins: { enabled: true },
		memory: { enabled: true },
		literatureReview: { enabled: true },
		mcp: { servers: { demo: { command: "node" } } },
		feishu: { appSecret: "fs-secret" },
		channels: { whatsapp: { token: "wa-secret" } },
		bridge: { token: "br-secret" },
		github: { token: "gh-secret" },
		contentHub: { token: "ch-secret" },
		server: { port: 3000 },
		ui: { theme: "light" },
		maxConcurrentSessions: 8,
	} as unknown as InnoConfig;

	it("strips Master-only fields and mcp when disableLocalMcp is true without mutating input", () => {
		const sanitized = sanitizeConfigForWorker(baseConfig, { disableLocalMcp: true });
		for (const key of [
			"feishu",
			"channels",
			"bridge",
			"github",
			"contentHub",
			"server",
			"ui",
			"maxConcurrentSessions",
			"mcp",
		]) {
			expect(key in sanitized).toBe(false);
		}
		expect(sanitized.defaultProvider).toBe("openai");
		expect(sanitized.providers).toEqual(baseConfig.providers);
		expect(sanitized.tavily).toEqual(baseConfig.tavily);
		expect(sanitized.ocrApi).toEqual(baseConfig.ocrApi);
		expect(sanitized.plugins).toEqual(baseConfig.plugins);
		expect(sanitized.memory).toEqual(baseConfig.memory);
		expect(sanitized.literatureReview).toEqual(baseConfig.literatureReview);
		// Original config stays intact for Master.
		expect("feishu" in baseConfig).toBe(true);
		expect("mcp" in baseConfig).toBe(true);
	});

	it("retains mcp when disableLocalMcp is false or omitted", () => {
		expect(sanitizeConfigForWorker(baseConfig).mcp).toEqual(baseConfig.mcp);
		expect(sanitizeConfigForWorker(baseConfig, { disableLocalMcp: false }).mcp).toEqual(baseConfig.mcp);
	});
});
