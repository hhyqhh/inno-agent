// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../types/chat.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { MessageBubble } from "./MessageBubble.js";
import { findConversationDisclosureAnchorTarget } from "./chat-scroll.js";
import { SteerBubbleCard } from "./TraceTimelinePrimitives.js";

afterEach(cleanup);

const paragraph = "这是一段会自动换行的消息。".repeat(48);

describe("sent user text previews", () => {
	it.each([paragraph, "一\n二\n三\n四"])("toggles the preview and keeps the original text for editing (%#)", (content) => {
		const message: ChatMessage = { role: "user", content, timestamp: 1, entryId: "sent" };
		const onEdit = vi.fn();
		render(<div data-conversation-content><MessageBubble message={message} onEdit={onEdit} /></div>);
		const more = screen.getByRole("button", { name: "更多", expanded: false });
		expect(findConversationDisclosureAnchorTarget(more)).toBe(more.closest(".inno-user-message"));
		const body = document.getElementById(more.getAttribute("aria-controls")!)!;
		expect(body.classList.contains("line-clamp-3")).toBe(true);
		fireEvent.click(more);
		expect(body.classList.contains("line-clamp-3")).toBe(false);
		expect(body.textContent).toBe(content);
		fireEvent.click(screen.getByRole("button", { name: "收起", expanded: true }));
		expect(body.classList.contains("line-clamp-3")).toBe(true);
		fireEvent.click(screen.getByRole("button", { name: "再次编辑" }));
		expect(onEdit).toHaveBeenCalledWith(message);
	});

	it("keeps images and file controls outside the collapsed text", () => {
		const file = { path: "notes.pdf", source: "workspace", kind: "pdf" } as const;
		const onOpen = vi.fn();
		render(<MessageBubble onOpenAttachment={onOpen} message={{
			role: "user", timestamp: 1, content: paragraph,
			images: [{ previewUrl: "blob:photo", mimeType: "image/png" }],
			attachments: { loose: [file], bindings: [] },
		}} />);
		const more = screen.getByRole("button", { name: "更多" });
		const preview = document.getElementById(more.getAttribute("aria-controls")!)!;
		expect(within(preview).queryByRole("img")).toBeNull();
		const chip = screen.getByRole("button", { name: /notes/ });
		expect(preview.contains(chip)).toBe(false);
		fireEvent.click(chip);
		expect(onOpen).toHaveBeenCalledWith(file);
	});

	it("folds an in-turn user message too", () => {
		render(<SteerBubbleCard step={{ id: "s", kind: "steer", status: "completed", title: "追问", text: paragraph }} isPending={false} />);
		expect(screen.getByRole("button", { name: "更多", expanded: false })).toBeTruthy();
	});

	it("leaves short messages, compact skill commands and scheduler summaries alone", () => {
		const skill = '<skill name="pdf" location="/tmp/SKILL.md">\n' + paragraph + '\n</skill>\n\n阅读';
		render(<>
			<MessageBubble message={{ role: "user", content: "短消息", timestamp: 1 }} />
			<MessageBubble message={{ role: "user", content: skill, timestamp: 2 }} />
			<MessageBubble message={{ role: "user", content: "任务标题\n" + paragraph, timestamp: 3, channel: "scheduler" }} />
		</>);
		expect(screen.getByText("短消息")).toBeTruthy();
		expect(screen.getByText("任务标题")).toBeTruthy();
		expect(screen.getByText("阅读")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "更多" })).toBeNull();
	});
});
