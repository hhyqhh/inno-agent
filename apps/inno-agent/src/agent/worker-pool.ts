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
import { randomUUID } from "node:crypto";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { resolveMaxWorkersLimit, type InnoConfig } from "../config.js";
import { logger } from "../logger.js";
import type { RuntimePaths } from "../runtime.js";
import type { SessionContextUsage } from "../shared/context-usage.js";
import type { AgentExecutor, AgentExecutorStats, ExecutionMode } from "./executor.js";
import {
	permissionBridge as defaultPermissionBridge,
	type PermissionBridge,
} from "./permission-bridge.js";
import {
	createPromptQueue,
	QueueTaskCancelledError,
	type PromptRunLifecycle,
	type SerialPromptQueue,
} from "./prompt-queue.js";
import {
	questionBridge as defaultQuestionBridge,
	type QuestionBridge,
} from "./question-bridge.js";
import {
	createMasterHostRpcDispatcher,
	type HostRpcDispatchFn,
} from "./worker-host-rpc.js";
import { SessionContextUsageCache } from "./worker-pool-context-usage.js";
import { resolveEffectiveMaxWorkers, WorkerRestartGuard } from "./worker-restart-guard.js";
import {
	cancelWorkerSteer,
	executePoolTurn,
	sendDirectWorkerSessionOp,
	sendWorkerMessage,
	shutdownWorkerRecords,
	spawnWorkerProcess,
	steerWorkerTurn,
	terminateWorkerProcess,
} from "./worker-pool-ipc.js";
import {
	DEFAULT_STEER_TIMEOUT_MS,
	defaultTargetModelFromConfig,
	defaultWorkerEntryPath,
	modelKeyFromTarget,
	parseMaxWorkersEnv,
	parsePositiveInt,
	sessionIdFromPath,
	type WorkerPoolOptions,
	type WorkerRecord,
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
	private readonly contextUsageCache: SessionContextUsageCache;
	private readonly restartGuard = new WorkerRestartGuard();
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

	private effectiveMaxWorkers(): number {
		return resolveEffectiveMaxWorkers(this.maxWorkers);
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
		for (const w of this.workers.values()) {
			if (!w.busy && !w.exited && !w.stale && w.lastSessionId === sessionId) return w;
		}
		for (const w of this.workers.values()) {
			if (!w.busy && !w.exited && !w.stale) return w;
		}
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
			config: this.getConfig(),
			paths: this.paths,
			sandbox: this.sandbox,
			disableLocalMcp: this.disableLocalMcp,
			remoteTools,
			mcpTools,
			registerWorker: (record) => { this.workers.set(record.id, record); },
			messageHost: {
				onPromptEvent: this.onPromptEvent,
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
				onAfterUnexpectedExit: (ready, uptimeMs, isUnexpected) => {
					this.dispatchWaiters();
					if (!ready || (isUnexpected && this.restartGuard.isRapidFailure(ready, uptimeMs))) {
						this.restartGuard.scheduleFailureRetry(() => this.ensureWarmPool());
					} else {
						this.restartGuard.reset();
						this.ensureWarmPool();
					}
				},
			},
		});
	}

	private async acquireWorker(sessionId: string, turnId?: string): Promise<WorkerRecord> {
		if (this.shuttingDown) throw new Error("WorkerPoolExecutor is shutting down");

		let chosen: WorkerRecord | null = null;
		// Respect dynamic maxWorkers shrink: never assign another worker if busy already meets cap.
		const cap = this.effectiveMaxWorkers();
		if (this.busyWorkerCount() < cap) {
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
			if (!chosen && this.workers.size < cap) {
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
		if (this.workers.size > this.effectiveMaxWorkers()) {
			this.terminateWorker(worker, "max_workers_reduced");
			this.dispatchWaiters();
			return;
		}

		if (this.dispatchWaiters()) return;
		this.scheduleIdleEviction(worker);
	}

	private dispatchWaiters(): boolean {
		let dispatched = false;
		const cap = this.effectiveMaxWorkers();
		while (this.waiters.length > 0 && !this.shuttingDown) {
			if (this.busyWorkerCount() >= cap) break;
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
			if (!matchedWorker && this.workers.size < cap) {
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
		if (this.shuttingDown || this.restartGuard.isBlocked()) return;
		const cap = this.effectiveMaxWorkers();
		let idleCount = 0;
		for (const w of this.workers.values()) {
			if (!w.busy && !w.exited) idleCount += 1;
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

		const taskPromise = queue.enqueue(() => executePoolTurn({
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
			acquireWorker: (sid, tid) => this.acquireWorker(sid, tid),
			releaseWorker: (worker) => this.releaseWorker(worker),
			resolveWorkspaceSnapshot: this.resolveWorkspaceSnapshot,
			resolveCwd: this.resolveCwd,
			resolveTargetModel: (sid) => this.resolveTargetModelForSession(sid),
			registerActiveTurn: (id, rec) => { this.activeTurnToWorker.set(id, rec); },
			unregisterActiveTurn: (id) => { this.activeTurnToWorker.delete(id); },
		}));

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
				return await sendDirectWorkerSessionOp<T>(worker, op, payload, 30_000, sessionPath);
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
		this.contextUsageCache.invalidate(sessionId);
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
				await sendDirectWorkerSessionOp(target, "persist_pending", { expectedSessionId }, 5_000);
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
				await sendDirectWorkerSessionOp(target, "persist_cancelled", { prompt, expectedSessionId, images }, 5_000);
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
		this.restartGuard.reset();
		for (const worker of this.workers.values()) {
			if (worker.exited) continue;
			if (worker.busy) worker.stale = true;
			else this.send(worker, { type: "config:sync", config, refreshProviders: false });
		}
	}

	async refreshConfiguredProviders(config: InnoConfig): Promise<void> {
		this.restartGuard.reset();
		if (this.onRefreshMasterProviders) await this.onRefreshMasterProviders(config);
		for (const worker of this.workers.values()) {
			if (worker.exited) continue;
			if (worker.busy) worker.stale = true;
			else this.send(worker, { type: "config:sync", config, refreshProviders: true });
		}
	}

	async reloadResources(): Promise<void> {
		this.restartGuard.reset();
		for (const worker of this.workers.values()) {
			if (worker.exited) continue;
			if (worker.busy) worker.stale = true;
			else this.send(worker, { type: "session:op", reqId: randomUUID(), op: "reload" });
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
		this.restartGuard.dispose();

		while (this.waiters.length > 0) {
			this.waiters.shift()!.reject(new Error("WorkerPoolExecutor shut down"));
		}

		await shutdownWorkerRecords(this.workers.values(), this.shutdownGraceMs);
	}
}
