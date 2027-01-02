import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { logger } from "../logger.js";

/** Emit structured diagnostics for raw PI SDK stream events. */
export function logPiEvent(
	event: AgentSessionEvent,
	source: "web" | "channel" | "scheduler",
	promptStartTime: number,
): void {
	switch (event.type) {
		case "message_update": {
			const ev = event.assistantMessageEvent;
			if (ev.type === "error") {
				const errorMsg = ev.error.errorMessage || `LLM API error (stopReason: ${ev.error.stopReason})`;
				logger.error(
					{ source, errorMessage: errorMsg, stopReason: ev.error.stopReason, elapsedMs: Date.now() - promptStartTime },
					"LLM API stream error event",
				);
			}
			break;
		}
		case "message_end": {
			const msg = event.message;
			if (
				msg && typeof msg === "object" && "stopReason" in msg &&
				(msg as { stopReason?: string }).stopReason === "error"
			) {
				const detail = (msg as { errorMessage?: string }).errorMessage;
				const errorMsg = detail || "The model request failed.";
				logger.error(
					{ source, stopReason: "error", errorMessage: errorMsg, message: msg, elapsedMs: Date.now() - promptStartTime },
					"Model request failed (message_end stopReason=error)",
				);
			}
			break;
		}
		case "tool_execution_start":
			logger.info(
				{ source, toolName: event.toolName, toolCallId: event.toolCallId },
				"tool call started: %s",
				event.toolName,
			);
			break;
		case "tool_execution_update":
			break;
		case "tool_execution_end":
			if (event.isError) {
				const errText = Array.isArray(event.result?.content)
					? event.result.content.map((c: { text?: string }) => c.text ?? "").join(" ").slice(0, 500)
					: String(event.result?.content ?? "").slice(0, 500);
				logger.warn(
					{ source, toolName: event.toolName, toolCallId: event.toolCallId, result: event.result },
					"tool call failed: %s — %s",
					event.toolName,
					errText || "(no error text)",
				);
			} else {
				logger.info(
					{ source, toolName: event.toolName, toolCallId: event.toolCallId },
					"tool call completed: %s",
					event.toolName,
				);
			}
			break;
		case "auto_retry_start":
			logger.warn(
				{
					source,
					attempt: event.attempt,
					maxAttempts: event.maxAttempts,
					delayMs: event.delayMs,
					errorMessage: event.errorMessage,
					elapsedMs: Date.now() - promptStartTime,
				},
				"LLM API call failed, auto-retrying...",
			);
			break;
		case "auto_retry_end":
			if (!event.success) {
				logger.error(
					{ source, finalError: event.finalError, elapsedMs: Date.now() - promptStartTime },
					"LLM API auto-retry failed",
				);
			}
			break;
		default:
			logger.debug({ source, eventType: (event as { type?: string }).type }, "unhandled SSE event type: %s", (event as { type?: string }).type);
			break;
	}
}
