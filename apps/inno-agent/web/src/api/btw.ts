import { apiFetch } from "./client.js";
import type { BtwReference, BtwStateResponse, BtwThreadTurn } from "../types/btw.js";
import type { ChatTraceStep } from "../types/chat.js";
import type { InnoThinkingLevel } from "../types/settings.js";

export async function getBtwState(sessionId: string, signal?: AbortSignal): Promise<BtwStateResponse> {
	return apiFetch<BtwStateResponse>(`/api/btw/state/${encodeURIComponent(sessionId)}`, { signal });
}

export async function saveBtwState(sessionId: string, state: BtwStateResponse, signal?: AbortSignal): Promise<BtwStateResponse> {
	return apiFetch<BtwStateResponse>(`/api/btw/state/${encodeURIComponent(sessionId)}`, {
		method: "PUT",
		body: JSON.stringify(state),
		signal,
	});
}

export interface BtwAskOptions {
	investigate?: boolean;
	activeWorkspaceId?: string | null;
	modelOverride?: { provider: string; id: string } | null;
	thinkingLevelOverride?: InnoThinkingLevel | null;
}

export interface BtwAskResponse {
	answer: string;
	thinking?: string;
	startedAt?: string;
	finishedAt?: string;
	traceSteps?: ChatTraceStep[];
	refs?: BtwReference[];
}

/** Ask a side question ("顺便问问") against a session or globally. The answer
 *  is a stateless side-channel completion — it never enters the session file. */
export async function askBtwDetailed(
	sessionId: string,
	question: string,
	thread: BtwThreadTurn[],
	signal?: AbortSignal,
	options?: BtwAskOptions,
): Promise<BtwAskResponse> {
	return apiFetch<BtwAskResponse>("/api/btw/ask", {
		method: "POST",
		body: JSON.stringify({
			sessionId,
			question,
			thread,
			...(options?.investigate ? { investigate: true } : {}),
			...(options?.activeWorkspaceId !== undefined ? { activeWorkspaceId: options.activeWorkspaceId } : {}),
			...(options?.modelOverride ? { modelOverride: options.modelOverride } : {}),
			...(options?.thinkingLevelOverride ? { thinkingLevelOverride: options.thinkingLevelOverride } : {}),
		}),
		signal,
	});
}

export async function askBtw(
	sessionId: string,
	question: string,
	thread: BtwThreadTurn[],
	signal?: AbortSignal,
	options?: BtwAskOptions,
): Promise<string | BtwAskResponse> {
	return askBtwDetailed(sessionId, question, thread, signal, options);
}

/** Append a confirmed btw Q/A pair to the main session as an assistant
 *  notification, so the agent can build on it in later turns. */
export async function bringBackBtw(sessionId: string, question: string, answer: string): Promise<void> {
	await apiFetch("/api/btw/bring-back", {
		method: "POST",
		body: JSON.stringify({ sessionId, question, answer }),
	});
}
