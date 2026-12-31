import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StreamRegistry } from "../chat/stream-registry.js";
import type { InnoConfig } from "../config.js";
import type { RuntimePaths } from "../runtime.js";
import { PermissionBridge } from "./permission-bridge.js";
import { PiSessionRuntime } from "./pi-session-runtime.js";
import { QuestionBridge } from "./question-bridge.js";
import { TurnOrchestrator } from "./turn-orchestrator.js";
import { WorkerPoolExecutor } from "./worker-pool.js";

const CONTROLLED_WORKER_SCRIPT = `
import { appendFileSync } from "node:fs";

const logFile = process.env.INNO_TEST_EVENT_LOG;
const delayReadyMs = Number(process.env.INNO_TEST_DELAY_READY_MS || "0");
const slowOpMs = Number(process.env.INNO_TEST_SLOW_OP_MS || "0");
let isReady = false;

function record(entry) {
  if (!logFile) return;
  appendFileSync(logFile, JSON.stringify({ pid: process.pid, ready: isReady, ...entry }) + "\\n");
}

process.on("message", async (msg) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "worker:init") {
    if (delayReadyMs > 0) await new Promise((r) => setTimeout(r, delayReadyMs));
    isReady = true;
    record({ type: "worker:ready" });
    process.send({ type: "worker:ready", workerId: msg.workerId, pid: process.pid, startupMs: 1 });
    return;
  }
  if (msg.type === "config:sync") {
    record({ type: "config:sync", reqId: msg.reqId ?? null, refreshProviders: Boolean(msg.refreshProviders) });
    if (slowOpMs > 0) await new Promise((r) => setTimeout(r, slowOpMs));
    record({ type: "config:sync:done", reqId: msg.reqId ?? null });
    if (msg.reqId) process.send({ type: "config:sync_result", reqId: msg.reqId, ok: true });
    return;
  }
  if (msg.type === "session:op") {
    record({ type: "session:op", op: msg.op, sessionPath: msg.sessionPath ?? null, payload: msg.payload ?? null });
    if (msg.op === "reload" && slowOpMs > 0) await new Promise((r) => setTimeout(r, slowOpMs));
    record({ type: "session:op:done", op: msg.op });
    const data = msg.op === "persist_pending" || msg.op === "persist_cancelled" ? true : null;
    process.send({ type: "session:op_result", reqId: msg.reqId, ok: true, data });
    return;
  }
  if (msg.type === "turn:run") {
    record({ type: "turn:run", turnId: msg.turnId, sessionId: msg.sessionId, prompt: msg.prompt });
    if (msg.prompt === "CRASH_NOW") {
      process.exit(137);
    }
    const sleepMatch = /^SLEEP:(\\d+):(.*)$/.exec(msg.prompt);
    if (sleepMatch) {
      await new Promise((r) => setTimeout(r, Number(sleepMatch[1])));
      process.send({
        type: "turn:done",
        turnId: msg.turnId,
        sessionId: msg.sessionId,
        sessionPath: msg.sessionPath,
        status: "completed",
        fullText: sleepMatch[2] + ":pid=" + process.pid,
      });
      return;
    }
    process.send({
      type: "turn:done",
      turnId: msg.turnId,
      sessionId: msg.sessionId,
      sessionPath: msg.sessionPath,
      status: "completed",
      fullText: "echo:" + msg.prompt + ":pid=" + process.pid,
    });
    return;
  }
  if (msg.type === "worker:shutdown") {
    record({ type: "worker:shutdown", reason: msg.reason });
    process.exit(0);
  }
});
`;

function createMinimalConfig(): InnoConfig {
	return {
		defaultProvider: "test",
		defaultModel: "test-model",
		providers: {},
	} as unknown as InnoConfig;
}

function createMinimalPaths(root: string): RuntimePaths {
	return {
		codeDir: root,
		configDir: join(root, "config"),
		configPath: join(root, "config", "config.json"),
		dataDir: join(root, "data"),
		learnerDataDir: join(root, "data", "learner"),
		sessionDir: join(root, "data", "sessions"),
		jobsDir: join(root, "data", "jobs"),
		l2DataDir: join(root, "data", "l2"),
		l3DataDir: join(root, "data", "l3"),
		skillsDir: join(root, "skills"),
		presetCacheDir: join(root, "data", "preset-cache"),
		workspaceDir: join(root, "workspace"),
		webDistDir: join(root, "web", "dist"),
	};
}

describe("WorkerPoolExecutor rescue persistence & maintenance serialization", () => {
	const cleanups: Array<() => Promise<void> | void> = [];
	const savedEnv: Record<string, string | undefined> = {};

	function setEnv(key: string, value: string | undefined) {
		if (!(key in savedEnv)) savedEnv[key] = process.env[key];
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}

	afterEach(async () => {
		for (const [key, value] of Object.entries(savedEnv)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
			delete savedEnv[key];
		}
		while (cleanups.length > 0) {
			await cleanups.pop()!();
		}
	});

	function createWorkerHarness() {
		const dir = mkdtempSync(join(tmpdir(), "inno-wp-maint-"));
		const workerScript = join(dir, "worker.mjs");
		const logFile = join(dir, "events.jsonl");
		writeFileSync(workerScript, CONTROLLED_WORKER_SCRIPT, "utf-8");
		writeFileSync(logFile, "", "utf-8");
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		const readEvents = () =>
			readFileSync(logFile, "utf-8")
				.trim()
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line) as Record<string, unknown>);
		return { dir, workerScript, logFile, readEvents };
	}

	it("rescues crashed turns and cold cancelled_before_start turns with sessionPath before confirmPersistence", async () => {
		const { dir, workerScript, logFile, readEvents } = createWorkerHarness();
		setEnv("INNO_TEST_EVENT_LOG", logFile);
		setEnv("INNO_TEST_DELAY_READY_MS", "0");
		setEnv("INNO_TEST_SLOW_OP_MS", "0");

		const pool = new WorkerPoolExecutor({
			getConfig: createMinimalConfig,
			paths: createMinimalPaths(dir),
			maxWorkers: 1,
			warmWorkers: 0,
			workerEntryPath: workerScript,
		});
		cleanups.push(() => pool.shutdown());

		const registry = new StreamRegistry();
		const orchestrator = new TurnOrchestrator({
			getExecutor: () => pool,
			streamRegistry: registry,
			questionBridge: new QuestionBridge({ multiTurn: true }),
			permissionBridge: new PermissionBridge({ multiTurn: true }),
		});

		// 1. Mid-turn worker crash: TurnOrchestrator awaits persistPendingUserTurn
		//    which spawns a replacement worker with sessionPath before confirmPersistence.
		const crashOrder: string[] = [];
		const crashState = orchestrator.prepareTurn({
			sessionId: "crash-sess.jsonl",
			clientRequestId: "req-crash",
			workspaceId: "ws",
			workspaceRoot: dir,
			inputSnapshot: { prompt: "CRASH_NOW", submittedAt: new Date().toISOString(), images: [] },
			baselineMessageCount: 0,
			baselineSessionRevision: "rev-0",
		});
		await orchestrator.executeTrackedTurn(crashState, {
			source: "web",
			sessionPath: join(dir, "crash-sess.jsonl"),
			prompt: "CRASH_NOW",
			hooks: {
				confirmPersistence: () => {
					const hasRescueOp = readEvents().some(
						(e) => e.type === "session:op:done" && e.op === "persist_pending",
					);
					crashOrder.push(`confirm:hasRescue=${hasRescueOp}`);
					return { persistence: { persisted: false } };
				},
			},
		});
		expect(crashOrder).toEqual(["confirm:hasRescue=true"]);
		expect(
			readEvents().some(
				(e) =>
					e.type === "session:op"
					&& e.op === "persist_pending"
					&& e.sessionPath === join(dir, "crash-sess.jsonl"),
			),
		).toBe(true);

		// 2. Cold session cancelled_before_start while the single worker is busy:
		//    must not deadlock the session queue and must persist with sessionPath
		//    before confirmPersistence runs.
		const blockerTurn = pool.runPromptInSession(join(dir, "busy.jsonl"), "SLEEP:150:ok");
		await vi.waitFor(() => expect(pool.stats().busy).toBe(1), { timeout: 3_000 });

		const coldCancelState = orchestrator.prepareTurn({
			sessionId: "cold-cancel.jsonl",
			clientRequestId: "req-cold-cancel",
			workspaceId: "ws",
			workspaceRoot: dir,
			inputSnapshot: { prompt: "queued prompt", submittedAt: new Date().toISOString(), images: [] },
			baselineMessageCount: 0,
			baselineSessionRevision: "rev-0",
		});
		const cancelOrder: string[] = [];
		const coldPromise = orchestrator.executeTrackedTurn(coldCancelState, {
			source: "web",
			sessionPath: join(dir, "cold-cancel.jsonl"),
			prompt: "queued prompt",
			hooks: {
				confirmPersistence: () => {
					const hasCancelOp = readEvents().some(
						(e) => e.type === "session:op:done" && e.op === "persist_cancelled",
					);
					cancelOrder.push(`confirm:hasCancel=${hasCancelOp}`);
					return { persistence: { persisted: false } };
				},
			},
		});

		await vi.waitFor(() => expect(pool.stats().queuedWaiters).toBe(1), { timeout: 3_000 });
		await orchestrator.abortTurn("cold-cancel.jsonl", coldCancelState.turnId);
		await Promise.all([blockerTurn, coldPromise]);

		expect(cancelOrder).toEqual(["confirm:hasCancel=true"]);
		expect(
			readEvents().some(
				(e) =>
					e.type === "session:op"
					&& e.op === "persist_cancelled"
					&& e.sessionPath === join(dir, "cold-cancel.jsonl")
					&& (e.payload as { prompt?: string })?.prompt === "queued prompt",
			),
		).toBe(true);
	});

	it("never dispatches config:sync or reload to !worker.ready workers and serializes ready-idle maintenance", async () => {
		const { dir, workerScript, logFile, readEvents } = createWorkerHarness();
		setEnv("INNO_TEST_EVENT_LOG", logFile);
		setEnv("INNO_TEST_DELAY_READY_MS", "120");
		setEnv("INNO_TEST_SLOW_OP_MS", "0");

		const pool = new WorkerPoolExecutor({
			getConfig: createMinimalConfig,
			paths: createMinimalPaths(dir),
			maxWorkers: 1,
			warmWorkers: 1,
			workerEntryPath: workerScript,
		});
		cleanups.push(() => pool.shutdown());

		// 1. Trigger syncConfig, refreshConfiguredProviders, and reloadResources while warm worker is !ready.
		pool.warmUp();
		await new Promise((r) => setTimeout(r, 20));
		expect(pool.stats().total).toBe(1);
		pool.syncConfig(createMinimalConfig());
		await pool.refreshConfiguredProviders(createMinimalConfig());
		await pool.reloadResources();

		// Wait for replacement warm worker to finish booting cleanly (stale retirement must not trip backoff).
		await vi.waitFor(() => {
			const events = readEvents();
			return expect(events.some((e) => e.type === "worker:ready")).toBe(true);
		}, { timeout: 3_000 });

		const unreadyEvents = readEvents().filter(
			(e) => (e.type === "config:sync" || (e.type === "session:op" && e.op === "reload")) && e.ready === false,
		);
		expect(unreadyEvents).toEqual([]);

		// 2. Now bind the ready worker to a session, then verify slow reloadResources & config:sync
		//    await completion and serialize ahead of a subsequent turn on the same worker.
		const sessionPath = join(dir, "affinity.jsonl");
		const firstOut = await pool.runPromptInSession(sessionPath, "hello-1");
		const firstPid = Number(firstOut.split("pid=")[1]);

		// Spawn a fresh slow worker to observe IPC ordering between reload/sync and turn:run.
		await pool.shutdown();
		const { dir: dir2, workerScript: script2, logFile: log2, readEvents: readEvents2 } = createWorkerHarness();
		setEnv("INNO_TEST_EVENT_LOG", log2);
		setEnv("INNO_TEST_DELAY_READY_MS", "0");
		setEnv("INNO_TEST_SLOW_OP_MS", "120");

		const pool2 = new WorkerPoolExecutor({
			getConfig: createMinimalConfig,
			paths: createMinimalPaths(dir2),
			maxWorkers: 1,
			warmWorkers: 0,
			workerEntryPath: script2,
		});
		cleanups.push(() => pool2.shutdown());

		const initOut = await pool2.runPromptInSession(join(dir2, "aff2.jsonl"), "seed");
		const pid2 = Number(initOut.split("pid=")[1]);
		expect(firstPid).toBeGreaterThan(0);

		const reloadPromise = pool2.reloadResources();
		// A turn submitted immediately after reloadResources must queue behind reload completion.
		const afterReloadPromise = pool2.runPromptInSession(join(dir2, "aff2.jsonl"), "after-reload");
		await reloadPromise;
		const afterReloadOut = await afterReloadPromise;
		expect(Number(afterReloadOut.split("pid=")[1])).toBe(pid2);

		// Same guarantee for synchronous syncConfig followed immediately by a turn.
		pool2.syncConfig(createMinimalConfig());
		const afterSyncOut = await pool2.runPromptInSession(join(dir2, "aff2.jsonl"), "after-sync");
		expect(Number(afterSyncOut.split("pid=")[1])).toBe(pid2);

		// Back-to-back syncConfig + refreshConfiguredProviders (provider save path)
		// must serialize and keep the warm worker alive instead of marking it stale.
		pool2.syncConfig(createMinimalConfig());
		await pool2.refreshConfiguredProviders(createMinimalConfig());
		const afterProviderSaveOut = await pool2.runPromptInSession(join(dir2, "aff2.jsonl"), "after-provider-save");
		expect(Number(afterProviderSaveOut.split("pid=")[1])).toBe(pid2);

		const seq = readEvents2().filter((e) => e.pid === pid2);
		const reloadDoneIdx = seq.findIndex((e) => e.type === "session:op:done" && e.op === "reload");
		const afterReloadTurnIdx = seq.findIndex((e) => e.type === "turn:run" && e.prompt === "after-reload");
		const syncDoneIdx = seq.findIndex((e) => e.type === "config:sync:done");
		const afterSyncTurnIdx = seq.findIndex((e) => e.type === "turn:run" && e.prompt === "after-sync");
		expect(reloadDoneIdx).toBeGreaterThan(-1);
		expect(afterReloadTurnIdx).toBeGreaterThan(reloadDoneIdx);
		expect(syncDoneIdx).toBeGreaterThan(afterReloadTurnIdx);
		expect(afterSyncTurnIdx).toBeGreaterThan(syncDoneIdx);
	});

	it("switches PiSessionRuntime onto an empty JSONL file and persists cancelled queued turns", async () => {
		const dir = mkdtempSync(join(tmpdir(), "inno-rt-cancel-"));
		cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
		const paths = createMinimalPaths(dir);
		const config: InnoConfig = {
			...createMinimalConfig(),
			plugins: {
				todo: { enabled: false },
				webAccess: { enabled: false },
				permissionSystem: { enabled: false },
				computerUse: { enabled: false },
				codemode: { enabled: false },
				officeEngine: { enabled: false },
				smartCompact: { enabled: false },
				literatureReview: { enabled: false },
			},
			memory: { l1Enabled: false, l2Enabled: false, l3Enabled: false },
		};
		const runtime = new PiSessionRuntime();
		await runtime.initSession(config, paths);
		const sessionId = await runtime.createEmptySessionFile({ cwd: paths.workspaceDir, sessionDir: paths.sessionDir });
		const sessionPath = join(paths.sessionDir, sessionId);

		await runtime.switchSessionFile(sessionPath);
		expect(runtime.persistCancelledQueuedTurn("cancelled before start", sessionId)).toBe(true);

		const lines = readFileSync(sessionPath, "utf-8").trim().split("\n").map((l) => JSON.parse(l) as { type: string; message?: { role?: string; content?: Array<{ text?: string }> } });
		const messageRoles = lines.filter((l) => l.type === "message").map((l) => l.message?.role);
		expect(messageRoles).toEqual(["user", "assistant"]);
		expect(lines.at(-1)?.message?.content?.[0]?.text).toContain("已中断");
	});
});
