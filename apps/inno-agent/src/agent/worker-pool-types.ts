import type { ImageContent } from "@earendil-works/pi-ai";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { InnoConfig } from "../config.js";
import type { RuntimePaths } from "../runtime.js";
import type { SessionContextUsage } from "../shared/context-usage.js";
import { resolveChatThinkingLevel } from "../shared/thinking-settings.js";
import type {
	SubagentEventHint,
	SubagentEventKind,
	SubagentRpcMethod,
	SubagentRpcResult,
} from "../shared/subagent-protocol.js";
import type { PermissionBridge } from "./permission-bridge.js";
import type { StreamEventCallback } from "./pi-runner.js";
import type { ExecutionLane } from "./prompt-queue.js";
import type { QuestionBridge } from "./question-bridge.js";
import type { HostRpcDispatchFn, MasterHostRpcDeps } from "./worker-host-rpc.js";
import type {
	MasterToWorkerMessage,
	RemoteToolDescriptor,
	SessionOpKind,
	WorkerToMasterMessage,
	TurnTargetModel,
	TurnWorkspaceSnapshot,
} from "./worker-protocol.js";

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
	readyTimeoutMs?: number;
	sessionOpTimeoutMs?: number;
	/** Maximum queued worker waiters before backpressure rejection (default: 64). */
	maxWaiters?: number;
	/** Maximum time a waiter may sit in the pool queue before timing out (default: 120s). */
	waitTimeoutMs?: number;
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
	/** Master-side observer notified when a worker emits a lightweight subagent lifecycle hint. */
	onSubagentEvent?: (sessionId: string, eventType: SubagentEventKind, hint: SubagentEventHint) => void;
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

export type WorkerTurnRequest = Omit<Extract<MasterToWorkerMessage, { type: "turn:run" }>, "type" | "logContext">;
export type WorkerTurnResult = Pick<Extract<WorkerToMasterMessage, { type: "turn:done" }>,
	"status" | "fullText" | "errorMessage" | "reason">;

export interface WorkerWaiter {
	sessionId: string;
	turnId?: string;
	lane?: ExecutionLane;
	resolve: (worker: WorkerRecord) => void;
	reject: (err: Error) => void;
}

export type WorkerPoolBackpressureReason = "queue_full" | "wait_timeout";

/**
 * Raised when the pool queue rejects or times out a waiter under saturation.
 * Kept distinct from `QueueTaskCancelledError` so callers report an error
 * instead of misclassifying backpressure as user cancellation.
 */
export class WorkerPoolBackpressureError extends Error {
	readonly reason: WorkerPoolBackpressureReason;

	constructor(reason: WorkerPoolBackpressureReason, message: string) {
		super(message);
		this.name = "WorkerPoolBackpressureError";
		this.reason = reason;
	}
}

/** Pool-facing worker contract. Child handles and in-flight IPC requests stay private. */
export interface WorkerRecord {
	readonly id: string;
	readonly ready: boolean;
	readonly connected: boolean;
	readonly exited: boolean;
	readonly activeTurn: { readonly turnId: string; readonly sessionId: string } | null;
	busy: boolean;
	activeLane?: ExecutionLane | null;
	stale: boolean;
	lastSessionId: string | null;
	lastUsedAt: number;
	idleTimer: ReturnType<typeof setTimeout> | null;
	waitForReady(signal?: AbortSignal): Promise<void>;
	runTurn(request: WorkerTurnRequest, onEvent: StreamEventCallback): Promise<WorkerTurnResult>;
	abort(turnId: string, reason: "cancelled" | "job_aborted"): boolean;
	steer(turnId: string, prompt: string, timeoutMs: number, images?: ImageContent[], attachmentContext?: string, steerId?: string): Promise<boolean>;
	cancelSteer(turnId: string, steerId: string, timeoutMs: number): Promise<boolean>;
	sessionOp<T>(op: SessionOpKind, payload?: Record<string, unknown>, timeoutMs?: number, sessionPath?: string): Promise<T>;
	syncConfig(config: InnoConfig, refreshProviders: boolean, timeoutMs: number): Promise<void>;
	subagentRpc(sessionId: string, sessionPath: string, method: SubagentRpcMethod, params: Record<string, unknown> | undefined, timeoutMs: number): Promise<SubagentRpcResult>;
	terminate(reason: string): Promise<void>;
}

export const DEFAULT_STEER_TIMEOUT_MS = 3_000;
export const DEFAULT_WORKER_READY_TIMEOUT_MS = 30_000;
export const DEFAULT_SESSION_OP_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_WAITERS = 64;
export const DEFAULT_WAIT_TIMEOUT_MS = 120_000;

export function defaultTargetModelFromConfig(config: InnoConfig): TurnTargetModel | undefined {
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

export function parsePositiveInt(raw: string | undefined, fallback: number, min = 0): number {
	if (!raw) return fallback;
	const parsed = Number.parseInt(raw, 10);
	return Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
}

export function parseMaxWorkersEnv(raw: string | undefined): number | undefined {
	if (!raw) return undefined;
	const trimmed = raw.trim().toLowerCase();
	if (trimmed === "unlimited") return Number.POSITIVE_INFINITY;
	const parsed = Number.parseInt(trimmed, 10);
	return Number.isFinite(parsed) && parsed >= 1 ? parsed : undefined;
}

export function defaultWorkerEntryPath(): string {
	return join(dirname(fileURLToPath(import.meta.url)), "worker-entry.js");
}

export function sessionIdFromPath(sessionPath: string): string {
	return basename(sessionPath) || sessionPath;
}

export function modelKeyFromTarget(target?: TurnTargetModel): string | undefined {
	return target?.provider && target?.modelId ? `${target.provider}:${target.modelId}` : undefined;
}

/**
 * Strip Master-only configuration and secrets before sending `InnoConfig` to
 * Worker subprocesses over IPC (`worker:init` / `config:sync`). Workers only
 * need model/tool/plugin settings; `config.mcp` is retained only when Workers
 * load local `pi-mcp-adapter` (`disableLocalMcp !== true`).
 */
export function sanitizeConfigForWorker(
	config: InnoConfig,
	options?: { disableLocalMcp?: boolean },
): InnoConfig {
	const {
		feishu: _feishu,
		channels: _channels,
		bridge: _bridge,
		github: _github,
		contentHub: _contentHub,
		server: _server,
		ui: _ui,
		maxConcurrentSessions: _maxConcurrentSessions,
		mcp,
		...rest
	} = config;
	return options?.disableLocalMcp
		? (rest as InnoConfig)
		: ({ ...rest, ...(mcp !== undefined ? { mcp } : {}) } as InnoConfig);
}
