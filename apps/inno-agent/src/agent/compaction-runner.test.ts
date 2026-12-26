import type { AgentSession, CompactionResult } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import { formatCompactionNotification, runManualCompactionWithDeps } from "./compaction-runner.js";
import { createPromptQueue } from "./prompt-queue.js";

describe("compaction-runner", () => {
	it("formats compaction summaries with or without token counts and duration", () => {
		expect(formatCompactionNotification(undefined)).toBe("上下文压缩完成。");
		expect(formatCompactionNotification(undefined, 11_200)).toBe("上下文压缩完成 · 11 秒");
		expect(
			formatCompactionNotification({
				summary: "s",
				firstKeptEntryId: "e1",
				tokensBefore: 120_000,
				estimatedTokensAfter: 18_500,
			}),
		).toBe("上下文压缩完成：约 120,000 → 18,500 tokens。");
		expect(
			formatCompactionNotification(
				{
					summary: "s",
					firstKeptEntryId: "e1",
					tokensBefore: 121_208,
					estimatedTokensAfter: 37_327,
				},
				11_000,
			),
		).toBe("上下文压缩完成：约 121,208 → 37,327 tokens · 11 秒");
	});

	it("switches session, compacts, appends notification, and finalizes inside the queue slot", async () => {
		const queue = createPromptQueue();
		const result: CompactionResult = {
			summary: "summary",
			firstKeptEntryId: "e1",
			tokensBefore: 200_000,
			estimatedTokensAfter: 30_000,
		};
		const session = {
			subscribe: vi.fn(() => () => {}),
			compact: vi.fn(async () => result),
			prompt: vi.fn(),
		} as unknown as AgentSession;

		let activeToken: string | null = null;
		const appendAssistantNotification = vi.fn();
		const onFinish = vi.fn();
		const onStart = vi.fn();
		const switchToSession = vi.fn(async () => {});

		const text = await runManualCompactionWithDeps(
			{
				enqueue: queue.enqueue,
				switchToSession,
				getSession: () => session,
				getConfig: () => null,
				notifyPromptEvent: vi.fn(),
				appendAssistantNotification,
				setActivePromptToken: (t) => { activeToken = t; },
				clearActivePromptTokenIfMatches: (t) => { if (activeToken === t) activeToken = null; },
				isSmartCompactActive: () => false,
			},
			"/tmp/s1.jsonl",
			vi.fn(),
			{
				token: "turn-1",
				onStart,
				onFinish,
				onFinalizeFailure: vi.fn(),
			},
		);

		expect(switchToSession).toHaveBeenCalledExactlyOnceWith("/tmp/s1.jsonl", { cwdOverride: undefined });
		expect(onStart).toHaveBeenCalledOnce();
		expect(text).toContain("200,000 → 30,000");
		expect(appendAssistantNotification).toHaveBeenCalledExactlyOnceWith(text, "compaction");
		expect(onFinish).toHaveBeenCalledWith({ type: "completed", fullText: text });
		expect(activeToken).toBeNull();
	});

	it("skips compaction when lifecycle.shouldStart returns false", async () => {
		const queue = createPromptQueue();
		const onFinish = vi.fn();
		const getSession = vi.fn();

		const text = await runManualCompactionWithDeps(
			{
				enqueue: queue.enqueue,
				switchToSession: vi.fn(async () => {}),
				getSession: getSession as unknown as () => AgentSession,
				getConfig: () => null,
				notifyPromptEvent: vi.fn(),
				appendAssistantNotification: vi.fn(),
				setActivePromptToken: vi.fn(),
				clearActivePromptTokenIfMatches: vi.fn(),
			},
			"/tmp/s1.jsonl",
			vi.fn(),
			{
				token: "turn-cancelled",
				shouldStart: () => false,
				onFinish,
				onFinalizeFailure: vi.fn(),
			},
		);

		expect(text).toBe("");
		expect(getSession).not.toHaveBeenCalled();
		expect(onFinish).toHaveBeenCalledWith({ type: "aborted", reason: "cancelled_before_start", fullText: "" });
	});
});
