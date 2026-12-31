/**
 * Shared contracts for Master <-> Worker subagent observation and control.
 *
 * Intentionally excludes `spawn` and `manage` so browser clients can only
 * inspect, steer, interrupt, or stop runs already started by the primary agent.
 */

export type SubagentRpcMethod =
	| "ping"
	| "status"
	| "steer"
	| "interrupt"
	| "stop"
	| "cost";

export type SubagentEventKind =
	| "rpc_ready"
	| "async_started"
	| "child_status"
	| "async_complete"
	| "process_terminal"
	| "foreground_lifecycle"
	| "control_event";

export interface SubagentEventHint {
	runId?: string;
	childId?: string;
	agent?: string;
	label?: string;
	status?: string;
	mode?: string;
	success?: boolean;
	parentWorkflowRunId?: string;
	workflowKey?: string;
	ts: number;
}

export interface SubagentRpcError {
	code: string;
	message: string;
}

export type SubagentRpcResult =
	| { ok: true; data: unknown }
	| { ok: false; error: SubagentRpcError };

export const SUBAGENT_TRANSCRIPT_MAX_LINES = 200;
export const SUBAGENT_DETAIL_MAX_BYTES = 64 * 1024;
export const SUBAGENT_STEER_MAX_CHARS = 2_000;
