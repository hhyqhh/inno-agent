import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderWithTooltipProvider as render } from "./test-utils.js";
import { QuestionDialog } from "./QuestionDialog.js";
import { AnsweredQuestionCard, CancelledQuestionCard } from "./chat/AnsweredQuestionCard.js";
import type { PendingQuestion } from "../types/chat.js";

const store = vi.hoisted(() => ({ submitQuestionResponse: vi.fn(), dismissQuestion: vi.fn() }));
vi.mock("../stores/chat-store.js", () => ({ useChatStore: { getState: () => store } }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const pending: PendingQuestion = {
	questionId: "layout",
	params: { questions: [
		{ header: "页数取舍", question: "希望如何处理页数？", options: [
			{ label: "缩减题量", description: "保持两页" },
			{ label: "保留三页", description: "答题区完整", preview: "第三页保留答题区" },
		] },
		{ header: "配套材料", question: "需要哪些配套材料？", multiSelect: true, options: [
			{ label: "参考答案", description: "包含解题过程" },
			{ label: "评分标准", description: "包含各题分值" },
		] },
	] },
};

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("uses a labelled multiline answer and keyboard-accessible question tabs", async () => {
	render(<QuestionDialog pending={pending} />);
	const prompt = document.querySelector(".inno-question-prompt");
	expect(prompt?.classList.contains("inno-markdown")).toBe(true);
	expect(prompt?.classList.contains("text-xs")).toBe(false);
	const optionRow = screen.getByRole("radio", { name: "缩减题量" }).closest("label");
	expect(optionRow?.classList.contains("inno-question-option")).toBe(true);
	expect(optionRow?.classList.contains("text-xs")).toBe(false);
	expect(optionRow?.querySelector(".inno-question-option-label.inno-markdown")).not.toBeNull();
	expect(optionRow?.querySelector(".inno-question-option-desc.inno-markdown")).not.toBeNull();
	const input = screen.getByRole("textbox", { name: "question.customAnswer" });
	expect(input.tagName).toBe("TEXTAREA");
	expect(input.getAttribute("rows")).toBe("1");
	expect((screen.getByRole("button", { name: "question.submitNext" }) as HTMLButtonElement).disabled).toBe(true);
	fireEvent.change(input, { target: { value: "保持两页，并增加一道计算题" } });
	fireEvent.keyDown(screen.getByRole("tab", { name: "页数取舍" }), { key: "ArrowRight" });
	await waitFor(() => expect(screen.getByRole("tab", { name: "配套材料" }).getAttribute("aria-selected")).toBe("true"));
	fireEvent.keyDown(screen.getByRole("tab", { name: "配套材料" }), { key: "ArrowLeft" });
	await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("保持两页，并增加一道计算题"));
	fireEvent.change(screen.getByRole("textbox"), { target: { value: " " } });
	expect((screen.getByRole("button", { name: "question.submitNext" }) as HTMLButtonElement).disabled).toBe(true);
});

it("supports single selection, deselection, and returning to a custom draft", () => {
	render(<QuestionDialog pending={pending} />);
	fireEvent.change(screen.getByRole("textbox"), { target: { value: "我的方案" } });
	const option = screen.getByRole("radio", { name: "缩减题量" }) as HTMLInputElement;
	fireEvent.click(option);
	expect(option.checked).toBe(true);
	expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(true);
	fireEvent.click(screen.getByRole("radio", { name: "保留三页" }));
	expect(option.checked).toBe(false);
	fireEvent.click(screen.getByRole("radio", { name: "保留三页" }));
	expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(false);
	fireEvent.click(screen.getByRole("button", { name: "question.submitNext" }));
	fireEvent.click(screen.getByRole("checkbox", { name: "参考答案" }));
	fireEvent.click(screen.getByRole("button", { name: "question.submit" }));
	expect(store.submitQuestionResponse).toHaveBeenCalledWith("layout", {
		answers: [
			{ questionIndex: 0, question: "希望如何处理页数？", kind: "custom", answer: "我的方案" },
			{ questionIndex: 1, question: "需要哪些配套材料？", kind: "multi", answer: null, selected: ["参考答案"] },
		], cancelled: false,
	});
});

it("keeps multiple selections and gates submission on all questions", () => {
	render(<QuestionDialog pending={pending} />);
	fireEvent.click(screen.getByRole("tab", { name: "配套材料" }));
	fireEvent.click(screen.getByRole("checkbox", { name: "参考答案" }));
	fireEvent.click(screen.getByRole("checkbox", { name: "评分标准" }));
	expect((screen.getByRole("button", { name: "question.submit" }) as HTMLButtonElement).disabled).toBe(true);
	fireEvent.click(screen.getByRole("tab", { name: "页数取舍" }));
	fireEvent.click(screen.getByRole("radio", { name: "缩减题量" }));
	fireEvent.click(screen.getByRole("button", { name: "question.submitNext" }));
	expect(screen.getAllByRole("checkbox").every((option) => (option as HTMLInputElement).checked)).toBe(true);
	fireEvent.click(screen.getByRole("checkbox", { name: "评分标准" }));
	fireEvent.click(screen.getByRole("button", { name: "question.submit" }));
	expect(store.submitQuestionResponse.mock.calls[0][1].answers).toContainEqual(expect.objectContaining({ selected: ["参考答案"] }));
});

it("can dismiss the questionnaire from the shared footer action", () => {
	render(<QuestionDialog pending={pending} />);
	fireEvent.click(screen.getByRole("button", { name: "question.chatAboutThis" }));
	expect(store.dismissQuestion).toHaveBeenCalledWith("layout");
	expect(store.submitQuestionResponse).not.toHaveBeenCalled();
});

it("keeps the code preview visible across options without previews and widens the card", () => {
	const codePending: PendingQuestion = {
		questionId: "code-preview",
		params: {
			questions: [
				{
					header: "print 输出",
					question: "下面两段 Python 代码会打印什么？",
					options: [
						{ label: "1 和 2", description: "选项 A", preview: "print(1)\nprint(2+3)" },
						{ label: "1 和 5", description: "选项 B" },
						{ label: "不确定", description: "选项 C" },
					],
				},
			],
		},
	};
	render(<QuestionDialog pending={codePending} />);
	expect(document.querySelector(".inno-question-card")?.classList.contains("max-w-[44rem]")).toBe(true);
	expect(screen.getByText(/print\(2\+3\)/)).toBeTruthy();

	// Moving focus/selection to an option without its own preview keeps the preview pane visible.
	const second = screen.getByRole("radio", { name: "1 和 5" });
	fireEvent.focus(second);
	fireEvent.click(second);
	expect(screen.getByText(/print\(2\+3\)/)).toBeTruthy();
});

it("keeps historical answers visible and read-only", () => {
	render(<AnsweredQuestionCard questionnaire={{ questions: pending.params.questions.slice(0, 1), result: {
		cancelled: false, answers: [{ questionIndex: 0, question: "希望如何处理页数？", kind: "option", answer: "保留三页" }],
	} }} />);
	expect(document.querySelector(".inno-question-card")?.classList.contains("max-w-[28rem]")).toBe(true);
	expect(screen.getByText("页数取舍").classList.contains("text-xs")).toBe(true);
	expect(screen.queryByText("1 / 1")).toBeNull();
	const prompt = document.querySelector(".inno-question-prompt");
	expect(prompt?.classList.contains("inno-markdown")).toBe(true);
	expect(prompt?.classList.contains("text-xs")).toBe(false);
	const option = screen.getByRole("radio", { name: "保留三页" }) as HTMLInputElement;
	const row = option.closest("label");
	expect(row?.classList.contains("inno-question-option")).toBe(true);
	expect(row?.classList.contains("text-xs")).toBe(false);
	expect(row?.querySelector(".inno-question-option-label.inno-markdown")).not.toBeNull();
	expect(row?.querySelector(".inno-question-option-desc.inno-markdown")).not.toBeNull();
	expect(row?.querySelector(".inno-question-indicator")?.classList.contains("bg-[var(--inno-accent)]")).toBe(true);
	expect(option.checked).toBe(true);
	expect(option.disabled).toBe(true);
});

it("keeps archived questions in switchable tabs with each question's saved selection", async () => {
	render(<AnsweredQuestionCard questionnaire={{ questions: pending.params.questions, result: {
		cancelled: false, answers: [
			{ questionIndex: 0, question: "希望如何处理页数？", kind: "option", answer: "保留三页" },
			{ questionIndex: 1, question: "需要哪些配套材料？", kind: "multi", answer: null, selected: ["参考答案", "评分标准"] },
		],
	} }} />);
	expect(screen.getAllByRole("tab")).toHaveLength(2);
	expect(screen.queryByRole("checkbox")).toBeNull();
	fireEvent.click(screen.getByRole("tab", { name: "配套材料" }));
	expect(screen.queryByRole("radio")).toBeNull();
	expect(screen.getAllByRole("checkbox").every((option) => (option as HTMLInputElement).checked && (option as HTMLInputElement).disabled)).toBe(true);
	fireEvent.keyDown(screen.getByRole("tab", { name: "配套材料" }), { key: "ArrowLeft" });
	await waitFor(() => expect((screen.getByRole("radio", { name: "保留三页" }) as HTMLInputElement).checked).toBe(true));
	expect(screen.queryByRole("textbox")).toBeNull();
	expect(screen.queryByRole("button", { name: "question.submit" })).toBeNull();
});

it("shows a saved custom answer only on its archived question tab", () => {
	render(<AnsweredQuestionCard questionnaire={{ questions: pending.params.questions, result: {
		cancelled: false, answers: [
			{ questionIndex: 0, question: "希望如何处理页数？", kind: "option", answer: "缩减题量" },
			{ questionIndex: 1, question: "需要哪些配套材料？", kind: "custom", answer: "附一份学生版" },
		],
	} }} />);
	expect(screen.queryByText("附一份学生版")).toBeNull();
	fireEvent.click(screen.getByRole("tab", { name: "配套材料" }));
	expect(screen.getByText("附一份学生版")).not.toBeNull();
	fireEvent.click(screen.getByRole("tab", { name: "页数取舍" }));
	expect(screen.queryByText("附一份学生版")).toBeNull();
});

it("collapses into a compact single-header summary when collapsible is enabled and expands cleanly on click", () => {
	const questionnaire = { questions: pending.params.questions, result: {
		cancelled: false, answers: [
			{ questionIndex: 0, question: "希望如何处理页数？", kind: "option" as const, answer: "保留三页" },
			{ questionIndex: 1, question: "需要哪些配套材料？", kind: "multi" as const, answer: null, selected: ["参考答案", "评分标准"] },
		],
	} };
	const view = render(<AnsweredQuestionCard collapsible autoCollapse={false} restored questionnaire={questionnaire} />);
	// Expanded state shows a single unified header (no stacked summary bar).
	expect(document.querySelectorAll(".inno-question-card-header")).toHaveLength(1);
	const collapseBtn = screen.getByRole("button", { name: "question.collapse" });
	expect(collapseBtn.getAttribute("aria-expanded")).toBe("true");
	expect((screen.getByRole("radio", { name: "保留三页" }) as HTMLInputElement).disabled).toBe(true);

	// Auto-collapses once streaming output settles into Option A title-only summary + count badge.
	view.rerender(<AnsweredQuestionCard collapsible autoCollapse restored questionnaire={questionnaire} />);
	expect(document.querySelectorAll(".inno-question-card-header")).toHaveLength(0);
	expect(document.querySelector(".inno-ui-collapsible")?.getAttribute("data-state")).toBe("closed");
	const expandBtn = screen.getByRole("button", { name: /页数取舍.*配套材料.*question.questionCount/ });
	expect(expandBtn.getAttribute("aria-expanded")).toBe("false");
	expect(expandBtn.textContent).not.toContain("保留三页");

	fireEvent.click(expandBtn);
	expect(document.querySelectorAll(".inno-question-card-header")).toHaveLength(1);
	expect(screen.getByRole("button", { name: "question.collapse" }).getAttribute("aria-expanded")).toBe("true");
	expect((screen.getByRole("radio", { name: "保留三页" }) as HTMLInputElement).disabled).toBe(true);

	// Multi-question expanded header matches single-question layout with right-side 1/2 index tabs.
	const header = document.querySelector(".inno-question-card-header")!;
	expect(header.textContent).toContain("页数取舍");
	expect(header.textContent).not.toContain("配套材料");
	expect(header.textContent).not.toContain("1 / 2");
	const tab0 = screen.getByRole("tab", { name: "页数取舍" });
	const tab1 = screen.getByRole("tab", { name: "配套材料" });
	expect(tab0.textContent).toBe("1");
	expect(tab1.textContent).toBe("2");
	fireEvent.click(tab1);
	expect(header.textContent).toContain("配套材料");
	expect(header.textContent).not.toContain("页数取舍");

	// Clicking the right-side status badge or title area collapses the multi-question card.
	fireEvent.click(screen.getByText("question.submitted"));
	expect(document.querySelector(".inno-ui-collapsible")?.getAttribute("data-state")).toBe("closed");
});

it("uses the full header bar as the collapse target for single-question cards and hides question count", () => {
	render(<AnsweredQuestionCard collapsible autoCollapse={false} questionnaire={{
		questions: pending.params.questions.slice(0, 1),
		result: { cancelled: false, answers: [{ questionIndex: 0, question: "希望如何处理页数？", kind: "option", answer: "保留三页" }] },
	}} />);
	const fullHeaderBtn = screen.getByRole("button", { name: "question.collapse" });
	expect(fullHeaderBtn.className).toContain("w-full");
	expect(fullHeaderBtn.textContent).toContain("页数取舍");
	expect(fullHeaderBtn.textContent).toContain("question.answered");
	fireEvent.click(fullHeaderBtn);
	expect(document.querySelector(".inno-ui-collapsible")?.getAttribute("data-state")).toBe("closed");
	const collapsedBtn = screen.getByRole("button", { name: /页数取舍：保留三页/ });
	expect(collapsedBtn.getAttribute("aria-expanded")).toBe("false");
	expect(collapsedBtn.textContent).not.toContain("question.questionCount");
});

it("annotates multiple questions on cancelled question cards and collapses without duplicate headers", () => {
	render(<CancelledQuestionCard question={{ questionId: "cancelled-multi", params: pending.params, createdAt: "2026-11-29T11:00:00.000Z" }} />);
	const toggle = screen.getByRole("button", { name: /页数取舍.*配套材料.*question.cancelled/ });
	expect(toggle.textContent).toContain("question.questionCount");
	expect(toggle.getAttribute("aria-expanded")).toBe("false");
	fireEvent.click(toggle);
	expect(document.querySelectorAll(".inno-question-card-header")).toHaveLength(1);
	expect(document.querySelector(".inno-question-prompt.inno-markdown")).not.toBeNull();
	expect(document.querySelector(".inno-question-option-label.inno-markdown")).not.toBeNull();
	expect(document.querySelector(".inno-question-option-desc.inno-markdown")).not.toBeNull();
});

it("keeps embedded cancelled cards on live question markdown classes without .inno-question-card", () => {
	render(<AnsweredQuestionCard questionnaire={{ questions: pending.params.questions.slice(0, 1), result: { cancelled: true, answers: [] } }} />);
	expect(document.querySelector(".inno-question-card")).toBeNull();
	expect(document.querySelector(".inno-question-prompt.inno-markdown")?.classList.contains("text-xs")).toBe(false);
	expect(document.querySelector(".inno-question-option-label.inno-markdown")).not.toBeNull();
	expect(document.querySelector(".inno-question-option-desc.inno-markdown")).not.toBeNull();
});
