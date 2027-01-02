// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { afterEach, describe, expect, it, vi } from "vitest";

const i18n = vi.hoisted(() => ({ language: undefined as string | undefined }));
vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		i18n,
		t: (key: string) => key === "chat.editAndResend" ? "Edit and resend" : key,
	}),
}));

import type { ChatMessage } from "../../types/chat.js";
import { clearNotices, NoticeHost } from "../ui/NoticeHost.js";
import { MessageBubble } from "./MessageBubble.js";

afterEach(() => {
	cleanup();
	clearNotices();
});

const plainUserMessage: ChatMessage = {
	role: "user",
	content: "teh quadratic formula",
	timestamp: 1,
	channel: "web",
	entryId: "user-entry",
};

describe("MessageBubble edit and resend", () => {
	it("shares the history date formatter across rows and refreshes it when language changes", () => {
		const timestamp = new Date(2010, 6, 13, 22, 35).getTime();
		const format = vi.spyOn(Intl, "DateTimeFormat");
		const rows = () => Array.from({ length: 16 }, (_, index) => (
			<MessageBubble key={index} message={{ ...plainUserMessage, timestamp: timestamp + index }} />
		));
		try {
			i18n.language = "en-US";
			const view = render(<>{rows()}</>);
			expect(view.container.querySelector("time")?.textContent).toContain("Jul 13, 2010");
			expect(format.mock.calls.length).toBe(1);
			i18n.language = "zh-CN";
			view.rerender(<>{rows()}</>);
			expect(view.container.querySelector("time")?.textContent).toContain("2010年7月13日");
			expect(format.mock.calls.length).toBe(2);
		} finally {
			format.mockRestore();
			i18n.language = undefined;
		}
	});

	it("opens attached images in the shared fullscreen viewer and closes with Escape", () => {
		const { container } = render(<MessageBubble message={{ ...plainUserMessage, images: [{ previewUrl: "data:image/png;base64,AA==", mimeType: "image/png" }] }} />);
		fireEvent.click(container.querySelector('img[alt="attached"]')!);
		const dialog = screen.getByRole("dialog", { name: "markdown.imagePreview" });
		expect(dialog.querySelector(".inno-fullscreen-image img")?.getAttribute("src")).toBe("data:image/png;base64,AA==");
		expect(dialog.querySelector('button[aria-label="markdown.exitFullscreen"]')).not.toBeNull();
		fireEvent.keyDown(document, { key: "Escape" });
		expect(screen.queryByRole("dialog")).toBeNull();
	});
	it("offers a plain Web user message for editing", () => {
		const onEdit = vi.fn();
		render(<MessageBubble message={plainUserMessage} onEdit={onEdit} />);

		fireEvent.click(screen.getByRole("button", { name: "Edit and resend" }));

		expect(onEdit).toHaveBeenCalledWith(plainUserMessage);
	});

	it("offers a file message for editing", () => {
		const message: ChatMessage = {
			...plainUserMessage,
			attachments: {
				bindings: [],
				loose: [{ path: "question.pdf", kind: "pdf", source: "workspace" }],
			},
		};

		const onEdit = vi.fn();
		render(<MessageBubble message={message} onEdit={onEdit} />);

		fireEvent.click(screen.getByRole("button", { name: "Edit and resend" }));
		expect(onEdit).toHaveBeenCalledWith(message);
	});

	it("offers an expanded skill message for editing", () => {
		const message: ChatMessage = {
			...plainUserMessage,
			content: '<skill name="lesson-plan" location="/tmp/lesson-plan/SKILL.md">\n# Lesson Plan\n</skill>',
		};
		const onEdit = vi.fn();
		render(<MessageBubble message={message} onEdit={onEdit} />);

		fireEvent.click(screen.getByRole("button", { name: "Edit and resend" }));
		expect(onEdit).toHaveBeenCalledWith(message);
	});

	it("does not offer editing for a transient message without a persisted entry id", () => {
		const { entryId: _entryId, ...message } = plainUserMessage;

		render(<MessageBubble message={message} onEdit={vi.fn()} />);

		expect(screen.queryByRole("button", { name: "Edit and resend" })).toBeNull();
	});

	it("shows the sent-message time and copies the original content", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		const previousClipboard = navigator.clipboard;
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText },
		});

		try {
			const now = new Date();
			const timestamp = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 22, 35).getTime();
			render(<><NoticeHost /><MessageBubble message={{ ...plainUserMessage, timestamp }} /></>);

			expect(screen.getByText("22:35")).toBeTruthy();
			fireEvent.click(screen.getByRole("button", { name: "common.copy" }));

			await waitFor(() => {
				expect(writeText).toHaveBeenCalledWith(plainUserMessage.content);
			});
			expect(await screen.findByText("common.copiedToClipboard")).toBeTruthy();
			writeText.mockRejectedValueOnce(new Error("clipboard denied"));
			fireEvent.click(screen.getByRole("button", { name: "common.copied" }));
			expect(await screen.findByText("common.copyFailed")).toBeTruthy();
			expect(screen.queryByText("common.copiedToClipboard")).toBeNull();
		} finally {
			Object.defineProperty(navigator, "clipboard", {
				configurable: true,
				value: previousClipboard,
			});
		}
	});

	it("shows copy, time, and retry actions for the last assistant message", () => {
		const onRetry = vi.fn();
		const now = new Date();
		const timestamp = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 22, 35).getTime();
		render(
			<MessageBubble
				message={{ role: "assistant", content: "answer", timestamp }}
				showRetry
				onRetry={onRetry}
			/>,
		);

		expect(screen.getByText("22:35")).toBeTruthy();
		expect(screen.getByRole("button", { name: "common.copy" })).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "chat.retryLast" }));
		expect(onRetry).toHaveBeenCalledTimes(1);
	});

	it("renders compaction notifications as a centered divider with elapsed duration even when legacy traces are present", () => {
		const { container } = render(
			<MessageBubble
				message={{
					role: "assistant",
					content: "上下文压缩完成：约 121,208 → 37,327 tokens。",
					timestamp: 1_700_000_011_000,
					notificationKind: "compaction",
					traceStartedAt: new Date(1_700_000_000_000).toISOString(),
					traceFinishedAt: new Date(1_700_000_011_000).toISOString(),
					trace: [
						{ id: "skill:loaded", kind: "skill", status: "completed", title: "已预载 5 个技能", skillState: "loaded" },
						{ id: "sys:1", kind: "system", status: "completed", title: "上下文整理完成", eventType: "compaction_end", eventDetail: { aborted: false } },
					],
				}}
				showRetry
				onRetry={vi.fn()}
			/>,
		);
		const status = container.querySelector(".inno-compaction-divider[role='status']");
		expect(status).not.toBeNull();
		expect(status?.textContent).toContain("上下文压缩完成：约 121,208 → 37,327 tokens");
		expect(status?.textContent).toContain("chat.trace.durationSeconds");
		expect(status?.querySelector(".inno-compaction-pill")).toBeNull();
		expect(status?.querySelector("[aria-hidden='true']")).toBeNull();
		expect(screen.queryByRole("button", { name: "common.copy" })).toBeNull();
		expect(screen.queryByRole("button", { name: "chat.retryLast" })).toBeNull();
	});

	it("hides preloaded skill count when hidePreloadedSkills is enabled while keeping invoked skills", () => {
		render(
			<MessageBubble
				message={{
					role: "assistant",
					content: "done",
					timestamp: 1,
					trace: [
						{ id: "skill:loaded", kind: "skill", status: "completed", title: "已预载 5 个技能", skillState: "loaded" },
						{ id: "skill:docs:1", kind: "skill", status: "completed", title: "已载入技能 · docs", skillName: "docs", skillState: "expanded" },
					],
				}}
				hidePreloadedSkills
			/>,
		);
		expect(screen.queryByText("已预载 5 个技能")).toBeNull();
		expect(screen.getByText("done")).toBeTruthy();
	});

	it("renders a centered modelSwitch divider above a user bubble", () => {
		const { container } = render(
			<MessageBubble
				message={{
					...plainUserMessage,
					modelSwitch: {
						fromProvider: "deepseek",
						fromModelId: "deepseek-flash",
						fromThinkingLevel: "medium",
						toProvider: "anthropic",
						toModelId: "claude-sonnet",
						toThinkingLevel: "high",
					},
				}}
				availableModels={[
					{ provider: "deepseek", id: "deepseek-flash", name: "DeepSeek Flash", reasoning: true, thinkingLevels: ["off", "medium", "high"], input: ["text"], contextWindow: 128_000, maxTokens: 8192 },
					{ provider: "anthropic", id: "claude-sonnet", name: "Claude Sonnet 4", reasoning: true, thinkingLevels: ["off", "medium", "high"], input: ["text"], contextWindow: 200_000, maxTokens: 8192 },
				]}
			/>,
		);
		const divider = container.querySelector(".inno-compaction-divider[role='status']");
		expect(divider).not.toBeNull();
		expect(divider?.textContent).toContain("→");
		expect(divider?.querySelector(".inno-compaction-pill")).toBeNull();
		expect(divider?.querySelector("[aria-hidden='true']")).toBeNull();
	});
});
