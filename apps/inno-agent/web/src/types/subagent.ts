/**
 * Frontend types for subagent cards (L1), composer status pill (L2),
 * and right-pane inspection tabs (L3).
 */

export type SubagentRunStatus =
	| "running"
	| "queued"
	| "waiting"
	| "paused"
	| "completed"
	| "failed"
	| "stopped";

export type SubagentEventKind =
	| "rpc_ready"
	| "async_started"
	| "child_status"
	| "async_complete"
	| "process_terminal"
	| "foreground_lifecycle"
	| "control_event";

export interface SubagentTokens {
	input: number;
	output: number;
	total: number;
	window?: number;
	windowPeak?: number;
}

export interface SubagentChildSummary {
	key: string;
	index?: number;
	runId?: string;
	childId?: string;
	agent: string;
	label?: string;
	model?: string;
	effort?: string;
	status: SubagentRunStatus;
	taskPreview?: string;
	currentTool?: string;
	progressText?: string;
	outputPreview?: string;
	error?: string;
	durationMs?: number;
	turns?: number;
	toolCount?: number;
	tokens?: SubagentTokens;
	/** True when run came from a live background runner (supports steer/stop). */
	isAsync?: boolean;
}

export interface SubagentRunGroup {
	id: string;
	toolCallId?: string;
	runId?: string;
	mode: "single" | "parallel" | "chain" | "workflow";
	status: SubagentRunStatus;
	label?: string;
	startedAt?: number;
	durationMs?: number;
	children: SubagentChildSummary[];
	isAsync?: boolean;
	error?: string;
}

export interface SubagentFleetEntry {
	key: string;
	agent: string;
	role?: string;
	model?: string;
	effort?: string;
	goal?: string;
	activity?: string;
	startedAt?: number;
	tokens?: SubagentTokens;
}

export interface SubagentAsyncSnapshotStep {
	childId?: string;
	startedAt?: number;
	endedAt?: number;
	id?: string;
	kind?: string;
	index?: number;
	runId?: string;
	workflowKey?: string;
	agent?: string;
	label?: string;
	phase?: string;
	status?: string;
	state?: string;
	model?: string;
	thinking?: string;
	currentTool?: string;
	progressText?: string;
	error?: string;
	turns?: number;
	toolCount?: number;
	durationMs?: number;
	tokens?: SubagentTokens;
	activity?: {
		state?: string;
		currentTool?: string;
		turnCount?: number;
		toolCount?: number;
	};
	children?: SubagentAsyncSnapshotStep[];
}

export interface SubagentAsyncSnapshotRun {
	id: string;
	kind?: string;
	mode?: string;
	state?: string;
	status?: string;
	label?: string;
	agent?: string;
	startedAt?: number;
	updatedAt?: number;
	endedAt?: number;
	durationMs?: number;
	turns?: number;
	toolCount?: number;
	totalTokens?: SubagentTokens;
	error?: string;
	activity?: {
		state?: string;
		currentTool?: string;
		turnCount?: number;
		toolCount?: number;
	};
	steps?: SubagentAsyncSnapshotStep[];
	children?: SubagentAsyncSnapshotStep[];
}

export type SubagentOutcome = Extract<SubagentRunStatus, "completed" | "failed" | "stopped">;

export interface SubagentCompletion {
	runId: string;
	state: SubagentOutcome;
	results?: Array<{ state?: SubagentOutcome }>;
}

export interface SubagentSessionOverview {
	/** Terminal evidence survives older snapshots and eviction from the bounded live fleet. */
	completions?: ReadonlyMap<string, SubagentCompletion>;
	enabled: boolean;
	ready: boolean;
	fleet: {
		version?: number;
		entries: SubagentFleetEntry[];
		totalActive: number;
		omitted: number;
	} | null;
	asyncSnapshot: {
		runs: SubagentAsyncSnapshotRun[];
	} | null;
	text?: string;
	error?: { code: string; message: string } | null;
}

export interface SubagentTranscriptEntry {
	role: "user" | "assistant" | "tool" | "system";
	text: string;
	toolName?: string;
	timestamp?: string;
}

export interface SubagentRunDetail {
	runId: string;
	childId?: string;
	index?: number;
	agent?: string;
	label?: string;
	status?: SubagentRunStatus;
	mode?: string;
	context?: string;
	thinking?: string;
	tokensText?: string;
	text: string;
	task?: string;
	finalOutput?: string;
	entries?: SubagentTranscriptEntry[];
	resolvedModel?: { provider?: string; model?: string };
	requestedModel?: string;
	truncated?: boolean;
	durationMs?: number;
	turns?: number;
	toolCount?: number;
	tokens?: SubagentTokens;
	error?: string;
	notFound?: boolean;
	steps?: SubagentAsyncSnapshotStep[];
}

/** Ephemeral reading position and unsent guidance, discarded when the workspace tab closes. */
export interface SubagentTabView {
	scrollTop?: number;
	following?: boolean;
	historyOpen?: boolean;
	taskExpanded?: boolean;
	draft?: string;
	mode?: "steer" | "follow_up";
}
