/**
 * Typed Master <-> Agent Worker IPC protocol.
 *
 * Inspired by `minimax-code`'s `packages/protocol/src/runtime.ts`: every
 * control, streaming, interactive-bridge, and HostRpc message across the
 * `child_process.fork()` boundary is a serializable discriminated union.
 */
import type { ImageContent, ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { InnoConfig } from "../config.js";
import type { LogContext } from "../logger.js";
import type { RuntimePaths } from "../runtime.js";
import type { SessionContextUsage } from "../shared/context-usage.js";
import type { SessionChannel } from "../shared/session-model.js";
import type {
	SubagentEventHint,
	SubagentEventKind,
	SubagentRpcError,
	SubagentRpcMethod,
} from "../shared/subagent-protocol.js";
import type { AuthorizerVerdict, PermissionAskDetails } from "./permission-bridge.js";
import type { QuestionBridgeResult } from "./question-bridge.js";
import type { ProtocolErrorCode } from "./turn-events.js";

export type HostRpcService = "uno" | "channel" | "host_tool" | "mcp" | "config" | "skills" | "l2" | "l3" | "mcp_status";

export type RemoteToolExposure = "direct" | "model-only" | "codemode" | "deferred";

export interface RemoteToolNamespace {
	name: string;
	description?: string;
	instructions?: string;
}

export interface RemoteToolDescriptor {
	name: string;
	label: string;
	description: string;
	parameters: Record<string, unknown>;
	exposure?: RemoteToolExposure;
	namespace?: RemoteToolNamespace;
}

export interface TurnWorkspaceSnapshot {
	workspaceId: string;
	workspaceDir: string;
	isTemp?: boolean;
	purpose?: string;
	skillNames?: string[];
	skillScope?: "all" | "selected";
	linkedWorkspaces: Array<{
		id: string;
		name: string;
		purpose?: string;
		absDir: string;
	}>;
	relatedSessionIds: string[];
	/** True when the active workspace has read-only linked workspaces (blocks bash/subagent). */
	hasLinkedWorkspaces: boolean;
	/** Optional formatted latest terminal run summary for prompt tail injection. */
	latestRunSummary?: string;
	/** Where the session was created; features limited to one channel (e.g. web-only rendering) key on it. */
	origin?: SessionChannel;
	/** Per-turn override stripping the OpenUI prompt for automatic plain-Markdown fallback retries. */
	disableGenerativeUi?: boolean;
}

export interface TurnTargetModel {
	provider: string;
	modelId: string;
	thinkingLevel?: ModelThinkingLevel;
}

export type SessionOpKind =
	| "branch"
	| "append_notification"
	| "persist_pending"
	| "persist_cancelled"
	| "reload"
	| "context_usage";

export type MasterToWorkerMessage =
	| {
			type: "worker:init";
			workerId: string;
			config: InnoConfig;
			paths: RuntimePaths;
			sandbox?: boolean;
			/** When true, skip loading local `pi-mcp-adapter` in the worker (Master owns `McpHub`). */
			disableLocalMcp?: boolean;
			/** Master-owned local host tool descriptors proxied via `host_rpc: host_tool`. */
			remoteTools?: RemoteToolDescriptor[];
			/** Master-owned shared MCP tool descriptors proxied via `host_rpc: mcp`. */
			mcpTools?: RemoteToolDescriptor[];
	  }
	| {
			type: "turn:run";
			turnId: string;
			sessionId: string;
			sessionPath: string;
			cwd?: string;
			prompt: string;
			images?: ImageContent[];
			imageFallbackPrompt?: string;
			attachmentContext?: string;
			mode: "prompt" | "compact";
			workspaceSnapshot?: TurnWorkspaceSnapshot;
			targetModel?: TurnTargetModel;
			/** Correlation context propagated from Master (requestId, traceId, spanId, channel, runId). */
			logContext?: LogContext;
	  }
	| {
			type: "turn:abort";
			turnId: string;
			reason?: string;
	  }
	| {
			type: "turn:steer";
			reqId?: string;
			turnId: string;
			sessionId: string;
			prompt: string;
			images?: ImageContent[];
			attachmentContext?: string;
			steerId?: string;
	  }
	| {
			type: "turn:cancel_steer";
			reqId: string;
			turnId: string;
			steerId: string;
	  }
	| {
			type: "session:op";
			reqId: string;
			op: SessionOpKind;
			sessionPath?: string;
			payload?: Record<string, unknown>;
	  }
	| {
			type: "subagent:rpc";
			reqId: string;
			sessionId: string;
			sessionPath?: string;
			method: SubagentRpcMethod;
			params?: Record<string, unknown>;
	  }
	| {
			type: "bridge:question_response";
			questionId: string;
			result: QuestionBridgeResult;
	  }
	| {
			type: "bridge:permission_response";
			requestId: string;
			verdict: AuthorizerVerdict;
	  }
	| {
			type: "config:sync";
			reqId?: string;
			config: InnoConfig;
			refreshProviders?: boolean;
	  }
	| {
			type: "host_rpc:result";
			rpcId: string;
			ok: boolean;
			data?: unknown;
			error?: string;
	  }
	| {
			type: "worker:shutdown";
			reason: string;
	  };

export type WorkerToMasterMessage =
	| {
			type: "worker:ready";
			workerId: string;
			pid: number;
			startupMs: number;
	  }
	| {
			type: "turn:event";
			turnId: string;
			sessionId: string;
			sessionPath: string;
			event: unknown;
			/** Throttled aggregate context snapshot while the assistant is streaming. */
			contextUsage?: SessionContextUsage;
	  }
	| {
			type: "turn:done";
			turnId: string;
			sessionId: string;
			sessionPath: string;
			status: "completed" | "aborted" | "error";
			fullText: string;
			errorMessage?: string;
			errorCode?: ProtocolErrorCode;
			reason?: string;
			/** Latest context usage snapshot captured in the worker right after turn completion. */
			contextUsage?: SessionContextUsage;
	  }
	| {
			type: "turn:steer_result";
			reqId: string;
			ok: boolean;
			error?: string;
	  }
	| {
			type: "turn:cancel_steer_result";
			reqId: string;
			ok: boolean;
			error?: string;
	  }
	| {
			type: "session:op_result";
			reqId: string;
			ok: boolean;
			data?: unknown;
			error?: string;
			errorCode?: string;
	  }
	| {
			type: "subagent:rpc_result";
			reqId: string;
			ok: boolean;
			data?: unknown;
			error?: SubagentRpcError;
	  }
	| {
			type: "subagent:event";
			sessionId: string;
			eventType: SubagentEventKind;
			hint: SubagentEventHint;
	  }
	| {
			type: "config:sync_result";
			reqId: string;
			ok: boolean;
			error?: string;
	  }
	| {
			type: "bridge:question_ask";
			turnId: string;
			sessionId: string;
			questionId: string;
			params: unknown;
			toolCallId?: string;
	  }
	| {
			type: "bridge:permission_ask";
			turnId: string;
			sessionId: string;
			requestId: string;
			details: PermissionAskDetails;
	  }
	| {
			type: "host_rpc:call";
			rpcId: string;
			service: HostRpcService;
			method: string;
			params?: Record<string, unknown>;
			sessionId?: string;
			turnId?: string;
	  }
	| {
			type: "worker:fatal";
			workerId: string;
			message: string;
			stack?: string;
	  };
