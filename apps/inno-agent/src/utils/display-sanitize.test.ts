import { describe, expect, it } from "vitest";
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
});
