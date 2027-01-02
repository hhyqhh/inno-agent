import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InnoConfig } from "../config.js";
import type { RuntimePaths } from "../runtime.js";
import { PermissionBridge } from "./permission-bridge.js";
import { isQueueTaskCancelled } from "./prompt-queue.js";
import { QuestionBridge } from "./question-bridge.js";
import { WorkerPoolExecutor } from "./worker-pool.js";

const FAKE_WORKER_SCRIPT = `
let workerId = "fake";
let initRemoteTools = [];
let initMcpTools = [];
let initDisableLocalMcp = false;
const pendingQuestions = new Map();
const pendingRpcs = new Map();
let delayedDone;

process.on("message", async (msg) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "worker:init") {
    workerId = msg.workerId;
    initRemoteTools = Array.isArray(msg.remoteTools) ? msg.remoteTools : [];
    initMcpTools = Array.isArray(msg.mcpTools) ? msg.mcpTools : [];
    initDisableLocalMcp = msg.disableLocalMcp === true;
    process.send({ type: "worker:ready", workerId, pid: process.pid, startupMs: 1 });
    return;
  }
  if (msg.type === "bridge:question_response") {
    const fn = pendingQuestions.get(msg.questionId);
    if (fn) {
      pendingQuestions.delete(msg.questionId);
      fn(msg.result);
    }
    return;
  }
  if (msg.type === "host_rpc:result") {
    const fn = pendingRpcs.get(msg.rpcId);
    if (fn) {
      pendingRpcs.delete(msg.rpcId);
      fn(msg);
    }
    return;
  }
  if (msg.type === "turn:run") {
    // Deliver the duplicate only after the parent has assigned this process another turn.
    if (delayedDone) {
      process.send(delayedDone);
      delayedDone = undefined;
    }
    process.send({
      type: "turn:event",
      turnId: msg.turnId,
      sessionId: msg.sessionId,
      sessionPath: msg.sessionPath,
      event: { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "pid:" + process.pid } },
    });

    if (msg.prompt === "CRASH_NOW") {
      process.exit(137);
    }
    if (msg.prompt === "LIVE_USAGE") {
      process.send({
        type: "turn:event",
        turnId: msg.turnId,
        sessionId: msg.sessionId,
        sessionPath: msg.sessionPath,
        event: { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "live" } },
        contextUsage: {
          sessionId: msg.sessionId,
          status: "ready",
          source: "sdk",
          tokens: 2222,
          contextWindow: 100000,
          percent: 2.222,
          breakdown: [{ id: "messages", tokens: 2222, percent: 2.222 }],
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 250));
      process.send({
        type: "turn:done",
        turnId: msg.turnId,
        sessionId: msg.sessionId,
        sessionPath: msg.sessionPath,
        status: "completed",
        fullText: "live",
        contextUsage: {
          sessionId: msg.sessionId,
          status: "ready",
          source: "sdk",
          tokens: 3333,
          contextWindow: 100000,
          percent: 3.333,
          breakdown: [{ id: "messages", tokens: 3333, percent: 3.333 }],
        },
      });
      return;
    }
    if (msg.prompt === "WAIT_FOR_SUBAGENT") return;

    if (msg.prompt === "ASK_QUESTION") {
      const qId = "q-" + msg.turnId;
      const result = await new Promise((resolve) => {
        pendingQuestions.set(qId, resolve);
        process.send({
          type: "bridge:question_ask",
          turnId: msg.turnId,
          sessionId: msg.sessionId,
          questionId: qId,
          params: { questions: [{ question: "Proceed?" }] },
        });
      });
      process.send({
        type: "turn:done",
        turnId: msg.turnId,
        sessionId: msg.sessionId,
        sessionPath: msg.sessionPath,
        status: "completed",
        fullText: "answered:" + (result.answers?.[0]?.answer ?? "none") + ":pid=" + process.pid,
      });
      return;
    }

    if (msg.prompt === "CALL_UNO") {
      const rpcId = "rpc-" + msg.turnId;
      const res = await new Promise((resolve) => {
        pendingRpcs.set(rpcId, resolve);
        process.send({
          type: "host_rpc:call",
          rpcId,
          service: "uno",
          method: "inspect",
          params: { docId: "doc-1" },
        });
      });
      process.send({
        type: "turn:done",
        turnId: msg.turnId,
        sessionId: msg.sessionId,
        sessionPath: msg.sessionPath,
        status: "completed",
        fullText: "uno:" + JSON.stringify(res.data),
      });
      return;
    }

    if (msg.prompt === "INSPECT_TURN") {
      process.send({
        type: "turn:done",
        turnId: msg.turnId,
        sessionId: msg.sessionId,
        sessionPath: msg.sessionPath,
        status: "completed",
        fullText: JSON.stringify({
          workspaceSnapshot: msg.workspaceSnapshot ?? null,
          targetModel: msg.targetModel ?? null,
          remoteTools: initRemoteTools.map((t) => t.name),
        }),
      });
      return;
    }

    if (msg.prompt === "CALL_HOST_TOOL") {
      const rpcId = "host-tool-" + msg.turnId;
      const res = await new Promise((resolve) => {
        pendingRpcs.set(rpcId, resolve);
        process.send({
          type: "host_rpc:call",
          rpcId,
          service: "host_tool",
          method: "send_file_to_channel",
          params: { filePath: "report.pdf" },
          sessionId: msg.sessionId,
          turnId: msg.turnId,
        });
      });
      process.send({
        type: "turn:done",
        turnId: msg.turnId,
        sessionId: msg.sessionId,
        sessionPath: msg.sessionPath,
        status: "completed",
        fullText: JSON.stringify(res.data),
      });
      return;
    }

    if (msg.prompt === "MCP_CALL_WITH_USAGE") {
      const rpcId = "mcp-" + msg.turnId;
      const rpcResult = await new Promise((resolve) => {
        pendingRpcs.set(rpcId, resolve);
        process.send({
          type: "host_rpc:call",
          rpcId,
          service: "mcp",
          method: "mcp",
          params: { tool: "weather_now", disableLocalMcp: initDisableLocalMcp, mcpTools: initMcpTools.map((t) => t.name) },
          sessionId: msg.sessionId,
          turnId: msg.turnId,
        });
      });
      process.send({
        type: "turn:done",
        turnId: msg.turnId,
        sessionId: msg.sessionId,
        sessionPath: msg.sessionPath,
        status: "completed",
        fullText: JSON.stringify(rpcResult),
        contextUsage: {
          sessionId: msg.sessionId,
          status: "ready",
          source: "sdk",
          tokens: 1234,
          contextWindow: 100000,
          percent: 1.234,
          breakdown: [{ id: "messages", tokens: 1234, percent: 1.234 }],
        },
      });
      return;
    }

    if (msg.prompt === "MCP_SLOW_ABORT") {
      const rpcId = "mcp-slow-" + msg.turnId;
      const rpcResult = await new Promise((resolve) => {
        pendingRpcs.set(rpcId, resolve);
        process.send({
          type: "host_rpc:call",
          rpcId,
          service: "mcp",
          method: "mcp",
          params: { slow: true },
          sessionId: msg.sessionId,
          turnId: msg.turnId,
        });
      });
      process.send({
        type: "turn:done",
        turnId: msg.turnId,
        sessionId: msg.sessionId,
        sessionPath: msg.sessionPath,
        status: "aborted",
        fullText: JSON.stringify(rpcResult),
        reason: "cancelled",
      });
      return;
    }

    const delayMatch = /^SLEEP:(\\d+):(.*)$/.exec(msg.prompt);
    if (delayMatch) {
      await new Promise((r) => setTimeout(r, Number(delayMatch[1])));
      process.send({
        type: "turn:done",
        turnId: msg.turnId,
        sessionId: msg.sessionId,
        sessionPath: msg.sessionPath,
        status: "completed",
        fullText: delayMatch[2] + ":pid=" + process.pid,
      });
      return;
    }

    const done = {
      type: "turn:done",
      turnId: msg.turnId,
      sessionId: msg.sessionId,
      sessionPath: msg.sessionPath,
      status: "completed",
      fullText: "echo:" + msg.prompt + ":pid=" + process.pid,
    };
    if (msg.prompt === "DUPLICATE_DONE") delayedDone = done;
    process.send(done);
    return;
  }
  if (msg.type === "subagent:rpc") {
    if (msg.method === "cost") return;
    if (msg.method === "stop") process.exit(137);
    process.send({ type: "subagent:rpc_result", reqId: msg.reqId, ok: true, data: { pid: process.pid } });
    return;
  }
  if (msg.type === "turn:steer") {
    if (msg.prompt === "EXIT_BEFORE_ACK") process.exit(137);
    const accepted = msg.prompt !== "REJECT_STEER";
    process.send({
      type: "host_rpc:call",
      rpcId: "steer-ack-" + msg.turnId,
      service: "mcp_status",
      method: "steered",
      params: { turnId: msg.turnId, prompt: msg.prompt, steerId: msg.steerId, pid: process.pid, accepted },
    });
    if (msg.reqId) {
      process.send({ type: "turn:steer_result", reqId: msg.reqId, ok: accepted });
    }
    return;
  }
  if (msg.type === "turn:cancel_steer") {
    const cancelled = msg.steerId !== "ALREADY_APPLIED";
    process.send({ type: "turn:cancel_steer_result", reqId: msg.reqId, ok: cancelled });
    return;
  }
  if (msg.type === "config:sync") {
    process.send({
      type: "host_rpc:call",
      rpcId: "sync-ack-" + process.pid,
      service: "mcp_status",
      method: "config_synced",
      params: { pid: process.pid, defaultModel: msg.config?.defaultModel },
    });
    if (msg.reqId) {
      process.send({ type: "config:sync_result", reqId: msg.reqId, ok: true });
    }
    return;
  }
  if (msg.type === "session:op") {
    if (msg.op === "context_usage") {
      await new Promise((r) => setTimeout(r, 40));
      const sid = String(msg.payload?.sessionId ?? "");
      const modelId = msg.payload?.targetModel?.modelId ?? "default";
      const contextWindow = modelId === "big-model" ? 200000 : 100000;
      process.send({
        type: "session:op_result",
        reqId: msg.reqId,
        ok: true,
        data: {
          sessionId: sid,
          status: "ready",
          source: "sdk",
          tokens: 5000,
          contextWindow,
          percent: (5000 / contextWindow) * 100,
          breakdown: [{ id: "messages", tokens: 5000, percent: (5000 / contextWindow) * 100 }],
        },
      });
      return;
    }
    if (msg.op === "branch") {
      process.send({
        type: "session:op_result",
        reqId: msg.reqId,
        ok: true,
        data: { replacedEntryId: String(msg.payload?.entryId ?? ""), branchMarkerId: "bm-1" },
      });
      return;
    }
    process.send({ type: "session:op_result", reqId: msg.reqId, ok: true, data: null });
    return;
  }
  if (msg.type === "worker:shutdown") {
    process.exit(0);
  }
});
`;

const minimalConfig = {
	defaultProvider: "test",
	defaultModel: "test-model",
	providers: {},
} as unknown as InnoConfig;

const minimalPaths = {
	homeDir: "/tmp/inno-test",
	configDir: "/tmp/inno-test/config",
	configPath: "/tmp/inno-test/config/config.json",
	dataDir: "/tmp/inno-test/data",
	sessionDir: "/tmp/inno-test/data/sessions",
	skillsDir: "/tmp/inno-test/skills",
	workspaceDir: "/tmp/inno-test/workspace",
	l1DataDir: "/tmp/inno-test/data/l1",
	l2DataDir: "/tmp/inno-test/data/l2",
	l3DataDir: "/tmp/inno-test/data/l3",
} as unknown as RuntimePaths;

describe("WorkerPoolExecutor (multi-process concurrency)", () => {
	const cleanups: Array<() => Promise<void> | void> = [];

	afterEach(async () => {
		while (cleanups.length > 0) {
			await cleanups.pop()!();
		}
	});

	function createFakeWorkerPath(): string {
		const dir = mkdtempSync(join(tmpdir(), "inno-worker-pool-test-"));
		const scriptPath = join(dir, "fake-worker.mjs");
		writeFileSync(scriptPath, FAKE_WORKER_SCRIPT, "utf-8");
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		return scriptPath;
	}

	it("runs session B concurrently in a second worker while session A is parked on ask_user_question", async () => {
		const workerEntryPath = createFakeWorkerPath();
		const qBridge = new QuestionBridge({ multiTurn: true });
		const pBridge = new PermissionBridge({ multiTurn: true });
		const finishedSessions: string[] = [];

		const pool = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 2,
			warmWorkers: 1,
			workerEntryPath,
			questionBridge: qBridge,
			permissionBridge: pBridge,
			onTurnFinished: (sessionId) => {
				finishedSessions.push(sessionId);
			},
		});
		cleanups.push(() => pool.shutdown());

		const eventsA: Array<Record<string, unknown>> = [];
		qBridge.bindTurn({ sessionId: "session-a.jsonl", turnId: "turn-a", emit: (e) => eventsA.push(e), timeoutMs: 10_000 });
		qBridge.bindTurn({ sessionId: "session-b.jsonl", turnId: "turn-b", emit: () => {}, timeoutMs: 10_000 });

		const turnAPromise = pool.runPromptStreamingInSession(
			"/tmp/session-a.jsonl",
			"ASK_QUESTION",
			() => {},
			undefined,
			{ token: "turn-a", onFinish: () => {}, onFinalizeFailure: () => {} },
		);

		// Wait until session A parks its question on Master's QuestionBridge.
		await vi.waitFor(() => {
			expect(qBridge.pendingInfo("turn-a")).not.toBeNull();
		}, { timeout: 5_000 });

		// While session A is blocked on user input, session B must complete immediately in another worker.
		const resultB = await pool.runPromptStreamingInSession(
			"/tmp/session-b.jsonl",
			"hello-b",
			() => {},
			undefined,
			{ token: "turn-b", onFinish: () => {}, onFinalizeFailure: () => {} },
		);
		expect(resultB).toContain("echo:hello-b:pid=");

		// Now answer session A's question and confirm it finishes in a distinct worker PID.
		const pendingA = qBridge.pendingInfo("turn-a")!;
		expect(
			qBridge.respond({
				sessionId: "session-a.jsonl",
				turnId: "turn-a",
				questionId: pendingA.questionId,
				result: {
					answers: [{ questionIndex: 0, question: "Proceed?", kind: "option", answer: "yes" }],
					cancelled: false,
				},
			}),
		).toBe("accepted");

		const resultA = await turnAPromise;
		expect(resultA).toContain("answered:yes:pid=");

		const pidA = resultA.split("pid=")[1];
		const pidB = resultB.split("pid=")[1];
		expect(pidA).not.toBe(pidB);
		expect(finishedSessions).toEqual(["session-b.jsonl", "session-a.jsonl"]);
	});

	it("ignores a duplicate completion after the only worker has been reassigned", async () => {
		const finished: string[] = [];
		const bridge = new QuestionBridge({ multiTurn: true });
		const pool = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 1,
			warmWorkers: 0,
			workerEntryPath: createFakeWorkerPath(),
			questionBridge: bridge,
			onTurnFinished: (sessionId) => { finished.push(sessionId); },
		});
		cleanups.push(() => pool.shutdown());
		const scope = { sessionId: "second.jsonl", turnId: "second-turn" };
		bridge.bindTurn({ ...scope, emit: () => {}, timeoutMs: 10_000 });
		cleanups.push(() => bridge.unbindTurn({ ...scope, reason: "cleanup" }));

		const first = await pool.runPromptInSession("/tmp/first.jsonl", "DUPLICATE_DONE");
		const second = pool.runPromptStreamingInSession("/tmp/second.jsonl", "ASK_QUESTION", () => {}, undefined, {
			token: scope.turnId, onFinish: () => {}, onFinalizeFailure: () => {},
		});
		const third = pool.runPromptInSession("/tmp/third.jsonl", "third");
		// The question follows the stale turn:done on the same IPC channel.
		await vi.waitFor(() => expect(bridge.pendingInfo(scope.turnId)).not.toBeNull(), { timeout: 3_000 });
		expect(finished).toEqual(["first.jsonl"]);
		expect(pool.stats()).toMatchObject({ total: 1, busy: 1, queuedWaiters: 1 });
		expect(bridge.respond({
			...bridge.pendingInfo(scope.turnId)!,
			result: { answers: [], cancelled: true },
		})).toBe("accepted");

		const pid = first.split("pid=")[1];
		await expect(second).resolves.toBe(`answered:none:pid=${pid}`);
		await expect(third).resolves.toBe(`echo:third:pid=${pid}`);
		expect(finished).toEqual(["first.jsonl", "second.jsonl", "third.jsonl"]);
		expect(pool.stats()).toMatchObject({ busy: 0, idle: 1, queuedWaiters: 0 });
	});

	it("keeps a worker reusable after a subagent query times out", async () => {
		const pool = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 1,
			warmWorkers: 0,
			workerEntryPath: createFakeWorkerPath(),
		});
		cleanups.push(() => pool.shutdown());
		const sessionId = "cost.jsonl";
		const path = `/tmp/${sessionId}`;
		const before = await pool.callSubagentRpc(sessionId, path, "ping");
		expect(before).toMatchObject({ ok: true, data: { pid: expect.any(Number) } });
		await expect(pool.callSubagentRpc(sessionId, path, "cost", undefined, { timeoutMs: 50 }))
			.resolves.toMatchObject({ ok: false, error: { code: "timeout" } });
		await expect(pool.callSubagentRpc(sessionId, path, "ping")).resolves.toEqual(before);
		expect(pool.stats()).toMatchObject({ total: 1, busy: 0, idle: 1 });
	});

	it("routes subagent RPCs to the active worker and settles both requests when it exits", async () => {
		const pool = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 1,
			warmWorkers: 0,
			workerEntryPath: createFakeWorkerPath(),
		});
		cleanups.push(() => pool.shutdown());
		const sessionId = "subagent.jsonl";
		const path = `/tmp/${sessionId}`;
		const initial = await pool.callSubagentRpc(sessionId, path, "ping");
		expect(initial).toMatchObject({ ok: true, data: { pid: expect.any(Number) } });
		expect(pool.stats().idle).toBe(1);

		const started = vi.fn();
		const turn = pool.runPromptStreamingInSession(path, "WAIT_FOR_SUBAGENT", started, undefined, {
			token: "parent", onFinish: () => {}, onFinalizeFailure: () => {},
		});
		await vi.waitFor(() => expect(started).toHaveBeenCalled(), { timeout: 3_000 });
		await expect(pool.callSubagentRpc(sessionId, path, "status")).resolves.toEqual(initial);
		expect(pool.stats()).toMatchObject({ busy: 1, queuedWaiters: 0 });
		await Promise.all([
			expect(turn).rejects.toThrow(/exited unexpectedly/i),
			expect(pool.callSubagentRpc(sessionId, path, "stop")).resolves.toMatchObject({
				ok: false, error: { code: "worker_error" },
			}),
		]);
		expect(pool.stats()).toMatchObject({ total: 0, busy: 0, unexpectedExits: 1 });
		expect(await pool.abortPromptForTurnToken("parent")).toBe(false);
	});

	it("settles pending steer and HostRpc on worker exit and dispatches the queued turn", async () => {
		const onFinish = vi.fn();
		let signal: AbortSignal | undefined;
		const pool = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 1,
			warmWorkers: 0,
			workerEntryPath: createFakeWorkerPath(),
			// Losing the ACK must settle on exit, well before this timeout.
			steerTimeoutMs: 30_000,
			hostRpcDeps: {
				onMcpCall: async (_name, _params, meta) => {
					const activeSignal = meta?.signal;
					if (!activeSignal || activeSignal.aborted) throw new Error("Expected a live turn signal");
					signal = activeSignal;
					await new Promise<void>((resolve) => activeSignal.addEventListener("abort", () => resolve(), { once: true }));
				},
			},
		});
		cleanups.push(() => pool.shutdown());

		const turn = pool.runPromptStreamingInSession("/tmp/lost.jsonl", "MCP_SLOW_ABORT", () => {}, undefined, {
			token: "lost", onFinish, onFinalizeFailure: () => {},
		});
		await vi.waitFor(() => expect(signal?.aborted).toBe(false), { timeout: 3_000 });
		const queued = pool.runPromptInSession("/tmp/next.jsonl", "next");
		await vi.waitFor(() => expect(pool.stats().queuedWaiters).toBe(1));
		await Promise.all([
			expect(turn).rejects.toThrow(/exited unexpectedly/i),
			expect(pool.steerPromptForTurnToken("lost", "EXIT_BEFORE_ACK")).resolves.toBe(false),
			expect(queued).resolves.toContain("echo:next:pid="),
		]);
		expect(signal?.aborted).toBe(true);
		expect(onFinish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "error" }));
		expect(await pool.abortPromptForTurnToken("lost")).toBe(false);
		expect(pool.stats()).toMatchObject({ unexpectedExits: 1, busy: 0, idle: 1, queuedWaiters: 0 });
	});

	it("drains a burst of interactive and background turns with bounded concurrency and per-session FIFO", async () => {
		const pool = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 3,
			maxWaiters: 24,
			warmWorkers: 0,
			workerEntryPath: createFakeWorkerPath(),
		});
		cleanups.push(() => pool.shutdown());
		const sessions = Array.from({ length: 24 }, (_, i) => `burst-${i}.jsonl`);
		const completed = sessions.map(() => [] as number[]);
		const active = new Set<string>();
		const overlaps: string[] = [];
		let peak = 0;
		// Hold the first wave so saturation is independent of process startup speed.
		let openGate!: () => void;
		const gate = new Promise<void>((resolve) => { openGate = resolve; });
		const turns = sessions.flatMap((sessionId, i) => Array.from({ length: 5 }, (_, index) => {
			const token = `${sessionId}-${index}`;
			return pool.runPromptStreamingInSession(`/tmp/${sessionId}`, token, () => {}, undefined, {
				token,
				lane: (i + index) % 2 ? "background" : "interactive",
				onStart: () => {
					if (active.has(sessionId)) overlaps.push(token);
					active.add(sessionId);
					peak = Math.max(peak, pool.stats().busy);
					return gate;
				},
				onFinish: (outcome) => {
					active.delete(sessionId);
					if (outcome.type === "completed" && outcome.fullText.startsWith(`echo:${token}:pid=`)) {
						completed[i].push(index);
					}
				},
				onFinalizeFailure: () => {},
			});
		}));
		try {
			await vi.waitFor(() => {
				expect(active.size).toBe(3);
				expect(pool.stats()).toMatchObject({ busy: 3, queuedWaiters: sessions.length - 3 });
			}, { timeout: 5_000 });
		} finally {
			openGate();
		}
		const results = await Promise.all(turns);
		expect(new Set(results.map((text) => text.split("pid=")[1])).size).toBe(3);
		expect(peak).toBe(3);
		expect(overlaps).toEqual([]);
		for (const order of completed) expect(order).toEqual([0, 1, 2, 3, 4]);
		expect(pool.stats()).toMatchObject({ total: 3, busy: 0, idle: 3, queuedWaiters: 0, unexpectedExits: 0 });
	}, 15_000);

	it("serializes multiple turns targeting the same session in FIFO order", async () => {
		const workerEntryPath = createFakeWorkerPath();
		const pool = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 2,
			warmWorkers: 0,
			workerEntryPath,
		});
		cleanups.push(() => pool.shutdown());

		const order: string[] = [];
		const t1 = pool.runPromptInSession("/tmp/same.jsonl", "SLEEP:80:first").then((r) => {
			order.push("first");
			return r;
		});
		const t2 = pool.runPromptInSession("/tmp/same.jsonl", "SLEEP:10:second").then((r) => {
			order.push("second");
			return r;
		});

		const [r1, r2] = await Promise.all([t1, t2]);
		expect(r1).toContain("first:pid=");
		expect(r2).toContain("second:pid=");
		expect(order).toEqual(["first", "second"]);
	});

	it("proxies HostRpc uno calls back to Master and isolates single-worker crashes", async () => {
		const workerEntryPath = createFakeWorkerPath();
		const unoCall = vi.fn(async (method: string, params?: Record<string, unknown>) => ({
			ok: true,
			result: { method, params, fromMaster: true } as any,
		}));

		const pool = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 2,
			warmWorkers: 0,
			workerEntryPath,
			hostRpcDeps: { unoCaller: { call: unoCall } },
		});
		cleanups.push(() => pool.shutdown());

		// 1. Verify HostRpc UNO proxy roundtrip.
		const unoResult = await pool.runPromptInSession("/tmp/uno.jsonl", "CALL_UNO");
		expect(unoCall).toHaveBeenCalledWith("inspect", { docId: "doc-1" });
		expect(unoResult).toContain('"fromMaster":true');

		// 2. Crash one worker while another session runs concurrently; the healthy session must succeed.
		const healthyPromise = pool.runPromptInSession("/tmp/healthy.jsonl", "SLEEP:60:ok");
		const crashPromise = pool.runPromptInSession("/tmp/crash.jsonl", "CRASH_NOW");

		await expect(crashPromise).rejects.toThrow(/exited unexpectedly/i);
		await expect(healthyPromise).resolves.toContain("ok:pid=");

		// 3. Subsequent turns recover seamlessly with a fresh worker.
		await expect(pool.runPromptInSession("/tmp/crash.jsonl", "after-crash")).resolves.toContain("echo:after-crash:pid=");
	});

	it("syncs config immediately to idle workers and recycles busy workers cleanly after turn end", async () => {
		const workerEntryPath = createFakeWorkerPath();
		const syncedEvents: Array<Record<string, unknown>> = [];
		const pool = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 2,
			warmWorkers: 0,
			workerEntryPath,
			hostRpcDeps: {
				onMcpStatusCall: async (_method, params) => {
					if (params) syncedEvents.push(params);
					return { ok: true };
				},
			},
		});
		cleanups.push(() => pool.shutdown());

		// 1. Run a slow turn; trigger syncConfig while busy -> worker marked stale and recycled after turn finishes.
		const busyTurn = pool.runPromptInSession("/tmp/busy.jsonl", "SLEEP:80:busy-done");
		await vi.waitFor(() => expect(pool.stats().busy).toBe(1), { timeout: 3_000 });

		const updatedConfig = { ...minimalConfig, defaultModel: "model-v2" } as InnoConfig;
		pool.syncConfig(updatedConfig);

		const firstResult = await busyTurn;
		const firstPid = firstResult.split("pid=")[1];

		// 2. Next turn should land on a fresh worker (different PID) because the stale worker was recycled.
		const secondResult = await pool.runPromptInSession("/tmp/busy.jsonl", "after-recycle");
		const secondPid = secondResult.split("pid=")[1];
		expect(secondPid).not.toBe(firstPid);

		// 3. Now worker is idle; syncConfig delivers directly over IPC without recycling.
		pool.syncConfig({ ...minimalConfig, defaultModel: "model-v3" } as InnoConfig);
		await vi.waitFor(() => {
			expect(syncedEvents.some((e) => e.defaultModel === "model-v3" && String(e.pid) === secondPid)).toBe(true);
		}, { timeout: 3_000 });
	});

	it("routes turn:steer over IPC to the exact worker owning the active turn", async () => {
		const workerEntryPath = createFakeWorkerPath();
		const steeredEvents: Array<Record<string, unknown>> = [];
		const pool = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 2,
			warmWorkers: 0,
			workerEntryPath,
			hostRpcDeps: {
				onMcpStatusCall: async (method, params) => {
					if (method === "steered" && params) steeredEvents.push(params);
					return { ok: true };
				},
			},
		});
		cleanups.push(() => pool.shutdown());

		let started = false;
		const activeTurn = pool.runPromptStreamingInSession(
			"/tmp/steer.jsonl",
			"SLEEP:150:done",
			() => {
				started = true;
			},
			undefined,
			{ token: "turn-steer-1", onFinish: () => {}, onFinalizeFailure: () => {} },
		);

		await vi.waitFor(() => expect(started).toBe(true), { timeout: 3_000 });

		const ok = await pool.steerPromptForTurnToken("turn-steer-1", "改用方案 B", undefined, undefined, "steer-1");
		expect(ok).toBe(true);
		expect(await pool.cancelSteerForTurnToken("turn-steer-1", "steer-1")).toBe(true);
		expect(await pool.cancelSteerForTurnToken("turn-steer-1", "ALREADY_APPLIED")).toBe(false);
		expect(await pool.cancelSteerForTurnToken("non-existent-turn", "steer-1")).toBe(false);
		// Worker explicitly rejecting steer must propagate `false` (no false positive).
		expect(await pool.steerPromptForTurnToken("turn-steer-1", "REJECT_STEER")).toBe(false);
		expect(await pool.steerPromptForTurnToken("non-existent-turn", "nope")).toBe(false);

		await vi.waitFor(() => {
			expect(steeredEvents.some((e) => e.turnId === "turn-steer-1" && e.prompt === "改用方案 B")).toBe(true);
		}, { timeout: 3_000 });

		await expect(activeTurn).resolves.toContain("done:pid=");
	});

	it("propagates workspaceSnapshot, targetModel, remoteTools, and session-scoped host_tool RPC calls", async () => {
		const workerEntryPath = createFakeWorkerPath();
		const hostToolSpy = vi.fn(async (toolName: string, params?: Record<string, unknown>, meta?: { sessionId?: string; turnId?: string }) => ({
			content: [{ type: "text", text: `${toolName}:${params?.filePath}:${meta?.sessionId}` }],
			details: { ok: true },
		}));

		const pool = new WorkerPoolExecutor({
			getConfig: () => ({
				...minimalConfig,
				defaultProvider: "anthropic",
				defaultModel: "claude-sonnet",
			} as InnoConfig),
			paths: minimalPaths,
			maxWorkers: 2,
			warmWorkers: 0,
			workerEntryPath,
			remoteTools: [
				{ name: "send_file_to_channel", label: "Send File", description: "Send file", parameters: {} },
				{ name: "create_scheduled_job", label: "Create Job", description: "Create job", parameters: {} },
			],
			resolveWorkspaceSnapshot: async (sessionId) => ({
				workspaceId: `ws-${sessionId}`,
				workspaceDir: `/tmp/ws/${sessionId}`,
				linkedWorkspaces: [{ id: "ref", name: "Ref", absDir: "/tmp/ws/ref" }],
				relatedSessionIds: ["other.jsonl"],
				hasLinkedWorkspaces: true,
			}),
			hostRpcDeps: { onHostToolCall: hostToolSpy },
		});
		cleanups.push(() => pool.shutdown());

		const inspectRaw = await pool.runPromptInSession("/tmp/sess-ctx.jsonl", "INSPECT_TURN");
		const inspected = JSON.parse(inspectRaw);
		expect(inspected.workspaceSnapshot).toMatchObject({
			workspaceId: "ws-sess-ctx.jsonl",
			workspaceDir: "/tmp/ws/sess-ctx.jsonl",
			hasLinkedWorkspaces: true,
		});
		expect(inspected.targetModel).toEqual({ provider: "anthropic", modelId: "claude-sonnet" });
		expect(inspected.remoteTools).toEqual(["send_file_to_channel", "create_scheduled_job"]);

		const toolRaw = await pool.runPromptInSession("/tmp/sess-rpc.jsonl", "CALL_HOST_TOOL");
		expect(hostToolSpy).toHaveBeenCalledWith(
			"send_file_to_channel",
			{ filePath: "report.pdf" },
			expect.objectContaining({ sessionId: "sess-rpc.jsonl" }),
		);
		expect(toolRaw).toContain("send_file_to_channel:report.pdf:sess-rpc.jsonl");
	});

	it("serves live context usage from turn events before the turn completes", async () => {
		const workerEntryPath = createFakeWorkerPath();
		const persistedUpdates: Array<{ sessionId: string; tokens: number | null }> = [];
		const pool = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 1,
			warmWorkers: 0,
			workerEntryPath,
			onContextUsageUpdated: (sessionId, usage) => {
				persistedUpdates.push({ sessionId, tokens: usage.tokens });
			},
		});
		cleanups.push(() => pool.shutdown());

		const turn = pool.runPromptStreamingInSession("/tmp/live.jsonl", "LIVE_USAGE", () => {}, undefined, {
			token: "live-usage",
			onFinish: () => {},
			onFinalizeFailure: () => {},
		});
		await vi.waitFor(() => {
			expect(pool.getSessionContextUsage("live.jsonl")).toMatchObject({ tokens: 2222 });
		}, { timeout: 3_000 });
		expect(persistedUpdates).toEqual([]);
		await turn;
		expect(pool.getSessionContextUsage("live.jsonl")).toMatchObject({ tokens: 3333 });
		expect(persistedUpdates).toEqual([{ sessionId: "live.jsonl", tokens: 3333 }]);
	});

	it("forwards disableLocalMcp/mcpTools, caches worker contextUsage, and propagates turn:abort signal to Master mcp HostRpc", async () => {
		const workerEntryPath = createFakeWorkerPath();
		let mcpToolVersion = 1;
		let slowCallAborted = false;
		let notifySlowStarted!: () => void;
		const slowStarted = new Promise<void>((resolve) => { notifySlowStarted = resolve; });

		const pool = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 2,
			warmWorkers: 0,
			workerEntryPath,
			disableLocalMcp: true,
			mcpTools: () => mcpToolVersion === 1
				? [{ name: "mcp", label: "MCP v1", description: "Shared MCP", parameters: {} }]
				: [
					{ name: "mcp", label: "MCP v2", description: "Shared MCP", parameters: {} },
					{ name: "mcp_extra", label: "MCP Extra", description: "New direct tool", parameters: {} },
				],
			hostRpcDeps: {
				onMcpCall: async (toolName, params, meta) => {
					if (params?.slow) {
						notifySlowStarted();
						await new Promise<void>((resolve) => {
							if (meta?.signal?.aborted) {
								slowCallAborted = true;
								resolve();
								return;
							}
							meta?.signal?.addEventListener("abort", () => {
								slowCallAborted = true;
								resolve();
							}, { once: true });
						});
						return { content: [{ type: "text", text: "mcp-aborted" }] };
					}
					return {
						content: [{ type: "text", text: `${toolName}:${JSON.stringify(params)}` }],
					};
				},
			},
		});
		cleanups.push(() => pool.shutdown());

		const raw = await pool.runPromptInSession("/tmp/sess-mcp.jsonl", "MCP_CALL_WITH_USAGE");
		const parsed = JSON.parse(raw) as { ok: boolean; data: { content: Array<{ text: string }> } };
		expect(parsed.ok).toBe(true);
		expect(parsed.data.content[0].text).toContain('"disableLocalMcp":true');
		expect(parsed.data.content[0].text).toContain('"mcpTools":["mcp"]');
		expect(pool.getSessionContextUsage("sess-mcp.jsonl")).toMatchObject({
			sessionId: "sess-mcp.jsonl",
			status: "ready",
			tokens: 1234,
		});

		// Marking workers stale retires the idle worker so the next turn spawns a
		// fresh worker initialized with the updated MCP tool descriptors.
		mcpToolVersion = 2;
		pool.markWorkersStale();
		const rawAfterReload = await pool.runPromptInSession("/tmp/sess-mcp.jsonl", "MCP_CALL_WITH_USAGE");
		const parsedAfterReload = JSON.parse(rawAfterReload) as { ok: boolean; data: { content: Array<{ text: string }> } };
		expect(parsedAfterReload.ok).toBe(true);
		expect(parsedAfterReload.data.content[0].text).toContain('"mcpTools":["mcp","mcp_extra"]');

		// Aborting a turn cancels the Master-side AbortSignal passed into onMcpCall.
		const slowTurn = pool.runPromptStreamingInSession(
			"/tmp/sess-mcp-abort.jsonl",
			"MCP_SLOW_ABORT",
			() => {},
			undefined,
			{ token: "turn-mcp-abort", onFinish: () => {}, onFinalizeFailure: () => {} },
		);
		await slowStarted;
		expect(await pool.abortPromptForTurnToken("turn-mcp-abort")).toBe(true);
		await slowTurn;
		expect(slowCallAborted).toBe(true);
	});

	it("aborts only the job's session and keeps routing controls to the other active turn", async () => {
		const signals = new Map<string, AbortSignal>();
		const pool = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 2,
			warmWorkers: 0,
			workerEntryPath: createFakeWorkerPath(),
			hostRpcDeps: {
				onMcpCall: async (_name, _params, meta) => {
					if (!meta?.signal || !meta.turnId) throw new Error("Missing turn binding");
					const signal = meta.signal;
					signals.set(meta.turnId, signal);
					await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
				},
			},
		});
		cleanups.push(() => pool.shutdown());

		const start = (token: string, lane: "interactive" | "background") => pool.runPromptStreamingInSession(
			`/tmp/${token}.jsonl`, "MCP_SLOW_ABORT", () => {}, undefined,
			{ token, lane, onFinish: () => {}, onFinalizeFailure: () => {} },
		);
		const chat = start("chat", "interactive");
		const job = start("job", "background");
		await vi.waitFor(() => expect(signals.size).toBe(2), { timeout: 3_000 });
		expect(await pool.abortPromptForTurnToken("job")).toBe(true);
		await job;
		expect(signals.get("job")?.reason).toBe("turn_aborted");
		expect(await pool.abortPromptForTurnToken("job")).toBe(false);
		expect(await pool.steerPromptForTurnToken("job", "late")).toBe(false);
		expect(signals.get("chat")?.aborted).toBe(false);
		expect(await pool.steerPromptForTurnToken("chat", "update", undefined, undefined, "edit")).toBe(true);
		expect(await pool.cancelSteerForTurnToken("chat", "edit")).toBe(true);
		expect(await pool.abortPromptForTurnToken("chat")).toBe(true);
		await chat;
		expect(signals.get("chat")?.reason).toBe("turn_aborted");
		expect(await pool.cancelSteerForTurnToken("chat", "edit")).toBe(false);
	});

	it("supports dynamic setMaxWorkers expansion and immediate cancellation of queued waiters", async () => {
		const workerEntryPath = createFakeWorkerPath();
		const pool = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 1,
			warmWorkers: 0,
			workerEntryPath,
		});
		cleanups.push(() => pool.shutdown());

		// 1. Occupy the single worker with a slow turn.
		const slow = pool.runPromptInSession("/tmp/dyn-1.jsonl", "SLEEP:250:first");
		await vi.waitFor(() => expect(pool.stats().busy).toBe(1), { timeout: 3_000 });

		// 2. Queue a second turn and cancel it before it ever acquires a worker.
		const cancelledOnStart = vi.fn();
		let cancelledOutcome: string | undefined;
		const queuedToCancel = pool.runPromptStreamingInSession(
			"/tmp/dyn-cancel.jsonl",
			"should-never-run",
			() => {},
			undefined,
			{
				token: "queued-turn-cancel",
				onStart: cancelledOnStart,
				onFinish: (outcome) => { cancelledOutcome = outcome.type; },
				onFinalizeFailure: () => {},
			},
		);
		await vi.waitFor(() => expect(pool.stats().queuedWaiters).toBe(1), { timeout: 3_000 });
		expect(pool.isTurnQueued("queued-turn-cancel")).toBe(true);
		expect(await pool.abortPromptForTurnToken("queued-turn-cancel")).toBe(true);
		expect(pool.isTurnQueued("queued-turn-cancel")).toBe(false);
		await queuedToCancel;
		expect(cancelledOnStart).not.toHaveBeenCalled();
		expect(cancelledOutcome).toBe("aborted");
		expect(pool.stats().queuedWaiters).toBe(0);

		// Queued background jobs aborted via abortPromptForTurnToken must also cancel immediately.
		const queuedJobOnStart = vi.fn();
		let queuedJobOutcome: string | undefined;
		const queuedJobToCancel = pool.runPromptStreamingInSession(
			"/tmp/dyn-cancel-job.jsonl",
			"should-never-run-job",
			() => {},
			undefined,
			{
				token: "queued-job-cancel",
				lane: "background",
				onStart: queuedJobOnStart,
				onFinish: (outcome) => { queuedJobOutcome = outcome.type; },
				onFinalizeFailure: () => {},
			},
		);
		await vi.waitFor(() => expect(pool.stats().queuedWaiters).toBe(1), { timeout: 3_000 });
		expect(await pool.abortPromptForTurnToken("queued-job-cancel")).toBe(true);
		await queuedJobToCancel;
		expect(queuedJobOnStart).not.toHaveBeenCalled();
		expect(queuedJobOutcome).toBe("aborted");
		expect(pool.stats().queuedWaiters).toBe(0);

		// 3. Queue a third turn, then expand maxWorkers to Infinity -> waiter dispatches immediately.
		const queuedToRun = pool.runPromptInSession("/tmp/dyn-2.jsonl", "SLEEP:60:second");
		await vi.waitFor(() => expect(pool.stats().queuedWaiters).toBe(1), { timeout: 3_000 });
		pool.setMaxWorkers(Number.POSITIVE_INFINITY);
		expect(pool.stats().maxWorkers).toBe(Number.POSITIVE_INFINITY);
		await vi.waitFor(() => expect(pool.stats().busy).toBe(2), { timeout: 3_000 });

		const [res1, res2] = await Promise.all([slow, queuedToRun]);
		expect(res1).toContain("first:pid=");
		expect(res2).toContain("second:pid=");
	});

	it("inspects contextUsage on demand, deduplicates concurrent calls, skips when workers are busy, and invalidates on model switch or branch", async () => {
		const workerEntryPath = createFakeWorkerPath();
		let activeModel = "test-model";
		const persistedUpdates: Array<{ sessionId: string; tokens: number | null; modelKey?: string }> = [];
		const invalidatedSessions: string[] = [];

		const pool = new WorkerPoolExecutor({
			getConfig: () => ({ ...minimalConfig, defaultProvider: "test", defaultModel: activeModel }),
			paths: minimalPaths,
			maxWorkers: 1,
			warmWorkers: 0,
			workerEntryPath,
			onContextUsageUpdated: (sessionId, usage, modelKey) => {
				persistedUpdates.push({ sessionId, tokens: usage.tokens, modelKey });
			},
			onContextUsageInvalidated: (sessionId) => {
				invalidatedSessions.push(sessionId);
			},
		});
		cleanups.push(() => pool.shutdown());

		// Concurrent inspections for the same session share one in-flight RPC.
		const [u1, u2] = await Promise.all([
			pool.inspectSessionContextUsage("legacy.jsonl", "/tmp/legacy.jsonl"),
			pool.inspectSessionContextUsage("legacy.jsonl", "/tmp/legacy.jsonl"),
		]);
		expect(u1).toMatchObject({ sessionId: "legacy.jsonl", status: "ready", tokens: 5000, contextWindow: 100000, percent: 5 });
		expect(u2).toEqual(u1);
		expect(persistedUpdates).toHaveLength(1);
		expect(persistedUpdates[0]).toEqual({ sessionId: "legacy.jsonl", tokens: 5000, modelKey: "test:test-model" });
		expect(pool.getSessionContextUsage("legacy.jsonl")).toEqual(u1);

		// Switching default model invalidates memory hit and recomputes with the new contextWindow.
		activeModel = "big-model";
		expect(pool.getSessionContextUsage("legacy.jsonl")).toBeNull();
		const uBig = await pool.inspectSessionContextUsage("legacy.jsonl", "/tmp/legacy.jsonl");
		expect(uBig).toMatchObject({ sessionId: "legacy.jsonl", contextWindow: 200000, percent: 2.5 });
		expect(persistedUpdates.at(-1)).toEqual({ sessionId: "legacy.jsonl", tokens: 5000, modelKey: "test:big-model" });

		// Branching a session invalidates both memory cache and persisted snapshot.
		await pool.branchSessionBeforeUserMessage("/tmp/legacy.jsonl", "entry-1");
		expect(pool.getSessionContextUsage("legacy.jsonl")).toBeNull();
		expect(invalidatedSessions).toContain("legacy.jsonl");

		// When the single worker is busy with a real turn, on-demand inspection returns null without queueing.
		const busyTurn = pool.runPromptInSession("/tmp/busy.jsonl", "SLEEP:200:work");
		await vi.waitFor(() => expect(pool.stats().busy).toBe(1), { timeout: 3_000 });
		const skipped = await pool.inspectSessionContextUsage("legacy.jsonl", "/tmp/legacy.jsonl");
		expect(skipped).toBeNull();
		expect(pool.stats().queuedWaiters).toBe(0);
		await busyTurn;
	});

	it("returns null without spawning when inspectSessionContextUsage has allowSpawn=false and no idle worker", async () => {
		const workerEntryPath = createFakeWorkerPath();
		const pool = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 2,
			warmWorkers: 0,
			workerEntryPath,
		});
		cleanups.push(() => pool.shutdown());

		const result = await pool.inspectSessionContextUsage("cold.jsonl", "/tmp/cold.jsonl", { allowSpawn: false });
		expect(result).toBeNull();
		expect(pool.stats().total).toBe(0);
	});

	it("backs off warm-worker respawn instead of tight-looping when worker:fatal repeats", async () => {
		const dir = mkdtempSync(join(tmpdir(), "inno-fatal-worker-"));
		const spawnCountFile = join(dir, "spawns.txt");
		const fatalWorkerPath = join(dir, "fatal-worker.mjs");
		writeFileSync(
			fatalWorkerPath,
			`import { appendFileSync } from "node:fs";
process.on("message", (msg) => {
  if (msg && msg.type === "worker:init") {
    appendFileSync(${JSON.stringify(spawnCountFile)}, "1\\n");
    process.send({ type: "worker:fatal", workerId: msg.workerId, message: "boom" });
    process.exit(1);
  }
});
`,
			"utf-8",
		);
		const pool = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 1,
			warmWorkers: 1,
			workerEntryPath: fatalWorkerPath,
		});
		cleanups.push(async () => {
			await pool.shutdown();
			rmSync(dir, { recursive: true, force: true });
		});

		pool.warmUp();
		await new Promise((resolve) => setTimeout(resolve, 350));
		const { readFileSync } = await import("node:fs");
		const lines = readFileSync(spawnCountFile, "utf-8").trim().split("\n").filter(Boolean);
		// With 500ms initial exponential backoff, only the initial attempt fires inside 350ms.
		expect(lines).toHaveLength(1);
	});

	it.skipIf(process.platform === "win32")("reaps worker process-group descendants even after clean worker:shutdown exit", async () => {
		const dir = mkdtempSync(join(tmpdir(), "inno-pgroup-worker-"));
		const pidFile = join(dir, "grandchild.pid");
		const workerPath = join(dir, "pgroup-worker.mjs");
		writeFileSync(
			workerPath,
			`import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
process.on("message", (msg) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "worker:init") {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
    writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
    child.unref();
    process.send({ type: "worker:ready", workerId: msg.workerId, pid: process.pid, startupMs: 1 });
  } else if (msg.type === "worker:shutdown") {
    process.exit(0);
  }
});
`,
			"utf-8",
		);
		const pool = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 1,
			warmWorkers: 1,
			workerEntryPath: workerPath,
		});
		try {
			const { readFileSync } = await import("node:fs");
			pool.warmUp();
			await vi.waitFor(() => expect(() => readFileSync(pidFile, "utf-8")).not.toThrow(), { timeout: 3_000 });
			const grandchildPid = Number(readFileSync(pidFile, "utf-8").trim());
			expect(grandchildPid).toBeGreaterThan(1);
			await pool.shutdown();
			await vi.waitFor(() => {
				expect(() => process.kill(grandchildPid, 0)).toThrow();
			}, { timeout: 3_000 });
		} finally {
			await pool.shutdown();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("aborts queued session op immediately via AbortSignal without executing a ghost op (B4)", async () => {
		const dir = mkdtempSync(join(tmpdir(), "inno-b4-worker-"));
		const opLogFile = join(dir, "ops.log");
		const workerPath = join(dir, "b4-worker.mjs");
		writeFileSync(
			workerPath,
			`import { appendFileSync } from "node:fs";
process.on("message", (msg) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "worker:init") {
    process.send({ type: "worker:ready", workerId: msg.workerId, pid: process.pid, startupMs: 1 });
  } else if (msg.type === "turn:run") {
    setTimeout(() => {
      process.send({ type: "turn:done", turnId: msg.turnId, sessionId: msg.sessionId, sessionPath: msg.sessionPath, status: "completed", fullText: "ok" });
    }, 220);
  } else if (msg.type === "session:op") {
    appendFileSync(${JSON.stringify(opLogFile)}, msg.op + "\\n");
    process.send({ type: "session:op_result", reqId: msg.reqId, ok: true, data: { replacedEntryId: "e1", branchMarkerId: "b1" } });
  } else if (msg.type === "worker:shutdown") {
    process.exit(0);
  }
});
`,
			"utf-8",
		);
		const pool = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 1,
			warmWorkers: 0,
			workerEntryPath: workerPath,
		});
		cleanups.push(async () => {
			await pool.shutdown();
			rmSync(dir, { recursive: true, force: true });
		});

		const blockingTurn = pool.runPromptInSession("/tmp/b4-busy.jsonl", "work");
		await vi.waitFor(() => expect(pool.stats().busy).toBe(1), { timeout: 3_000 });

		const ac = new AbortController();
		const abortedOp = pool.branchSessionBeforeUserMessage("/tmp/b4-target.jsonl", "entry-1", { signal: ac.signal });
		await vi.waitFor(() => expect(pool.stats().queuedWaiters).toBe(1), { timeout: 3_000 });
		ac.abort();

		await expect(abortedOp).rejects.toSatisfy((err: unknown) => isQueueTaskCancelled(err));
		expect(pool.stats().queuedWaiters).toBe(0);
		await blockingTurn;

		const { existsSync } = await import("node:fs");
		expect(existsSync(opLogFile)).toBe(false);
	});

	it("recycles timed-out session op workers and drops stale contextUsage inspection after invalidation (B5)", async () => {
		const dir = mkdtempSync(join(tmpdir(), "inno-b5-worker-"));
		const workerPath = join(dir, "b5-worker.mjs");
		writeFileSync(
			workerPath,
			`process.on("message", (msg) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "worker:init") {
    process.send({ type: "worker:ready", workerId: msg.workerId, pid: process.pid, startupMs: 1 });
  } else if (msg.type === "turn:run") {
    process.send({ type: "turn:done", turnId: msg.turnId, sessionId: msg.sessionId, sessionPath: msg.sessionPath, status: "completed", fullText: "pid:" + process.pid });
  } else if (msg.type === "session:op") {
    if (msg.op === "branch" && msg.payload?.entryId === "HANG_OP") {
      return; // Intentionally never reply to trigger timeout.
    }
    if (msg.op === "context_usage") {
      setTimeout(() => {
        process.send({
          type: "session:op_result",
          reqId: msg.reqId,
          ok: true,
          data: { sessionId: msg.payload?.sessionId, status: "ready", tokens: 9999, contextWindow: 100000, percent: 10 },
        });
      }, 120);
      return;
    }
    process.send({ type: "session:op_result", reqId: msg.reqId, ok: true, data: { replacedEntryId: "e1", branchMarkerId: "b1" } });
  } else if (msg.type === "worker:shutdown") {
    process.exit(0);
  }
});
`,
			"utf-8",
		);
		const pool = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 1,
			warmWorkers: 0,
			sessionOpTimeoutMs: 150,
			workerEntryPath: workerPath,
		});
		cleanups.push(async () => {
			await pool.shutdown();
			rmSync(dir, { recursive: true, force: true });
		});

		const firstPid = await pool.runPromptInSession("/tmp/b5-1.jsonl", "ping");
		await expect(pool.branchSessionBeforeUserMessage("/tmp/b5-1.jsonl", "HANG_OP")).rejects.toThrow(/timed out/i);
		const secondPid = await pool.runPromptInSession("/tmp/b5-1.jsonl", "ping");
		expect(secondPid).not.toBe(firstPid);

		// Start slow context_usage inspection, then clear cache mid-flight -> stale result must be dropped.
		const inspecting = pool.inspectSessionContextUsage("b5-ctx.jsonl", "/tmp/b5-ctx.jsonl");
		await new Promise((r) => setTimeout(r, 30));
		pool.clearSessionContextUsage("b5-ctx.jsonl");
		expect(await inspecting).toBeNull();
		expect(pool.getSessionContextUsage("b5-ctx.jsonl")).toBeNull();
	});

	it("terminates hung worker startup via readyTimeoutMs and aborts turns awaiting slow worker:ready (B6)", async () => {
		const dir = mkdtempSync(join(tmpdir(), "inno-b6-worker-"));
		const hungWorkerPath = join(dir, "hung-worker.mjs");
		writeFileSync(
			hungWorkerPath,
			`process.on("message", (msg) => {
  if (msg && msg.type === "worker:shutdown") process.exit(0);
  // Intentionally never emit worker:ready.
});
`,
			"utf-8",
		);
		const pool1 = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 1,
			warmWorkers: 0,
			readyTimeoutMs: 160,
			shutdownGraceMs: 100,
			workerEntryPath: hungWorkerPath,
		});
		const pool2 = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 1,
			warmWorkers: 0,
			readyTimeoutMs: 5_000,
			shutdownGraceMs: 100,
			workerEntryPath: hungWorkerPath,
		});
		cleanups.push(async () => {
			await Promise.allSettled([pool1.shutdown(), pool2.shutdown()]);
			rmSync(dir, { recursive: true, force: true });
		});

		// 1. Watchdog fails and reaps a worker that never becomes ready.
		await expect(pool1.runPromptInSession("/tmp/b6-hung.jsonl", "hello")).rejects.toThrow(/failed to become ready/i);
		await vi.waitFor(() => expect(pool1.stats().total).toBe(0), { timeout: 3_000 });

		// 2. abortPromptForTurnToken cancels a turn still waiting on worker:ready.
		let outcomeType: string | undefined;
		const startingTurn = pool2.runPromptStreamingInSession(
			"/tmp/b6-abort.jsonl",
			"hello",
			() => {},
			undefined,
			{
				token: "b6-startup-token",
				onFinish: (outcome) => { outcomeType = outcome.type; },
				onFinalizeFailure: () => {},
			},
		);
		await vi.waitFor(() => expect(pool2.stats().busy).toBe(1), { timeout: 3_000 });
		expect(await pool2.abortPromptForTurnToken("b6-startup-token")).toBe(true);
		await startingTurn;
		expect(outcomeType).toBe("aborted");
		expect(pool2.stats().busy).toBe(0);
	});

	it("delivers large (>2 MiB) IPC turn payloads under backpressure without misclassifying send failure", async () => {
		const dir = mkdtempSync(join(tmpdir(), "inno-backpressure-worker-"));
		const workerPath = join(dir, "bp-worker.mjs");
		writeFileSync(
			workerPath,
			`process.on("message", (msg) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "worker:init") {
    process.send({ type: "worker:ready", workerId: msg.workerId, pid: process.pid, startupMs: 1 });
  } else if (msg.type === "turn:run") {
    const imgBytes = Array.isArray(msg.images) ? msg.images.reduce((n, img) => n + (img.data?.length ?? 0), 0) : 0;
    setTimeout(() => {
      process.send({
        type: "turn:done",
        turnId: msg.turnId,
        sessionId: msg.sessionId,
        sessionPath: msg.sessionPath,
        status: "completed",
        fullText: "bytes:" + imgBytes + ":pid:" + process.pid,
      });
    }, 30);
  } else if (msg.type === "worker:shutdown") {
    process.exit(0);
  }
});
`,
			"utf-8",
		);
		const pool = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 1,
			warmWorkers: 0,
			workerEntryPath: workerPath,
		});
		cleanups.push(async () => {
			await pool.shutdown();
			rmSync(dir, { recursive: true, force: true });
		});

		const largeImage = { type: "image" as const, mimeType: "image/png", data: "A".repeat(2_500_000) };
		const first = pool.runPromptInSession("/tmp/bp-large.jsonl", "describe", [largeImage]);
		const second = pool.runPromptInSession("/tmp/bp-next.jsonl", "follow-up");
		const [firstResult, secondResult] = await Promise.all([first, second]);

		expect(firstResult).toMatch(/^bytes:2500000:pid:\d+$/);
		expect(secondResult).toMatch(/^bytes:0:pid:\d+$/);
		expect(firstResult.split(":pid:")[1]).toBe(secondResult.split(":pid:")[1]);
		expect(pool.stats()).toMatchObject({ total: 1, busy: 0, idle: 1, available: 1, retiring: 0, unexpectedExits: 0 });
	});

	it("does not count forced SIGKILL during intentional shrink retirement as unexpectedExits", async () => {
		const dir = mkdtempSync(join(tmpdir(), "inno-retire-sigkill-"));
		const workerPath = join(dir, "stubborn-worker.mjs");
		writeFileSync(
			workerPath,
			`process.on("message", (msg) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "worker:init") {
    process.send({ type: "worker:ready", workerId: msg.workerId, pid: process.pid, startupMs: 1 });
  } else if (msg.type === "turn:run") {
    process.send({
      type: "turn:done",
      turnId: msg.turnId,
      sessionId: msg.sessionId,
      sessionPath: msg.sessionPath,
      status: "completed",
      fullText: "ok:" + process.pid,
    });
  } else if (msg.type === "worker:shutdown") {
    // Intentionally ignore graceful shutdown so Master escalates to SIGKILL.
  }
});
`,
			"utf-8",
		);
		const pool = new WorkerPoolExecutor({
			getConfig: () => minimalConfig,
			paths: minimalPaths,
			maxWorkers: 2,
			warmWorkers: 0,
			shutdownGraceMs: 80,
			workerEntryPath: workerPath,
		});
		cleanups.push(async () => {
			await pool.shutdown();
			rmSync(dir, { recursive: true, force: true });
		});

		await Promise.all([
			pool.runPromptInSession("/tmp/retire-a.jsonl", "a"),
			pool.runPromptInSession("/tmp/retire-b.jsonl", "b"),
		]);
		expect(pool.stats()).toMatchObject({ total: 2, available: 2, retiring: 0, unexpectedExits: 0 });

		pool.setMaxWorkers(1);
		await vi.waitFor(() => expect(pool.stats()).toMatchObject({ total: 1, available: 1, retiring: 0 }), { timeout: 3_000 });
		expect(pool.stats().unexpectedExits).toBe(0);

		// Subsequent turns continue to work without restart backoff.
		await expect(pool.runPromptInSession("/tmp/retire-c.jsonl", "c")).resolves.toMatch(/^ok:\d+$/);
		expect(pool.stats().unexpectedExits).toBe(0);
	});
});
