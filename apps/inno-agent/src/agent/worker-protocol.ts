/**
 * Typed Master <-> Agent Worker IPC protocol.
 *
 * Inspired by `minimax-code`'s `packages/protocol/src/runtime.ts`: every
 * control, streaming, interactive-bridge, and HostRpc message across the
 * `child_process.fork()` boundary is a serializable discriminated union.
 */
import type { ImageContent } from "@earendil-works/pi-ai";
import type { InnoConfig } from "../config.js";
import type { RuntimePaths } from "../runtime.js";
import type { AuthorizerVerdict, PermissionAskDetails } from "./permission-bridge.js";
import type { QuestionBridgeResult } from "./question-bridge.js";
import type { ProtocolErrorCode } from "./turn-events.js";

export type HostRpcService = "uno" | "channel" | "l3" | "mcp_status";

export type SessionOpKind =
	| "branch"
	| "append_notification"
	| "persist_pending"
	| "persist_cancelled"
	| "reload";

export type MasterToWorkerMessage =
	| {
			type: "worker:init";
			workerId: string;
			config: InnoConfig;
			paths: RuntimePaths;
			sandbox?: boolean;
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
	  }
	| {
			type: "turn:abort";
			turnId: string;
			reason?: string;
	  }
	| {
			type: "turn:steer";
			turnId: string;
			sessionId: string;
			prompt: string;
			images?: ImageContent[];
	  }
	| {
			type: "session:op";
			reqId: string;
			op: SessionOpKind;
			sessionPath?: string;
			payload?: Record<string, unknown>;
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
	  }
	| {
			type: "worker:fatal";
			workerId: string;
			message: string;
			stack?: string;
	  };
