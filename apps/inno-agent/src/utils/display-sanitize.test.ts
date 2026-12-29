import { describe, expect, it } from "vitest";
import { piEventToSseEvent } from "../chat/pi-sse-mapper.js";
import { sanitizeDisplayPiEvent, sanitizeDisplayToolResult } from "./display-sanitize.js";

describe("display-sanitize", () => {
	it("strips inline binary image blocks without mutating the original PI tool result", () => {
		const original = {
			content: [
				{ type: "text", text: "Rendered page 1" },
				{ type: "image", mimeType: "image/png", data: "A".repeat(4096) },
			],
			details: { pageCount: 1, path: "doc.pdf" },
		};
		const sanitized = sanitizeDisplayToolResult(original) as typeof original;
		expect(sanitized).not.toBe(original);
		expect(sanitized.content).toEqual([{ type: "text", text: "Rendered page 1" }]);
		expect(sanitized.details).toEqual({ pageCount: 1, path: "doc.pdf" });
		// Original PI message object must remain untouched for the LLM.
		expect(original.content).toHaveLength(2);
	});

	it("sanitizes tool_execution_end and tool_execution_update events for IPC/SSE", () => {
		const event = {
			type: "tool_execution_end",
			toolCallId: "tc-1",
			toolName: "read",
			result: {
				content: [
					{ type: "image", mimeType: "image/jpeg", data: "B".repeat(2048) },
					{ type: "text", text: "ok" },
				],
			},
		};
		const out = sanitizeDisplayPiEvent(event);
		expect(out).not.toBe(event);
		expect(out.result.content).toEqual([{ type: "text", text: "ok" }]);
		expect(event.result.content).toHaveLength(2);
	});

	it("strips cumulative message/partial snapshots from message_update while preserving SSE mapping", () => {
		const bigText = "X".repeat(50_000);
		const textDeltaEvent = {
			type: "message_update",
			message: { role: "assistant", content: [{ type: "text", text: bigText }] },
			assistantMessageEvent: {
				type: "text_delta",
				contentIndex: 0,
				delta: "hello",
				partial: { role: "assistant", content: [{ type: "text", text: bigText }] },
			},
		};
		const sanitizedText = sanitizeDisplayPiEvent(textDeltaEvent);
		expect(sanitizedText).toEqual({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "hello" },
		});
		expect(piEventToSseEvent(sanitizedText)).toEqual({ type: "text_delta", delta: "hello", contentIndex: 0 });
		// Original event stays untouched for in-worker consumers.
		expect(textDeltaEvent.message.content[0].text).toHaveLength(50_000);

		const toolDeltaEvent = {
			type: "message_update",
			message: { role: "assistant", content: [{ type: "toolCall", id: "tc-9", name: "write", arguments: { content: bigText } }] },
			assistantMessageEvent: {
				type: "toolcall_delta",
				contentIndex: 0,
				delta: "\"chunk\"",
				partial: {
					role: "assistant",
					content: [{ type: "toolCall", id: "tc-9", name: "write", arguments: { content: bigText } }],
				},
			},
		};
		const sanitizedToolDelta = sanitizeDisplayPiEvent(toolDeltaEvent);
		expect(JSON.stringify(sanitizedToolDelta).length).toBeLessThan(256);
		expect(piEventToSseEvent(sanitizedToolDelta)).toEqual({
			type: "tool_call_delta",
			toolCallId: "tc-9",
			toolName: "write",
			contentIndex: 0,
			argsDelta: "\"chunk\"",
		});

		const toolEndEvent = {
			type: "message_update",
			message: { role: "assistant", content: [{ type: "toolCall", id: "tc-9", name: "write", arguments: { path: "a.txt" } }] },
			assistantMessageEvent: {
				type: "toolcall_end",
				contentIndex: 0,
				toolCall: { type: "toolCall", id: "tc-9", name: "write", arguments: { path: "a.txt" } },
				partial: { role: "assistant", content: [{ type: "toolCall", id: "tc-9", name: "write", arguments: { path: "a.txt" } }] },
			},
		};
		const sanitizedToolEnd = sanitizeDisplayPiEvent(toolEndEvent);
		expect("partial" in (sanitizedToolEnd.assistantMessageEvent as Record<string, unknown>)).toBe(false);
		expect(piEventToSseEvent(sanitizedToolEnd)).toEqual({
			type: "tool_call_end",
			toolCallId: "tc-9",
			toolName: "write",
			contentIndex: 0,
			args: { path: "a.txt" },
		});
	});

	it("strips content array from message_end while preserving stopReason and errorMessage", () => {
		const endEvent = {
			type: "message_end",
			message: {
				role: "assistant",
				stopReason: "error",
				errorMessage: "rate limit",
				content: [{ type: "text", text: "Z".repeat(20_000) }],
			},
		};
		const sanitized = sanitizeDisplayPiEvent(endEvent);
		expect(sanitized.message).toEqual({
			role: "assistant",
			stopReason: "error",
			errorMessage: "rate limit",
		});
		expect(endEvent.message.content).toHaveLength(1);
	});
});
