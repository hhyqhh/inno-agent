import { apiFetch, streamSSE, streamSSEGet } from "./client.js";
import { readRestoredQuestionPrompt } from "../utils/questionnaire.js";
import type { CancelledQuestion, ChatAttachments, PermissionDecisionKind, QuestionnaireResult, StreamEventEnvelope, StreamSnapshot } from "../types/chat.js";

export interface InlineImage {
	data: string;
	mimeType: string;
}

export function streamChat(
	prompt: string,
	sessionId: string,
	clientRequestId: string,
	signal?: AbortSignal,
	images?: InlineImage[],
	attachments?: ChatAttachments,
	options?: { takeover?: boolean; disableGenerativeUi?: boolean },
): AsyncGenerator<StreamEventEnvelope> {
	const hasAttachments = Boolean(
		attachments && (attachments.bindings.length || attachments.loose.length || attachments.sessionRefs?.length || attachments.mcpRefs?.length || attachments.commandRefs?.length),
	);
	return streamSSE<StreamEventEnvelope>("/api/chat/stream", {
		prompt,
		sessionId,
		clientRequestId,
		images: images?.length ? images : undefined,
		attachments: hasAttachments ? attachments : undefined,
		takeover: options?.takeover ? true : undefined,
		disableGenerativeUi: options?.disableGenerativeUi ? true : undefined,
		restoredQuestionId: readRestoredQuestionPrompt(prompt)?.questionId,
	}, signal);
}

/**
 * Explicitly tell the backend to abort the currently running prompt. Best-effort:
 * connection-close from aborting the SSE fetch is unreliable through dev proxies,
 * so the UI calls this to deterministically release the server's prompt queue.
 */
export async function abortChat(sessionId: string, turnId: string): Promise<void> {
	await apiFetch(`/api/chat/${encodeURIComponent(sessionId)}/${encodeURIComponent(turnId)}/abort`, { method: "POST" });
}

/**
 * Inject a live steering instruction into the currently running turn without
 * aborting it (backed by PI SDK's native `session.steer()`).
 */
export async function steerChat(
	sessionId: string,
	turnId: string,
	prompt: string,
	images?: InlineImage[],
	attachments?: ChatAttachments,
): Promise<{ ok: boolean; steered: boolean; steerId?: string }> {
	const hasAttachments = Boolean(
		attachments && (attachments.bindings.length || attachments.loose.length || attachments.sessionRefs?.length || attachments.mcpRefs?.length || attachments.commandRefs?.length),
	);
	return apiFetch<{ ok: boolean; steered: boolean; steerId?: string }>(
		`/api/chat/${encodeURIComponent(sessionId)}/${encodeURIComponent(turnId)}/steer`,
		{
			method: "POST",
			body: JSON.stringify({
				prompt,
				images: images?.map((img) => ({ data: img.data, mimeType: img.mimeType })),
				...(hasAttachments ? { attachments } : {}),
			}),
		},
	);
}

/** Withdraw an unconsumed mid-turn steer before the agent loop drains it. */
export async function cancelSteerChat(
	sessionId: string,
	turnId: string,
	steerId: string,
): Promise<boolean> {
	try {
		const res = await apiFetch<{ ok: boolean; cancelled: boolean }>(
			`/api/chat/${encodeURIComponent(sessionId)}/${encodeURIComponent(turnId)}/steer/${encodeURIComponent(steerId)}`,
			{ method: "DELETE" },
		);
		return res.cancelled === true;
	} catch {
		return false;
	}
}

/**
 * Reconnect to an in-progress session's event stream. Returns silently
 * if the session has no active stream (404).
 */
export function streamSessionEvents(sessionId: string, turnId: string, after: number, signal?: AbortSignal): AsyncGenerator<StreamEventEnvelope> {
	return streamSSEGet<StreamEventEnvelope>(`/api/chat/events/${encodeURIComponent(sessionId)}?turnId=${encodeURIComponent(turnId)}&after=${after}`, signal, { allowNotFound: false });
}

export async function getChatStatus(sessionId: string): Promise<{ found: boolean; stream?: StreamSnapshot }> {
	return apiFetch(`/api/chat/status/${encodeURIComponent(sessionId)}`);
}

export interface ChatQueueItem {
	sessionId: string;
	turnId: string;
	status: "queued" | "running";
	questionPending: boolean;
	promptPreview: string;
	createdAt: string;
}

export async function getChatQueue(): Promise<{
	active: ChatQueueItem[];
	completed?: Array<{ sessionId: string; turnId: string }>;
	unfinished?: Array<{ sessionId: string; turnId: string; status: "error" | "aborted" }>;
	maxConcurrentSessions?: number | "unlimited";
}> {
	return apiFetch("/api/chat/queue");
}

export interface SubmitChatQuestionResponse {
	accepted: boolean;
	/** The owning turn is gone. Continue with the structured submission. */
	expired?: boolean;
	sessionId?: string;
	cancelledQuestion?: CancelledQuestion;
}

export async function submitChatQuestion(sessionId: string, turnId: string, questionId: string, result: QuestionnaireResult, anchorEntryId?: string): Promise<SubmitChatQuestionResponse> {
	return apiFetch<SubmitChatQuestionResponse>("/api/chat/question-response", {
		method: "POST",
		body: JSON.stringify({ sessionId, turnId, questionId, result, anchorEntryId }),
	});
}

/** Answer a parked permission ask (pi-permission-system). A deny may carry a
 *  reason the agent sees. */
export async function submitChatPermission(
	sessionId: string,
	turnId: string,
	requestId: string,
	decision: PermissionDecisionKind,
	reason?: string,
): Promise<{ accepted: boolean }> {
	return apiFetch<{ accepted: boolean }>("/api/chat/permission-response", {
		method: "POST",
		body: JSON.stringify({ sessionId, turnId, requestId, decision, ...(reason ? { reason } : {}) }),
	});
}
