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

it("keeps multiple selections and gates submission on all questions", async () => {
	render(<QuestionDialog pending={pending} />);
	fireEvent.click(screen.getByRole("tab", { name: "配套材料" }));
	fireEvent.click(screen.getByRole("checkbox", { name: "参考答案" }));
	fireEvent.click(screen.getByRole("checkbox", { name: "评分标准" }));
	// With question 1 still blank, the primary action routes back instead of submitting.
	fireEvent.click(screen.getByRole("button", { name: "question.goBackToBlank" }));
	await waitFor(() => expect(screen.getByRole("radio", { name: "缩减题量" })).toBeTruthy());
	fireEvent.click(screen.getByRole("radio", { name: "缩减题量" }));
	expect((screen.getByRole("button", { name: "question.submit" }) as HTMLButtonElement).disabled).toBe(false);
	fireEvent.click(screen.getByRole("tab", { name: "配套材料" }));
	await waitFor(() => expect(screen.getAllByRole("checkbox").every((option) => (option as HTMLInputElement).checked)).toBe(true));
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
	expect(document.querySelector("pre")?.textContent).toMatch(/print\(2\+3\)/);

	// Moving focus/selection to an option without its own preview keeps the preview pane visible.
	const second = screen.getByRole("radio", { name: "1 和 5" });
	fireEvent.focus(second);
	fireEvent.click(second);
	expect(document.querySelector("pre")?.textContent).toMatch(/print\(2\+3\)/);
});

it("keeps historical answers visible and read-only", () => {
	render(<AnsweredQuestionCard questionnaire={{ questions: pending.params.questions.slice(0, 1), result: {
		cancelled: false, answers: [{ questionIndex: 0, question: "希望如何处理页数？", kind: "option", answer: "保留三页" }],
	} }} />);
	expect(document.querySelector(".inno-question-card")?.classList.contains("max-w-[28rem]")).toBe(true);
	expect(screen.getByText("页数取舍").classList.contains("text-inno-caption")).toBe(true);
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

it("defaults 2-3 question archived cards to expanded per-question details and collapses cleanly", () => {
	const questionnaire = { questions: pending.params.questions, result: {
		cancelled: false, answers: [
			{ questionIndex: 0, question: "希望如何处理页数？", kind: "option" as const, answer: "保留三页" },
			{ questionIndex: 1, question: "需要哪些配套材料？", kind: "multi" as const, answer: null, selected: ["参考答案", "评分标准"] },
		],
	} };
	const view = render(<AnsweredQuestionCard collapsible autoCollapse={false} restored questionnaire={questionnaire} />);
	// 2-3 question submissions open immediately into a single header + expandable archive entries.
	expect(document.querySelectorAll(".inno-question-card-header")).toHaveLength(1);
	const collapseBtn = screen.getByRole("button", { name: "question.collapse" });
	expect(collapseBtn.getAttribute("aria-expanded")).toBe("true");
	expect(screen.getByText("保留三页")).toBeTruthy();
	expect(screen.queryByText("其他选项")).toBeNull();

	// Expanding an entry reveals its prompt and full read-only option list.
	const firstEntry = screen.getByRole("button", { name: /页数取舍.*保留三页/ });
	const secondEntry = screen.getByRole("button", { name: /配套材料.*参考答案、评分标准/ });
	fireEvent.click(firstEntry);
	expect(firstEntry.getAttribute("aria-expanded")).toBe("true");
	expect(screen.getByText("答题区完整")).toBeTruthy();
	expect(screen.getByText("保持两页")).toBeTruthy();
	expect((screen.getByRole("radio", { name: "保留三页" }) as HTMLInputElement).checked).toBe(true);
	expect((screen.getByRole("radio", { name: "缩减题量" }) as HTMLInputElement).disabled).toBe(true);
	expect((screen.getByRole("radio", { name: "缩减题量" }) as HTMLInputElement).checked).toBe(false);
	expect(screen.queryByText("question.otherOptions")).toBeNull();

	// Accordion behavior: expanding the second entry collapses the first.
	fireEvent.click(secondEntry);
	expect(firstEntry.getAttribute("aria-expanded")).toBe("false");
	expect(secondEntry.getAttribute("aria-expanded")).toBe("true");

	// Once the turn finishes streaming, 2-3 question cards auto-collapse into the answer-excerpt summary bar.
	view.rerender(<AnsweredQuestionCard collapsible autoCollapse restored questionnaire={questionnaire} />);
	expect(document.querySelectorAll(".inno-question-card-header")).toHaveLength(0);
	expect(document.querySelector(".inno-ui-collapsible")?.getAttribute("data-state")).toBe("closed");
	const expandBtn = screen.getByRole("button", { name: /保留三页.*参考答案、评分标准.*question\.submitted · question\.questionCount/ });
	expect(expandBtn.getAttribute("aria-expanded")).toBe("false");

	// Re-expanding and manually collapsing both work after auto-collapse.
	fireEvent.click(expandBtn);
	expect(document.querySelectorAll(".inno-question-card-header")).toHaveLength(1);
	fireEvent.click(screen.getByRole("button", { name: "question.collapse" }));
	expect(document.querySelectorAll(".inno-question-card-header")).toHaveLength(0);
});

it("defaults 1-question and 4-question archived cards to collapsed and avoids repeating the answer when expanded", () => {
	const singleView = render(<AnsweredQuestionCard collapsible autoCollapse={false} questionnaire={{
		questions: pending.params.questions.slice(0, 1),
		result: { cancelled: false, answers: [{ questionIndex: 0, question: "希望如何处理页数？", kind: "option", answer: "保留三页" }] },
	}} />);
	expect(document.querySelector(".inno-ui-collapsible")).toBeNull();
	const collapsedBtn = screen.getByRole("button", { name: /页数取舍：保留三页/ });
	expect(collapsedBtn.getAttribute("aria-expanded")).toBe("false");
	expect(collapsedBtn.textContent).not.toContain("question.questionCount");

	fireEvent.click(collapsedBtn);
	const fullHeaderBtn = screen.getByRole("button", { name: "question.collapse" });
	expect(fullHeaderBtn.className).toContain("w-full");
	expect(fullHeaderBtn.textContent).toContain("页数取舍");
	expect(fullHeaderBtn.textContent).toContain("question.answered");
	// Expanded header converges and does not repeat the selected option label.
	expect(fullHeaderBtn.textContent).not.toContain("保留三页");
	expect(screen.getByText("答题区完整")).toBeTruthy();
	expect(screen.getByText("保持两页")).toBeTruthy();
	expect((screen.getByRole("radio", { name: "保留三页" }) as HTMLInputElement).checked).toBe(true);
	expect((screen.getByRole("radio", { name: "缩减题量" }) as HTMLInputElement).disabled).toBe(true);

	singleView.unmount();

	const fourQuestions = [0, 1, 2, 3].map((idx) => ({
		header: `维度${idx + 1}`,
		question: `问题 ${idx + 1}？`,
		options: [
			{ label: `选项${idx}A`, description: "" },
			{ label: `选项${idx}B`, description: "" },
		],
	}));
	render(<AnsweredQuestionCard collapsible autoCollapse={false} questionnaire={{
		questions: fourQuestions,
		result: {
			cancelled: false,
			answers: fourQuestions.map((q, questionIndex) => ({
				questionIndex,
				question: q.question,
				kind: "option" as const,
				answer: q.options[0]!.label,
			})),
		},
	}} />);
	expect(document.querySelector(".inno-ui-collapsible")).toBeNull();
	expect(screen.getByRole("button", { name: /选项0A.*选项3A.*question\.answered · question\.questionCount/ })).toBeTruthy();
});

it("supports letter/number shortcuts, ignores IME composition, and routes back to unanswered questions", async () => {
	const threeQuestions: PendingQuestion = {
		questionId: "three-step",
		params: {
			questions: [
				{ header: "范围", question: "先练什么？", options: [{ label: "基础", description: "" }, { label: "进阶", description: "" }] },
				{ header: "形式", question: "怎么练？", options: [{ label: "选择", description: "" }, { label: "填空", description: "" }] },
				{ header: "节奏", question: "节奏如何？", options: [{ label: "快速", description: "" }, { label: "稳步", description: "" }] },
			],
		},
	};
	render(<QuestionDialog pending={threeQuestions} />);

	// Jump directly to question 3 and pick option B via keyboard shortcut.
	fireEvent.click(screen.getByRole("tab", { name: "节奏" }));
	await waitFor(() => expect(screen.getByText("节奏如何？")).toBeTruthy());
	fireEvent.keyDown(document, { key: "b", isComposing: true });
	expect((screen.getByRole("radio", { name: "稳步" }) as HTMLInputElement).checked).toBe(false);
	fireEvent.keyDown(document, { key: "b" });
	expect((screen.getByRole("radio", { name: "稳步" }) as HTMLInputElement).checked).toBe(true);

	// Button prompts returning to the earlier blank question instead of submitting prematurely.
	const goBlankBtn = screen.getByRole("button", { name: "question.goBackToBlank" });
	fireEvent.click(goBlankBtn);
	await waitFor(() => expect(screen.getByText("先练什么？")).toBeTruthy());

	// Numeric shortcut selects option 1 and advances via overview drawer toggle.
	fireEvent.keyDown(document, { key: "1" });
	expect((screen.getByRole("radio", { name: "基础" }) as HTMLInputElement).checked).toBe(true);
	const overviewToggle = screen.getByRole("button", { name: "question.viewProgress" });
	fireEvent.click(overviewToggle);
	expect(overviewToggle.getAttribute("aria-expanded")).toBe("true");
});

it("renders multi-question cancelled cards with record() header and collapsible vertical entries", () => {
	render(<CancelledQuestionCard question={{ questionId: "cancelled-multi", params: pending.params, createdAt: "2026-11-29T11:00:00.000Z" }} />);
	const toggle = screen.getByRole("button", { name: /页数取舍.*配套材料.*question\.cancelled/ });
	expect(toggle.textContent).toContain("question.cancelled · question.questionCount");
	expect(toggle.getAttribute("aria-expanded")).toBe("false");
	fireEvent.click(toggle);
	expect(document.querySelectorAll(".inno-question-card-header")).toHaveLength(1);
	expect(screen.queryByRole("tab")).toBeNull();
	expect(document.querySelector(".inno-question-prompt.inno-markdown")).toBeNull();
	const firstEntry = screen.getByRole("button", { name: /01.*页数取舍/ });
	const secondEntry = screen.getByRole("button", { name: /02.*配套材料/ });
	fireEvent.click(firstEntry);
	expect(firstEntry.getAttribute("aria-expanded")).toBe("true");
	expect(document.querySelector(".inno-question-prompt.inno-markdown")).not.toBeNull();
	expect(document.querySelector(".inno-question-option-label.inno-markdown")).not.toBeNull();
	expect(document.querySelector(".inno-question-option-desc.inno-markdown")).not.toBeNull();
	expect((screen.getByRole("radio", { name: "保留三页" }) as HTMLInputElement).disabled).toBe(true);
	// Accordion behavior: opening entry 2 collapses entry 1.
	fireEvent.click(secondEntry);
	expect(firstEntry.getAttribute("aria-expanded")).toBe("false");
	expect(secondEntry.getAttribute("aria-expanded")).toBe("true");
});

it("keeps embedded cancelled cards on live question markdown classes without .inno-question-card", () => {
	render(<AnsweredQuestionCard questionnaire={{ questions: pending.params.questions.slice(0, 1), result: { cancelled: true, answers: [] } }} />);
	expect(document.querySelector(".inno-question-card")).toBeNull();
	expect(document.querySelector(".inno-question-prompt.inno-markdown")?.classList.contains("text-xs")).toBe(false);
	expect(document.querySelector(".inno-question-option-label.inno-markdown")).not.toBeNull();
	expect(document.querySelector(".inno-question-option-desc.inno-markdown")).not.toBeNull();
});

it("adds a translucent hover wash layer above the gradient on single- and multi-question expanded headers", () => {
	const multiView = render(
		<AnsweredQuestionCard
			collapsible
			autoCollapse={false}
			questionnaire={{
				questions: pending.params.questions,
				result: {
					cancelled: false,
					answers: [
						{ questionIndex: 0, question: "希望如何处理页数？", kind: "option", answer: "保留三页" },
						{ questionIndex: 1, question: "需要哪些配套材料？", kind: "multi", answer: null, selected: ["参考答案"] },
					],
				},
			}}
		/>,
	);
	const multiHeader = screen.getByRole("button", { name: "question.collapse" });
	expect(multiHeader.className).toContain("isolate");
	expect(multiHeader.className).toContain("enabled:hover:before:opacity-100");
	multiView.unmount();

	render(
		<AnsweredQuestionCard
			collapsible
			autoCollapse={false}
			questionnaire={{
				questions: pending.params.questions.slice(0, 1),
				result: {
					cancelled: false,
					answers: [{ questionIndex: 0, question: "希望如何处理页数？", kind: "option", answer: "保留三页" }],
				},
			}}
		/>,
	);
	fireEvent.click(screen.getByRole("button", { name: /页数取舍：保留三页/ }));
	const singleHeader = screen.getByRole("button", { name: "question.collapse" });
	expect(singleHeader.className).toContain("isolate");
	expect(singleHeader.className).toContain("enabled:hover:before:opacity-100");
});

it("reveals live questionnaires from a closed collapsible track while keeping restored cards open on mount", () => {
	const liveView = render(<QuestionDialog pending={pending} />);
	expect(document.querySelector(".inno-trace-collapsible")?.getAttribute("data-state")).toBe("closed");
	liveView.unmount();

	render(<QuestionDialog pending={{ ...pending, restored: true }} />);
	expect(document.querySelector(".inno-trace-collapsible")?.getAttribute("data-state")).toBe("open");
});

it("morphs a cancelled restored questionnaire smoothly into CancelledQuestionCard and recovers on transient failure", async () => {
	let resolveDismiss: (() => void) | undefined;
	store.dismissQuestion.mockImplementationOnce(() => new Promise<void>((resolve) => { resolveDismiss = resolve; }));

	const animateCalls: Array<{ target: HTMLElement; frames: Keyframe[]; options?: KeyframeAnimationOptions }> = [];
	const originalAnimate = HTMLElement.prototype.animate;
	const originalGetRect = HTMLElement.prototype.getBoundingClientRect;
	const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
	const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
	HTMLElement.prototype.animate = function mockAnimate(frames, options) {
		const anim = {
			onfinish: null as (() => void) | null,
			oncancel: null as (() => void) | null,
			cancel() { this.oncancel?.(); },
		};
		animateCalls.push({ target: this, frames: Array.isArray(frames) ? frames : [], options: typeof options === "object" ? options : undefined });
		return anim as unknown as Animation;
	};
	HTMLElement.prototype.getBoundingClientRect = function mockRect() {
		if (this.classList.contains("inno-question-card")) {
			return { x: 10, y: 20, top: 20, left: 10, right: 410, bottom: 380, width: 400, height: 360, toJSON() {} };
		}
		return originalGetRect.call(this);
	};
	Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
		configurable: true,
		get() { return this.classList.contains("inno-question-card") ? 52 : 0; },
	});
	Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
		configurable: true,
		get() { return this.classList.contains("inno-question-card") ? 400 : 0; },
	});

	try {
		const restoredPending: PendingQuestion = { ...pending, questionId: "restored-morph", restored: true };
		const view = render(<QuestionDialog pending={restoredPending} />);
		const cancelBtn = screen.getByRole("button", { name: "common.questionPendingStop" }) as HTMLButtonElement;
		fireEvent.click(cancelBtn);
		expect(cancelBtn.disabled).toBe(true);
		expect(store.dismissQuestion).toHaveBeenCalledWith("restored-morph");

		// Simulate server returning cancelledQuestion in the same React commit.
		view.rerender(<CancelledQuestionCard question={{ questionId: "restored-morph", params: pending.params, createdAt: "2026-11-29T11:00:00.000Z" }} />);
		await Promise.resolve();

		const destCard = document.querySelector(".inno-question-card")!;
		const ghost = destCard.querySelector('[aria-hidden="true"][inert]') as HTMLElement | null;
		expect(ghost).not.toBeNull();
		expect(ghost?.querySelectorAll("input[name]").length).toBe(0);
		expect(ghost?.querySelectorAll("[id]").length).toBe(0);
		expect(animateCalls.some((call) => call.target === destCard && call.frames[0]?.height === "360px")).toBe(true);
		expect(animateCalls.some((call) => call.target === ghost)).toBe(true);
		expect(animateCalls.some((call) => call.target.getAttribute("aria-expanded") === "false" && call.frames[0]?.opacity === 0)).toBe(true);
		// No detached ghost should be appended to body when CancelledQuestionCard consumed the handoff.
		expect(document.body.querySelector(':scope > [inert]')).toBeNull();

		// Clicking the card cancels the morph and removes the ghost cleanly.
		fireEvent.pointerDown(destCard);
		expect(destCard.querySelector('[aria-hidden="true"][inert]')).toBeNull();

		resolveDismiss?.();
		// Normal mount with no prior dismiss intent plays no morph animation.
		animateCalls.length = 0;
		view.rerender(<CancelledQuestionCard question={{ questionId: "history-cancelled", params: pending.params, createdAt: "2026-11-29T11:00:00.000Z" }} />);
		expect(animateCalls).toHaveLength(0);

		// Session switch unmount (no dismiss intent) plays no ghost animation.
		view.rerender(<QuestionDialog pending={{ ...pending, questionId: "switch-away", restored: true }} />);
		view.unmount();
		await Promise.resolve();
		expect(animateCalls).toHaveLength(0);

		// Live dismiss with no CancelledQuestionCard falls back to detached ghost fade on body.
		const detached: { anim: { onfinish: (() => void) | null } | null } = { anim: null };
		HTMLElement.prototype.animate = function mockDetached(frames, options) {
			const anim = {
				onfinish: null as (() => void) | null,
				oncancel: null as (() => void) | null,
				cancel() { this.oncancel?.(); },
			};
			if (this.parentElement === document.body) detached.anim = anim;
			animateCalls.push({ target: this, frames: Array.isArray(frames) ? frames : [], options: typeof options === "object" ? options : undefined });
			return anim as unknown as Animation;
		};
		const liveView = render(<QuestionDialog pending={{ ...pending, questionId: "live-cancel" }} />);
		fireEvent.click(screen.getByRole("button", { name: "question.chatAboutThis" }));
		liveView.unmount();
		await Promise.resolve();
		const bodyGhost = document.body.querySelector(':scope > [inert]') as HTMLElement | null;
		expect(bodyGhost).not.toBeNull();
		detached.anim?.onfinish?.();
		expect(document.body.querySelector(':scope > [inert]')).toBeNull();

		// Restored cancel staying mounted (transient error) clears dismissing state cleanly.
		store.dismissQuestion.mockResolvedValueOnce(undefined);
		const retryView = render(<QuestionDialog pending={{ ...pending, questionId: "restored-fail", restored: true }} />);
		const retryBtn = screen.getByRole("button", { name: "common.questionPendingStop" }) as HTMLButtonElement;
		fireEvent.click(retryBtn);
		expect(retryBtn.disabled).toBe(true);
		await waitFor(() => expect(retryBtn.disabled).toBe(false));
		// Subsequent unmount after transient failure should NOT spawn a stale ghost.
		animateCalls.length = 0;
		retryView.unmount();
		await Promise.resolve();
		expect(animateCalls).toHaveLength(0);
	} finally {
		HTMLElement.prototype.animate = originalAnimate;
		HTMLElement.prototype.getBoundingClientRect = originalGetRect;
		if (originalOffsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", originalOffsetHeight);
		if (originalOffsetWidth) Object.defineProperty(HTMLElement.prototype, "offsetWidth", originalOffsetWidth);
	}
});

it("renders the single-select sliding wash as a z-0 sibling behind all option rows", () => {
	const originalOffsetTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetTop");
	const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
	Object.defineProperty(HTMLElement.prototype, "offsetTop", {
		configurable: true,
		get() {
			const label = this.querySelector?.('input[type="radio"]')?.getAttribute("aria-label");
			return label === "保留三页" ? 64 : 0;
		},
	});
	Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
		configurable: true,
		get() { return 58; },
	});
	try {
		render(<QuestionDialog pending={pending} />);
		const group = screen.getByRole("group", { name: "question.singleSelect" });
		const first = screen.getByRole("radio", { name: "缩减题量" });
		const second = screen.getByRole("radio", { name: "保留三页" });
		fireEvent.click(first);
		const wash = group.parentElement?.querySelector('[data-option-wash="true"]');
		expect(wash).not.toBeNull();
		expect(wash?.parentElement).toBe(group.parentElement);
		expect(group.querySelector('[data-option-wash="true"]')).toBeNull();
		expect(wash?.closest("label")).toBeNull();
		expect(wash?.className).toContain("z-0");
		expect(group.className).toContain("z-10");
		expect(first.closest("label")?.querySelector('[data-option-wash="true"]')).toBeNull();
		// Switching downward keeps the wash outside option B's stacking context.
		fireEvent.click(second);
		expect(group.parentElement?.querySelectorAll('[data-option-wash="true"]')).toHaveLength(1);
		expect(second.closest("label")?.querySelector('[data-option-wash="true"]')).toBeNull();
	} finally {
		if (originalOffsetTop) Object.defineProperty(HTMLElement.prototype, "offsetTop", originalOffsetTop);
		if (originalOffsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", originalOffsetHeight);
	}
});

it("drives collapsible QuestionCard expand, accordion peek, and ghosted collapse with prototype WAAPI timings", () => {
	const originalAnimate = HTMLElement.prototype.animate;
	const originalGetRect = HTMLElement.prototype.getBoundingClientRect;
	const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
	const calls: Array<{ el: HTMLElement; frames: Keyframe[]; options: KeyframeAnimationOptions; anim: { onfinish: (() => void) | null; oncancel: (() => void) | null; cancel: () => void } }> = [];
	const currentHeight = (el: HTMLElement) => {
		if (!el.classList.contains("inno-question-card")) return 0;
		const collapsible = el.querySelector(".inno-ui-collapsible");
		if (!collapsible || collapsible.getAttribute("data-state") === "closed") return 52;
		return el.querySelector(".inno-question-prompt") ? 380 : 220;
	};
	HTMLElement.prototype.animate = function (frames: Keyframe[] | PropertyIndexedKeyframes | null, options?: number | KeyframeAnimationOptions) {
		const anim = {
			onfinish: null as (() => void) | null,
			oncancel: null as (() => void) | null,
			cancel() { anim.oncancel?.(); },
		};
		calls.push({
			el: this,
			frames: Array.isArray(frames) ? frames : [],
			options: typeof options === "object" && options ? options : {},
			anim,
		});
		return anim as unknown as Animation;
	};
	HTMLElement.prototype.getBoundingClientRect = function () {
		const h = currentHeight(this);
		return { x: 0, y: 0, top: 0, left: 0, right: 448, bottom: h, width: 448, height: h, toJSON: () => ({}) } as DOMRect;
	};
	Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
		configurable: true,
		get() { return currentHeight(this); },
	});
	try {
		const questionnaire = {
			questions: pending.params.questions,
			result: {
				cancelled: false,
				answers: [
					{ questionIndex: 0, question: "希望如何处理页数？", kind: "option" as const, answer: "保留三页" },
					{ questionIndex: 1, question: "需要哪些配套材料？", kind: "multi" as const, answer: null, selected: ["参考答案"] },
				],
			},
		};
		render(<AnsweredQuestionCard collapsible autoCollapse restored questionnaire={questionnaire} />);
		expect(calls).toHaveLength(0);

		// 1. Expand collapsed card: single 330ms height glide with no outgoing ghost.
		const expandBtn = screen.getByRole("button", { name: /保留三页.*参考答案.*question\.submitted/ });
		fireEvent.click(expandBtn);
		expect(calls).toHaveLength(1);
		expect(calls[0]?.el.classList.contains("inno-question-card")).toBe(true);
		expect(calls[0]?.frames).toEqual([{ height: "52px" }, { height: "220px" }]);
		expect(calls[0]?.options).toMatchObject({ duration: 330, easing: "cubic-bezier(0.19, 0.78, 0.2, 1)" });
		expect(document.querySelector('.inno-question-card > .inno-question-card[aria-hidden="true"][inert]')).toBeNull();
		calls[0]?.anim.onfinish?.();

		// 2. Accordion entry toggle: single 330ms height glide with no outgoing ghost.
		calls.length = 0;
		const firstEntry = screen.getByRole("button", { name: /页数取舍.*保留三页/ });
		fireEvent.click(firstEntry);
		expect(calls).toHaveLength(1);
		expect(calls[0]?.frames).toEqual([{ height: "220px" }, { height: "380px" }]);
		expect(calls[0]?.options).toMatchObject({ duration: 330, easing: "cubic-bezier(0.19, 0.78, 0.2, 1)" });
		expect(document.querySelector('.inno-question-card > .inno-question-card[aria-hidden="true"][inert]')).toBeNull();
		calls[0]?.anim.onfinish?.();

		// 3. Collapse expanded card: 330ms height + 170ms ghost lift-fade + 245ms/110ms summary glide.
		calls.length = 0;
		fireEvent.click(screen.getByRole("button", { name: "question.collapse" }));
		const cardCall = calls.find((c) => c.el.classList.contains("inno-question-card") && c.el.getAttribute("aria-hidden") !== "true");
		const ghostCall = calls.find((c) => c.el.classList.contains("inno-question-card") && c.el.getAttribute("aria-hidden") === "true" && c.el.hasAttribute("inert"));
		const summaryCall = calls.find((c) => c.el.getAttribute("aria-expanded") === "false");
		expect(cardCall?.frames).toEqual([{ height: "380px" }, { height: "52px" }]);
		expect(cardCall?.options).toMatchObject({ duration: 330, easing: "cubic-bezier(0.19, 0.78, 0.2, 1)" });
		expect(ghostCall?.options).toMatchObject({ duration: 170, easing: "cubic-bezier(0.19, 0.78, 0.2, 1)" });
		expect(summaryCall?.options).toMatchObject({ duration: 245, delay: 110, fill: "backwards", easing: "cubic-bezier(0.19, 0.78, 0.2, 1)" });
		expect(ghostCall?.el.isConnected).toBe(true);
		ghostCall?.anim.onfinish?.();
		cardCall?.anim.onfinish?.();
		expect(ghostCall?.el.isConnected).toBe(false);
	} finally {
		HTMLElement.prototype.animate = originalAnimate;
		HTMLElement.prototype.getBoundingClientRect = originalGetRect;
		if (originalOffsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", originalOffsetHeight);
	}
});

it("widens 4-question cards selectively and prioritizes the active tab when narrow or overflowing", async () => {
	const fourPending: PendingQuestion = {
		questionId: "four-adaptive",
		params: {
			questions: [
				{ header: "AI 用途", question: "最常用 AI 做什么？", options: [{ label: "学习", description: "" }, { label: "开发", description: "" }] },
				{ header: "回答风格", question: "偏好哪种回答风格？", options: [{ label: "简洁", description: "" }, { label: "详细", description: "" }] },
				{ header: "项目背景", question: "当前在做什么项目？", options: [{ label: "个人", description: "" }, { label: "团队", description: "" }] },
				{ header: "想避开的", question: "最想避开什么？", options: [{ label: "啰嗦", description: "" }, { label: "编造", description: "" }] },
			],
		},
	};

	// 1–3 question cards without preview keep 28rem; 4-question cards widen selectively to 34rem (44rem when previewing).
	const threePlain: PendingQuestion = {
		questionId: "three-plain",
		params: { questions: fourPending.params.questions.slice(0, 3) },
	};
	const threeView = render(<QuestionDialog pending={threePlain} />);
	expect(document.querySelector(".inno-question-card")?.classList.contains("max-w-[28rem]")).toBe(true);
	threeView.unmount();

	const fourPreview: PendingQuestion = {
		questionId: "four-preview",
		params: {
			questions: fourPending.params.questions.map((q, idx) => (
				idx === 0 ? { ...q, options: [{ ...q.options[0]!, preview: "const x = 1;" }, q.options[1]!] } : q
			)),
		},
	};
	const previewView = render(<QuestionDialog pending={fourPreview} />);
	expect(document.querySelector(".inno-question-card")?.classList.contains("max-w-[44rem]")).toBe(true);
	previewView.unmount();

	const fourArchived = render(
		<AnsweredQuestionCard
			collapsible
			autoCollapse={false}
			questionnaire={{
				questions: fourPending.params.questions,
				result: {
					cancelled: false,
					answers: fourPending.params.questions.map((q, questionIndex) => ({
						questionIndex,
						question: q.question,
						kind: "option" as const,
						answer: q.options[0]!.label,
					})),
				},
			}}
		/>,
	);
	expect(document.querySelector(".inno-question-card")?.classList.contains("max-w-[34rem]")).toBe(true);
	fourArchived.unmount();

	let currentStripWidth = 428;
	const labelWidthsByText: Record<string, number> = {
		"AI 用途": 42,
		"回答风格": 52,
		"项目背景": 52,
		"想避开的": 52,
		"超长维度标题一": 156,
		"超长维度标题二": 156,
		"超长维度标题三": 156,
		"超长维度标题四": 156,
	};
	const observers: Array<{ target: Element; callback: ResizeObserverCallback }> = [];
	vi.stubGlobal("ResizeObserver", class {
		constructor(private readonly callback: ResizeObserverCallback) {}
		observe(target: Element) { observers.push({ target, callback: this.callback }); }
		disconnect() {}
	});

	const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
	const originalScrollWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollWidth");
	const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
	const originalOffsetLeft = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetLeft");
	Object.defineProperty(HTMLElement.prototype, "clientWidth", {
		configurable: true,
		get(this: HTMLElement) {
			if (this.hasAttribute?.("data-book-tabs-compact")) return currentStripWidth;
			return 0;
		},
	});
	Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
		configurable: true,
		get(this: HTMLElement) {
			if (this.hasAttribute?.("data-book-tab-label")) {
				return labelWidthsByText[this.textContent ?? ""] ?? 0;
			}
			return 0;
		},
	});
	Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
		configurable: true,
		get(this: HTMLElement) {
			if (this.getAttribute?.("role") !== "tab") return 0;
			const isCompact = this.closest?.("[data-book-tabs-compact]")?.getAttribute("data-book-tabs-compact") === "true";
			if (isCompact) return this.getAttribute("aria-selected") === "true" ? currentStripWidth - 3 * 36 : 36;
			return 100;
		},
	});
	Object.defineProperty(HTMLElement.prototype, "offsetLeft", {
		configurable: true,
		get(this: HTMLElement) {
			if (this.getAttribute?.("role") !== "tab") return 0;
			const siblings = Array.from(this.parentElement?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []);
			const idx = siblings.indexOf(this);
			const isCompact = this.closest?.("[data-book-tabs-compact]")?.getAttribute("data-book-tabs-compact") === "true";
			if (isCompact) return idx * 36;
			return idx * 100;
		},
	});

	try {
		const mainView = render(<QuestionDialog pending={fourPending} />);
		expect(document.querySelector(".inno-question-card")?.classList.contains("max-w-[34rem]")).toBe(true);
		const strip = document.querySelector<HTMLElement>("[data-book-tabs-compact]")!;
		// Desktop 34rem width fits all four 4-char Chinese titles without compacting.
		expect(strip.getAttribute("data-book-tabs-compact")).toBe("false");
		const labels = Array.from(strip.querySelectorAll<HTMLElement>("[data-book-tab-label]"));
		expect(labels).toHaveLength(4);
		expect(labels.every((node) => node.getAttribute("aria-hidden") !== "true")).toBe(true);

		// Narrowing into a split pane collapses inactive tabs to compact seals while keeping active tab expanded.
		currentStripWidth = 304;
		for (const entry of observers) {
			if (entry.target === strip) entry.callback([], {} as ResizeObserver);
		}
		await waitFor(() => expect(strip.getAttribute("data-book-tabs-compact")).toBe("true"));
		const tab0 = screen.getByRole("tab", { name: "AI 用途" });
		const tab1 = screen.getByRole("tab", { name: "回答风格" });
		expect(tab0.querySelector("[data-book-tab-label]")?.getAttribute("aria-hidden")).toBeNull();
		expect(tab1.querySelector("[data-book-tab-label]")?.getAttribute("aria-hidden")).toBe("true");
		expect(tab1.className).toContain("w-[36px]");

		// Switching tabs in compact mode preserves trigger identity (no focus-dropping remount) and moves expansion.
		fireEvent.click(tab1);
		await waitFor(() => expect(screen.getByRole("tab", { name: "回答风格" })).toBe(tab1));
		expect(tab1.querySelector("[data-book-tab-label]")?.getAttribute("aria-hidden")).toBeNull();
		expect(tab0.querySelector("[data-book-tab-label]")?.getAttribute("aria-hidden")).toBe("true");
		expect(tab0.className).toContain("w-[36px]");

		// Widening back restores all four full tab labels cleanly.
		currentStripWidth = 428;
		for (const entry of observers) {
			if (entry.target === strip) entry.callback([], {} as ResizeObserver);
		}
		await waitFor(() => expect(strip.getAttribute("data-book-tabs-compact")).toBe("false"));
		expect(tab0.querySelector("[data-book-tab-label]")?.getAttribute("aria-hidden")).toBeNull();
		expect(tab1.querySelector("[data-book-tab-label]")?.getAttribute("aria-hidden")).toBeNull();
		mainView.unmount();

		// Super-long headers still collapse inactive tabs on mount even at full 34rem width.
		const longPending: PendingQuestion = {
			questionId: "four-long-headers",
			params: {
				questions: ["超长维度标题一", "超长维度标题二", "超长维度标题三", "超长维度标题四"].map((header, idx) => ({
					header,
					question: `问题 ${idx + 1}？`,
					options: [{ label: "选项A", description: "" }, { label: "选项B", description: "" }],
				})),
			},
		};
		render(<QuestionDialog pending={longPending} />);
		const longStrip = document.querySelector<HTMLElement>("[data-book-tabs-compact]")!;
		expect(longStrip.getAttribute("data-book-tabs-compact")).toBe("true");
		expect(screen.getByRole("tab", { name: "超长维度标题一" }).querySelector("[data-book-tab-label]")?.getAttribute("aria-hidden")).toBeNull();
		expect(screen.getByRole("tab", { name: "超长维度标题二" }).querySelector("[data-book-tab-label]")?.getAttribute("aria-hidden")).toBe("true");
	} finally {
		if (originalClientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", originalClientWidth);
		if (originalScrollWidth) Object.defineProperty(HTMLElement.prototype, "scrollWidth", originalScrollWidth);
		if (originalOffsetWidth) Object.defineProperty(HTMLElement.prototype, "offsetWidth", originalOffsetWidth);
		if (originalOffsetLeft) Object.defineProperty(HTMLElement.prototype, "offsetLeft", originalOffsetLeft);
	}
});
