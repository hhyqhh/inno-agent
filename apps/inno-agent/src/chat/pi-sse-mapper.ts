/**
 * Pure mappers from PI SDK runtime events to normalized SSE stream payloads.
 * Extracted from `server/routes/chat.ts` so event normalization stays decoupled
 * from HTTP request handling.
 */
import { sanitizeDisplayToolResult } from "../utils/display-sanitize.js";

export function phaseForPiEvent(type: string): "start" | "update" | "end" | undefined {
	if (type.endsWith("_start")) return "start";
	if (type.endsWith("_end")) return "end";
	if (type.endsWith("_update")) return "update";
	return undefined;
}

export function piEventSummary(event: any): string | undefined {
	if (!event || typeof event !== "object") return undefined;
	if (event.type === "agent_settled" && typeof event.aborted === "boolean") {
		return event.aborted ? "aborted" : "settled";
	}
	if (typeof event.errorMessage === "string") return event.errorMessage;
	if (typeof event.message === "string") return event.message;
	if (typeof event.reason === "string") return event.reason;
	if (typeof event.toolName === "string") return event.toolName;
	if (typeof event.stopReason === "string") return `stopReason: ${event.stopReason}`;
	if (typeof event.status === "string") return event.status;
	return undefined;
}

export function piEventDetail(event: any): Record<string, unknown> | undefined {
	if (!event || typeof event !== "object") return undefined;
	const detail: Record<string, unknown> = {};
	for (const key of [
		"attempt", "maxAttempts", "delayMs", "errorMessage", "finalError", "stopReason",
		"toolCallId", "toolName", "reason", "status", "command", "cwd", "output",
		"entryId", "parentId", "filePath", "compactionId", "aborted",
	]) {
		if (event[key] !== undefined) detail[key] = event[key];
	}
	return Object.keys(detail).length > 0 ? detail : undefined;
}

export function systemEventFromPi(event: any, eventType = typeof event?.type === "string" ? event.type : "pi_event"): unknown {
	const attempt = typeof event?.attempt === "number" ? event.attempt : undefined;
	return {
		type: "system_event",
		eventType,
		phase: phaseForPiEvent(eventType),
		summary: piEventSummary(event),
		detail: piEventDetail(event),
		...(attempt !== undefined ? { attempt } : {}),
		...(typeof event?.success === "boolean" ? { success: event.success } : {}),
	};
}

export function toolCallStreamEventFromAssistantEvent(ev: any): unknown | null {
	const content = Array.isArray(ev.partial?.content) ? ev.partial.content : [];
	const block = typeof ev.contentIndex === "number" ? content[ev.contentIndex] : undefined;
	const hasPartialToolCall = Boolean(block && typeof block === "object" && block.type === "toolCall");
	const hasDirectToolCall = Boolean(
		typeof ev.toolName === "string"
		|| (ev.toolCall && typeof ev.toolCall === "object"),
	);
	if (!hasPartialToolCall && !hasDirectToolCall) return null;
	const toolCallId = (typeof ev.toolCallId === "string" && ev.toolCallId)
		|| (typeof block?.id === "string" && block.id)
		|| (typeof ev.toolCall?.id === "string" && ev.toolCall.id)
		|| `content-${ev.contentIndex}`;
	const toolName = (typeof ev.toolName === "string" && ev.toolName)
		|| (typeof block?.name === "string" && block.name)
		|| (typeof ev.toolCall?.name === "string" ? ev.toolCall.name : "");
	if (!toolName) return null;
	const args = ev.type === "toolcall_end"
		? ev.toolCall?.arguments ?? block?.arguments
		: undefined;
	return {
		type: ev.type === "toolcall_start" ? "tool_call_start" : ev.type === "toolcall_end" ? "tool_call_end" : "tool_call_delta",
		toolCallId,
		toolName,
		contentIndex: ev.contentIndex,
		...(args !== undefined ? { args } : {}),
		...(ev.type === "toolcall_delta" && typeof ev.delta === "string" ? { argsDelta: ev.delta } : {}),
	};
}

export function piEventToSseEvent(event: any): unknown | null {
	if (!event || typeof event.type !== "string") return null;
	switch (event.type) {
		case "message_update": {
			const ev = event.assistantMessageEvent;
			if (!ev || typeof ev.type !== "string") return systemEventFromPi(event, "message_update");
			if (ev.type === "text_start") return { type: "text_start", contentIndex: ev.contentIndex };
			if (ev.type === "text_delta") return { type: "text_delta", delta: ev.delta, contentIndex: ev.contentIndex };
			if (ev.type === "text_end") return { type: "text_end", contentIndex: ev.contentIndex };
			if (ev.type === "thinking_start") return { type: "thinking_start", contentIndex: ev.contentIndex };
			if (ev.type === "thinking_delta") return { type: "thinking_delta", delta: ev.delta, contentIndex: ev.contentIndex };
			if (ev.type === "thinking_end") return { type: "thinking_end", contentIndex: ev.contentIndex };
			if (ev.type === "toolcall_start" || ev.type === "toolcall_delta" || ev.type === "toolcall_end") {
				return toolCallStreamEventFromAssistantEvent(ev);
			}
			// Mid-stream model errors must not be published as "error" events:
			// "error" is reserved for finishTurn().
			if (ev.type === "error") return null;
			return systemEventFromPi(ev, `message_update:${ev.type}`);
		}
		case "message_end": {
			const msg = event.message;
			if (msg && typeof msg === "object" && "stopReason" in msg && msg.stopReason === "error") {
				return null;
			}
			return systemEventFromPi(msg ?? event, "message_end");
		}
		case "tool_execution_start":
			return { type: "tool_start", toolCallId: event.toolCallId, toolName: event.toolName, args: event.args };
		case "tool_execution_update":
			return {
				type: "tool_update",
				toolCallId: event.toolCallId,
				toolName: event.toolName,
				args: event.args,
				partialResult: sanitizeDisplayToolResult(event.partialResult),
			};
		case "tool_execution_end":
			return {
				type: "tool_end",
				toolCallId: event.toolCallId,
				toolName: event.toolName,
				result: sanitizeDisplayToolResult(event.result),
				isError: event.isError,
			};
		default:
			return systemEventFromPi(event);
	}
}
