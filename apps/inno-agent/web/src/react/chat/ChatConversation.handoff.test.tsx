// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "../../stores/chat-store.js";
import { usePluginsStore } from "../../stores/plugins-store.js";
import type { ChatMessage } from "../../types/chat.js";
import { applyChatTraceEvent } from "../../utils/chat-trace.js";
import { restoredQuestionPrompt } from "../../utils/questionnaire.js";
import { renderWithTooltipProvider } from "../test-utils.js";
import { ChatConversation } from "./ChatConversation.js";
import { QueuePanel } from "./ChatStatusBanners.js";
import { ChatWelcome } from "./ChatWelcome.js";

vi.mock("react-i18next", () => {
	const t = (key: string, fallback?: string | Record<string, string>, options?: Record<string, string>) =>
		(typeof fallback === "string" ? fallback : key)
			.replace(/\{\{(\w+)\}\}/g, (match, name: string) => (typeof fallback === "object" ? fallback : options)?.[name] ?? match);
	return { useTranslation: () => ({ t, i18n: { language: "zh-CN" } }) };
});
vi.mock("../MarkdownArtifact.js", () => ({
	// **bold** becomes an element so a phrase can span several text nodes, as in rendered Markdown.
	MarkdownArtifact: ({ content, className, streaming, animate }: { content: string; className?: string; streaming?: boolean; animate?: boolean }) => (
		<div className={className} data-testid="markdown-body" data-streaming={String(Boolean(streaming))} data-animate={String(animate)}>
			{content.includes("**")
				? content.split(/(\*\*[^*]+\*\*)/).map((part, index) => part.startsWith("**") ? <strong key={index}>{part.slice(2, -2)}</strong> : part)
				: content}
		</div>
	),
}));
vi.mock("../terminal/TerminalDrawer.js", () => ({ TerminalDrawer: () => null }));
vi.mock("./TodoWidget.js", () => ({ TodoWidget: () => null, extractTodoTasks: () => null }));
vi.mock("../ConversationMinimap.js", async (importOriginal) => ({
	...await importOriginal<typeof import("../ConversationMinimap.js")>(),
	ConversationMinimap: () => null,
}));

function resetChatStoreStream() {
	useChatStore.setState({
		streamingText: "",
		streamingTrace: [],
		activeTools: [],
		completedTools: [],
		isSending: false,
		isResumedStream: false,
		streamingError: "",
		streamingStartedAt: null,
		streamingFinishedAt: null,
		queueBlocker: null,
		chatQueue: [],
		pendingQuestion: null,
		pendingPermission: null,
	});
}

beforeEach(() => {
	// Mark plugins loaded so live turns do not fire unmocked `/api/plugins`
	// fetches that would steal per-test `fetch` mocks.
	usePluginsStore.setState({ plugins: [], hasLoaded: true, isLoading: false });
});

afterEach(() => {
	cleanup();
	resetChatStoreStream();
});

function baseProps(overrides?: Partial<ComponentProps<typeof ChatConversation>["chat"]>): ComponentProps<typeof ChatConversation> {
	return {
		chat: {
			messages: [{ role: "user", content: "你好", timestamp: 1000 }],
			isSending: false,
			isLoadingHistory: false,
			activeTools: [],
			completedTools: [],
			pendingQuestion: null,
			...overrides,
		},
		scrollRef: { current: null },
		onScroll: vi.fn(),
		onPauseAutoScroll: vi.fn(),
		showLatestButton: false,
		onJumpToLatest: vi.fn(),
		busyBlocker: null,
		composer: null,
		onOpenAttachment: vi.fn(),
		onOpenSkill: vi.fn(),
		onEditMessage: vi.fn(),
		canRetry: false,
		onRetry: vi.fn(),
		wsError: "",
	};
}

it("mounts the newest history first and abandons older batches when switching sessions", async () => {
	const history = (prefix: string): ReturnType<typeof baseProps>["chat"]["messages"] =>
		Array.from({ length: 20 }, (_, index) => ({
			role: index % 2 === 0 ? "user" : "assistant",
			entryId: `${prefix}-${index}`,
			timestamp: index + (prefix === "first" ? 1_000 : 2_000),
			content: `${prefix} message ${index}`,
		}));
	const props = baseProps({ messages: history("first") });
	const { container, rerender } = renderWithTooltipProvider(<ChatConversation {...props} />);
	const row = (id: string) => container.querySelector(`[data-entry-id="${id}"]`);

	expect(row("first-19")).toBeTruthy();
	expect(row("first-0")).toBeNull();

	rerender(<ChatConversation {...props} chat={{ ...props.chat, messages: history("second") }} />);
	const newest = row("second-19");
	expect(newest).toBeTruthy();
	expect(row("first-19")).toBeNull();
	expect(row("second-0")).toBeNull();

	await waitFor(() => expect(row("second-0")).toBeTruthy());
	expect(row("first-0")).toBeNull();
	expect(row("second-19")).toBe(newest);
});

it("pauses bottom pinning and jumps as soon as a search hit mounts", async () => {
	const messages = Array.from({ length: 20 }, (_, index) => ({
		role: index % 2 === 0 ? "user" as const : "assistant" as const,
		entryId: `message-${index}`,
		timestamp: index + 1_000,
		content: `Message ${index}`,
	}));
	const props = baseProps({ messages });
	const searchTarget = { sessionId: "session.jsonl", entryId: "message-8" };
	const onSearchTargetHandled = vi.fn();
	const scrollIntoView = vi.fn(function (this: HTMLElement) {
		expect(props.onPauseAutoScroll).toHaveBeenCalledOnce();
		expect(this.dataset.entryId).toBe(searchTarget.entryId);
		expect(this.parentElement?.querySelector('[data-entry-id="message-0"]')).toBeNull();
	});
	const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
	Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: scrollIntoView });
	try {
		const { rerender } = renderWithTooltipProvider(
			<ChatConversation {...props} searchTarget={searchTarget} onSearchTargetHandled={onSearchTargetHandled} />,
		);
		expect(scrollIntoView).not.toHaveBeenCalled();
		await waitFor(() => expect(onSearchTargetHandled).toHaveBeenCalledExactlyOnceWith(searchTarget));
		expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: "center", inline: "nearest", behavior: "instant" });
		rerender(<ChatConversation {...props} />);
		await waitFor(() => expect(screen.getByText("Message 0")).toBeTruthy());
		expect(scrollIntoView).toHaveBeenCalledOnce();
	} finally {
		if (original) Object.defineProperty(Element.prototype, "scrollIntoView", original);
		else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
	}
});

it("highlights only matching text for three seconds", () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const highlights = new Map<string, Set<Range>>();
	vi.stubGlobal("CSS", { highlights });
	vi.stubGlobal("Highlight", class extends Set<Range> { constructor(...ranges: Range[]) { super(ranges); } });
	const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
	Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
	const props = baseProps({ messages: [
		{ role: "user", entryId: "first", timestamp: 1, content: "First message" },
		{ role: "user", entryId: "second", timestamp: 2, content: "Second message" },
	] });
	const sessionId = "session.jsonl";
	try {
		const { rerender } = renderWithTooltipProvider(
			<ChatConversation {...props} sessionId={sessionId} searchTarget={{ sessionId, entryId: "first", query: "FIRST" }} />,
		);
		expect([...highlights.get("conversation-search")!].map((range) => range.toString())).toEqual(["First"]);
		act(() => vi.advanceTimersByTime(2500));
		rerender(<ChatConversation {...props} sessionId={sessionId} searchTarget={{ sessionId, entryId: "second", query: "message" }} />);
		expect([...highlights.get("conversation-search")!].map((range) => range.toString())).toEqual(["message"]);
		act(() => vi.advanceTimersByTime(2999));
		expect(highlights.has("conversation-search")).toBe(true);
		act(() => vi.advanceTimersByTime(1));
		expect(highlights.has("conversation-search")).toBe(false);
	} finally {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		if (original) Object.defineProperty(Element.prototype, "scrollIntoView", original);
		else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
	}
});

it.each([
	{ query: "注意", expected: ["注意"] },
	{ query: "（必读）", expected: ["（必读）"] },
	{ query: "C++", expected: ["C++"] },
	{ query: "a.b(c)", expected: ["a.b(c)"] },
	{ query: "PNPM", expected: ["pnpm"] },
	{ query: "用 pnpm", expected: ["用 pnpm"] },
	{ query: "install 安装", expected: ["install 安装"] },
])("highlights only the matched text for the $query query", ({ query, expected }) => {
	const highlights = new Map<string, Set<Range>>();
	vi.stubGlobal("CSS", { highlights });
	vi.stubGlobal("Highlight", class extends Set<Range> { constructor(...ranges: Range[]) { super(ranges); } });
	const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
	Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
	const sessionId = "session.jsonl";
	try {
		renderWithTooltipProvider(
			<ChatConversation
				{...baseProps({ messages: [
					{ role: "user", content: "怎么安装", timestamp: 1000, entryId: "question" },
					{ role: "assistant", content: "注意：使用 **pnpm install** 安装（必读），支持 C++ 与 a.b(c)。", timestamp: 2000, entryId: "answer" },
				] })}
				sessionId={sessionId}
				searchTarget={{ sessionId, entryId: "answer", query }}
			/>,
		);
		expect([...highlights.get("conversation-search")!].map((range) => range.toString())).toEqual(expected);
	} finally {
		vi.unstubAllGlobals();
		if (original) Object.defineProperty(Element.prototype, "scrollIntoView", original);
		else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
	}
});

it.each(["welcome", "conversation"])("renders the queue above the composer and lets it collapse on the %s page", async (page) => {
	const chatQueue = ["question", "queued"].map((sessionId, index) => ({
		sessionId,
		turnId: `turn-${sessionId}`,
		status: index === 0 ? "running" as const : "queued" as const,
		questionPending: index === 0,
		promptPreview: sessionId,
		createdAt: "2026-11-29T00:00:00.000Z",
	}));
	const queue = <QueuePanel isWelcome={page === "welcome"} chatQueue={chatQueue} sessions={[]} currentSessionId={null} queueBlocker={null} blockerResolved={false} />;
	const composer = <div data-testid="queue-test-composer" />;
	renderWithTooltipProvider(page === "welcome"
		? <ChatWelcome topOverlay={queue} composer={composer} busyBlocker={null} wsError="" />
		: <ChatConversation {...baseProps()} queuePanel={queue} composer={composer} />);

	const panel = screen.getByRole("complementary");
	const toggle = screen.getByRole("button", { name: "common.queueSummaryQueued" });
	const icon = toggle.querySelector(".inno-chat-queue-icon");
	expect(icon?.getAttribute("width")).toBe("18");
	expect(screen.getByTestId("queue-test-composer").closest(".inno-chat-welcome-layout, .inno-conversation-composer-layer")?.contains(panel)).toBe(false);
	if (page === "welcome") {
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		expect(panel.querySelector(".inno-chat-queue-ring")).toBeTruthy();
		fireEvent.click(toggle);
	}
	expect(toggle.getAttribute("aria-expanded")).toBe("true");
	expect(panel.getAttribute("data-expanded")).toBe("true");
	expect(panel.querySelector(".inno-chat-queue-ring")).toBeNull();
	expect(screen.getByRole("button", { name: "queued" })).toBeTruthy();

	toggle.focus();
	fireEvent.click(toggle);
	expect(toggle.getAttribute("aria-expanded")).toBe("false");
	expect(panel.getAttribute("data-expanded")).toBe("false");
	expect(toggle.querySelector(".inno-chat-queue-icon")).toBe(icon);
	expect(toggle.classList.contains("inno-ui-button--pill")).toBe(true);
	expect(panel.querySelector(".inno-chat-queue-ring svg")?.getAttribute("width")).toBe("32");
	expect(document.activeElement).toBe(toggle);
	await waitFor(() => expect(screen.queryByRole("button", { name: "queued" })).toBeNull());

	fireEvent.click(toggle);
	expect(toggle.getAttribute("aria-expanded")).toBe("true");
	expect(panel.getAttribute("data-expanded")).toBe("true");
	expect(panel.querySelector(".inno-chat-queue-ring")).toBeNull();
	expect(screen.getByRole("button", { name: "queued" })).toBeTruthy();
});

it.each([
	{ questionPending: false, label: "common.queueItemRunning" },
	{ questionPending: true, label: "common.queueItemWaitingAnswer" },
])("shows a single background turn on home with status $label", ({ questionPending, label }) => {
	const turn = {
		sessionId: "background",
		turnId: "running-turn",
		status: "running" as const,
		questionPending,
		promptPreview: "Background prompt",
		createdAt: "2026-11-29T00:00:00.000Z",
	};
	const props = { isWelcome: true, sessions: [], currentSessionId: null, queueBlocker: null, blockerResolved: false };
	const { rerender } = renderWithTooltipProvider(<QueuePanel {...props} chatQueue={[turn]} />);
	const toggle = screen.getByRole("button", { name: "common.queueSummaryRunning" });
	expect(toggle.getAttribute("aria-expanded")).toBe("false");
	expect(screen.getByRole("complementary").querySelector(".inno-chat-queue-ring")).toBeTruthy();
	fireEvent.click(toggle);
	expect(screen.getByText(label)).toBeTruthy();

	rerender(<QueuePanel {...props} chatQueue={[]} />);
	expect(screen.queryByRole("button", { name: "common.queueSummaryRunning" })).toBeNull();
});

it("hides QueuePanel in conversation view when all active sessions are concurrently running, and lets users cancel queued items", () => {
	const runningItems = ["s1", "s2", "s3"].map((sessionId) => ({
		sessionId,
		turnId: `turn-${sessionId}`,
		status: "running" as const,
		questionPending: false,
		promptPreview: sessionId,
		createdAt: "2026-11-29T00:00:00.000Z",
	}));
	const base = { sessions: [], currentSessionId: "s1", queueBlocker: null, blockerResolved: false };
	const { rerender } = renderWithTooltipProvider(<QueuePanel {...base} isWelcome={false} chatQueue={runningItems} />);
	expect(screen.queryByRole("complementary")).toBeNull();

	// Welcome view keeps showing active background sessions even with zero queued items.
	rerender(<QueuePanel {...base} isWelcome={true} chatQueue={runningItems} />);
	expect(screen.getByRole("button", { name: "common.queueSummaryRunning" })).toBeTruthy();

	// Once a 4th session is queued, conversation view shows the panel with a cancel button only on the queued item.
	const originalCancelQueuedTurn = useChatStore.getState().cancelQueuedTurn;
	const cancelSpy = vi.fn().mockResolvedValue(undefined);
	useChatStore.setState({ cancelQueuedTurn: cancelSpy });
	const withQueued = [
		...runningItems,
		{
			sessionId: "s4",
			turnId: "turn-s4",
			status: "queued" as const,
			questionPending: false,
			promptPreview: "queued prompt",
			createdAt: "2026-11-29T00:00:01.000Z",
		},
	];
	try {
		rerender(<QueuePanel {...base} isWelcome={false} chatQueue={withQueued} />);
		expect(screen.getByRole("button", { name: "common.queueSummaryQueued" })).toBeTruthy();
		const cancelButtons = screen.getAllByRole("button", { name: "common.queueItemCancel" });
		expect(cancelButtons).toHaveLength(1);
		fireEvent.click(cancelButtons[0]);
		expect(cancelSpy).toHaveBeenCalledWith("s4", "turn-s4");
	} finally {
		useChatStore.setState({ cancelQueuedTurn: originalCancelQueuedTurn });
	}
});

it("shows an incomplete interrupted status row with retry when a settled conversation ends on an unanswered user message", () => {
	const onRetry = vi.fn();
	const timestamp = new Date(2026, 11, 15, 12, 30, 0).getTime();
	renderWithTooltipProvider(
		<ChatConversation
			{...baseProps({
				messages: [{ role: "user", content: "生成doc", timestamp, entryId: "u-orphan" }],
			})}
			canRetry
			onRetry={onRetry}
		/>,
	);
	const status = screen.getByRole("status");
	expect(status.textContent).toContain("未完成");
	expect(status.textContent).toContain("12:30 曾中断");
	fireEvent.click(screen.getByRole("button", { name: "重试" }));
	expect(onRetry).toHaveBeenCalledTimes(1);
});

it("shows processing rather than queued for an unblocked initial send", () => {
	useChatStore.setState({ isSending: true });
	const { container } = renderWithTooltipProvider(<ChatConversation {...baseProps({ isSending: true })} />);
	const footer = container.querySelector(".inno-trace-live-footer");
	expect(footer?.textContent).toContain("处理中");
	expect(footer?.textContent).not.toContain("排队中");
});

it("shows queued without a timer and starts the timer when processing begins", () => {
	useChatStore.setState({
		isSending: true,
		queueBlocker: { sessionId: "blocking-session", turnId: "blocking-turn", questionPending: false },
	});
	const { container } = renderWithTooltipProvider(<ChatConversation {...baseProps({ isSending: true })} />);
	const footer = () => container.querySelector(".inno-trace-live-footer");
	expect(footer()?.textContent).toContain("排队中");
	expect(footer()?.querySelector(".inno-trace-work-duration")).toBeNull();

	act(() => {
		useChatStore.setState({
			queueBlocker: null,
			streamingStartedAt: new Date(Date.now() - 1_000).toISOString(),
		});
	});
	expect(footer()?.textContent).toContain("处理中");
	expect(footer()?.querySelector(".inno-trace-work-duration")?.textContent).toBe("1 秒");
});

it.each([false, true])("shows streaming text with animation only on a new turn (resumed: %s)", (resumed) => {
	useChatStore.setState({
		isSending: true,
		isResumedStream: resumed,
		streamingText: "已经生成的正文",
		streamingTrace: [
			{ id: "answer", kind: "answer", status: "active", title: "回复", text: "已经生成的正文" },
		],
	});
	renderWithTooltipProvider(<ChatConversation {...baseProps({ isSending: true })} />);
	const markdown = screen.getByTestId("markdown-body");
	expect(markdown.getAttribute("data-streaming")).toBe("true");
	expect(markdown.getAttribute("data-animate")).toBe(String(!resumed));
});

it.each(["light", "dark"])("opens a waiting turn with its questionnaire on the first render of the turn in %s", (theme) => {
	const previousTheme = document.documentElement.getAttribute("data-theme");
	document.documentElement.setAttribute("data-theme", theme);
	useChatStore.setState({
		isSending: true,
		streamingStartedAt: "2026-11-28T15:00:00.000Z",
	});
	try {
		const { container, rerender } = renderWithTooltipProvider(
			<ChatConversation {...baseProps({ isSending: true, isLoadingHistory: true, isRestoringQuestionTurn: true, messages: [] })} />,
		);
		expect(container.querySelector(".inno-assistant-message")).toBeNull();

		const pendingQuestion = {
			questionId: "question-card",
			sessionId: "question.jsonl",
			turnId: "turn-1",
			params: { questions: [{ question: "Choose one", header: "Choice", options: [{ label: "Option A", description: "First" }] }] },
		};
		useChatStore.setState({
			pendingQuestion,
			streamingTrace: [
				{ id: "tool:question", kind: "tool", status: "waiting", title: "Waiting", toolName: "ask_user_question", questionId: "question-card" },
			],
		});
		rerender(<ChatConversation {...baseProps({ isSending: true, pendingQuestion })} />);

		expect(container.querySelectorAll(".inno-trace-questionnaire--pending")).toHaveLength(1);
		expect(container.querySelector(".inno-question-prompt")?.textContent).toContain("Choose one");
		expect(screen.getByRole("radio", { name: "Option A" })).toBeTruthy();
	} finally {
		if (previousTheme === null) document.documentElement.removeAttribute("data-theme");
		else document.documentElement.setAttribute("data-theme", previousTheme);
	}
});

describe("ChatConversation streaming-to-settled handoff", () => {
	it.each(["light", "dark"])("keeps a dismissed live questionnaire compact in %s", async (theme) => {
		const questionId = `dismiss-${theme}`;
		const toolCallId = `tool-${questionId}`;
		const params = { questions: [{ question: "Choose one", header: "Choice", options: [{ label: "Option A", description: "" }] }] };
		const pendingQuestion = { questionId, sessionId: "session.jsonl", turnId: "turn-1", params };
		useChatStore.setState({
			isSending: true,
			streamingStartedAt: "2026-11-28T15:00:00.000Z",
			pendingQuestion,
			activeTools: [{ toolCallId, toolName: "ask_user_question", args: params }],
			streamingTrace: applyChatTraceEvent([], { type: "question", questionId, toolCallId, params }),
		});

		const fetchQuestionResponse = vi.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(Response.json({ accepted: true }));
		try {
			const props = baseProps({ isSending: true, pendingQuestion });
			const { container, rerender } = renderWithTooltipProvider(
				<div data-theme={theme}><ChatConversation {...props} /></div>,
			);
			const bubble = container.querySelector(".inno-assistant-message")!;
			expect(bubble.classList.contains("inno-assistant-message--no-actions")).toBe(true);

			await act(async () => {
				fireEvent.click(screen.getByRole("button", { name: "question.chatAboutThis" }));
			});
			expect(fetchQuestionResponse).toHaveBeenCalledWith("/api/chat/question-response", expect.objectContaining({
				body: JSON.stringify({ sessionId: "session.jsonl", turnId: "turn-1", questionId, result: { answers: [], cancelled: true } }),
			}));
			expect(bubble.querySelector(".inno-question-card")).toBeNull();
			expect(bubble.querySelector(".inno-trace-live-footer")).not.toBeNull();
			expect(bubble.classList.contains("inno-assistant-message--no-actions")).toBe(true);

			resetChatStoreStream();
			rerender(<div data-theme={theme}><ChatConversation {...baseProps({ messages: [
				...props.chat.messages,
				{ role: "assistant", entryId: "reply", timestamp: 2000, content: "Let's talk." },
			] })} /></div>);
			expect(bubble.querySelector(".inno-message-actions")).not.toBeNull();
			expect(bubble.classList.contains("inno-assistant-message--no-actions")).toBe(false);
		} finally {
			fetchQuestionResponse.mockRestore();
		}
	});

	it.each(["light", "dark"] as const)("distinguishes restored answers, stopped continuations, and cancelled cards in %s", (theme) => {
		const timestamp = new Date().setHours(19, 6, 0, 0);
		const props = baseProps();
		const messages: typeof props.chat.messages = [
			...props.chat.messages,
			{
				role: "assistant", entryId: "interrupted-reply", content: "", timestamp,
				trace: [{ id: "thinking", kind: "thinking", status: "completed", title: "思考", text: "Thinking" }],
				traceEvents: [{ eventId: 1, event: { type: "system_event", eventType: "message_start" } }],
			},
		];
		const { container, rerender } = renderWithTooltipProvider(
			<div data-theme={theme}><ChatConversation {...baseProps({ messages, pendingQuestion: {
				questionId: "restored-question", params: { questions: [{ question: "Choose one", header: "Choice", options: [{ label: "Option A", description: "" }] }] },
				restored: true, createdAt: new Date(timestamp).toISOString(),
			} })} /></div>,
		);
		const priorReply = () => container.querySelector('[data-entry-id="interrupted-reply"]');
		expect(priorReply()?.querySelector(".inno-trace-process-toggle")?.textContent).toContain("未完成");
		expect(priorReply()?.querySelector(".inno-trace-process-toggle")?.textContent).not.toContain("等待恢复续答");
		expect(priorReply()?.querySelector(".inno-trace-process-toggle")?.textContent).toContain("19:06 曾中断");
		expect(priorReply()?.querySelector<HTMLTimeElement>(".inno-question-card-header time")?.dateTime).toBe(new Date(timestamp).toISOString());
		expect(priorReply()?.querySelector(".inno-question-card-header")?.textContent).toContain("question.waitingForAnswer");

		const params = { questions: [{ question: "Choose one", header: "Choice", options: [{ label: "Option A" }] }] };
		const prompt = restoredQuestionPrompt(
			"restored-question",
			params,
			{ answers: [{ questionIndex: 0, question: "Choose one", kind: "option", answer: "Option A" }], cancelled: false },
		);
		rerender(
			<div data-theme={theme}>
				<ChatConversation {...baseProps({ messages: [
					...messages, { role: "user", content: prompt, timestamp: timestamp + 60_000 },
					{ role: "assistant", content: "", timestamp: timestamp + 61_000, entryId: "stopped-continuation",
						traceEvents: [{ eventId: 1, event: { type: "aborted", message: "Stopped by user", persisted: true } }] },
				] })} />
			</div>,
		);
		// Pre-restart turn is merged into the continuation turn into one unified work timeline.
		expect(priorReply()).toBeNull();
		const continuation = container.querySelector('[data-entry-id="stopped-continuation"]')!;
		expect(continuation).not.toBeNull();
		expect(continuation.querySelectorAll(".inno-trace-process-toggle")).toHaveLength(1);
		const workToggle = continuation.querySelector<HTMLButtonElement>(".inno-trace-process-toggle")!;
		expect(workToggle.textContent).toContain("续答已停止");
		expect(workToggle.textContent).toContain("19:06 曾中断");
		expect(workToggle.getAttribute("aria-expanded")).toBe("false");
		fireEvent.click(workToggle);
		expect(continuation.textContent).toContain("思考");
		expect(continuation.textContent).toContain("19:06 会话中断 · 19:07 恢复续接");
		expect(continuation.textContent).not.toContain("未完成 · 原因未知");

		// Cross-day interruptions include the MM-DD date prefix in the work header and breakpoint row.
		const yesterdayDate = new Date(timestamp - 24 * 60 * 60 * 1000);
		const yesterdayMs = yesterdayDate.getTime();
		const yesterdayPrefix = `${String(yesterdayDate.getMonth() + 1).padStart(2, "0")}-${String(yesterdayDate.getDate()).padStart(2, "0")} 19:06`;
		rerender(
			<div data-theme={theme}>
				<ChatConversation {...baseProps({ messages: [
					...messages.slice(0, -1),
					{ ...messages.at(-1)!, timestamp: yesterdayMs },
					{ role: "user", content: prompt, timestamp: timestamp + 60_000 },
					{ role: "assistant", content: "", timestamp: timestamp + 61_000, entryId: "stopped-continuation",
						traceEvents: [{ eventId: 1, event: { type: "aborted", message: "Stopped by user", persisted: true } }] },
				] })} />
			</div>,
		);
		const crossDayContinuation = container.querySelector('[data-entry-id="stopped-continuation"]')!;
		const crossDayToggle = crossDayContinuation.querySelector<HTMLButtonElement>(".inno-trace-process-toggle")!;
		expect(crossDayToggle.textContent).toContain(`${yesterdayPrefix} 曾中断`);
		expect(crossDayContinuation.textContent).toContain(`${yesterdayPrefix} 会话中断 · 19:07 恢复续接`);

		// Submitted questionnaire renders inside the merged turn as a compact collapsible summary.
		const summaryButton = crossDayContinuation.querySelector<HTMLButtonElement>(".inno-question-card button[aria-expanded]")!;
		expect(summaryButton.getAttribute("aria-expanded")).toBe("false");
		expect(summaryButton.textContent).toContain("Choice：Option A");
		expect(summaryButton.textContent).toContain("question.submitted");
		expect(crossDayContinuation.querySelector('input[type="radio"]')).toBeNull();
		fireEvent.click(summaryButton);
		expect(crossDayContinuation.querySelectorAll(".inno-question-card-header")).toHaveLength(1);
		expect(crossDayContinuation.querySelector(".inno-question-card button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("true");
		expect(crossDayContinuation.querySelector<HTMLInputElement>('input[type="radio"]')?.disabled).toBe(true);

		// Bottom action bar with time remains at the bottom of the bubble.
		expect(crossDayContinuation.querySelector(".inno-message-actions time")).not.toBeNull();

		rerender(
			<div data-theme={theme}>
				<ChatConversation {...baseProps({ messages: messages.map((message) => message.entryId === "interrupted-reply"
					? { ...message, cancelledQuestions: [{ questionId: "restored-question", params, createdAt: new Date(timestamp).toISOString() }] }
					: message) })} />
			</div>,
		);
		const cancelledReply = priorReply()!;
		expect(cancelledReply.querySelector(".inno-trace-process-toggle")?.textContent).toBe("已取消提问");
		expect(cancelledReply.querySelector(".inno-message-actions time")).not.toBeNull();
		expect(cancelledReply.querySelector(".inno-trace-settled-header .inno-message-action")).toBeNull();
		const archivedCard = screen.getByRole("button", { name: /Choice.*question.cancelled/ });
		expect(archivedCard.closest(".inno-question-card")?.parentElement?.className).toContain("pb-3");
		expect(archivedCard.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByRole("radio", { name: "Option A" })).toBeNull();
		fireEvent.click(archivedCard);
		expect(screen.getByRole<HTMLInputElement>("radio", { name: "Option A" }).disabled).toBe(true);
	});

	it("keeps the prose DOM node mounted and full-width when a plain-text reply finishes", () => {
		useChatStore.setState({
			isSending: true,
			streamingText: "这是一段流式回复正文。",
			streamingTrace: [
				{ id: "progress:0", kind: "answer", status: "active", title: "回复", text: "这是一段流式回复正文。" },
			],
		});

		const view = renderWithTooltipProvider(
			<ChatConversation {...baseProps({ isSending: true })} />,
		);

		const liveMarkdown = screen.getByTestId("markdown-body");
		const liveBubble = liveMarkdown.closest(".inno-assistant-message")!;
		expect(liveMarkdown.textContent).toBe("这是一段流式回复正文。");
		expect(liveBubble.className).not.toContain("max-w-[78%]");
		expect(liveBubble.classList.contains("inno-assistant-message--no-actions")).toBe(false);

		// Simulate finalizeOwner: store resets stream fields and canonical assistant message lands.
		resetChatStoreStream();
		view.rerender(
			<ChatConversation
				{...baseProps({
					isSending: false,
					messages: [
						{ role: "user", content: "你好", timestamp: 1000, entryId: "u1" },
						{ role: "assistant", content: "这是一段流式回复正文。", timestamp: 2000, entryId: "a1" },
					],
				})}
			/>,
		);

		const settledMarkdown = screen.getByTestId("markdown-body");
		const settledBubble = settledMarkdown.closest(".inno-assistant-message")!;
		// Exact same DOM node survives live -> settled without unmount/remount.
		expect(settledMarkdown).toBe(liveMarkdown);
		expect(settledBubble).toBe(liveBubble);
		expect(settledBubble.className).not.toContain("max-w-[78%]");
		expect(settledBubble.querySelector(".inno-message-actions")).not.toBeNull();
	});

	it("keeps the prose DOM node mounted when a trace-backed reply settles", () => {
		useChatStore.setState({
			isSending: true,
			streamingText: "最终结论",
			streamingStartedAt: "2026-11-28T15:00:00.000Z",
			streamingTrace: [
				{ id: "thinking:0", kind: "thinking", status: "completed", title: "思考", text: "先分析" },
				{ id: "tool:t1", kind: "tool", status: "completed", title: "read", toolCallId: "t1", toolName: "read" },
				{ id: "progress:0", kind: "answer", status: "active", title: "回复", text: "最终结论" },
			],
		});

		const view = renderWithTooltipProvider(
			<ChatConversation {...baseProps({ isSending: true })} />,
		);

		const liveMarkdown = screen.getByTestId("markdown-body");
		expect(liveMarkdown.textContent).toBe("最终结论");

		resetChatStoreStream();
		view.rerender(
			<ChatConversation
				{...baseProps({
					isSending: false,
					messages: [
						{ role: "user", content: "分析代码", timestamp: 1000, entryId: "u1" },
						{
							role: "assistant",
							content: "最终结论",
							timestamp: 2000,
							entryId: "a1",
							traceStartedAt: "2026-11-28T15:00:00.000Z",
							traceFinishedAt: "2026-11-28T15:00:02.000Z",
							trace: [
								{ id: "thinking:0", kind: "thinking", status: "completed", title: "思考", text: "先分析" },
								{ id: "tool:t1", kind: "tool", status: "completed", title: "read", toolCallId: "t1", toolName: "read" },
								{ id: "legacy:answer", kind: "answer", status: "completed", title: "回复", text: "最终结论" },
							],
						},
					],
				})}
			/>,
		);

		// Even when canonical step IDs normalize (progress:0 -> legacy:answer),
		// the prose DOM node stays mounted in place.
		const settledMarkdown = screen.getByTestId("markdown-body");
		expect(settledMarkdown).toBe(liveMarkdown);
	});

	it("renders cold-loaded plain-text assistant replies at full 100% lane width", () => {
		const { container } = renderWithTooltipProvider(
			<ChatConversation
				{...baseProps({
					isSending: false,
					messages: [
						{ role: "user", content: "hi", timestamp: 1000, entryId: "u1" },
						{ role: "assistant", content: "hello world", timestamp: 2000, entryId: "a1" },
					],
				})}
			/>,
		);
		const bubble = container.querySelector(".inno-assistant-message")!;
		expect(bubble.className).toContain("w-full");
		expect(bubble.className).not.toContain("max-w-[78%]");
	});

	it("keeps prior settled turns mounted in place when sending consecutive messages in the same conversation", () => {
		const sessionId = "same-session.jsonl";
		useChatStore.setState({
			isSending: true,
			streamingText: "第一轮回复",
			streamingTrace: [
				{ id: "progress:0", kind: "answer", status: "active", title: "回复", text: "第一轮回复" },
			],
		});

		const turn1User = { role: "user" as const, content: "第一句", timestamp: 1000, entryId: "u1" };
		const view = renderWithTooltipProvider(
			<ChatConversation {...baseProps({ isSending: true, messages: [turn1User] })} sessionId={sessionId} />,
		);

		const turn1LiveMarkdown = screen.getByTestId("markdown-body");
		const turn1LiveBubble = turn1LiveMarkdown.closest(".inno-assistant-message")!;

		// Turn 1 settles.
		resetChatStoreStream();
		const turn1Assistant = { role: "assistant" as const, content: "第一轮回复", timestamp: 2000, entryId: "a1" };
		view.rerender(
			<ChatConversation
				{...baseProps({ isSending: false, messages: [turn1User, turn1Assistant] })}
				sessionId={sessionId}
			/>,
		);
		expect(screen.getByTestId("markdown-body")).toBe(turn1LiveMarkdown);

		// Send turn 2 in the same conversation and stream its reply.
		useChatStore.setState({
			isSending: true,
			streamingText: "第二轮流式回复",
			streamingTrace: [
				{ id: "progress:1", kind: "answer", status: "active", title: "回复", text: "第二轮流式回复" },
			],
		});
		const turn2User = { role: "user" as const, content: "第二句", timestamp: 3000 };
		view.rerender(
			<ChatConversation
				{...baseProps({ isSending: true, messages: [turn1User, turn1Assistant, turn2User] })}
				sessionId={sessionId}
			/>,
		);

		const markdownBodies = screen.getAllByTestId("markdown-body");
		expect(markdownBodies).toHaveLength(2);
		// Turn 1 stays mounted under the exact same DOM node instead of unmounting/remounting.
		expect(markdownBodies[0]).toBe(turn1LiveMarkdown);
		expect(markdownBodies[0]!.closest(".inno-assistant-message")).toBe(turn1LiveBubble);
		expect(markdownBodies[1]!.textContent).toBe("第二轮流式回复");
	});

	it("keeps the optimistic user bubble mounted when canonical history updates its timestamp", () => {
		const sessionId = "optimistic-user.jsonl";
		useChatStore.setState({
			isSending: true,
			streamingText: "流式回复",
			streamingTrace: [
				{ id: "progress:0", kind: "answer", status: "active", title: "回复", text: "流式回复" },
			],
		});
		const optimisticUser = { role: "user" as const, content: "帮我检查一下", timestamp: 1000, renderKey: "client:req-1", transient: true, complete: false };
		const view = renderWithTooltipProvider(
			<ChatConversation
				{...baseProps({ isSending: true, messages: [optimisticUser] })}
				sessionId={sessionId}
			/>,
		);
		const userBubbleBefore = view.container.querySelector(".inno-user-message");
		expect(userBubbleBefore).not.toBeNull();

		// End-of-turn canonical reload returns the persisted user message with a server timestamp
		// while preserving the optimistic message's renderKey via mergeCanonicalMessages.
		resetChatStoreStream();
		const canonicalUser = { role: "user" as const, content: "帮我检查一下", timestamp: 1042, entryId: "u-server-1", renderKey: "client:req-1", transient: false, complete: true };
		const canonicalAssistant = { role: "assistant" as const, content: "流式回复", timestamp: 2000, entryId: "a-server-1", transient: false, complete: true };
		view.rerender(
			<ChatConversation
				{...baseProps({ isSending: false, messages: [canonicalUser, canonicalAssistant] })}
				sessionId={sessionId}
			/>,
		);
		expect(view.container.querySelector(".inno-user-message")).toBe(userBubbleBefore);
	});

	it("does not remount outgoing session rows when sessionId changes one render before messages swap", () => {
		const sessionAMessages = [
			{ role: "user" as const, content: "会话 A 问题", timestamp: 1000, entryId: "a-u1" },
			{ role: "assistant" as const, content: "会话 A 回复", timestamp: 2000, entryId: "a-a1" },
		];
		const view = renderWithTooltipProvider(
			<ChatConversation
				{...baseProps({ isSending: false, messages: sessionAMessages })}
				sessionId="session-a.jsonl"
			/>,
		);
		const userBubbleA = view.container.querySelector(".inno-user-message");
		expect(userBubbleA).not.toBeNull();

		// sessionsStore.openSession updates sessionId before chatStore swaps messages.
		view.rerender(
			<ChatConversation
				{...baseProps({ isSending: false, messages: sessionAMessages })}
				sessionId="session-b.jsonl"
			/>,
		);
		expect(view.container.querySelector(".inno-user-message")).toBe(userBubbleA);
	});

	it("reuses the same ActiveAssistantTurn DOM node on live-to-settled handoff after multiple mid-turn steers", () => {
		const sessionId = "multi-steer-handoff.jsonl";
		const initialUser = { role: "user" as const, content: "生成doc", timestamp: 1000, entryId: "u-0", renderKey: "u-0" };
		useChatStore.setState({
			isSending: true,
			streamingText: "最终文档已生成",
			streamingTrace: [
				{ id: "tool:0", kind: "tool", status: "completed", title: "创建文档", toolName: "write" },
				{ id: "steer:1", kind: "steer", status: "completed", title: "请你继续", text: "请你继续", startedAt: 1100 },
				{ id: "steer:2", kind: "steer", status: "completed", title: "你好", text: "你好", startedAt: 1200 },
				{ id: "ans:3", kind: "answer", status: "completed", title: "回复", text: "最终文档已生成" },
			],
		});

		const view = renderWithTooltipProvider(
			<ChatConversation
				{...baseProps({ isSending: true, messages: [initialUser] })}
				sessionId={sessionId}
			/>,
		);
		const liveTurnNode = view.container.querySelector(".inno-active-assistant-turn");
		expect(liveTurnNode).not.toBeNull();

		resetChatStoreStream();
		const settledMessages: ChatMessage[] = [
			initialUser,
			{ role: "assistant", content: "中间片段", timestamp: 1050, entryId: "a-1" },
			{ role: "user", content: "请你继续", timestamp: 1100, entryId: "u-2" },
			{ role: "assistant", content: "中间片段2", timestamp: 1150, entryId: "a-3" },
			{ role: "user", content: "你好", timestamp: 1200, entryId: "u-4" },
			{
				role: "assistant",
				content: "最终文档已生成",
				timestamp: 1300,
				entryId: "a-5",
				traceBaselineIndex: 0,
				trace: [
					{ id: "tool:0", kind: "tool", status: "completed", title: "创建文档", toolName: "write" },
					{ id: "steer:1", kind: "steer", status: "completed", title: "请你继续", text: "请你继续", startedAt: 1100 },
					{ id: "steer:2", kind: "steer", status: "completed", title: "你好", text: "你好", startedAt: 1200 },
					{ id: "ans:3", kind: "answer", status: "completed", title: "回复", text: "最终文档已生成" },
				],
			},
		];
		view.rerender(
			<ChatConversation
				{...baseProps({ isSending: false, messages: settledMessages })}
				sessionId={sessionId}
			/>,
		);

		expect(view.container.querySelector(".inno-active-assistant-turn")).toBe(liveTurnNode);
	});

	it("omits content-visibility paint clipping on settled history rows that render steered user bubbles", () => {
		const settledMessages: ChatMessage[] = [
			{ role: "user", content: "生成doc", timestamp: 1000, entryId: "u-0" },
			{ role: "assistant", content: "中间片段", timestamp: 1050, entryId: "a-1" },
			{ role: "user", content: "给我一个审批卡片", timestamp: 1100, entryId: "u-2" },
			{
				role: "assistant",
				content: "已生成审批卡片",
				timestamp: 1200,
				entryId: "a-3",
				traceBaselineIndex: 0,
				trace: [
					{ id: "tool:0", kind: "tool", status: "completed", title: "创建卡片", toolName: "render_openui" },
					{ id: "steer:1", kind: "steer", status: "completed", title: "给我一个审批卡片", text: "给我一个审批卡片", startedAt: 1100 },
					{ id: "ans:2", kind: "answer", status: "completed", title: "回复", text: "已生成审批卡片" },
				],
			},
			{ role: "user", content: "普通追问", timestamp: 2000, entryId: "u-4" },
			{ role: "assistant", content: "普通回复", timestamp: 2100, entryId: "a-5" },
		];
		const view = renderWithTooltipProvider(
			<ChatConversation
				{...baseProps({ isSending: false, messages: settledMessages })}
				sessionId="settled-steer-clip.jsonl"
			/>,
		);

		const steeredRow = view.container.querySelector<HTMLElement>('.inno-history-message-row[data-entry-id="a-3"]');
		const plainAssistantRow = view.container.querySelector<HTMLElement>('.inno-history-message-row[data-entry-id="a-5"]');
		expect(steeredRow).not.toBeNull();
		expect(steeredRow!.className).not.toContain("[content-visibility:auto]");
		expect(plainAssistantRow?.className).toContain("[content-visibility:auto]");
	});
});

it("shows a looping progress ring on the jump-to-latest button while streaming or waiting for user answer", () => {
	const view = renderWithTooltipProvider(
		<ChatConversation {...baseProps()} showLatestButton />,
	);
	const button = () => screen.getByRole("button", { name: "回到最新位置" });
	expect(button().getAttribute("data-active")).toBeNull();
	expect(button().querySelector(".inno-latest-ring")).toBeNull();

	// AI streaming
	view.rerender(<ChatConversation {...baseProps({ isSending: true })} showLatestButton />);
	expect(button().getAttribute("data-active")).toBe("true");
	expect(button().querySelector(".inno-latest-ring svg")?.getAttribute("width")).toBe("30");

	// Waiting for user answer (e.g. pending question after turn pauses or restores)
	view.rerender(
		<ChatConversation
			{...baseProps({
				isSending: false,
				pendingQuestion: {
					questionId: "q-ring",
					params: {
						questions: [{ header: "确认", question: "继续吗？", options: [{ label: "是", description: "" }] }],
					},
				},
			})}
			showLatestButton
		/>,
	);
	expect(button().getAttribute("data-active")).toBe("true");
	expect(button().querySelector(".inno-latest-ring")).toBeTruthy();

	// Idle again
	view.rerender(<ChatConversation {...baseProps({ isSending: false, pendingQuestion: null })} showLatestButton />);
	expect(button().getAttribute("data-active")).toBeNull();
	expect(button().querySelector(".inno-latest-ring")).toBeNull();
});

it("shows the AI disclaimer below the conversation composer only", () => {
	const view = renderWithTooltipProvider(
		<ChatConversation {...baseProps()} composer={<div data-testid="composer-slot" />} />,
	);
	const composerWrap = view.container.querySelector(".inno-conversation-composer-wrap")!;
	const disclaimer = screen.getByText("内容由 AI 生成，请仔细甄别");
	expect(disclaimer.classList.contains("inno-conversation-disclaimer")).toBe(true);
	expect(composerWrap.compareDocumentPosition(disclaimer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

	view.rerender(<ChatConversation {...baseProps()} composer={null} />);
	expect(screen.queryByText("内容由 AI 生成，请仔细甄别")).toBeNull();

	renderWithTooltipProvider(
		<ChatWelcome
			busyBlocker={null}
			composer={<div data-testid="welcome-composer-slot" />}
			wsError=""
		/>,
	);
	expect(screen.queryByText("内容由 AI 生成，请仔细甄别")).toBeNull();
});
