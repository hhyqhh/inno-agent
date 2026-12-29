import type { ChatStreamEvent, ChatTraceEventRecord } from "../types/chat.js";

export type ChatTraceTerminalStatus = "completed" | "aborted" | "error" | "unknown";

export interface ChatTraceTerminalState {
	status: ChatTraceTerminalStatus;
	reason?: string;
}

const SUCCESSFUL_STOP_REASONS = new Set(["stop", "end", "end_turn", "complete", "completed"]);
export const ABORTED_STOP_REASONS = new Set(["abort", "aborted", "cancel", "cancelled", "canceled", "user_cancelled", "user_canceled"]);
const FAILED_STOP_REASONS = new Set(["error", "failed", "failure", "length", "max_tokens", "content_filter"]);

export function safeJson(value: unknown): string {
	if (value === undefined) return "";
	if (typeof value === "string") return value;
	try {
		return JSON.stringify(value, null, 2) ?? String(value);
	} catch {
		return String(value);
	}
}

function normalizedStopReason(value?: string): string | undefined {
	return value?.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function detailStopReason(detail: unknown): string | undefined {
	if (!detail || typeof detail !== "object") return undefined;
	const value = (detail as Record<string, unknown>).stopReason;
	return typeof value === "string" ? value : undefined;
}

function systemEventText(event: Extract<ChatStreamEvent, { type: "system_event" }>): string {
	return [
		event.eventType,
		event.summary,
		typeof event.detail === "string" ? event.detail : event.detail ? safeJson(event.detail) : "",
	].filter(Boolean).join(" ");
}

function systemEventStopReason(event: Extract<ChatStreamEvent, { type: "system_event" }>): string | undefined {
	const direct = detailStopReason(event.detail);
	if (direct) return direct;
	const text = systemEventText(event);
	const match = text.match(/(?:["']?stopReason["']?|stop reason)\s*[:=]\s*["']?([a-z][a-z0-9_-]*)/i);
	return match?.[1];
}

function terminalStateFromStopReason(stopReason?: string, reason?: string): ChatTraceTerminalState | undefined {
	const normalized = normalizedStopReason(stopReason);
	if (!normalized) return undefined;
	if (SUCCESSFUL_STOP_REASONS.has(normalized)) return { status: "completed" };
	// Mid-turn steer persists the preceding assistant tool-call segment with
	// `stopReason: "toolUse"` before appending the user's steering message.
	// Treat a clean tool-use handoff as completed rather than "unknown/incomplete".
	if (normalized === "tool_use" || normalized === "tooluse") return { status: "completed" };
	if (ABORTED_STOP_REASONS.has(normalized)) {
		return { status: "aborted", reason: reason ?? `stopReason: ${stopReason}` };
	}
	if (FAILED_STOP_REASONS.has(normalized)) {
		return { status: "error", reason: reason ?? `stopReason: ${stopReason}` };
	}
	return undefined;
}

/** Infer a terminal result from legacy PI lifecycle records. */
function legacySystemTerminalState(
	event: Extract<ChatStreamEvent, { type: "system_event" }>,
): ChatTraceTerminalState | undefined {
	const text = systemEventText(event);
	const stopReason = systemEventStopReason(event);
	const fromStopReason = terminalStateFromStopReason(stopReason, event.summary ?? text);
	if (fromStopReason) return fromStopReason;

	if (/(request was aborted|prompt aborted|stopped by user|cancel(?:led|ed)? by user|用户(?:主动)?(?:暂停|停止|取消)|主动(?:暂停|停止|取消))/i.test(text)) {
		return { status: "aborted", reason: event.summary ?? text };
	}
	const isTurnBoundary = event.eventType === "message_end" || event.eventType === "turn_end";
	if (
		(event.success === false && isTurnBoundary)
		|| /terminal event .*finishTurn|prompt failed|model request failed|llm api error/i.test(text)
	) {
		return { status: "error", reason: event.summary ?? text };
	}
	return undefined;
}

/** Return the terminal result for a live/new trace or a legacy persisted one.
 * Older sidecars predate terminal events, so the assistant message's PI
 * stopReason is accepted as a second source of truth during cold-start replay. */
export function traceTerminalState(
	records?: ChatTraceEventRecord[],
	fallbackStopReason?: string,
	fallbackReason?: string,
): ChatTraceTerminalState | undefined {
	// 1. Authoritative terminal events always take precedence over intermediate
	// system events (e.g. a trailing `turn_end`/`agent_settled` or a mid-turn
	// retried/steered system_event must never override an explicit `done`).
	if (records?.length) {
		for (let index = records.length - 1; index >= 0; index -= 1) {
			const event = records[index]?.event;
			if (!event) continue;
			if (event.type === "done") return { status: "completed" };
			if (event.type === "error") return { status: "error", reason: event.message };
			if (event.type === "aborted") return { status: "aborted", reason: event.message };
		}
	}

	// 2. Persisted PI stopReason is the next authoritative source of truth.
	const fromFallback = terminalStateFromStopReason(fallbackStopReason, fallbackReason);
	if (fromFallback) return fromFallback;

	// 3. Legacy fallback for sessions written before explicit terminal events existed.
	if (records?.length) {
		for (let index = records.length - 1; index >= 0; index -= 1) {
			const event = records[index]?.event;
			if (event?.type === "system_event") {
				const legacyState = legacySystemTerminalState(event);
				if (legacyState) return legacyState;
			}
		}
	}

	if (records?.length || fallbackStopReason) return { status: "unknown" };
	return undefined;
}
