import { describe, expect, it } from "vitest";
import {
	LLMReplyLoopGuard,
	LOOP_WINDOW,
	llmReplyLoopMessage,
	runOnWords,
} from "./llm-reply-loop-guard.js";

function thinkingEvent(delta: string) {
	return { type: "thinking_delta", contentIndex: 0, delta, partial: {} as never } as const;
}

function textEvent(delta: string) {
	return { type: "text_delta", contentIndex: 0, delta, partial: {} as never } as const;
}

describe("LLMReplyLoopGuard", () => {
	it("trips on repetitive reasoning sentences and produces a concise diagnostic", () => {
		const guard = new LLMReplyLoopGuard();
		const phrases = ["Now.", "Writing.", "Let me write.", "Go."];
		let trip = undefined;
		for (let i = 0; i < LOOP_WINDOW + 10; i++) {
			trip = guard.feed(thinkingEvent(`${phrases[i % phrases.length]} `));
			if (trip) break;
		}
		expect(trip).toBeDefined();
		expect(trip?.reasoning).toBe(true);
		expect(trip?.runOn).toBe(false);
		expect(trip?.window).toBe(LOOP_WINDOW);
		expect(guard.spoke).toBe(false);
		const msg = llmReplyLoopMessage(trip!);
		expect(msg).toContain("reasoning");
		expect(msg).toContain("stuck in a loop");
	});

	it("trips on repetitive Chinese text lines", () => {
		const guard = new LLMReplyLoopGuard();
		let trip = undefined;
		for (let i = 0; i < LOOP_WINDOW + 5; i++) {
			trip = guard.feed(textEvent("好的，我现在开始写。\n"));
			if (trip) break;
		}
		expect(trip).toBeDefined();
		expect(trip?.reasoning).toBe(false);
		expect(trip?.runOn).toBe(false);
		expect(guard.spoke).toBe(true);
	});

	it("trips on unbroken run-on word loops", () => {
		const guard = new LLMReplyLoopGuard();
		const chunk = "mcp ".repeat(1100); // > 4096 chars
		let trip = undefined;
		for (let i = 0; i < 4; i++) {
			trip = guard.feed(textEvent(chunk));
			if (trip) break;
		}
		expect(trip).toBeDefined();
		expect(trip?.runOn).toBe(true);
		expect(trip?.units[0]).toContain("mcp");
	});

	it("does not trip on diverse normal lines or numeric tables", () => {
		const guard = new LLMReplyLoopGuard();
		for (let i = 0; i < LOOP_WINDOW + 50; i++) {
			const trip = guard.feed(textEvent(`Step ${i}: processing unique record alpha_${i} beta_${i * 7}.\n`));
			expect(trip).toBeUndefined();
		}
		const numericGuard = new LLMReplyLoopGuard();
		for (let i = 0; i < LOOP_WINDOW + 50; i++) {
			expect(numericGuard.feed(textEvent("0xdeadbeef 12345 67890\n"))).toBeUndefined();
		}
	});

	it("runOnWords detects repeated punctuation marks and ignores varied prose", () => {
		expect(runOnWords(">>>".repeat(100))).toBeDefined();
		expect(runOnWords("The quick brown fox jumps over the lazy dog while testing unique tokens 1 2 3 4 5 6 7 8 9 10")).toBeUndefined();
	});
});
