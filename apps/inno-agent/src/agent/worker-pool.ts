/**
 * Multi-process Agent Worker Pool (`WorkerPoolExecutor`).
 *
 * Implements `AgentExecutor` over a pool of forked Node subprocesses:
 * - Per-session FIFO serial queue + `quiesceSession`/`resumeSession`
 * - Cross-session true concurrency up to `maxWorkers`
 * - Session-affinity worker reuse + `warmWorkers` pre-warming + idle TTL eviction
 * - Crash isolation (a dying worker fails only its active turn and is replaced)
 * - Master-side multi-slot Question/Permission routing & HostRpc dispatch
 * - Electron-safe `ELECTRON_RUN_AS_NODE=1` propagation & bounded 2s shutdown reaping
 */
import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { InnoConfig } from "../config.js";
import { logger } from "../logger.js";
import type { RuntimePaths } from "../runtime.js";
import type { AgentExecutor, ExecutionMode } from "./executor.js";
import {
	permissionBridge as defaultPermissionBridge,
	type PermissionBridge,
} from "./permission-bridge.js";
import {
	createPromptQueue,
	finalizePromptRun,
	type PromptRunLifecycle,
	type PromptRunOutcome,
	type SerialPromptQueue,
} from "./prompt-queue.js";
import {
	questionBridge as defaultQuestionBridge,
	type QuestionBridge,
} from "./question-bridge.js";
import { SessionEditError, type SessionEditErrorCode } from "./session-file-ops.js";
import {
	createMasterHostRpcDispatcher,
	type HostRpcDispatchFn,
	type MasterHostRpcDeps,
} from "./worker-host-rpc.js";
import type {
	MasterToWorkerMessage,
	SessionOpKind,
	WorkerToMasterMessage,
} from "./worker-protocol.js";
import type { StreamEventCallback } from "./pi-runner.js";

export interface WorkerPoolOptions {
	getConfig: () => InnoConfig;
	paths: RuntimePaths;
	sandbox?: boolean;
	maxWorkers?: number;
	warmWorkers?: number;
	idleTtlMs?: number;
	maxOldSpaceMb?: number;
	shutdownGraceMs?: number;
	/** Override worker script path (defaults to compiled `worker-entry.js` beside this module). */
	workerEntryPath?: string;
	/** Optional resolver mapping sessionPath -> workspace cwd when caller omits cwdOverride. */
	resolveCwd?: (sessionPath: string) => string | null;
	/** Master-side observer notified for every raw AgentSessionEvent from any worker. */
	onPromptEvent?: (event: AgentSessionEvent, sessionPath: string) => void;
	/** Master-side callback invoked after a turn finishes (e.g. serialized L3 indexing). */
	onTurnFinished?: (sessionId: string, sessionPath: string) => void | Promise<void>;
	/** Multi-slot interactive bridges (defaults to module singletons). */
	questionBridge?: QuestionBridge;
	permissionBridge?: PermissionBridge;
	/** HostRpc services served by Master (UNO sidecar, channels, L3, MCP status). */
	hostRpcDeps?: MasterHostRpcDeps;
	hostRpcDispatcher?: HostRpcDispatchFn;
}

interface ActiveTurnHandle {
	turnId: string;
	sessionId: string;
	sessionPath: string;
	onEvent: StreamEventCallback;
	resolve: (result: { status: "completed" | "aborted" | "error"; fullText: string; errorMessage?: string; reason?: string }) => void;
}

interface PendingOpHandle {
	resolve: (data: unknown) => void;
	reject: (err: Error) => void;
}

interface WorkerRecord {
	id: string;
	child: ChildProcess;
	ready: boolean;
	readyPromise: Promise<void>;
	busy: boolean;
	stale: boolean;
	lastSessionId: string | null;
	lastUsedAt: number;
	idleTimer: ReturnType<typeof setTimeout> | null;
	activeTurn: ActiveTurnHandle | null;
	pendingOps: Map<string, PendingOpHandle>;
	exited: boolean;
}

function parsePositiveInt(raw: string | undefined, fallback: number, min = 0): number {
	if (!raw) return fallback;
	const parsed = Number.parseInt(raw, 10);
	return Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
}

function defaultWorkerEntryPath(): string {
	return join(dirname(fileURLToPath(import.meta.url)), "worker-entry.js");
}

function sessionIdFromPath(sessionPath: string): string {
	return basename(sessionPath) || sessionPath;
}

export class WorkerPoolExecutor implements AgentExecutor {
	readonly mode: ExecutionMode = "worker-pool";

	private readonly getConfig: () => InnoConfig;
	private readonly paths: RuntimePaths;
	private readonly sandbox: boolean;
	private readonly maxWorkers: number;
	private readonly warmWorkers: number;
	private readonly idleTtlMs: number;
	private readonly maxOldSpaceMb: number;
	private readonly shutdownGraceMs: number;
	private readonly workerEntryPath: string;
	private readonly resolveCwd?: (sessionPath: string) => string | null;
	private readonly onPromptEvent?: (event: AgentSessionEvent, sessionPath: string) => void;
	private readonly onTurnFinished?: (sessionId: string, sessionPath: string) => void | Promise<void>;
	private readonly qBridge: QuestionBridge;
	private readonly pBridge: PermissionBridge;
	private readonly hostRpc: HostRpcDispatchFn;

	private readonly workers = new Map<string, WorkerRecord>();
	private readonly sessionQueues = new Map<string, SerialPromptQueue>();
	private readonly activeTurnToWorker = new Map<string, WorkerRecord>();
	private readonly inFlightBySession = new Map<string, Set<Promise<unknown>>>();
	private readonly quiescedSessions = new Set<string>();
	private readonly waiters: Array<{
		sessionId: string;
		resolve: (worker: WorkerRecord) => void;
		reject: (err: Error) => void;
	}> = [];
	private shuttingDown = false;
	private workerSeq = 0;

	constructor(options: WorkerPoolOptions) {
		this.getConfig = options.getConfig;
		this.paths = options.paths;
		this.sandbox = options.sandbox === true;
		this.maxWorkers = options.maxWorkers ?? parsePositiveInt(process.env.INNO_MAX_WORKERS, 3, 1);
		this.warmWorkers = Math.min(
			options.warmWorkers ?? parsePositiveInt(process.env.INNO_WARM_WORKERS, 1, 0),
			this.maxWorkers,
		);
		this.idleTtlMs = options.idleTtlMs ?? parsePositiveInt(process.env.INNO_WORKER_IDLE_TTL_MS, 300_000, 1_000);
		this.maxOldSpaceMb = options.maxOldSpaceMb ?? parsePositiveInt(process.env.INNO_WORKER_MAX_OLD_SPACE_MB, 1024, 256);
		this.shutdownGraceMs = options.shutdownGraceMs ?? 2_000;
		this.workerEntryPath = options.workerEntryPath ?? defaultWorkerEntryPath();
		this.resolveCwd = options.resolveCwd;
		this.onPromptEvent = options.onPromptEvent;
		this.onTurnFinished = options.onTurnFinished;
		this.qBridge = options.questionBridge ?? defaultQuestionBridge;
		this.pBridge = options.permissionBridge ?? defaultPermissionBridge;
		this.hostRpc = options.hostRpcDispatcher ?? createMasterHostRpcDispatcher(options.hostRpcDeps);
	}

	/** Pre-warm configured idle workers so first user turns avoid cold-start latency. */
	warmUp(): void {
		if (this.shuttingDown) return;
		this.ensureWarmPool();
	}

	/** Introspection snapshot for diagnostics and tests. */
	stats(): { total: number; busy: number; idle: number; queuedWaiters: number } {
		let busy = 0;
		for (const w of this.workers.values()) {
			if (w.busy) busy += 1;
		}
		return {
			total: this.workers.size,
			busy,
			idle: this.workers.size - busy,
			queuedWaiters: this.waiters.length,
		};
	}

	private getSessionQueue(sessionId: string): SerialPromptQueue {
		let q = this.sessionQueues.get(sessionId);
		if (!q) {
			q = createPromptQueue();
			this.sessionQueues.set(sessionId, q);
		}
		return q;
	}

	private trackSessionFlight<T>(sessionId: string, promise: Promise<T>): Promise<T> {
		let set = this.inFlightBySession.get(sessionId);
		if (!set) {
			set = new Set();
			this.inFlightBySession.set(sessionId, set);
		}
		set.add(promise);
		const cleanup = () => {
			set?.delete(promise);
			if (set && set.size === 0) this.inFlightBySession.delete(sessionId);
		};
		promise.then(cleanup, cleanup);
		return promise;
	}

	private send(worker: WorkerRecord, msg: MasterToWorkerMessage): void {
		if (!worker.exited && worker.child.connected) {
			worker.child.send(msg);
		}
	}

	private spawnWorker(): WorkerRecord {
		const id = `worker-${++this.workerSeq}`;
		const env: NodeJS.ProcessEnv = { ...process.env };
		// Critical for packaged Electron builds: process.execPath is the Electron binary,
		// so children MUST inherit ELECTRON_RUN_AS_NODE=1 or macOS/Windows will launch a GUI window.
		if (process.env.ELECTRON_RUN_AS_NODE || process.versions.electron) {
			env.ELECTRON_RUN_AS_NODE = "1";
		}
		const execArgv = process.execArgv.filter((arg) => !arg.startsWith("--max-old-space-size="));
		execArgv.push(`--max-old-space-size=${this.maxOldSpaceMb}`);

		const child = fork(this.workerEntryPath, [], {
			env,
			execArgv,
			stdio: ["ignore", "pipe", "pipe", "ipc"],
		});

		let resolveReady!: () => void;
		let rejectReady!: (err: Error) => void;
		const readyPromise = new Promise<void>((resolve, reject) => {
			resolveReady = resolve;
			rejectReady = reject;
		});
		// Prevent unhandled rejection if a warm worker fails before anyone awaits it.
		readyPromise.catch(() => {});

		const record: WorkerRecord = {
			id,
			child,
			ready: false,
			readyPromise,
			busy: false,
			stale: false,
			lastSessionId: null,
			lastUsedAt: Date.now(),
			idleTimer: null,
			activeTurn: null,
			pendingOps: new Map(),
			exited: false,
		};
		this.workers.set(id, record);

		child.stdout?.on("data", (chunk: Buffer) => {
			logger.debug({ workerId: id, output: chunk.toString("utf-8").slice(0, 500) }, "worker stdout");
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			logger.debug({ workerId: id, output: chunk.toString("utf-8").slice(0, 500) }, "worker stderr");
		});

		child.on("message", (raw: unknown) => {
			if (!raw || typeof raw !== "object" || typeof (raw as { type?: unknown }).type !== "string") return;
			this.handleWorkerMessage(record, raw as WorkerToMasterMessage, resolveReady, rejectReady);
		});

		child.on("exit", (code, signal) => {
			this.handleWorkerExit(record, code, signal, rejectReady);
		});

		child.on("error", (err) => {
			logger.warn({ err, workerId: id }, "worker process error");
			rejectReady(err instanceof Error ? err : new Error(String(err)));
		});

		this.send(record, {
			type: "worker:init",
			workerId: id,
			config: this.getConfig(),
			paths: this.paths,
			sandbox: this.sandbox,
		});

		return record;
	}

	private handleWorkerMessage(
		worker: WorkerRecord,
		msg: WorkerToMasterMessage,
		resolveReady: () => void,
		rejectReady: (err: Error) => void,
	): void {
		switch (msg.type) {
			case "worker:ready": {
				worker.ready = true;
				logger.info({ workerId: worker.id, pid: msg.pid, startupMs: msg.startupMs }, "agent worker ready");
				resolveReady();
				return;
			}
			case "worker:fatal": {
				logger.error({ workerId: worker.id, message: msg.message }, "agent worker fatal error");
				rejectReady(new Error(msg.message));
				return;
			}
			case "turn:event": {
				const handle = worker.activeTurn;
				if (!handle || handle.turnId !== msg.turnId) return;
				try {
					this.onPromptEvent?.(msg.event as AgentSessionEvent, msg.sessionPath);
				} catch (err) {
					logger.warn({ err, workerId: worker.id }, "prompt event observer failed");
				}
				handle.onEvent(msg.event as AgentSessionEvent);
				return;
			}
			case "turn:done": {
				const handle = worker.activeTurn;
				if (!handle || handle.turnId !== msg.turnId) return;
				worker.activeTurn = null;
				this.activeTurnToWorker.delete(msg.turnId);
				handle.resolve({
					status: msg.status,
					fullText: msg.fullText,
					errorMessage: msg.errorMessage,
					reason: msg.reason,
				});
				if (this.onTurnFinished && msg.status === "completed") {
					void Promise.resolve(this.onTurnFinished(msg.sessionId, msg.sessionPath)).catch((err) => {
						logger.warn({ err, sessionId: msg.sessionId }, "onTurnFinished callback failed");
					});
				}
				return;
			}
			case "session:op_result": {
				const op = worker.pendingOps.get(msg.reqId);
				if (!op) return;
				worker.pendingOps.delete(msg.reqId);
				if (msg.ok) {
					op.resolve(msg.data);
				} else if (
					msg.errorCode === "entry_not_found"
					|| msg.errorCode === "not_user_message"
					|| msg.errorCode === "not_active_branch"
				) {
					op.reject(new SessionEditError(msg.errorCode as SessionEditErrorCode, msg.error || "Session edit failed"));
				} else {
					op.reject(new Error(msg.error || "Worker session op failed"));
				}
				return;
			}
			case "bridge:question_ask": {
				void this.qBridge
					.askForTurn({ sessionId: msg.sessionId, turnId: msg.turnId }, msg.params, msg.toolCallId, msg.questionId)
					.then((result) => {
						this.send(worker, { type: "bridge:question_response", questionId: msg.questionId, result });
					});
				return;
			}
			case "bridge:permission_ask": {
				void this.pBridge
					.authorizeForTurn({ sessionId: msg.sessionId, turnId: msg.turnId }, msg.details)
					.then((verdict) => {
						this.send(worker, { type: "bridge:permission_response", requestId: msg.requestId, verdict });
					});
				return;
			}
			case "host_rpc:call": {
				void this.hostRpc(msg.service, msg.method, msg.params).then(
					(data) => this.send(worker, { type: "host_rpc:result", rpcId: msg.rpcId, ok: true, data }),
					(err) =>
						this.send(worker, {
							type: "host_rpc:result",
							rpcId: msg.rpcId,
							ok: false,
							error: err instanceof Error ? err.message : String(err),
						}),
				);
				return;
			}
		}
	}

	private handleWorkerExit(
		worker: WorkerRecord,
		code: number | null,
		signal: NodeJS.Signals | null,
		rejectReady: (err: Error) => void,
	): void {
		if (worker.exited) return;
		worker.exited = true;
		if (worker.idleTimer) {
			clearTimeout(worker.idleTimer);
			worker.idleTimer = null;
		}
		this.workers.delete(worker.id);

		const exitErr = new Error(`Agent worker ${worker.id} exited unexpectedly (code=${code}, signal=${signal})`);
		if (!worker.ready) rejectReady(exitErr);

		if (worker.activeTurn) {
			const turn = worker.activeTurn;
			worker.activeTurn = null;
			this.activeTurnToWorker.delete(turn.turnId);
			turn.resolve({
				status: "error",
				fullText: "",
				errorMessage: exitErr.message,
			});
		}

		for (const [reqId, op] of worker.pendingOps) {
			worker.pendingOps.delete(reqId);
			op.reject(exitErr);
		}

		if (!this.shuttingDown) {
			logger.warn({ workerId: worker.id, code, signal }, "agent worker exited; draining waiters");
			this.dispatchWaiters();
			this.ensureWarmPool();
		}
	}

	private async acquireWorker(sessionId: string): Promise<WorkerRecord> {
		if (this.shuttingDown) throw new Error("WorkerPoolExecutor is shutting down");

		// 1. Prefer an idle non-stale worker that last served this session (affinity).
		let chosen: WorkerRecord | null = null;
		for (const w of this.workers.values()) {
			if (!w.busy && !w.exited && !w.stale && w.lastSessionId === sessionId) {
				chosen = w;
				break;
			}
		}
		// 2. Otherwise pick any idle non-stale worker (warm pool).
		if (!chosen) {
			for (const w of this.workers.values()) {
				if (!w.busy && !w.exited && !w.stale) {
					chosen = w;
					break;
				}
			}
		}
		// 3. Otherwise spawn a fresh worker if below capacity.
		if (!chosen && this.workers.size < this.maxWorkers) {
			chosen = this.spawnWorker();
		}

		if (chosen) {
			this.markBusy(chosen, sessionId);
			await chosen.readyPromise;
			return chosen;
		}

		// 4. Pool is at capacity — queue until a worker is released.
		const waited = await new Promise<WorkerRecord>((resolve, reject) => {
			this.waiters.push({ sessionId, resolve, reject });
		});
		await waited.readyPromise;
		return waited;
	}

	private markBusy(worker: WorkerRecord, sessionId: string): void {
		if (worker.idleTimer) {
			clearTimeout(worker.idleTimer);
			worker.idleTimer = null;
		}
		worker.busy = true;
		worker.lastSessionId = sessionId;
		worker.lastUsedAt = Date.now();
	}

	private releaseWorker(worker: WorkerRecord): void {
		if (worker.exited) return;
		worker.busy = false;
		worker.lastUsedAt = Date.now();

		// Recycle stale workers cleanly once their in-flight turn finishes.
		if (worker.stale) {
			this.terminateWorker(worker, "stale_config");
			this.dispatchWaiters();
			this.ensureWarmPool();
			return;
		}

		if (this.dispatchWaiters()) return;
		this.scheduleIdleEviction(worker);
	}

	private dispatchWaiters(): boolean {
		while (this.waiters.length > 0 && !this.shuttingDown) {
			let idleWorker: WorkerRecord | null = null;
			for (const w of this.workers.values()) {
				if (!w.busy && !w.exited && !w.stale) {
					idleWorker = w;
					break;
				}
			}
			if (!idleWorker && this.workers.size < this.maxWorkers) {
				idleWorker = this.spawnWorker();
			}
			if (!idleWorker) return false;
			const next = this.waiters.shift()!;
			this.markBusy(idleWorker, next.sessionId);
			next.resolve(idleWorker);
			return true;
		}
		return false;
	}

	private scheduleIdleEviction(worker: WorkerRecord): void {
		if (worker.idleTimer) clearTimeout(worker.idleTimer);
		worker.idleTimer = setTimeout(() => {
			worker.idleTimer = null;
			if (worker.busy || worker.exited || this.shuttingDown) return;
			// Keep at least `warmWorkers` idle instances alive for fast turn startup.
			let idleCount = 0;
			for (const w of this.workers.values()) {
				if (!w.busy && !w.exited) idleCount += 1;
			}
			if (idleCount <= this.warmWorkers) return;
			this.terminateWorker(worker, "idle_ttl");
		}, this.idleTtlMs);
		worker.idleTimer.unref?.();
	}

	private ensureWarmPool(): void {
		if (this.shuttingDown) return;
		let idleCount = 0;
		for (const w of this.workers.values()) {
			if (!w.busy && !w.exited) idleCount += 1;
		}
		while (idleCount < this.warmWorkers && this.workers.size < this.maxWorkers) {
			const w = this.spawnWorker();
			this.scheduleIdleEviction(w);
			idleCount += 1;
		}
	}

	private terminateWorker(worker: WorkerRecord, reason: string): void {
		if (worker.exited) return;
		this.send(worker, { type: "worker:shutdown", reason });
		const killTimer = setTimeout(() => {
			if (!worker.exited) {
				try {
					worker.child.kill("SIGKILL");
				} catch {
					// Already exited.
				}
			}
		}, this.shutdownGraceMs);
		killTimer.unref?.();
	}

	private assertSessionWritable(sessionId: string): void {
		if (this.quiescedSessions.has(sessionId)) {
			throw new Error(`Session is currently quiesced: ${sessionId}`);
		}
	}

	private runTurn(
		mode: "prompt" | "compact",
		sessionPath: string,
		prompt: string,
		onEvent: StreamEventCallback,
		images?: ImageContent[],
		lifecycle?: PromptRunLifecycle,
		cwdOverride?: string,
		imageFallbackPrompt?: string,
		attachmentContext?: string,
	): Promise<string> {
		const sessionId = sessionIdFromPath(sessionPath);
		this.assertSessionWritable(sessionId);
		const queue = this.getSessionQueue(sessionId);

		const taskPromise = queue.enqueue(async () => {
			const turnId = lifecycle?.token || randomUUID();
			let outcome: PromptRunOutcome = { type: "error", error: new Error("Turn did not start") };

			if (lifecycle?.shouldStart && !(await lifecycle.shouldStart())) {
				outcome = { type: "aborted", reason: "cancelled_before_start", fullText: "" };
			} else {
				const worker = await this.acquireWorker(sessionId);
				try {
					await lifecycle?.onStart?.();
					const resolvedCwd = cwdOverride ?? this.resolveCwd?.(sessionPath) ?? undefined;
					const result = await new Promise<{
						status: "completed" | "aborted" | "error";
						fullText: string;
						errorMessage?: string;
						reason?: string;
					}>((resolve) => {
						const handle: ActiveTurnHandle = { turnId, sessionId, sessionPath, onEvent, resolve };
						worker.activeTurn = handle;
						this.activeTurnToWorker.set(turnId, worker);
						this.send(worker, {
							type: "turn:run",
							turnId,
							sessionId,
							sessionPath,
							cwd: resolvedCwd,
							prompt,
							images,
							imageFallbackPrompt,
							attachmentContext,
							mode,
						});
					});
					if (result.status === "completed") {
						outcome = { type: "completed", fullText: result.fullText };
					} else if (result.status === "aborted" || lifecycle?.isCancellationRequested?.()) {
						outcome = { type: "aborted", reason: result.reason || "cancelled", fullText: result.fullText };
					} else {
						outcome = {
							type: "error",
							error: new Error(result.errorMessage || "Worker turn failed"),
							fullText: result.fullText,
						};
					}
				} catch (error) {
					outcome = lifecycle?.isCancellationRequested?.()
						? { type: "aborted", reason: "cancelled", error, fullText: "" }
						: { type: "error", error, fullText: "" };
				} finally {
					this.releaseWorker(worker);
				}
			}

			await finalizePromptRun(outcome, lifecycle, sessionPath);
			if (outcome.type === "error") {
				throw outcome.error instanceof Error ? outcome.error : new Error(String(outcome.error));
			}
			return outcome.fullText ?? "";
		});

		return this.trackSessionFlight(sessionId, taskPromise);
	}

	runPromptInSession(
		sessionPath: string,
		prompt: string,
		images?: ImageContent[],
		imageFallbackPrompt?: string,
		attachmentContext?: string,
		cwdOverride?: string,
	): Promise<string> {
		return this.runTurn(
			"prompt",
			sessionPath,
			prompt,
			() => {},
			images,
			undefined,
			cwdOverride,
			imageFallbackPrompt,
			attachmentContext,
		);
	}

	runPromptStreamingInSession(
		sessionPath: string,
		prompt: string,
		onEvent: StreamEventCallback,
		images?: ImageContent[],
		lifecycle?: PromptRunLifecycle,
		cwdOverride?: string,
		imageFallbackPrompt?: string,
		attachmentContext?: string,
	): Promise<string> {
		return this.runTurn(
			"prompt",
			sessionPath,
			prompt,
			onEvent,
			images,
			lifecycle,
			cwdOverride,
			imageFallbackPrompt,
			attachmentContext,
		);
	}

	runManualCompactionInSession(
		sessionPath: string,
		prompt: string,
		onEvent: StreamEventCallback,
		images?: ImageContent[],
		lifecycle?: PromptRunLifecycle,
		cwdOverride?: string,
	): Promise<string> {
		return this.runTurn("compact", sessionPath, prompt, onEvent, images, lifecycle, cwdOverride);
	}

	async abortPromptForTurnToken(token: string): Promise<boolean> {
		const worker = this.activeTurnToWorker.get(token);
		if (!worker || worker.exited) return false;
		this.send(worker, { type: "turn:abort", turnId: token, reason: "cancelled" });
		return true;
	}

	async steerPromptForTurnToken(token: string, prompt: string, images?: ImageContent[]): Promise<boolean> {
		const worker = this.activeTurnToWorker.get(token);
		if (!worker || worker.exited || !worker.activeTurn || worker.activeTurn.turnId !== token) return false;
		this.send(worker, {
			type: "turn:steer",
			turnId: token,
			sessionId: worker.activeTurn.sessionId,
			prompt,
			images,
		});
		return true;
	}

	async abortJobPromptInSession(sessionPath: string): Promise<boolean> {
		const sessionId = sessionIdFromPath(sessionPath);
		for (const worker of this.workers.values()) {
			if (worker.activeTurn?.sessionId === sessionId) {
				this.send(worker, { type: "turn:abort", turnId: worker.activeTurn.turnId, reason: "job_aborted" });
				return true;
			}
		}
		return false;
	}

	private async runSessionOp<T>(
		sessionPath: string | undefined,
		op: SessionOpKind,
		payload?: Record<string, unknown>,
		opts?: { signal?: AbortSignal },
	): Promise<T> {
		const sessionId = sessionPath ? sessionIdFromPath(sessionPath) : "__global__";
		const queue = this.getSessionQueue(sessionId);
		return queue.enqueue(async () => {
			const worker = await this.acquireWorker(sessionId);
			const reqId = randomUUID();
			try {
				return await new Promise<T>((resolve, reject) => {
					worker.pendingOps.set(reqId, {
						resolve: (data) => resolve(data as T),
						reject,
					});
					this.send(worker, { type: "session:op", reqId, op, sessionPath, payload });
				});
			} finally {
				this.releaseWorker(worker);
			}
		}, opts);
	}

	branchSessionBeforeUserMessage(
		sessionPath: string,
		entryId: string,
		opts?: { signal?: AbortSignal },
	): Promise<{ replacedEntryId: string; branchMarkerId: string }> {
		return this.runSessionOp(sessionPath, "branch", { entryId }, opts);
	}

	async appendAssistantNotificationInSession(sessionPath: string, text: string, model = "scheduler"): Promise<void> {
		await this.runSessionOp(sessionPath, "append_notification", { text, model });
	}

	persistPendingUserTurn(expectedSessionId?: string): boolean {
		// In worker-pool mode, find the worker associated with the session (best-effort async fire-and-forget).
		for (const worker of this.workers.values()) {
			if (!expectedSessionId || worker.lastSessionId === expectedSessionId) {
				if (!worker.exited) {
					this.send(worker, {
						type: "session:op",
						reqId: randomUUID(),
						op: "persist_pending",
						payload: { expectedSessionId },
					});
					return true;
				}
			}
		}
		return false;
	}

	persistCancelledQueuedTurn(prompt: string, expectedSessionId: string, images?: ImageContent[]): boolean {
		for (const worker of this.workers.values()) {
			if (worker.lastSessionId === expectedSessionId && !worker.exited) {
				this.send(worker, {
					type: "session:op",
					reqId: randomUUID(),
					op: "persist_cancelled",
					payload: { prompt, expectedSessionId, images },
				});
				return true;
			}
		}
		return false;
	}

	syncConfig(config: InnoConfig): void {
		for (const worker of this.workers.values()) {
			if (worker.exited) continue;
			if (worker.busy) {
				worker.stale = true;
			} else {
				this.send(worker, { type: "config:sync", config, refreshProviders: false });
			}
		}
	}

	async refreshConfiguredProviders(config: InnoConfig): Promise<void> {
		for (const worker of this.workers.values()) {
			if (worker.exited) continue;
			if (worker.busy) {
				worker.stale = true;
			} else {
				this.send(worker, { type: "config:sync", config, refreshProviders: true });
			}
		}
	}

	async reloadResources(): Promise<void> {
		for (const worker of this.workers.values()) {
			if (worker.exited) continue;
			if (worker.busy) {
				worker.stale = true;
			} else {
				this.send(worker, { type: "session:op", reqId: randomUUID(), op: "reload" });
			}
		}
	}

	async quiesceSession(sessionId: string): Promise<void> {
		this.quiescedSessions.add(sessionId);
		const inFlight = this.inFlightBySession.get(sessionId);
		if (inFlight && inFlight.size > 0) {
			await Promise.allSettled([...inFlight]);
		}
	}

	resumeSession(sessionId: string): void {
		this.quiescedSessions.delete(sessionId);
	}

	isSessionQuiesced(sessionId: string): boolean {
		return this.quiescedSessions.has(sessionId);
	}

	async shutdown(): Promise<void> {
		if (this.shuttingDown) return;
		this.shuttingDown = true;

		while (this.waiters.length > 0) {
			this.waiters.shift()!.reject(new Error("WorkerPoolExecutor shut down"));
		}

		const live = [...this.workers.values()].filter((w) => !w.exited);
		if (live.length === 0) return;

		await Promise.all(
			live.map(
				(worker) =>
					new Promise<void>((resolve) => {
						if (worker.exited) {
							resolve();
							return;
						}
						const done = () => {
							clearTimeout(timer);
							resolve();
						};
						worker.child.once("exit", done);
						const timer = setTimeout(() => {
							if (!worker.exited) {
								try {
									worker.child.kill("SIGKILL");
								} catch {
									// Already dead.
								}
							}
							resolve();
						}, this.shutdownGraceMs);
						timer.unref?.();
						this.send(worker, { type: "worker:shutdown", reason: "master_shutdown" });
					}),
			),
		);
	}
}
