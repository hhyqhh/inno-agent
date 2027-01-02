import { describe, expect, it } from "vitest";
import { normalizePiEvent, piEventToChannelStreamEvent } from "./turn-events.js";
import { createIdleAgentExecutor } from "./executor.js";

describe("turn-events", () => {
	it("normalizes PI text and tool events into canonical turn events", () => {
		expect(
			normalizePiEvent({
				type: "message_update",
				assistantMessageEvent: { type: "text_delta", delta: "hi", contentIndex: 0 },
			}),
		).toEqual({ type: "text_delta", delta: "hi", contentIndex: 0 });

		expect(
			normalizePiEvent({
				type: "tool_execution_start",
				toolCallId: "c1",
				toolName: "read",
				args: { path: "a.md" },
			}),
		).toEqual({ type: "tool_start", toolCallId: "c1", toolName: "read", args: { path: "a.md" } });
	});

	it("projects PI events to IM channel stream events", () => {
		expect(
			piEventToChannelStreamEvent({
				type: "message_update",
				assistantMessageEvent: { type: "text_delta", delta: "hello" },
			}),
		).toEqual({ type: "text_delta", delta: "hello" });

		expect(
			piEventToChannelStreamEvent({
				type: "tool_execution_end",
				toolCallId: "c1",
				toolName: "read",
				isError: false,
				result: "ok",
			}),
		).toEqual({ type: "tool_end", toolCallId: "c1", toolName: "read", isError: false, summary: "ok" });
	});
});

describe("AgentExecutor", () => {
	it("exposes worker-pool mode and tracks quiesced sessions on the idle placeholder", async () => {
		const executor = createIdleAgentExecutor();
		expect(executor.mode).toBe("worker-pool");
		await executor.quiesceSession("s1.jsonl");
		expect(executor.isSessionQuiesced("s1.jsonl")).toBe(true);
		expect(() => executor.runPromptInSession("/tmp/s1.jsonl", "hi")).toThrow(/not initialized/i);
		executor.resumeSession("s1.jsonl");
		expect(executor.isSessionQuiesced("s1.jsonl")).toBe(false);
	});
});
