/**
 * Normalized turn event & protocol error definitions.
 *
 * Mirrors `minimax-code`'s `packages/protocol/src/runtime.ts`: one canonical
 * event shape emitted by any runtime (in-process or worker subprocess) and
 * projected cleanly into Web SSE (`StreamRegistry`) and IM Channels.
 */
import type { ChannelStreamEvent } from "../channels/channel.js";
import { piEventToSseEvent } from "../chat/pi-sse-mapper.js";

export type ProtocolErrorCode =
	| "INVALID_REQUEST"
	| "NOT_FOUND"
	| "PERMISSION_DENIED"
	| "CONFLICT"
	| "TIMEOUT"
	| "ABORTED"
	| "RUNTIME_UNAVAILABLE"
	| "INTERNAL";

export type RuntimeActionType = "permission" | "user_question";

export type NormalizedTurnEvent = Record<string, unknown> & { type: string };

/**
 * Project a raw PI SDK runtime event into a normalized SSE-compatible turn event.
 * Delegates to `piEventToSseEvent` so existing Web UI contracts remain identical.
 */
export function normalizePiEvent(event: unknown): NormalizedTurnEvent | null {
	const mapped = piEventToSseEvent(event);
	if (!mapped || typeof mapped !== "object" || typeof (mapped as { type?: unknown }).type !== "string") {
		return null;
	}
	return mapped as NormalizedTurnEvent;
}

/**
 * Project a raw PI SDK event into the narrower IM Channel stream event shape
 * (Feishu / WeChat / QQ streaming cards).
 */
export function piEventToChannelStreamEvent(event: any): ChannelStreamEvent | null {
	if (!event || typeof event !== "object") return null;
	switch (event.type) {
		case "message_update": {
			const ev = event.assistantMessageEvent;
			if (!ev || typeof ev !== "object") return null;
			if (ev.type === "text_delta") return { type: "text_delta", delta: ev.delta };
			if (ev.type === "thinking_delta") return { type: "thinking_delta", delta: ev.delta };
			if (ev.type === "error") return { type: "error", message: ev.error?.errorMessage || "LLM API error" };
			return null;
		}
		case "message_end": {
			const msg = event.message;
			if (msg && typeof msg === "object" && "stopReason" in msg && msg.stopReason === "error") {
				return { type: "error", message: msg.errorMessage || "The model request failed." };
			}
			return null;
		}
		case "tool_execution_start":
			return { type: "tool_start", toolCallId: event.toolCallId, toolName: event.toolName };
		case "tool_execution_end": {
			const summary = typeof event.result === "string" ? event.result.slice(0, 80) : undefined;
			return { type: "tool_end", toolCallId: event.toolCallId, toolName: event.toolName, isError: event.isError, summary };
		}
		default:
			return null;
	}
}
