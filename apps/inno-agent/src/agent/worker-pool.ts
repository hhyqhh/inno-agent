import { randomUUID } from "node:crypto";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { InnoConfig } from "../config.js";
import type { SessionContextUsage } from "../shared/context-usage.js";
import type { SubagentRpcMethod, SubagentRpcResult } from "../shared/subagent-protocol.js";
import { SessionScheduler } from "./execution/session-scheduler.js";
import { TurnController } from "./execution/turn-controller.js";
import { TurnExecutor } from "./execution/turn-executor.js";
import type { AgentExecutor, AgentExecutorStats, ExecutionMode } from "./executor.js";
import { permissionBridge as defaultPermissionBridge } from "./permission-bridge.js";
import type { StreamEventCallback } from "./pi-runner.js";
import { finalizePromptRun, isQueueTaskCancelled, QueueTaskCancelledError, type PromptRunLifecycle } from "./prompt-queue.js";
import { questionBridge as defaultQuestionBridge } from "./question-bridge.js";
import { createMasterHostRpcDispatcher } from "./worker-host-rpc.js";
import { SessionContextUsageCache } from "./worker/worker-context-usage.js";
import { createPoolMaintenanceQueue, executeWorkerRescueOp } from "./worker/worker-maintenance.js";
import { dispatchWorkerPoolSubagentRpc } from "./worker/worker-subagent.js";
import {
	DEFAULT_SESSION_OP_TIMEOUT_MS,
	DEFAULT_WORKER_READY_TIMEOUT_MS,
	defaultTargetModelFromConfig,
	defaultWorkerEntryPath,
	modelKeyFromTarget,
	parsePositiveInt,
	sessionIdFromPath,
	type WorkerPoolOptions,
} from "./worker/worker-types.js";
import type { SessionOpKind, TurnTargetModel } from "./worker-protocol.js";
import { WorkerPool } from "./worker/worker-pool.js";
import { WorkerProcess } from "./worker/worker-process.js";

export type { WorkerPoolOptions } from "./worker/worker-types.js";

/** AgentExecutor facade. Each fork owns one PI runtime shared across successive turns. */
export class WorkerPoolExecutor implements AgentExecutor {
	readonly mode: ExecutionMode = "worker-pool";
	private readonly pool: WorkerPool;
	private readonly sessions = new SessionScheduler();
	private readonly turns: TurnController;
	private readonly turnExecutor: TurnExecutor;
	private readonly contextUsageCache: SessionContextUsageCache;
	private readonly maintenanceQueue = createPoolMaintenanceQueue();
	private readonly sessionOpTimeoutMs: number;

	constructor(private readonly options: WorkerPoolOptions) {
		this.sessionOpTimeoutMs = options.sessionOpTimeoutMs ?? DEFAULT_SESSION_OP_TIMEOUT_MS;
		this.contextUsageCache = new SessionContextUsageCache(options.onContextUsageUpdated, options.onContextUsageInvalidated);
		this.turns = new TurnController(options.steerTimeoutMs);
		const workerEntryPath = options.workerEntryPath ?? defaultWorkerEntryPath();
		const maxOldSpaceMb = options.maxOldSpaceMb ?? parsePositiveInt(process.env.INNO_WORKER_MAX_OLD_SPACE_MB, 1024, 256);
		const readyTimeoutMs = options.readyTimeoutMs
			?? parsePositiveInt(process.env.INNO_WORKER_READY_TIMEOUT_MS, DEFAULT_WORKER_READY_TIMEOUT_MS, 1_000);
		const hostRpc = options.hostRpcDispatcher ?? createMasterHostRpcDispatcher(options.hostRpcDeps);
		this.pool = new WorkerPool(options, (id, exitHost, onHealthyTurnCompleted) => new WorkerProcess({
			id,
			workerEntryPath,
			maxOldSpaceMb,
			readyTimeoutMs,
			shutdownGraceMs: options.shutdownGraceMs ?? 2_000,
			config: options.getConfig(),
			paths: options.paths,
			sandbox: options.sandbox === true,
			disableLocalMcp: options.disableLocalMcp === true,
			remoteTools: typeof options.remoteTools === "function" ? options.remoteTools() : options.remoteTools,
			mcpTools: typeof options.mcpTools === "function" ? options.mcpTools() : options.mcpTools,
			exitHost,
			messageHost: {
				onPromptEvent: options.onPromptEvent,
				onSubagentEvent: options.onSubagentEvent,
				onTurnFinished: options.onTurnFinished,
				onHealthyTurnCompleted,
				cacheSessionContextUsage: (sid, usage, key) => this.contextUsageCache.cache(sid, usage, key, true),
				qBridge: options.questionBridge ?? defaultQuestionBridge,
				pBridge: options.permissionBridge ?? defaultPermissionBridge,
				hostRpc,
			},
		}));
		this.turnExecutor = new TurnExecutor({
			turns: this.turns,
			acquireWorker: (sid, turnId, signal, lane) => this.pool.acquire(sid, { turnId, signal, lane }),
			resolveWorkspaceSnapshot: options.resolveWorkspaceSnapshot,
			resolveCwd: options.resolveCwd,
			resolveTargetModel: (sid) => this.resolveTargetModelForSession(sid),
		});
	}

	warmUp(): void {
		this.pool.warmUp();
	}

	get disableLocalMcp(): boolean {
		return this.options.disableLocalMcp === true;
	}

	stats(): AgentExecutorStats {
		return this.pool.stats();
	}

	getStats(): AgentExecutorStats {
		return this.pool.stats();
	}

	isTurnQueued(token: string): boolean {
		return this.pool.isTurnQueued(token);
	}

	setMaxWorkers(limit: number): void {
		this.pool.setMaxWorkers(limit);
	}

	markWorkersStale(): void {
		this.pool.markWorkersStale();
	}

	private resolveTargetModelForSession(sessionId: string): TurnTargetModel | undefined {
		const currentConfig = this.options.getConfig();
		return this.options.resolveTargetModel
			? (this.options.resolveTargetModel(sessionId, currentConfig) ?? undefined)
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
			isShuttingDown: () => this.pool.closed,
			isSessionQuiesced: (sid) => this.sessions.isQuiesced(sid),
			hasSessionInFlight: (sid) => this.sessions.hasInFlight(sid),
			hasActiveTurnForSession: (sid) => this.turns.hasActiveTurn(sid),
			tryAcquire: (sid, allowSpawn) => this.pool.tryAcquire(sid, allowSpawn),
			resolveTargetModelForSession: (sid) => this.resolveTargetModelForSession(sid),
			trackSessionFlight: (sid, promise) => this.sessions.track(sid, promise),
		}, opts);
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
		this.sessions.assertWritable(sessionId);
		const turnId = lifecycle?.token || randomUUID();
		const startup = new AbortController();
		// Only cancel the SessionScheduler wait before `turnExecutor.run` begins;
		// once `turnExecutor.run` owns the slot, `startup` alone drives abort so
		// `finalizePromptRun` never fires twice.
		const preQueue = new AbortController();
		const onStartupAbort = () => preQueue.abort(startup.signal.reason);
		startup.signal.addEventListener("abort", onStartupAbort, { once: true });
		let startedInSessionQueue = false;
		this.turns.registerPending(turnId, startup, sessionId);
		return this.sessions.enqueueTurn(
			sessionId,
			() => {
				startup.signal.removeEventListener("abort", onStartupAbort);
				startedInSessionQueue = true;
				return this.turnExecutor.run({
					mode,
					turnId,
					startup,
					sessionId,
					sessionPath,
					prompt,
					onEvent,
					images,
					lifecycle,
					cwdOverride,
					imageFallbackPrompt,
					attachmentContext,
				});
			},
			preQueue.signal,
		).catch(async (error) => {
			if (isQueueTaskCancelled(error) && !startedInSessionQueue) {
				await finalizePromptRun({ type: "aborted", reason: "cancelled_before_start", fullText: "" }, lifecycle, sessionPath);
				return "";
			}
			throw error;
		}).finally(() => {
			startup.signal.removeEventListener("abort", onStartupAbort);
			this.turns.clearPending(turnId);
		});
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
		return this.turns.abort(token);
	}

	steerPromptForTurnToken(token: string, prompt: string, images?: ImageContent[], attachmentContext?: string, steerId?: string): Promise<boolean> {
		return this.turns.steer(token, prompt, images, attachmentContext, steerId);
	}

	cancelSteerForTurnToken(token: string, steerId: string): Promise<boolean> {
		return this.turns.cancelSteer(token, steerId);
	}

	async abortJobPromptInSession(sessionPath: string): Promise<boolean> {
		return this.turns.abortJob(sessionIdFromPath(sessionPath));
	}

	callSubagentRpc(sessionId: string, sessionPath: string, method: SubagentRpcMethod, params?: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<SubagentRpcResult> {
		return dispatchWorkerPoolSubagentRpc(
			this.turns.workerForSession(sessionId), sessionId, sessionPath, method, params, opts?.timeoutMs ?? 10_000,
			() => this.pool.acquire(sessionId, { exemptFromQueueLimit: true }),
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
			this.sessions.assertWritable(sessionId);
		}
		return this.sessions.enqueue(sessionId, async () => {
			if (opts?.signal?.aborted) throw new QueueTaskCancelledError();
			const exemptFromQueueLimit = op === "persist_pending" || op === "persist_cancelled";
			const lease = await this.pool.acquire(sessionId, { signal: opts?.signal, exemptFromQueueLimit });
			try {
				if (opts?.signal?.aborted) throw new QueueTaskCancelledError();
				return await lease.worker.sessionOp<T>(op, payload, this.sessionOpTimeoutMs, sessionPath);
			} finally {
				lease.release();
			}
		}, opts?.signal);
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
				pool: this.pool,
				isInsideSessionQueue: (sid) => this.sessions.isInsideTurn(sid),
				runSessionOp: (path, opKind, opPayload) => this.runSessionOp(path, opKind, opPayload),
				enqueueSessionTask: (sid, fn) => this.sessions.enqueue(sid, fn),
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

	syncConfig(config: InnoConfig): void {
		this.pool.resetRestartGuard();
		this.turnExecutor.resetProviders();
		void this.maintenanceQueue.enqueueLatestSync(() =>
			this.pool.maintain("config:sync", (worker) => worker.syncConfig(config, false, 15_000)));
	}

	async refreshConfiguredProviders(config: InnoConfig): Promise<void> {
		this.pool.resetRestartGuard();
		this.turnExecutor.resetProviders();
		await this.options.onRefreshMasterProviders?.(config);
		await this.maintenanceQueue.enqueue(() =>
			this.pool.maintain("refreshConfiguredProviders", (worker) => worker.syncConfig(config, true, 30_000)));
	}

	async reloadResources(): Promise<void> {
		this.pool.resetRestartGuard();
		await this.maintenanceQueue.enqueue(() =>
			this.pool.maintain("reloadResources", (worker) => worker.sessionOp("reload")));
	}

	quiesceSession(sessionId: string): Promise<void> {
		return this.sessions.quiesce(sessionId);
	}

	resumeSession(sessionId: string): void {
		this.sessions.resume(sessionId);
	}

	isSessionQuiesced(sessionId: string): boolean {
		return this.sessions.isQuiesced(sessionId);
	}

	shutdown(): Promise<void> {
		return this.pool.shutdown();
	}
}
