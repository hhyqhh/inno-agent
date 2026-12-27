import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import {
	filterModelContextMessages,
	isIsolatedHookSystemMessage,
	registerHookContextIsolation,
	sendIsolatedHookSystemMessage,
} from "./hook-context-isolation.js";

describe("hook systemMessage isolation", () => {
	it("identifies isolated hook custom messages and internal background receipts", () => {
		expect(
			isIsolatedHookSystemMessage({
				role: "custom",
				customType: "inno:hook:preflight",
				content: "[Hook] Preflight warning",
				display: true,
			}),
		).toBe(true);

		expect(
			isIsolatedHookSystemMessage({
				role: "custom",
				customType: "my-extension-banner",
				content: "Banner",
				display: true,
				details: { isolateFromModelContext: true },
			}),
		).toBe(true);

		expect(
			isIsolatedHookSystemMessage({
				role: "assistant",
				api: "inno-background",
				provider: "inno",
				model: "compaction",
				content: [{ type: "text", text: "上下文压缩完成" }],
			}),
		).toBe(true);

		expect(
			isIsolatedHookSystemMessage({
				role: "assistant",
				api: "inno-background",
				provider: "inno",
				model: "scheduler",
				content: [{ type: "text", text: "定时复习提醒" }],
			}),
		).toBe(true);

		// User-triggered btw bring-back notes stay visible in model context.
		expect(
			isIsolatedHookSystemMessage({
				role: "assistant",
				api: "inno-background",
				provider: "inno",
				model: "btw",
				content: [{ type: "text", text: "📌 旁注问答" }],
			}),
		).toBe(false);

		expect(
			isIsolatedHookSystemMessage({
				role: "user",
				content: "Hello",
			}),
		).toBe(false);
	});

	it("preserves original array reference when no isolated messages exist and strips them otherwise", () => {
		const clean = [{ role: "user", content: "q1" }, { role: "assistant", content: [] }];
		expect(filterModelContextMessages(clean)).toBe(clean);

		const mixed = [
			clean[0],
			{
				role: "custom",
				customType: "inno:hook:quota",
				content: "UI only",
				display: true,
			},
			clean[1],
		];
		expect(filterModelContextMessages(mixed)).toEqual([clean[0], clean[1]]);
	});

	it("registers context hook filtering and sends display-only hook system messages", async () => {
		const handlers: Record<string, (event: { messages: unknown[] }) => unknown> = {};
		const sendMessage = vi.fn();
		const pi = {
			on: vi.fn((name: string, fn: (event: { messages: unknown[] }) => unknown) => {
				handlers[name] = fn;
			}),
			sendMessage,
		} as unknown as ExtensionAPI;

		registerHookContextIsolation(pi);
		sendIsolatedHookSystemMessage(pi, "banner", "Saved checkpoint");

		expect(sendMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				customType: "inno:hook:banner",
				content: "Saved checkpoint",
				display: true,
				details: expect.objectContaining({
					isolateFromModelContext: true,
					hookSystemMessage: true,
				}),
			}),
			{ triggerTurn: false },
		);

		const sentMessage = { role: "custom", ...sendMessage.mock.calls[0][0] };
		const keep = { role: "user", content: "Hi" };
		expect(handlers.context({ messages: [keep, sentMessage] })).toEqual({ messages: [keep] });
		expect(handlers.context({ messages: [keep] })).toBeUndefined();
	});
});
