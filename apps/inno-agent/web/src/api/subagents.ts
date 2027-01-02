import type {
	SubagentCompletion,
	SubagentEventKind,
	SubagentSessionOverview,
} from "../types/subagent.js";
import { apiFetch, streamSSEGet } from "./client.js";

/** Wire payload from `/api/subagents/:sessionId` carrying disk-verified historical outcomes separately from live `asyncSnapshot.runs`. */
export type SubagentOverviewPayload = SubagentSessionOverview & {
	terminalCompletions?: SubagentCompletion[];
};

export type SubagentSseMessage =
	| { type: "snapshot"; overview: SubagentOverviewPayload }
	| { type: "event"; eventType: SubagentEventKind; hint: Record<string, unknown> };

export async function fetchSubagentOverview(sessionId: string): Promise<SubagentOverviewPayload> {
	return apiFetch<SubagentOverviewPayload>(`/api/subagents/${encodeURIComponent(sessionId)}`);
}

export function subscribeSubagentStream(
	sessionId: string,
	signal: AbortSignal,
): AsyncGenerator<SubagentSseMessage> {
	return streamSSEGet<SubagentSseMessage>(
		`/api/subagents/${encodeURIComponent(sessionId)}/stream`,
		signal,
		{ allowNotFound: true },
	);
}

export async function fetchSubagentRunDetail(
	sessionId: string,
	runId: string,
	opts?: { view?: "transcript" | "debug"; lines?: number; index?: number },
): Promise<{ runId: string; index?: number; data: unknown }> {
	const params = new URLSearchParams();
	if (opts?.view) params.set("view", opts.view);
	if (opts?.lines !== undefined) params.set("lines", String(opts.lines));
	if (opts?.index !== undefined) params.set("index", String(opts.index));
	const query = params.toString();
	return apiFetch(
		`/api/subagents/${encodeURIComponent(sessionId)}/runs/${encodeURIComponent(runId)}${query ? `?${query}` : ""}`,
	);
}

export async function stopSubagentRun(
	sessionId: string,
	runId: string,
	body?: { interrupt?: boolean; childId?: string; drain?: boolean },
): Promise<{ ok: boolean; method: "stop" | "interrupt"; data: unknown }> {
	return apiFetch(
		`/api/subagents/${encodeURIComponent(sessionId)}/runs/${encodeURIComponent(runId)}/stop`,
		{
			method: "POST",
			body: JSON.stringify(body ?? {}),
		},
	);
}

export async function steerSubagentRun(
	sessionId: string,
	runId: string,
	body: { message: string; index?: number; mode?: "steer" | "follow_up" | "auto" },
): Promise<{ ok: boolean; data: unknown }> {
	return apiFetch(
		`/api/subagents/${encodeURIComponent(sessionId)}/runs/${encodeURIComponent(runId)}/steer`,
		{
			method: "POST",
			body: JSON.stringify(body),
		},
	);
}
