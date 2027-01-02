import { getChatStatus } from "../api/chat.js";
import { getSession } from "../api/sessions.js";
import type { StreamSnapshot } from "../types/chat.js";
import { delay } from "../utils/chat-tool-stream.js";
import type { TerminalChatStreamEvent } from "./chat-store-types.js";

export const RECONNECT_DELAYS_MS = [250, 500, 1_000, 2_000] as const;

export type SessionDetailSnapshot = Awaited<ReturnType<typeof getSession>>;

/**
 * Poll `/api/chat/status/:sessionId` with exponential backoff until the active
 * turn binds a `turnId` matching `clientRequestId`.
 */
export async function bindOwnerFromStatusWithBackoff(
	sessionId: string,
	clientRequestId: string,
	shouldContinue: () => boolean,
): Promise<{ turnId: string; baselineMessageCount: number } | null> {
	for (let attempt = 0; attempt < RECONNECT_DELAYS_MS.length; attempt++) {
		if (!shouldContinue()) return null;
		try {
			const status = await getChatStatus(sessionId);
			if (status.stream?.clientRequestId === clientRequestId) {
				return {
					turnId: status.stream.turnId,
					baselineMessageCount: status.stream.baselineMessageCount,
				};
			}
		} catch {
			// A just-submitted request may not be visible yet; retry below.
		}
		if (attempt < RECONNECT_DELAYS_MS.length - 1) await delay(RECONNECT_DELAYS_MS[attempt]);
	}
	return null;
}

/**
 * Synthesize a terminal SSE event from an already-settled `StreamSnapshot` so
 * `resumeStream` and crash recovery can finalize turns that ended while disconnected.
 */
export function terminalFromSnapshot(stream: StreamSnapshot): TerminalChatStreamEvent | null {
	if (stream.status === "completed") {
		if (
			stream.persisted === true
			&& typeof stream.finalMessageCount === "number"
			&& typeof stream.finalSessionRevision === "string"
		) {
			return {
				type: "done",
				fullText: "",
				persisted: true,
				finalMessageCount: stream.finalMessageCount,
				finalSessionRevision: stream.finalSessionRevision,
			};
		}
		return {
			type: "error",
			message: "最终记录尚未确认",
			persisted: false,
			finalMessageCount: stream.finalMessageCount,
			finalSessionRevision: stream.finalSessionRevision,
		};
	}
	if (stream.status === "aborted") {
		return {
			type: "aborted",
			message: "任务已停止",
			persisted: stream.persisted,
			finalMessageCount: stream.finalMessageCount,
			finalSessionRevision: stream.finalSessionRevision,
		};
	}
	if (stream.status === "error") {
		return {
			type: "error",
			message: "任务执行失败",
			persisted: stream.persisted,
			finalMessageCount: stream.finalMessageCount,
			finalSessionRevision: stream.finalSessionRevision,
		};
	}
	return null;
}

/** Check whether canonical session history already includes the assistant turn past baseline. */
export function hasPersistedTurnInSession(
	baselineMessageCount: number | undefined,
	session: Pick<SessionDetailSnapshot, "messageCount" | "messages">,
): boolean {
	const baseline = baselineMessageCount ?? 0;
	if (session.messageCount >= baseline + 2) return true;
	return session.messages.slice(baseline).some((message) => message.role === "assistant");
}

/**
 * Retry reading canonical session history until the expected message count or
 * JSONL revision becomes visible on disk.
 */
export async function reloadCanonicalHistoryWithBackoff(params: {
	sessionId: string;
	finalMessageCount?: number;
	finalRevision?: string;
	shouldContinue: () => boolean;
}): Promise<SessionDetailSnapshot["messages"] | null> {
	const { sessionId, finalMessageCount, finalRevision, shouldContinue } = params;
	for (let attempt = 0; attempt < RECONNECT_DELAYS_MS.length; attempt++) {
		try {
			const session = await getSession(sessionId);
			if (!shouldContinue()) return null;
			const countMatches = finalMessageCount !== undefined && session.messageCount >= finalMessageCount;
			const revisionMatches = Boolean(finalRevision) && session.sessionRevision === finalRevision;
			if (countMatches || revisionMatches) {
				return session.messages;
			}
		} catch {
			// The JSONL write may not be visible to this request yet.
		}
		if (attempt < RECONNECT_DELAYS_MS.length - 1) await delay(RECONNECT_DELAYS_MS[attempt]);
	}
	return null;
}
