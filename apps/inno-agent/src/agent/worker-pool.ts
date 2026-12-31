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
import { AsyncLocalStorage } from "node:async_hooks";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { resolveMaxWorkersLimit, type InnoConfig } from "../config.js";
import { logger } from "../logger.js";
import type { RuntimePaths } from "../runtime.js";
import type { SessionContextUsage } from "../shared/context-usage.js";
import type { AgentExecutor, AgentExecutorStats, ExecutionMode } from "./executor.js";
import { permissionBridge as defaultPermissionBridge, type PermissionBridge } from "./permission-bridge.js";
import { createPromptQueue, QueueTaskCancelledError, type ExecutionLane, type PromptRunLifecycle, type SerialPromptQueue } from "./prompt-queue.js";
import { questionBridge as defaultQuestionBridge, type QuestionBridge } from "./question-bridge.js";
import { createMasterHostRpcDispatcher, type HostRpcDispatchFn } from "./worker-host-rpc.js";
import { SessionContextUsageCache } from "./worker-pool-context-usage.js";
import {
	computeMemoryMaxWorkers,
	resolveEffectiveMaxWorkers,
	WorkerRestartGuard,
} from "./worker-restart-guard.js";
import { ProviderCircuitBreaker } from "./provider-circuit-breaker.js";
import type { SubagentEventHint, SubagentEventKind, SubagentRpcMethod, SubagentRpcResult } from "../shared/subagent-protocol.js";
import { dispatchWorkerPoolSubagentRpc } from "./worker-pool-subagent.js";
import { cancelWorkerSteer, executePoolTurn, sendDirectWorkerSessionOp, sendWorkerConfigSync, sendWorkerMessage, spawnWorkerProcess, steerWorkerTurn, terminateWorkerProcess } from "./worker-pool-ipc.js";
import {
	canDispatchLane,
	countBusyWorkers,
	createPoolMaintenanceQueue,
	dispatchPoolMaintenance,
	dispatchWorkerWaiters,
	executeWorkerRescueOp,
	pickIdleWorker,
	shutdownWorkerRecords,
	waitForAvailableWorker,
	waitForWorkerReady,
} from "./worker-pool-maintenance.js";
import {
	DEFAULT_MAX_WAITERS,
	DEFAULT_SESSION_OP_TIMEOUT_MS,
	DEFAULT_STEER_TIMEOUT_MS,
	DEFAULT_WAIT_TIMEOUT_MS,
	DEFAULT_WORKER_READY_TIMEOUT_MS,
	defaultTargetModelFromConfig,
	defaultWorkerEntryPath,
	modelKeyFromTarget,
	parseMaxWorkersEnv,
	parsePositiveInt,
	sessionIdFromPath,
	type WorkerPoolOptions,
	type WorkerRecord,
	type WorkerWaiter,
} from "./worker-pool-types.js";
import type {
	MasterToWorkerMessage,
	RemoteToolDescriptor,
	SessionOpKind,
	TurnTargetModel,
	TurnWorkspaceSnapshot,
} from "./worker-protocol.js";
import type { StreamEventCallback } from "./pi-runner.js";

export type { WorkerPoolOptions } from "./worker-pool-types.js";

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
	private readonly readyTimeoutMs: number;
	private readonly sessionOpTimeoutMs: number;
	private readonly maxWaiters: number;
	private readonly waitTimeoutMs: number;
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
	private readonly onSubagentEvent?: (sessionId: string, eventType: SubagentEventKind, hint: SubagentEventHint) => void;
	private readonly onTurnFinished?: (sessionId: string, sessionPath: string) => void | Promise<void>;
	private readonly contextUsageCache: SessionContextUsageCache;
	private readonly restartGuard = new WorkerRestartGuard();
	private readonly providerBreaker = new ProviderCircuitBreaker();
	private readonly maintenanceQueue = createPoolMaintenanceQueue();
	private readonly qBridge: QuestionBridge;
	private readonly pBridge: PermissionBridge;
	private readonly hostRpc: HostRpcDispatchFn;

	private readonly workers = new Map<string, WorkerRecord>();
	private readonly sessionQueues = new Map<string, SerialPromptQueue>();
	private readonly activeTurnToWorker = new Map<string, WorkerRecord>();
	private readonly pendingTurnAborts = new Map<string, AbortController>();
	private readonly inFlightBySession = new Map<string, Set<Promise<unknown>>>();
	private readonly quiescedSessions = new Map<string, number>();
	private readonly activeQueueSession = new AsyncLocalStorage<string>();
	private readonly waiters: WorkerWaiter[] = [];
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
		this.readyTimeoutMs = options.readyTimeoutMs
			?? parsePositiveInt(process.env.INNO_WORKER_READY_TIMEOUT_MS, DEFAULT_WORKER_READY_TIMEOUT_MS, 1_000);
		this.sessionOpTimeoutMs = options.sessionOpTimeoutMs ?? DEFAULT_SESSION_OP_TIMEOUT_MS;
		this.maxWaiters = options.maxWaiters
			?? parsePositiveInt(process.env.INNO_WORKER_MAX_WAITERS, DEFAULT_MAX_WAITERS, 1);
		this.waitTimeoutMs = options.waitTimeoutMs
			?? parsePositiveInt(process.env.INNO_WORKER_WAIT_TIMEOUT_MS, DEFAULT_WAIT_TIMEOUT_MS, 1);
		this.warnIfMaxWorkersExceedsMemory(this.maxWorkers);
		this.workerEntryPath = options.workerEntryPath ?? defaultWorkerEntryPath();
		this.resolveCwd = options.resolveCwd;
		this.resolveWorkspaceSnapshot = options.resolveWorkspaceSnapshot;
		this.resolveTargetModel = options.resolveTargetModel;
		this.remoteTools = options.remoteTools;
		this.mcpTools = options.mcpTools;
		this.disableLocalMcp = options.disableLocalMcp === true;
		this.onRefreshMasterProviders = options.onRefreshMasterProviders;
		this.onPromptEvent = options.onPromptEvent;
		this.onSubagentEvent = options.onSubagentEvent;
		this.onTurnFinished = options.onTurnFinished;
		this.contextUsageCache = new SessionContextUsageCache(options.onContextUsageUpdated, options.onContextUsageInvalidated);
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
		this.warnIfMaxWorkersExceedsMemory(nextMax);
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

	private warnIfMaxWorkersExceedsMemory(limit: number): void {
		if (!Number.isFinite(limit)) return;
		const recommended = computeMemoryMaxWorkers();
		if (limit > recommended) {
			logger.warn(
				{ configuredMaxWorkers: limit, recommendedMemoryMaxWorkers: recommended },
				"configured maxWorkers exceeds memory-based recommendation; consider lowering maxConcurrentSessions to avoid OOM",
			);
		}
	}

	private effectiveMaxWorkers(): number {
		return resolveEffectiveMaxWorkers(this.maxWorkers);
	}

	private busyWorkerCount(): number {
		return countBusyWorkers(this.workers.values());
	}

	private resolveTargetModelForSession(sessionId: string): TurnTargetModel | undefined {
		const currentConfig = this.getConfig();
		return this.resolveTargetModel
			? (this.resolveTargetModel(sessionId, currentConfig) ?? undefined)
			: defaultTargetModelFromConfig(currentConfig);
	}

	getSessionContextUsage(sessionId: string): SessionContextUsage | null {
		const currentModelKey = modelKeyFromTarget(this.resolveTargetModelForSession(sessionId));
		return this.contextUsageCache.get(sessionId, currentModelKey);
	}

	seedSessionContextUsage(sessionId: string, usage: SessionContextUsage, modelKey?: string): void {
		const resolvedModelKey = modelKey ?? modelKeyFromTarget(this.resolveTargetModelForSession(sessionId));
		this.contextUsageCache.seed(sessionId, usage, resolvedModelKey);
	}

	clearSessionContextUsage(sessionId: string): void {
		this.contextUsageCache.clear(sessionId);
	}

	inspectSessionContextUsage(
		sessionId: string,
		sessionPath: string,
		opts?: { signal?: AbortSignal; allowSpawn?: boolean },
	): Promise<SessionContextUsage | null> {
		return this.contextUsageCache.inspect(sessionId, sessionPath, {
			isShuttingDown: () => this.shuttingDown,
			isSessionQuiesced: (sid) => this.quiescedSessions.has(sid),
			hasSessionInFlight: (sid) => this.inFlightBySession.has(sid),
			hasActiveTurnForSession: (sid) => [...this.workers.values()].some((w) => w.activeTurn?.sessionId === sid),
			pickImmediateWorkerForInspect: (sid, allowSpawn) => this.pickImmediateWorkerForInspect(sid, allowSpawn),
			markBusy: (worker, sid) => this.markBusy(worker, sid),
			releaseWorker: (worker) => this.releaseWorker(worker),
			resolveTargetModelForSession: (sid) => this.resolveTargetModelForSession(sid),
			trackSessionFlight: (sid, promise) => this.trackSessionFlight(sid, promise),
		}, opts);
	}

	private pickImmediateWorkerForInspect(sessionId: string, allowSpawn = true): WorkerRecord | null {
		const cap = this.effectiveMaxWorkers();
		if (this.busyWorkerCount() >= cap) return null;
		const idle = pickIdleWorker(this.workers.values(), sessionId);
		if (idle) return idle;
		return allowSpawn && this.workers.size < cap ? this.spawnWorker() : null;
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
		return sendWorkerMessage(worker, msg);
	}

	private spawnWorker(): WorkerRecord {
		const id = `worker-${++this.workerSeq}`;
		const remoteTools = typeof this.remoteTools === "function" ? this.remoteTools() : this.remoteTools;
		const mcpTools = typeof this.mcpTools === "function" ? this.mcpTools() : this.mcpTools;
		return spawnWorkerProcess({
			id,
			workerEntryPath: this.workerEntryPath,
			maxOldSpaceMb: this.maxOldSpaceMb,
			readyTimeoutMs: this.readyTimeoutMs,
			shutdownGraceMs: this.shutdownGraceMs,
			config: this.getConfig(),
			paths: this.paths,
			sandbox: this.sandbox,
			disableLocalMcp: this.disableLocalMcp,
			remoteTools,
			mcpTools,
			registerWorker: (record) => { this.workers.set(record.id, record); },
			messageHost: {
				onPromptEvent: this.onPromptEvent,
				onSubagentEvent: this.onSubagentEvent,
				onTurnFinished: this.onTurnFinished,
				onActiveTurnCompleted: (turnId) => { this.activeTurnToWorker.delete(turnId); },
				onHealthyTurnCompleted: () => { this.restartGuard.reset(); },
				cacheSessionContextUsage: (sessionId, usage, modelKey) => {
					this.contextUsageCache.cache(sessionId, usage, modelKey, true);
				},
				qBridge: this.qBridge,
				pBridge: this.pBridge,
				hostRpc: this.hostRpc,
			},
			exitHost: {
				isShuttingDown: () => this.shuttingDown,
				removeWorker: (workerId) => { this.workers.delete(workerId); },
				removeActiveTurn: (turnId) => { this.activeTurnToWorker.delete(turnId); },
				recordUnexpectedExit: () => { this.unexpectedExits += 1; },
				onAfterUnexpectedExit: (ready, uptimeMs, isUnexpected, wasStale) => {
					this.dispatchWaiters();
					if (!wasStale && (!ready || (isUnexpected && this.restartGuard.isRapidFailure(ready, uptimeMs)))) {
						this.restartGuard.scheduleFailureRetry(() => this.ensureWarmPool());
					} else {
						this.restartGuard.reset();
						this.ensureWarmPool();
					}
				},
			},
		});
	}

	private async acquireWorker(
		sessionId: string,
		turnId?: string,
		signal?: AbortSignal,
		opts?: { lane?: ExecutionLane; exemptFromQueueLimit?: boolean },
	): Promise<WorkerRecord> {
		if (this.shuttingDown) throw new Error("WorkerPoolExecutor is shutting down");
		if (signal?.aborted) throw new QueueTaskCancelledError("Worker acquisition cancelled");

		const lane = opts?.lane ?? "interactive";
		let chosen: WorkerRecord | null = null;
		const cap = this.effectiveMaxWorkers();
		if (canDispatchLane(this.workers.values(), lane, cap)) {
			chosen = pickIdleWorker(this.workers.values(), sessionId);
			if (!chosen && this.workers.size < cap) {
				chosen = this.spawnWorker();
			}
		}

		const worker = chosen
			? (this.markBusy(chosen, sessionId, lane), chosen)
			: await waitForAvailableWorker(this.waiters, sessionId, turnId, signal, {
				lane,
				maxWaiters: this.maxWaiters,
				waitTimeoutMs: this.waitTimeoutMs,
				exemptFromQueueLimit: opts?.exemptFromQueueLimit,
			});
		try {
			await waitForWorkerReady(worker, signal);
		} catch (err) {
			this.releaseWorker(worker);
			throw err;
		}
		return worker;
	}

	private markBusy(worker: WorkerRecord, sessionId?: string, lane: ExecutionLane = "interactive"): void {
		if (worker.idleTimer) {
			clearTimeout(worker.idleTimer);
			worker.idleTimer = null;
		}
		worker.busy = true;
		worker.activeLane = lane;
		if (sessionId !== undefined) {
			worker.lastSessionId = sessionId;
		}
		worker.lastUsedAt = Date.now();
	}

	private releaseWorker(worker: WorkerRecord): void {
		if (worker.exited) return;
		worker.busy = false;
		worker.activeLane = null;
		worker.lastUsedAt = Date.now();

		// Recycle stale workers cleanly once their in-flight turn finishes.
		if (worker.stale) {
			this.terminateWorker(worker, "stale_config");
			this.dispatchWaiters();
			this.ensureWarmPool();
			return;
		}

		// Reclaim excess workers after a dynamic maxWorkers shrink.
		if (this.workers.size > this.effectiveMaxWorkers()) {
			this.terminateWorker(worker, "max_workers_reduced");
			this.dispatchWaiters();
			return;
		}

		if (this.dispatchWaiters()) return;
		this.scheduleIdleEviction(worker);
	}

	private dispatchWaiters(): boolean {
		return dispatchWorkerWaiters({
			workers: this.workers,
			waiters: this.waiters,
			cap: this.effectiveMaxWorkers(),
			isShuttingDown: () => this.shuttingDown,
			spawnWorker: () => this.spawnWorker(),
			markBusy: (worker, sessionId, lane) => this.markBusy(worker, sessionId, lane),
		});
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
		if (this.shuttingDown || this.restartGuard.isBlocked()) return;
		const cap = this.effectiveMaxWorkers();
		let idleCount = 0;
		for (const w of this.workers.values()) {
			if (!w.busy && !w.exited && !w.stale) idleCount += 1;
		}
		while (idleCount < this.warmWorkers && this.workers.size < cap) {
			const w = this.spawnWorker();
			this.scheduleIdleEviction(w);
			idleCount += 1;
		}
	}

	private terminateWorker(worker: WorkerRecord, reason: string): void {
		terminateWorkerProcess(worker, reason, this.shutdownGraceMs);
	}

	private assertSessionWritable(sessionId: string): void {
		if ((this.quiescedSessions.get(sessionId) ?? 0) > 0) {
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

		const taskPromise = queue.enqueue(() => this.activeQueueSession.run(sessionId, () => executePoolTurn({
			mode,
			sessionId,
			sessionPath,
			prompt,
			onEvent,
			images,
			lifecycle,
			cwdOverride,
			imageFallbackPrompt,
			attachmentContext,
			acquireWorker: (sid, tid, sig, lane) => this.acquireWorker(sid, tid, sig, { lane }),
			releaseWorker: (worker) => this.releaseWorker(worker),
			registerPendingTurnAbort: (id, ac) => { this.pendingTurnAborts.set(id, ac); },
			unregisterPendingTurnAbort: (id) => { this.pendingTurnAborts.delete(id); },
			resolveWorkspaceSnapshot: this.resolveWorkspaceSnapshot,
			resolveCwd: this.resolveCwd,
			resolveTargetModel: (sid) => this.resolveTargetModelForSession(sid),
			providerBreaker: this.providerBreaker,
			registerActiveTurn: (id, rec) => {
				this.activeTurnToWorker.set(id, rec);
				this.pendingTurnAborts.delete(id);
			},
			unregisterActiveTurn: (id) => { this.activeTurnToWorker.delete(id); },
		})));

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
		return this.runTurn("prompt", sessionPath, prompt, () => {}, images, undefined, cwdOverride, imageFallbackPrompt, attachmentContext);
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
		return this.runTurn("prompt", sessionPath, prompt, onEvent, images, lifecycle, cwdOverride, imageFallbackPrompt, attachmentContext);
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
		const pendingAbort = this.pendingTurnAborts.get(token);
		if (pendingAbort) {
			if (!pendingAbort.signal.aborted) pendingAbort.abort("cancelled");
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

	async steerPromptForTurnToken(token: string, prompt: string, images?: ImageContent[], attachmentContext?: string, steerId?: string): Promise<boolean> {
		const worker = this.activeTurnToWorker.get(token);
		if (!worker) return false;
		return steerWorkerTurn(worker, token, prompt, this.steerTimeoutMs, images, attachmentContext, steerId);
	}

	async cancelSteerForTurnToken(token: string, steerId: string): Promise<boolean> {
		const worker = this.activeTurnToWorker.get(token);
		if (!worker) return false;
		return cancelWorkerSteer(worker, token, steerId, this.steerTimeoutMs);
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

	callSubagentRpc(sessionId: string, sessionPath: string, method: SubagentRpcMethod, params?: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<SubagentRpcResult> {
		return dispatchWorkerPoolSubagentRpc(
			this.workers.values(), sessionId, sessionPath, method, params, opts?.timeoutMs ?? 10_000,
			() => this.acquireWorker(sessionId, undefined, undefined, { exemptFromQueueLimit: true }),
			(w) => this.releaseWorker(w), (w, m) => this.send(w, m),
		);
	}

	private runSessionOp<T>(
		sessionPath: string | undefined,
		op: SessionOpKind,
		payload?: Record<string, unknown>,
		opts?: { signal?: AbortSignal },
	): Promise<T> {
		const sessionId = sessionPath ? sessionIdFromPath(sessionPath) : "__global__";
		if (
			sessionPath
			&& (op === "branch" || op === "append_notification" || op === "persist_pending" || op === "persist_cancelled")
		) {
			this.assertSessionWritable(sessionId);
		}
		const queue = this.getSessionQueue(sessionId);
		let resolveSlot!: () => void;
		const slotDone = new Promise<void>((resolve) => { resolveSlot = resolve; });
		const task = queue.enqueue(async () => {
			if (opts?.signal?.aborted) throw new QueueTaskCancelledError();
			const exemptFromQueueLimit = op === "persist_pending" || op === "persist_cancelled";
			const worker = await this.acquireWorker(sessionId, undefined, opts?.signal, { exemptFromQueueLimit });
			try {
				if (opts?.signal?.aborted) throw new QueueTaskCancelledError();
				return await sendDirectWorkerSessionOp<T>(worker, op, payload, this.sessionOpTimeoutMs, sessionPath);
			} finally {
				this.releaseWorker(worker);
			}
		}, { signal: opts?.signal, onSlotSettled: resolveSlot });
		this.trackSessionFlight(sessionId, slotDone);
		return task;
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
		this.contextUsageCache.invalidate(sessionId);
		return result;
	}

	async appendAssistantNotificationInSession(sessionPath: string, text: string, model = "scheduler"): Promise<void> {
		await this.runSessionOp(sessionPath, "append_notification", { text, model });
	}

	private runRescueOp(
		expectedSessionId: string | undefined,
		sessionPath: string | undefined,
		op: "persist_pending" | "persist_cancelled",
		payload: Record<string, unknown>,
	): Promise<boolean> {
		return executeWorkerRescueOp(
			{
				workers: this.workers.values(),
				isShuttingDown: () => this.shuttingDown,
				isInsideSessionQueue: (sid) => this.activeQueueSession.getStore() === sid,
				acquireWorker: (sid) => this.acquireWorker(sid, undefined, undefined, { exemptFromQueueLimit: true }),
				releaseWorker: (worker) => this.releaseWorker(worker),
				markBusy: (worker, sid) => this.markBusy(worker, sid),
				runSessionOp: (path, opKind, opPayload) => this.runSessionOp(path, opKind, opPayload),
				enqueueSessionTask: (sid, fn) => this.trackSessionFlight(sid, this.getSessionQueue(sid).enqueue(fn)),
			},
			expectedSessionId,
			sessionPath,
			op,
			payload,
		);
	}

	persistPendingUserTurn(expectedSessionId?: string, sessionPath?: string): Promise<boolean> {
		return this.runRescueOp(expectedSessionId, sessionPath, "persist_pending", { expectedSessionId });
	}

	persistCancelledQueuedTurn(prompt: string, expectedSessionId: string, images?: ImageContent[], sessionPath?: string): Promise<boolean> {
		return this.runRescueOp(expectedSessionId, sessionPath, "persist_cancelled", { prompt, expectedSessionId, images });
	}

	private maintenanceHost() {
		return {
			markBusy: (worker: WorkerRecord) => this.markBusy(worker),
			releaseWorker: (worker: WorkerRecord) => this.releaseWorker(worker),
			terminateWorker: (worker: WorkerRecord, reason: string) => this.terminateWorker(worker, reason),
		};
	}

	syncConfig(config: InnoConfig): void {
		this.restartGuard.reset();
		this.providerBreaker.reset();
		void this.maintenanceQueue.enqueueLatestSync(() => Promise.allSettled(
			dispatchPoolMaintenance(this.workers.values(), this.maintenanceHost(), (w) => sendWorkerConfigSync(w, config, false, 15_000, { disableLocalMcp: this.disableLocalMcp }), "config:sync"),
		).then(() => undefined));
	}

	async refreshConfiguredProviders(config: InnoConfig): Promise<void> {
		this.restartGuard.reset();
		this.providerBreaker.reset();
		if (this.onRefreshMasterProviders) await this.onRefreshMasterProviders(config);
		await this.maintenanceQueue.enqueue(() => Promise.allSettled(
			dispatchPoolMaintenance(this.workers.values(), this.maintenanceHost(), (w) => sendWorkerConfigSync(w, config, true, 30_000, { disableLocalMcp: this.disableLocalMcp }), "refreshConfiguredProviders"),
		).then(() => undefined));
	}

	async reloadResources(): Promise<void> {
		this.restartGuard.reset();
		await this.maintenanceQueue.enqueue(() => Promise.allSettled(
			dispatchPoolMaintenance(this.workers.values(), this.maintenanceHost(), (w) => sendDirectWorkerSessionOp(w, "reload", undefined, 30_000), "reloadResources"),
		).then(() => undefined));
	}

	async quiesceSession(sessionId: string): Promise<void> {
		this.quiescedSessions.set(sessionId, (this.quiescedSessions.get(sessionId) ?? 0) + 1);
		for (;;) {
			const inFlight = this.inFlightBySession.get(sessionId);
			if (!inFlight || inFlight.size === 0) break;
			await Promise.allSettled([...inFlight]);
		}
	}

	resumeSession(sessionId: string): void {
		const next = (this.quiescedSessions.get(sessionId) ?? 0) - 1;
		if (next <= 0) this.quiescedSessions.delete(sessionId);
		else this.quiescedSessions.set(sessionId, next);
	}

	isSessionQuiesced(sessionId: string): boolean {
		return (this.quiescedSessions.get(sessionId) ?? 0) > 0;
	}

	async shutdown(): Promise<void> {
		if (this.shuttingDown) return;
		this.shuttingDown = true;
		this.restartGuard.dispose();

		while (this.waiters.length > 0) {
			this.waiters.shift()!.reject(new Error("WorkerPoolExecutor shut down"));
		}

		await shutdownWorkerRecords(this.workers.values(), this.shutdownGraceMs);
	}
}
