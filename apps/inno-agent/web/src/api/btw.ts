import { apiFetch, streamSSE } from "./client.js";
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

export type BtwStreamEvent =
	| { type: "start"; startedAt: string }
	| { type: "trace_step"; step: ChatTraceStep }
	| { type: "refs"; refs: BtwReference[] }
	| { type: "thinking_delta"; delta: string }
	| { type: "text_delta"; delta: string }
	| {
		type: "done";
		answer: string;
		thinking?: string;
		startedAt?: string;
		finishedAt?: string;
		traceSteps?: ChatTraceStep[];
		refs?: BtwReference[];
	}
	| { type: "error"; error: string };

/** Stream a side question ("随便问问") via SSE, emitting incremental trace steps,
 *  thinking deltas, and answer text deltas as they arrive. */
export async function askBtwStream(
	sessionId: string,
	question: string,
	thread: BtwThreadTurn[],
	onEvent: (event: BtwStreamEvent) => void,
	signal?: AbortSignal,
	options?: BtwAskOptions,
): Promise<BtwAskResponse> {
	let answer = "";
	let thinking = "";
	let startedAt: string | undefined;
	let finishedAt: string | undefined;
	let traceSteps: ChatTraceStep[] = [];
	let refs: BtwReference[] = [];
	let receivedDone = false;

	const payload = {
		sessionId,
		question,
		thread,
		...(options?.investigate ? { investigate: true } : {}),
		...(options?.activeWorkspaceId !== undefined ? { activeWorkspaceId: options.activeWorkspaceId } : {}),
		...(options?.modelOverride ? { modelOverride: options.modelOverride } : {}),
		...(options?.thinkingLevelOverride ? { thinkingLevelOverride: options.thinkingLevelOverride } : {}),
	};

	for await (const event of streamSSE<BtwStreamEvent>("/api/btw/ask/stream", payload, signal)) {
		if (signal?.aborted) break;
		onEvent(event);
		switch (event.type) {
			case "start":
				startedAt = event.startedAt;
				break;
			case "trace_step":
				traceSteps = [...traceSteps.filter((step) => step.id !== event.step.id), event.step];
				break;
			case "refs":
				refs = event.refs;
				break;
			case "thinking_delta":
				thinking += event.delta;
				break;
			case "text_delta":
				answer += event.delta;
				break;
			case "done":
				receivedDone = true;
				answer = event.answer;
				if (event.thinking !== undefined) thinking = event.thinking;
				if (event.startedAt) startedAt = event.startedAt;
				if (event.finishedAt) finishedAt = event.finishedAt;
				if (event.traceSteps) traceSteps = event.traceSteps;
				if (event.refs) refs = event.refs;
				break;
			case "error":
				throw new Error(event.error || "Request failed");
		}
	}

	if (!signal?.aborted && !receivedDone && !answer) {
		throw new Error("Side question stream ended unexpectedly");
	}

	return {
		answer,
		...(thinking ? { thinking } : {}),
		...(startedAt ? { startedAt } : {}),
		...(finishedAt ? { finishedAt } : {}),
		...(traceSteps.length > 0 ? { traceSteps } : {}),
		...(refs.length > 0 ? { refs } : {}),
	};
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
