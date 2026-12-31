import type { ChatMessage, ChatToolRecord } from "../types/chat.js";
import type {
	SubagentAsyncSnapshotRun, SubagentCompletion, SubagentOutcome, SubagentRunStatus,
} from "../types/subagent.js";

const PLACEHOLDER_RUN_ID_RE = /^(?:call_|tc[-_]|step:|nested:|child[-_]|toolu_|msg_)/i;

/** Reject tool-call IDs and snapshot step placeholders so they are never queried as async run IDs. */
export function isRealSubagentRunId(value: string | undefined): value is string {
	if (!value) return false;
	const trimmed = value.trim();
	if (trimmed.length < 2 || trimmed.length > 128) return false;
	if (trimmed === "async") return false;
	return !PLACEHOLDER_RUN_ID_RE.test(trimmed);
}

export function normalizeSubagentStatus(raw: unknown, fallback: SubagentRunStatus = "running"): SubagentRunStatus {
	if (typeof raw !== "string") return fallback;
	const s = raw.toLowerCase();
	if (s === "done" || s === "complete" || s === "completed" || s === "succeeded" || s === "success") return "completed";
	if (s === "failed" || s === "error" || s === "rejected" || s === "partial") return "failed";
	if (s === "paused" || s === "interrupted") return "paused";
	if (s === "stopped" || s === "aborted" || s === "cancelled" || s === "canceled") return "stopped";
	if (s === "queued" || s === "pending" || s === "scheduled") return "queued";
	if (s === "waiting" || s === "needs_attention" || s === "attention") return "waiting";
	if (s === "running" || s === "active" || s === "stopping" || s === "in_progress") return "running";
	return fallback;
}

export function isActiveSubagent(status: SubagentRunStatus | undefined): boolean {
	return status === "running" || status === "queued" || status === "waiting";
}

export function terminalStatus(value: unknown): SubagentOutcome | undefined {
	const state = normalizeSubagentStatus(value);
	return state === "completed" || state === "failed" || state === "stopped" ? state : undefined;
}

function outcome(raw: unknown): SubagentOutcome | undefined {
	if (!raw || typeof raw !== "object") return;
	const row = raw as Record<string, unknown>;
	if (row.stopped === true) return "stopped";
	if (row.interrupted === true) return;
	const explicit = row.state ?? row.status;
	if (explicit !== undefined) return terminalStatus(explicit);
	if (typeof row.success === "boolean") return row.success ? "completed" : "failed";
	return;
}

/** Wait results can contain local files and entire transcripts. Only copy run identity and outcomes. */
export function readCompletions(raw: unknown): SubagentCompletion[] {
	if (!Array.isArray(raw)) return [];
	const completions: SubagentCompletion[] = [];
	for (const item of raw.slice(0, 64)) {
		const state = outcome(item);
		if (!state || typeof item.runId !== "string" || !isRealSubagentRunId(item.runId)) continue;
		const results = Array.isArray(item.results)
			? item.results.slice(0, 64).map((child: unknown) => ({ state: outcome(child) }))
			: undefined;
		completions.push({ runId: item.runId, state, results });
	}
	return completions;
}

export function collectSubagentCompletions(messages: readonly ChatMessage[], completedTools: readonly ChatToolRecord[]) {
	const collected: SubagentCompletion[] = [];
	const visit = (tool: { toolName?: string; result?: unknown }) => {
		if (tool.toolName !== "subagent_wait") return;
		const result = tool.result as { details?: { completions?: unknown } } | undefined;
		collected.push(...readCompletions(result?.details?.completions));
	};
	// Canonical history stores the tool's display text separately from its structured trace.
	for (const message of messages) {
		if (message.role !== "assistant") continue;
		message.trace?.forEach(visit);
		message.tools?.forEach(visit);
	}
	completedTools.forEach(visit);
	return collected;
}

/** Parent and step updates can travel in different frames. Only unfinished steps inherit the final outcome. */
export function resolveRunStatus(run: SubagentAsyncSnapshotRun, completion?: SubagentCompletion): SubagentAsyncSnapshotRun {
	const state = completion?.state ?? terminalStatus(run.state ?? run.status);
	if (!state) return run;
	const settle = (rows: SubagentAsyncSnapshotRun["children"]) => rows?.map((step, index) => {
		const status = completion?.results?.[step.index ?? index]?.state ?? terminalStatus(step.state ?? step.status) ?? state;
		return { ...step, state: status, status };
	});
	return { ...run, state, status: state, children: settle(run.children), steps: settle(run.steps) };
}
