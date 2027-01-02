import { describe, expect, it, vi } from "vitest";
import type { InnoConfig } from "../config.js";
import { isQueueTaskCancelled, type ExecutionLane, type PromptRunOutcome } from "./prompt-queue.js";
import { TurnController } from "./execution/turn-controller.js";
import { TurnExecutor } from "./execution/turn-executor.js";
import { fakeWorker } from "./worker/worker-test-helpers.js";
import {
	canDispatchLane,
	dispatchWorkerWaiters,
	waitForAvailableWorker,
	WorkerSlot,
	type WorkerWaiter,
} from "./worker/worker-dispatch.js";
import {
	sanitizeConfigForWorker,
	WorkerPoolBackpressureError,
} from "./worker/worker-types.js";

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

		waiters.shift()!.resolve({ worker: fakeWorker("w1"), release: vi.fn() });
		waiters.shift()!.resolve({ worker: fakeWorker("w2"), release: vi.fn() });
		expect((await first).worker.id).toBe("w1");
		expect((await rescue).worker.id).toBe("w2");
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
		const w1 = new WorkerSlot(fakeWorker("w1"));
		const w2 = new WorkerSlot(fakeWorker("w2"));
		const w3 = new WorkerSlot(fakeWorker("w3"));
		w1.activeLane = w2.activeLane = "background";
		w3.lastSessionId = "bg-affinity";
		const workers = new Map([w1, w2, w3].map((slot) => [slot.worker.id, slot]));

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
			spawnWorker: () => new WorkerSlot(fakeWorker("unused")),
			reserve: (slot, sessionId, lane) => {
				slot.activeLane = lane;
				slot.lastSessionId = sessionId;
				dispatched.push({ workerId: slot.worker.id, sessionId, lane });
				return { worker: slot.worker, release: vi.fn() };
			},
		});

		expect(didDispatch).toBe(true);
		expect(dispatched).toEqual([{ workerId: "w3", sessionId: "web-1", lane: "interactive" }]);
		expect(waiters.map((w) => w.sessionId)).toEqual(["bg-affinity"]);

		// Now release w3 so only the blocked background waiter remains; it must NOT dispatch.
		w3.activeLane = null;
		const didDispatchBlockedBg = dispatchWorkerWaiters({
			workers,
			waiters,
			cap: 3,
			isShuttingDown: () => false,
			spawnWorker: () => new WorkerSlot(fakeWorker("unused-2")),
			reserve: () => {
				throw new Error("Blocked background waiter must not take the reserved interactive slot");
			},
		});
		expect(didDispatchBlockedBg).toBe(false);
		expect(waiters.map((w) => w.sessionId)).toEqual(["bg-affinity"]);

		// When capacity is 1, background still acquires the single idle slot.
		const single = new Map([["solo", new WorkerSlot(fakeWorker("solo"))]]);
		expect(canDispatchLane(single.values(), "background", 1)).toBe(true);
	});

	it("prioritizes interactive over background affinity even when background capacity is available", () => {
		const w1 = new WorkerSlot(fakeWorker("w1"));
		const w2 = new WorkerSlot(fakeWorker("w2"));
		w1.activeLane = "interactive";
		w2.lastSessionId = "bg-affinity";
		const workers = new Map([w1, w2].map((slot) => [slot.worker.id, slot]));

		const dispatched: Array<{ workerId: string; sessionId: string; lane: ExecutionLane }> = [];
		const waiters: WorkerWaiter[] = [
			{ sessionId: "bg-affinity", lane: "background", resolve: vi.fn(), reject: vi.fn() },
			{ sessionId: "chat-new", lane: "interactive", resolve: vi.fn(), reject: vi.fn() },
		];

		// cap = 2 allows background (bgCap = 1, busyBackground = 0), but interactive must still win w2.
		expect(canDispatchLane(workers.values(), "background", 2)).toBe(true);
		const didDispatch = dispatchWorkerWaiters({
			workers,
			waiters,
			cap: 2,
			isShuttingDown: () => false,
			spawnWorker: () => new WorkerSlot(fakeWorker("unused")),
			reserve: (slot, sessionId, lane) => {
				slot.activeLane = lane;
				slot.lastSessionId = sessionId;
				dispatched.push({ workerId: slot.worker.id, sessionId, lane });
				return { worker: slot.worker, release: vi.fn() };
			},
		});

		expect(didDispatch).toBe(true);
		expect(dispatched).toEqual([{ workerId: "w2", sessionId: "chat-new", lane: "interactive" }]);
		expect(waiters.map((w) => w.sessionId)).toEqual(["bg-affinity"]);

		// Once interactive finishes and no interactive waiter remains, background affinity wins.
		w2.activeLane = null;
		w2.lastSessionId = "bg-affinity";
		const didDispatchBg = dispatchWorkerWaiters({
			workers,
			waiters,
			cap: 2,
			isShuttingDown: () => false,
			spawnWorker: () => new WorkerSlot(fakeWorker("unused-2")),
			reserve: (slot, sessionId, lane) => {
				slot.activeLane = lane;
				slot.lastSessionId = sessionId;
				dispatched.push({ workerId: slot.worker.id, sessionId, lane });
				return { worker: slot.worker, release: vi.fn() };
			},
		});
		expect(didDispatchBg).toBe(true);
		expect(dispatched[1]).toEqual({ workerId: "w2", sessionId: "bg-affinity", lane: "background" });
	});

	it("classifies backpressure rejections as outcome=error rather than aborted", async () => {
		const executor = new TurnExecutor({
			turns: new TurnController(),
			acquireWorker: async (_sid, _tid, _sig, lane) => {
				expect(lane).toBe("background");
				throw new WorkerPoolBackpressureError("queue_full", "queue full");
			},
			resolveTargetModel: () => undefined,
		});
		let capturedOutcome: PromptRunOutcome | undefined;
		await expect(
			executor.run({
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
			}),
		).rejects.toBeInstanceOf(WorkerPoolBackpressureError);

		expect(capturedOutcome?.type).toBe("error");
	});

	it("releases an acquired worker exactly once before finalization even when setup and onFinish fail", async () => {
		const worker = fakeWorker("only");
		const setupError = new Error("workspace snapshot failed");
		const finishError = new Error("persistence confirmation failed");
		const releaseWorker = vi.fn();
		const turns = new TurnController();
		const registerActiveTurn = vi.spyOn(turns, "activate");
		const onFinish = vi.fn(async () => { throw finishError; });
		const onFinalizeFailure = vi.fn();

		const executor = new TurnExecutor({
			turns,
			acquireWorker: async () => ({ worker, release: releaseWorker }),
			resolveWorkspaceSnapshot: async () => { throw setupError; },
			resolveTargetModel: () => undefined,
		});
		await expect(executor.run({
			mode: "prompt",
			sessionId: "setup.jsonl",
			sessionPath: "/tmp/setup.jsonl",
			prompt: "never sent",
			onEvent: () => {},
			lifecycle: { onFinish, onFinalizeFailure },
		})).rejects.toBe(setupError);

		expect(registerActiveTurn).not.toHaveBeenCalled();
		expect(releaseWorker).toHaveBeenCalledTimes(1);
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
