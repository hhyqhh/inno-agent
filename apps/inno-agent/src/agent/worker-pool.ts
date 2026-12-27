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
import { fork, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { resolveMaxWorkersLimit, type InnoConfig } from "../config.js";
import { getLogContext, logger } from "../logger.js";
import type { RuntimePaths } from "../runtime.js";
import type { SessionContextUsage } from "../shared/context-usage.js";
import { resolveChatThinkingLevel } from "../shared/thinking-settings.js";
import type { AgentExecutor, AgentExecutorStats, ExecutionMode } from "./executor.js";
import {
	permissionBridge as defaultPermissionBridge,
	type PermissionBridge,
} from "./permission-bridge.js";
import {
	createPromptQueue,
	finalizePromptRun,
	isQueueTaskCancelled,
	QueueTaskCancelledError,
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
	RemoteToolDescriptor,
	SessionOpKind,
	TurnTargetModel,
	TurnWorkspaceSnapshot,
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
	steerTimeoutMs?: number;
	/** Override worker script path (defaults to compiled `worker-entry.js` beside this module). */
	workerEntryPath?: string;
	/** Optional resolver mapping sessionPath -> workspace cwd when caller omits cwdOverride. */
	resolveCwd?: (sessionPath: string) => string | null;
	/** Optional Master-side resolver supplying an immutable per-turn workspace security snapshot. */
	resolveWorkspaceSnapshot?: (
		sessionId: string,
		sessionPath: string,
		cwdOverride?: string,
	) => Promise<TurnWorkspaceSnapshot | null> | TurnWorkspaceSnapshot | null;
	/** Optional resolver overriding the target model/thinking level per turn. */
	resolveTargetModel?: (sessionId: string, config: InnoConfig) => TurnTargetModel | null | undefined;
	/** Master-owned tool descriptors proxied to Workers via `host_rpc: host_tool`. */
	remoteTools?: RemoteToolDescriptor[] | (() => RemoteToolDescriptor[]);
	/** Master-owned shared MCP tool descriptors proxied to Workers via `host_rpc: mcp`. */
	mcpTools?: RemoteToolDescriptor[] | (() => RemoteToolDescriptor[]);
	/** When true, instruct Workers to skip loading local `pi-mcp-adapter` (Master owns `McpHub`). */
	disableLocalMcp?: boolean;
	/** Optional Master callback invoked alongside worker provider refresh (for standalone Master runtime). */
	onRefreshMasterProviders?: (config: InnoConfig) => Promise<void> | void;
	/** Master-side observer notified for every raw AgentSessionEvent from any worker. */
	onPromptEvent?: (event: AgentSessionEvent, sessionPath: string) => void;
	/** Master-side callback invoked after a turn finishes (e.g. serialized L3 indexing). */
	onTurnFinished?: (sessionId: string, sessionPath: string) => void | Promise<void>;
	/** Master-side callback invoked whenever a fresh context usage snapshot is captured. */
	onContextUsageUpdated?: (sessionId: string, usage: SessionContextUsage, modelKey?: string) => void;
	/** Master-side callback invoked when a session's cached context usage is invalidated (e.g. branch edit). */
	onContextUsageInvalidated?: (sessionId: string) => void;
	/** Multi-slot interactive bridges (defaults to module singletons). */
	questionBridge?: QuestionBridge;
	permissionBridge?: PermissionBridge;
	/** HostRpc services served by Master (UNO sidecar, channels, host tools, config, skills, L3, MCP status). */
	hostRpcDeps?: MasterHostRpcDeps;
	hostRpcDispatcher?: HostRpcDispatchFn;
}

interface ActiveTurnHandle {
	turnId: string;
	sessionId: string;
	sessionPath: string;
	modelKey?: string;
	onEvent: StreamEventCallback;
	abortController: AbortController;
	resolve: (result: { status: "completed" | "aborted" | "error"; fullText: string; errorMessage?: string; reason?: string }) => void;
}

interface PendingOpHandle {
	resolve: (data: unknown) => void;
	reject: (err: Error) => void;
}

interface PendingSteerHandle {
	resolve: (ok: boolean) => void;
	timer: ReturnType<typeof setTimeout>;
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
	pendingSteers: Map<string, PendingSteerHandle>;
	exited: boolean;
}

const DEFAULT_STEER_TIMEOUT_MS = 3_000;

/**
 * Force-kill a Worker along with any descendant processes (`bash`, `pi-sandbox`,
 * `pi-subagents`). On Unix, workers are forked in their own process group
 * (`detached: true`) so `process.kill(-pid, "SIGKILL")` reaps the entire tree.
 */
function killWorkerProcessTree(child: ChildProcess): void {
	const pid = child.pid;
	if (!pid) {
		try { child.kill("SIGKILL"); } catch { /* already gone */ }
		return;
	}
	if (process.platform === "win32") {
		try {
			const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
				stdio: "ignore",
				windowsHide: true,
			});
			killer.unref();
		} catch {
			// Fall back to direct kill below.
		}
		try { child.kill("SIGKILL"); } catch { /* already gone */ }
		return;
	}
	try {
		process.kill(-pid, "SIGKILL");
	} catch {
		try { child.kill("SIGKILL"); } catch { /* already gone */ }
	}
}

function defaultTargetModelFromConfig(config: InnoConfig): TurnTargetModel | undefined {
	if (!config.defaultProvider || !config.defaultModel) return undefined;
	const thinkingLevel = resolveChatThinkingLevel(config, {
		provider: config.defaultProvider,
		id: config.defaultModel,
	});
	return {
		provider: config.defaultProvider,
		modelId: config.defaultModel,
		...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
	};
}

function parsePositiveInt(raw: string | undefined, fallback: number, min = 0): number {
	if (!raw) return fallback;
	const parsed = Number.parseInt(raw, 10);
	return Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
}

function parseMaxWorkersEnv(raw: string | undefined): number | undefined {
	if (!raw) return undefined;
	const trimmed = raw.trim().toLowerCase();
	if (trimmed === "unlimited") return Number.POSITIVE_INFINITY;
	const parsed = Number.parseInt(trimmed, 10);
	return Number.isFinite(parsed) && parsed >= 1 ? parsed : undefined;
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
	private maxWorkers: number;
	private readonly configuredWarmWorkers: number;
	private warmWorkers: number;
	private readonly idleTtlMs: number;
	private readonly maxOldSpaceMb: number;
	private readonly shutdownGraceMs: number;
	private readonly steerTimeoutMs: number;
	private readonly workerEntryPath: string;
	private readonly resolveCwd?: (sessionPath: string) => string | null;
	private readonly resolveWorkspaceSnapshot?: (
		sessionId: string,
		sessionPath: string,
		cwdOverride?: string,
	) => Promise<TurnWorkspaceSnapshot | null> | TurnWorkspaceSnapshot | null;
	private readonly resolveTargetModel?: (sessionId: string, config: InnoConfig) => TurnTargetModel | null | undefined;
	private readonly remoteTools?: RemoteToolDescriptor[] | (() => RemoteToolDescriptor[]);
	private readonly mcpTools?: RemoteToolDescriptor[] | (() => RemoteToolDescriptor[]);
	private readonly disableLocalMcp: boolean;
	private readonly onRefreshMasterProviders?: (config: InnoConfig) => Promise<void> | void;
	private readonly onPromptEvent?: (event: AgentSessionEvent, sessionPath: string) => void;
	private readonly onTurnFinished?: (sessionId: string, sessionPath: string) => void | Promise<void>;
	private readonly onContextUsageUpdated?: (sessionId: string, usage: SessionContextUsage, modelKey?: string) => void;
	private readonly onContextUsageInvalidated?: (sessionId: string) => void;
	private readonly qBridge: QuestionBridge;
	private readonly pBridge: PermissionBridge;
	private readonly hostRpc: HostRpcDispatchFn;

	private readonly workers = new Map<string, WorkerRecord>();
	private readonly sessionQueues = new Map<string, SerialPromptQueue>();
	private readonly activeTurnToWorker = new Map<string, WorkerRecord>();
	private readonly inFlightBySession = new Map<string, Set<Promise<unknown>>>();
	private readonly quiescedSessions = new Set<string>();
	private readonly sessionContextUsage = new Map<string, { usage: SessionContextUsage; modelKey?: string }>();
	private readonly pendingContextInspections = new Map<string, Promise<SessionContextUsage | null>>();
	private readonly waiters: Array<{
		sessionId: string;
		turnId?: string;
		resolve: (worker: WorkerRecord) => void;
		reject: (err: Error) => void;
	}> = [];
	private shuttingDown = false;
	private workerSeq = 0;
	private unexpectedExits = 0;

	constructor(options: WorkerPoolOptions) {
		this.getConfig = options.getConfig;
		this.paths = options.paths;
		this.sandbox = options.sandbox === true;
		this.maxWorkers = options.maxWorkers
			?? parseMaxWorkersEnv(process.env.INNO_MAX_WORKERS)
			?? resolveMaxWorkersLimit(options.getConfig().maxConcurrentSessions);
		this.configuredWarmWorkers = options.warmWorkers ?? parsePositiveInt(process.env.INNO_WARM_WORKERS, 1, 0);
		this.warmWorkers = Math.min(this.configuredWarmWorkers, this.maxWorkers);
		this.idleTtlMs = options.idleTtlMs ?? parsePositiveInt(process.env.INNO_WORKER_IDLE_TTL_MS, 300_000, 1_000);
		this.maxOldSpaceMb = options.maxOldSpaceMb ?? parsePositiveInt(process.env.INNO_WORKER_MAX_OLD_SPACE_MB, 1024, 256);
		this.shutdownGraceMs = options.shutdownGraceMs ?? 2_000;
		this.steerTimeoutMs = options.steerTimeoutMs ?? DEFAULT_STEER_TIMEOUT_MS;
		this.workerEntryPath = options.workerEntryPath ?? defaultWorkerEntryPath();
		this.resolveCwd = options.resolveCwd;
		this.resolveWorkspaceSnapshot = options.resolveWorkspaceSnapshot;
		this.resolveTargetModel = options.resolveTargetModel;
		this.remoteTools = options.remoteTools;
		this.mcpTools = options.mcpTools;
		this.disableLocalMcp = options.disableLocalMcp === true;
		this.onRefreshMasterProviders = options.onRefreshMasterProviders;
		this.onPromptEvent = options.onPromptEvent;
		this.onTurnFinished = options.onTurnFinished;
		this.onContextUsageUpdated = options.onContextUsageUpdated;
		this.onContextUsageInvalidated = options.onContextUsageInvalidated;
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
	stats(): AgentExecutorStats {
		let busy = 0;
		for (const w of this.workers.values()) {
			if (w.busy) busy += 1;
		}
		return {
			total: this.workers.size,
			busy,
			idle: this.workers.size - busy,
			queuedWaiters: this.waiters.length,
			maxWorkers: this.maxWorkers,
			warmWorkers: this.warmWorkers,
			unexpectedExits: this.unexpectedExits,
		};
	}

	getStats(): AgentExecutorStats {
		return this.stats();
	}

	/** True only when the turn is actively waiting in the pool queue behind saturated workers. */
	isTurnQueued(token: string): boolean {
		return this.waiters.some((waiter) => waiter.turnId === token);
	}

	/** Dynamically update max concurrent workers at runtime without interrupting in-flight turns. */
	setMaxWorkers(limit: number): void {
		const nextMax = limit === Number.POSITIVE_INFINITY
			? Number.POSITIVE_INFINITY
			: Math.max(1, Math.floor(limit));
		if (!Number.isFinite(nextMax) && nextMax !== Number.POSITIVE_INFINITY) return;
		const prevMax = this.maxWorkers;
		if (nextMax === prevMax) return;
		this.maxWorkers = nextMax;
		this.warmWorkers = Math.min(this.configuredWarmWorkers, nextMax);
		logger.info({ prevMax, nextMax }, "worker pool maxWorkers updated");
		if (nextMax > prevMax) {
			this.dispatchWaiters();
			this.ensureWarmPool();
		} else {
			let liveWorkers = 0;
			for (const w of this.workers.values()) {
				if (!w.exited) liveWorkers += 1;
			}
			if (liveWorkers > this.maxWorkers) {
				for (const w of this.workers.values()) {
					if (liveWorkers <= this.maxWorkers) break;
					if (!w.busy && !w.exited) {
						this.terminateWorker(w, "max_workers_reduced");
						liveWorkers -= 1;
					}
				}
			}
		}
	}

	private busyWorkerCount(): number {
		let count = 0;
		for (const w of this.workers.values()) {
			if (w.busy && !w.exited) count += 1;
		}
		return count;
	}

	private resolveTargetModelForSession(sessionId: string): TurnTargetModel | undefined {
		const currentConfig = this.getConfig();
		return this.resolveTargetModel
			? (this.resolveTargetModel(sessionId, currentConfig) ?? undefined)
			: defaultTargetModelFromConfig(currentConfig);
	}

	private modelKeyFromTarget(target?: TurnTargetModel): string | undefined {
		return target?.provider && target?.modelId ? `${target.provider}:${target.modelId}` : undefined;
	}

	private cacheSessionContextUsage(
		sessionId: string,
		usage: SessionContextUsage,
		modelKey?: string,
		persist = true,
	): void {
		if (usage.status !== "ready" && usage.status !== "pending") return;
		this.sessionContextUsage.set(sessionId, { usage, modelKey });
		if (this.sessionContextUsage.size > 500) {
			const oldestKey = this.sessionContextUsage.keys().next().value;
			if (oldestKey) this.sessionContextUsage.delete(oldestKey);
		}
		if (persist && this.onContextUsageUpdated) {
			try {
				this.onContextUsageUpdated(sessionId, usage, modelKey);
			} catch (err) {
				logger.warn({ err, sessionId }, "onContextUsageUpdated callback failed (non-fatal)");
			}
		}
	}

	getSessionContextUsage(sessionId: string): SessionContextUsage | null {
		const entry = this.sessionContextUsage.get(sessionId);
		if (!entry) return null;
		const currentModelKey = this.modelKeyFromTarget(this.resolveTargetModelForSession(sessionId));
		if (currentModelKey && entry.modelKey && entry.modelKey !== currentModelKey) {
			return null;
		}
		return entry.usage;
	}

	seedSessionContextUsage(sessionId: string, usage: SessionContextUsage, modelKey?: string): void {
		const resolvedModelKey = modelKey ?? this.modelKeyFromTarget(this.resolveTargetModelForSession(sessionId));
		this.cacheSessionContextUsage(sessionId, usage, resolvedModelKey, false);
	}

	clearSessionContextUsage(sessionId: string): void {
		this.sessionContextUsage.delete(sessionId);
	}

	/**
	 * On-demand fallback for worker-pool sessions without a live or persisted
	 * snapshot (e.g. legacy sessions created before snapshot persistence, or
	 * after switching models / editing history). Uses only an immediately
	 * available worker so HTTP polling never queues behind or interrupts turns.
	 */
	inspectSessionContextUsage(
		sessionId: string,
		sessionPath: string,
		opts?: { signal?: AbortSignal },
	): Promise<SessionContextUsage | null> {
		if (this.shuttingDown || this.quiescedSessions.has(sessionId) || opts?.signal?.aborted) {
			return Promise.resolve(null);
		}
		const cached = this.getSessionContextUsage(sessionId);
		if (cached) return Promise.resolve(cached);

		const existing = this.pendingContextInspections.get(sessionId);
		if (existing) return existing;

		// Never race with an active turn or queued session op on the same session.
		if (this.inFlightBySession.has(sessionId)) return Promise.resolve(null);
		for (const w of this.workers.values()) {
			if (w.activeTurn?.sessionId === sessionId) return Promise.resolve(null);
		}

		// Pick an immediately available worker without queueing in `this.waiters`.
		let chosen: WorkerRecord | null = null;
		if (this.busyWorkerCount() < this.maxWorkers) {
			for (const w of this.workers.values()) {
				if (!w.busy && !w.exited && !w.stale && w.lastSessionId === sessionId) {
					chosen = w;
					break;
				}
			}
			if (!chosen) {
				for (const w of this.workers.values()) {
					if (!w.busy && !w.exited && !w.stale) {
						chosen = w;
						break;
					}
				}
			}
			if (!chosen && this.workers.size < this.maxWorkers) {
				chosen = this.spawnWorker();
			}
		}
		if (!chosen) return Promise.resolve(null);

		const worker = chosen;
		this.markBusy(worker, sessionId);
		const targetModel = this.resolveTargetModelForSession(sessionId);
		const modelKey = this.modelKeyFromTarget(targetModel);

		const task = (async (): Promise<SessionContextUsage | null> => {
			try {
				await worker.readyPromise;
				if (this.shuttingDown || worker.exited) return null;
				const usage = await this.sendDirectSessionOp<SessionContextUsage | null>(
					worker,
					"context_usage",
					{ sessionId, ...(targetModel ? { targetModel } : {}) },
					8_000,
					sessionPath,
				);
				if (usage && usage.sessionId === sessionId && (usage.status === "ready" || usage.status === "pending")) {
					this.cacheSessionContextUsage(sessionId, usage, modelKey, true);
					return usage;
				}
				return null;
			} catch (err) {
				logger.debug({ err, sessionId, workerId: worker.id }, "worker context_usage inspection failed");
				return null;
			} finally {
				this.releaseWorker(worker);
			}
		})();

		this.pendingContextInspections.set(sessionId, task);
		const tracked = this.trackSessionFlight(sessionId, task);
		const cleanup = () => {
			if (this.pendingContextInspections.get(sessionId) === task) {
				this.pendingContextInspections.delete(sessionId);
			}
		};
		tracked.then(cleanup, cleanup);
		return tracked;
	}

	/**
	 * Recycle idle workers immediately and mark busy workers stale so freshly
	 * spawned workers pick up updated remote/MCP tool descriptors.
	 */
	markWorkersStale(): void {
		for (const worker of [...this.workers.values()]) {
			if (worker.exited) continue;
			worker.stale = true;
			if (!worker.busy) {
				this.terminateWorker(worker, "stale_tools");
			}
		}
		if (!this.shuttingDown) {
			this.ensureWarmPool();
		}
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
			if (set && set.size === 0) {
				this.inFlightBySession.delete(sessionId);
				// Evict drained per-session queue entries so long-running servers do not
				// accumulate unbounded Map entries across thousands of historical sessions.
				this.sessionQueues.delete(sessionId);
			}
		};
		promise.then(cleanup, cleanup);
		return promise;
	}

	private send(worker: WorkerRecord, msg: MasterToWorkerMessage): boolean {
		if (worker.exited || !worker.child.connected) return false;
		try {
			return worker.child.send(msg);
		} catch (err) {
			logger.warn({ err, workerId: worker.id, msgType: msg.type }, "worker IPC send failed");
			return false;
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
			// Place each Unix worker in its own process group so force-reaping via
			// `-pid` terminates descendant bash/sandbox/subagent trees too.
			detached: process.platform !== "win32",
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
			pendingSteers: new Map(),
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
			// Route spawn/IPC errors through handleWorkerExit so a worker that
			// emits `error` without `exit` never leaks a busy pool slot.
			this.handleWorkerExit(record, null, null, rejectReady);
		});

		const remoteTools = typeof this.remoteTools === "function" ? this.remoteTools() : this.remoteTools;
		const mcpTools = typeof this.mcpTools === "function" ? this.mcpTools() : this.mcpTools;
		this.send(record, {
			type: "worker:init",
			workerId: id,
			config: this.getConfig(),
			paths: this.paths,
			sandbox: this.sandbox,
			...(this.disableLocalMcp ? { disableLocalMcp: true } : {}),
			...(remoteTools && remoteTools.length > 0 ? { remoteTools } : {}),
			...(mcpTools && mcpTools.length > 0 ? { mcpTools } : {}),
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
				logger.info({ workerId: worker.id, workerPid: msg.pid, startupMs: msg.startupMs }, "agent worker ready");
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
				if (msg.contextUsage) {
					this.cacheSessionContextUsage(msg.sessionId, msg.contextUsage, handle.modelKey, true);
				}
				if (!handle.abortController.signal.aborted) {
					handle.abortController.abort("turn_finished");
				}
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
			case "turn:steer_result": {
				const pending = worker.pendingSteers.get(msg.reqId);
				if (!pending) return;
				clearTimeout(pending.timer);
				worker.pendingSteers.delete(msg.reqId);
				pending.resolve(msg.ok === true);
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
				const turnSignal = worker.activeTurn && (!msg.turnId || worker.activeTurn.turnId === msg.turnId)
					? worker.activeTurn.abortController.signal
					: undefined;
				void this.hostRpc(msg.service, msg.method, msg.params, {
					sessionId: msg.sessionId,
					turnId: msg.turnId,
					...(turnSignal ? { signal: turnSignal } : {}),
				}).then(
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
			if (!turn.abortController.signal.aborted) {
				turn.abortController.abort("worker_exited");
			}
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
		for (const [reqId, steer] of worker.pendingSteers) {
			clearTimeout(steer.timer);
			worker.pendingSteers.delete(reqId);
			steer.resolve(false);
		}

		if (!this.shuttingDown) {
			if (!worker.stale && (code !== 0 || signal !== null)) {
				this.unexpectedExits += 1;
			}
			logger.warn({ workerId: worker.id, code, signal }, "agent worker exited; draining waiters");
			this.dispatchWaiters();
			this.ensureWarmPool();
		}
	}

	private async acquireWorker(sessionId: string, turnId?: string): Promise<WorkerRecord> {
		if (this.shuttingDown) throw new Error("WorkerPoolExecutor is shutting down");

		let chosen: WorkerRecord | null = null;
		// Respect dynamic maxWorkers shrink: never assign another worker if busy already meets cap.
		if (this.busyWorkerCount() < this.maxWorkers) {
			// 1. Prefer an idle non-stale worker that last served this session (affinity).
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
		}

		if (chosen) {
			this.markBusy(chosen, sessionId);
			await chosen.readyPromise;
			return chosen;
		}

		// 4. Pool is at capacity — queue until a worker is released or cancelled.
		const waited = await new Promise<WorkerRecord>((resolve, reject) => {
			this.waiters.push({ sessionId, turnId, resolve, reject });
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

		// Reclaim excess workers after a dynamic maxWorkers shrink.
		if (this.workers.size > this.maxWorkers) {
			this.terminateWorker(worker, "max_workers_reduced");
			this.dispatchWaiters();
			return;
		}

		if (this.dispatchWaiters()) return;
		this.scheduleIdleEviction(worker);
	}

	private dispatchWaiters(): boolean {
		let dispatched = false;
		while (this.waiters.length > 0 && !this.shuttingDown) {
			if (this.busyWorkerCount() >= this.maxWorkers) break;
			// 1. Prefer pairing an idle non-stale worker with a waiter sharing its lastSessionId.
			let matchedWorker: WorkerRecord | null = null;
			let matchedWaiterIndex = -1;
			for (const w of this.workers.values()) {
				if (w.busy || w.exited || w.stale || !w.lastSessionId) continue;
				const idx = this.waiters.findIndex((waiter) => waiter.sessionId === w.lastSessionId);
				if (idx !== -1) {
					matchedWorker = w;
					matchedWaiterIndex = idx;
					break;
				}
			}
			// 2. Otherwise take any idle non-stale worker (or spawn if under capacity) for FIFO head.
			if (!matchedWorker) {
				for (const w of this.workers.values()) {
					if (!w.busy && !w.exited && !w.stale) {
						matchedWorker = w;
						matchedWaiterIndex = 0;
						break;
					}
				}
			}
			if (!matchedWorker && this.workers.size < this.maxWorkers) {
				matchedWorker = this.spawnWorker();
				matchedWaiterIndex = 0;
			}
			if (!matchedWorker || matchedWaiterIndex < 0) break;
			const [next] = this.waiters.splice(matchedWaiterIndex, 1);
			this.markBusy(matchedWorker, next.sessionId);
			next.resolve(matchedWorker);
			dispatched = true;
		}
		return dispatched;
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
				killWorkerProcessTree(worker.child);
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
				let worker: WorkerRecord | null = null;
				try {
					worker = await this.acquireWorker(sessionId, turnId);
				} catch (error) {
					if (isQueueTaskCancelled(error) || lifecycle?.isCancellationRequested?.()) {
						outcome = { type: "aborted", reason: "cancelled_before_start", fullText: "" };
					} else {
						outcome = { type: "error", error, fullText: "" };
					}
				}
				if (worker) {
					try {
						if (lifecycle?.shouldStart && !(await lifecycle.shouldStart())) {
							outcome = { type: "aborted", reason: "cancelled_before_start", fullText: "" };
						} else {
							await lifecycle?.onStart?.();
							const workspaceSnapshot = this.resolveWorkspaceSnapshot
								? await this.resolveWorkspaceSnapshot(sessionId, sessionPath, cwdOverride)
								: null;
							const resolvedCwd = cwdOverride ?? workspaceSnapshot?.workspaceDir ?? this.resolveCwd?.(sessionPath) ?? undefined;
							const targetModel = this.resolveTargetModelForSession(sessionId);
							const modelKey = this.modelKeyFromTarget(targetModel);
							const result = await new Promise<{
								status: "completed" | "aborted" | "error";
								fullText: string;
								errorMessage?: string;
								reason?: string;
							}>((resolve) => {
								const handle: ActiveTurnHandle = {
									turnId,
									sessionId,
									sessionPath,
									modelKey,
									onEvent,
									abortController: new AbortController(),
									resolve,
								};
								worker!.activeTurn = handle;
								this.activeTurnToWorker.set(turnId, worker!);
								const logContext = getLogContext();
								const sent = this.send(worker!, {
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
									...(workspaceSnapshot ? { workspaceSnapshot } : {}),
									...(targetModel ? { targetModel } : {}),
									...(logContext ? { logContext } : {}),
								});
								if (!sent) {
									if (worker!.activeTurn === handle) worker!.activeTurn = null;
									this.activeTurnToWorker.delete(turnId);
									resolve({
										status: "error",
										fullText: "",
										errorMessage: "Worker disconnected before turn dispatch",
									});
								}
							});
							// Check cancellation/abort BEFORE `completed` so a turn that was
							// cancelled during execution is never misclassified as completed.
							if (result.status === "aborted" || lifecycle?.isCancellationRequested?.()) {
								outcome = { type: "aborted", reason: result.reason || "cancelled", fullText: result.fullText };
							} else if (result.status === "completed") {
								outcome = { type: "completed", fullText: result.fullText };
							} else {
								outcome = {
									type: "error",
									error: new Error(result.errorMessage || "Worker turn failed"),
									fullText: result.fullText,
								};
							}
						}
					} catch (error) {
						outcome = lifecycle?.isCancellationRequested?.()
							? { type: "aborted", reason: "cancelled", error, fullText: "" }
							: { type: "error", error, fullText: "" };
					} finally {
						this.releaseWorker(worker);
					}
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
		if (worker && !worker.exited) {
			if (worker.activeTurn?.turnId === token && !worker.activeTurn.abortController.signal.aborted) {
				worker.activeTurn.abortController.abort("turn_aborted");
			}
			this.send(worker, { type: "turn:abort", turnId: token, reason: "cancelled" });
			return true;
		}
		// If the turn is still waiting in the pool queue, evict it immediately.
		const waiterIdx = this.waiters.findIndex((waiter) => waiter.turnId === token);
		if (waiterIdx !== -1) {
			const [waiter] = this.waiters.splice(waiterIdx, 1);
			waiter.reject(new QueueTaskCancelledError("Turn cancelled while queued"));
			return true;
		}
		return false;
	}

	async steerPromptForTurnToken(token: string, prompt: string, images?: ImageContent[], attachmentContext?: string): Promise<boolean> {
		const worker = this.activeTurnToWorker.get(token);
		if (!worker || worker.exited || !worker.activeTurn || worker.activeTurn.turnId !== token) return false;
		const reqId = randomUUID();
		const sessionId = worker.activeTurn.sessionId;
		return new Promise<boolean>((resolve) => {
			const timer = setTimeout(() => {
				if (worker.pendingSteers.delete(reqId)) {
					logger.warn({ workerId: worker.id, turnId: token, reqId }, "turn:steer timed out awaiting worker ACK");
					resolve(false);
				}
			}, this.steerTimeoutMs);
			timer.unref?.();
			worker.pendingSteers.set(reqId, { resolve, timer });
			this.send(worker, {
				type: "turn:steer",
				reqId,
				turnId: token,
				sessionId,
				prompt,
				images,
				...(attachmentContext ? { attachmentContext } : {}),
			});
		});
	}

	async abortJobPromptInSession(sessionPath: string): Promise<boolean> {
		const sessionId = sessionIdFromPath(sessionPath);
		for (const worker of this.workers.values()) {
			if (worker.activeTurn?.sessionId === sessionId) {
				if (!worker.activeTurn.abortController.signal.aborted) {
					worker.activeTurn.abortController.abort("job_aborted");
				}
				this.send(worker, { type: "turn:abort", turnId: worker.activeTurn.turnId, reason: "job_aborted" });
				return true;
			}
		}
		return false;
	}

	private sendDirectSessionOp<T>(
		worker: WorkerRecord,
		op: SessionOpKind,
		payload?: Record<string, unknown>,
		timeoutMs = 30_000,
		sessionPath?: string,
	): Promise<T> {
		const reqId = randomUUID();
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				if (worker.pendingOps.delete(reqId)) {
					reject(new Error(`Worker session op "${op}" timed out after ${timeoutMs}ms`));
				}
			}, timeoutMs);
			timer.unref?.();
			worker.pendingOps.set(reqId, {
				resolve: (data) => {
					clearTimeout(timer);
					resolve(data as T);
				},
				reject: (err) => {
					clearTimeout(timer);
					reject(err);
				},
			});
			const sent = this.send(worker, { type: "session:op", reqId, op, sessionPath, payload });
			if (!sent) {
				clearTimeout(timer);
				worker.pendingOps.delete(reqId);
				reject(new Error(`Worker disconnected before session op "${op}" dispatch`));
			}
		});
	}

	private async runSessionOp<T>(
		sessionPath: string | undefined,
		op: SessionOpKind,
		payload?: Record<string, unknown>,
		opts?: { signal?: AbortSignal },
	): Promise<T> {
		const sessionId = sessionPath ? sessionIdFromPath(sessionPath) : "__global__";
		const queue = this.getSessionQueue(sessionId);
		const task = queue.enqueue(async () => {
			const worker = await this.acquireWorker(sessionId);
			try {
				return await this.sendDirectSessionOp<T>(worker, op, payload, 30_000, sessionPath);
			} finally {
				this.releaseWorker(worker);
			}
		}, opts);
		return this.trackSessionFlight(sessionId, task);
	}

	async branchSessionBeforeUserMessage(
		sessionPath: string,
		entryId: string,
		opts?: { signal?: AbortSignal },
	): Promise<{ replacedEntryId: string; branchMarkerId: string }> {
		const result = await this.runSessionOp<{ replacedEntryId: string; branchMarkerId: string }>(
			sessionPath,
			"branch",
			{ entryId },
			opts,
		);
		const sessionId = sessionIdFromPath(sessionPath);
		this.sessionContextUsage.delete(sessionId);
		try {
			this.onContextUsageInvalidated?.(sessionId);
		} catch (err) {
			logger.warn({ err, sessionId }, "onContextUsageInvalidated callback failed (non-fatal)");
		}
		return result;
	}

	async appendAssistantNotificationInSession(sessionPath: string, text: string, model = "scheduler"): Promise<void> {
		await this.runSessionOp(sessionPath, "append_notification", { text, model });
	}

	persistPendingUserTurn(expectedSessionId?: string): boolean {
		// Only dispatch to an idle worker matching the session (acquired under the
		// session queue) so we never race with an active turn on a busy worker.
		const candidate = [...this.workers.values()].find(
			(w) => (!expectedSessionId || w.lastSessionId === expectedSessionId) && !w.exited && w.child.connected,
		);
		if (!candidate) return false;
		const sessionId = expectedSessionId ?? candidate.lastSessionId ?? "__global__";
		const queue = this.getSessionQueue(sessionId);
		const task = queue.enqueue(async () => {
			const target = [...this.workers.values()].find(
				(w) => (!expectedSessionId || w.lastSessionId === expectedSessionId) && !w.busy && !w.exited && w.child.connected,
			);
			if (!target) return;
			this.markBusy(target, sessionId);
			try {
				await this.sendDirectSessionOp(target, "persist_pending", { expectedSessionId }, 5_000);
			} finally {
				this.releaseWorker(target);
			}
		}).catch((err) => {
			logger.debug({ err, sessionId }, "worker persist_pending failed (best effort)");
		});
		this.trackSessionFlight(sessionId, task);
		return true;
	}

	persistCancelledQueuedTurn(prompt: string, expectedSessionId: string, images?: ImageContent[]): boolean {
		const candidate = [...this.workers.values()].find(
			(w) => w.lastSessionId === expectedSessionId && !w.exited && w.child.connected,
		);
		if (!candidate) return false;
		const queue = this.getSessionQueue(expectedSessionId);
		const task = queue.enqueue(async () => {
			const target = [...this.workers.values()].find(
				(w) => w.lastSessionId === expectedSessionId && !w.busy && !w.exited && w.child.connected,
			);
			if (!target) return;
			this.markBusy(target, expectedSessionId);
			try {
				await this.sendDirectSessionOp(target, "persist_cancelled", { prompt, expectedSessionId, images }, 5_000);
			} finally {
				this.releaseWorker(target);
			}
		}).catch((err) => {
			logger.debug({ err, sessionId: expectedSessionId }, "worker persist_cancelled failed (best effort)");
		});
		this.trackSessionFlight(expectedSessionId, task);
		return true;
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
		if (this.onRefreshMasterProviders) {
			await this.onRefreshMasterProviders(config);
		}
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

		// Immediately cancel any Master-side in-flight HostRpc / MCP calls bound
		// to active turns instead of waiting for worker subprocesses to exit.
		for (const worker of this.workers.values()) {
			if (worker.activeTurn && !worker.activeTurn.abortController.signal.aborted) {
				worker.activeTurn.abortController.abort("pool_shutdown");
			}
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
								killWorkerProcessTree(worker.child);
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
