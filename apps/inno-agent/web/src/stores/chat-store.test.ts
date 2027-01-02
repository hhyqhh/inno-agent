import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	streamChat: vi.fn(),
	abortChat: vi.fn(),
	getChatStatus: vi.fn(),
	streamSessionEvents: vi.fn(),
	submitChatQuestion: vi.fn(),
	submitChatPermission: vi.fn(),
	steerChat: vi.fn(),
	cancelSteerChat: vi.fn(),
	streamJobRun: vi.fn(),
	getSession: vi.fn(),
	refresh: vi.fn(),
	refreshUntilTopic: vi.fn(),
	ensureWindowForPanel: vi.fn(),
	appStore: {
		workspaceWidth: 640,
		workspaceMode: "half" as "collapsed" | "quarter" | "half" | "full",
		setRightPanelTab: vi.fn(),
		setWorkspaceWidth: vi.fn(),
		setWorkspaceMode: vi.fn(),
	},
}));

vi.mock("../api/chat.js", () => ({
	streamChat: mocks.streamChat,
	abortChat: mocks.abortChat,
	getChatStatus: mocks.getChatStatus,
	getChatQueue: vi.fn().mockResolvedValue({ active: [] }),
	streamSessionEvents: mocks.streamSessionEvents,
	submitChatQuestion: mocks.submitChatQuestion,
	submitChatPermission: mocks.submitChatPermission,
	steerChat: mocks.steerChat,
	cancelSteerChat: mocks.cancelSteerChat,
}));

vi.mock("../api/jobs.js", () => ({
	streamJobRun: mocks.streamJobRun,
}));

vi.mock("../api/sessions.js", () => ({ getSession: mocks.getSession }));
vi.mock("./notebook-store.js", () => {
	const loadAll = vi.fn();
	return { useNotebookStore: { getState: () => ({ loadAll }) } };
});
vi.mock("./app-store.js", () => ({
	useAppStore: { getState: () => mocks.appStore },
}));
vi.mock("./window-expansion.js", () => ({
	ensureWindowForPanel: mocks.ensureWindowForPanel,
	isProgrammaticWindowExpanding: () => false,
}));
vi.mock("./workspace-store.js", () => {
	const workspaceState = {
		activeWorkspaceId: "workspace-1",
		streamingPreview: null,
		clearStreamingPreview: vi.fn(),
		finishStreamingPreview: vi.fn(),
		updateStreamingPreview: vi.fn(),
		startStreamingPreview: vi.fn(),
		loadTree: vi.fn(),
		loadActivity: vi.fn(),
		selectFile: vi.fn(),
	};
	return { useWorkspaceStore: { getState: () => workspaceState } };
});

import { ApiError } from "../api/client.js";
import { createChatStore, registerSessionsStoreBridge } from "./chat-store.js";
import { CHAT_RETRY_INPUT_CACHE_LIMIT } from "./chat-store-types.js";

let visibleSession = "session.jsonl";
registerSessionsStoreBridge({
	get currentSessionId() { return visibleSession; },
	refreshUntilTopic: mocks.refreshUntilTopic,
});
import { useWorkspaceStore } from "./workspace-store.js";
import type { ChatStreamEvent, QuestionnaireResult, StreamEventEnvelope } from "../types/chat.js";
import { answeredQuestionnaireFromTool, readRestoredQuestionPrompt } from "../utils/questionnaire.js";
import { extractTodoTasks } from "../react/chat/TodoWidget.js";

const CLIENT_REQUEST_ID = "00000000-0000-4000-8000-000000000001";

function envelope(eventId: number, event: ChatStreamEvent): StreamEventEnvelope {
	return {
		eventId,
		sessionId: "session.jsonl",
		turnId: "turn-1",
		clientRequestId: CLIENT_REQUEST_ID,
		event,
	};
}

function activeSnapshot() {
	return {
		found: true,
		stream: {
			sessionId: "session.jsonl",
			turnId: "turn-1",
			clientRequestId: CLIENT_REQUEST_ID,
			workspaceId: "workspace-1",
			status: "running" as const,
			createdAt: new Date().toISOString(),
			inputSnapshot: { prompt: "hello", submittedAt: new Date().toISOString(), images: [] },
			activeTools: [],
			lastEventId: 3,
			cancelRequested: false,
			baselineMessageCount: 0,
			baselineSessionRevision: "0:0",
			persisted: false,
		},
	};
}

describe("ChatStore stream ownership", () => {
	beforeEach(() => {
		visibleSession = "session.jsonl";
		vi.clearAllMocks();
		vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue(CLIENT_REQUEST_ID);
		mocks.abortChat.mockResolvedValue(undefined);
		mocks.submitChatQuestion.mockResolvedValue({ accepted: true });
		mocks.submitChatPermission.mockResolvedValue({ accepted: true });
		mocks.steerChat.mockResolvedValue({ queued: true, steerId: "steer-1" });
		mocks.cancelSteerChat.mockResolvedValue(true);
		mocks.getChatStatus.mockResolvedValue(activeSnapshot());
		mocks.getSession.mockResolvedValue({ messages: [], messageCount: 0, sessionRevision: "0:0" });
		mocks.ensureWindowForPanel.mockResolvedValue("unavailable");
		mocks.appStore.workspaceWidth = 640;
		mocks.appStore.workspaceMode = "half";
		useWorkspaceStore.getState().activeWorkspaceId = "workspace-1";
	});


	it("rejects a late send from a different session before appending an optimistic message", async () => {
		const store = createChatStore();
		store.getState().loadHistory([], "session.jsonl");
		mocks.streamChat.mockImplementation(async function* () { yield envelope(1, { type: "aborted", persisted: false }); });
		await store.getState().send("late", undefined, "other.jsonl");
		expect(mocks.streamChat).not.toHaveBeenCalled();
		expect(store.getState().messages).toEqual([]);
		expect(store.getState().isSending).toBe(false);
	});

	it.each(["navigate", "failure", "busy", "success"])("claims a queued reply only after successful dismissal (%s)", async (mode) => {
		const store = createChatStore();
		const id = "session.jsonl";
		store.getState().loadHistory([], id);
		store.getState().restorePendingQuestion({
			sessionId: id, turnId: "t", questionId: "q", params: { questions: [] }, restored: true,
		});
		const pending = Promise.withResolvers<{ accepted: boolean }>();
		mocks.submitChatQuestion.mockReturnValueOnce(pending.promise);
		const send = vi.fn(async () => {});
		store.setState({ send });
		store.getState().enqueueFollowUp(id, { prompt: "keep" });
		store.getState().resumeFollowUps(id);
		if (mode === "navigate") {
			store.getState().detach();
			store.getState().loadHistory([], "other.jsonl");
		}
		if (mode === "busy") store.setState({ isSending: true });
		if (mode === "failure") pending.reject(new Error("offline"));
		else pending.resolve({ accepted: true });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(send).toHaveBeenCalledTimes(mode === "success" ? 1 : 0);
		expect(store.getState().getFollowUps(id)).toHaveLength(mode === "success" ? 0 : 1);
	});

	it("starts the processing clock at the running event after waiting in the queue", async () => {
		const startedAt = "2026-11-29T00:01:00.000Z";
		const store = createChatStore();
		mocks.streamChat.mockImplementationOnce(async function* () {
			yield { ...envelope(1, { type: "stream_state", status: "queued" }), occurredAt: "2026-11-29T00:00:00.000Z" };
			expect(store.getState().streamingStartedAt).toBeNull();
			yield { ...envelope(2, { type: "stream_state", status: "running" }), occurredAt: startedAt };
			expect(store.getState().streamingStartedAt).toBe(startedAt);
			yield envelope(3, { type: "aborted", message: "Stopped", persisted: false });
		});

		await store.getState().send("hello");
		expect(store.getState().messages.at(-1)?.traceStartedAt).toBe(startedAt);
	});

	it("keeps the processing clock stopped when reopening a queued turn", async () => {
		const store = createChatStore();
		mocks.streamSessionEvents.mockImplementationOnce(async function* () {
			expect(store.getState().streamingStartedAt).toBeNull();
			yield envelope(1, { type: "aborted", message: "Stopped", persisted: false });
		});
		await store.getState().resumeStream("session.jsonl", { ...activeSnapshot().stream, status: "queued", lastEventId: 0 });
		expect(store.getState().messages.at(-1)?.traceStartedAt).toBeUndefined();
	});

	it("preserves renderKey on resumed user turns through canonical history handoff", async () => {
		const store = createChatStore();
		const snapshot = activeSnapshot().stream;
		mocks.getSession.mockResolvedValueOnce({
			messages: [
				{ role: "user", content: snapshot.inputSnapshot.prompt, timestamp: 1700000001000, entryId: "entry-u1" },
				{ role: "assistant", content: "继续聊", timestamp: 1700000002000, entryId: "entry-a1" },
			],
			messageCount: 2,
			sessionRevision: "2:2",
		});
		mocks.streamSessionEvents.mockImplementationOnce(async function* () {
			yield envelope(1, { type: "stream_state", status: "running" });
			yield envelope(2, { type: "done", fullText: "继续聊", persisted: true, finalMessageCount: 2, finalSessionRevision: "2:2" });
		});

		await store.getState().resumeStream("session.jsonl", { ...snapshot, lastEventId: 0 }, []);
		expect(store.getState().messages[0]).toMatchObject({
			role: "user",
			entryId: "entry-u1",
			renderKey: `client:${snapshot.clientRequestId}`,
		});
	});

	it("keeps the owner while a scoped cancellation waits for its terminal event", async () => {
		let releaseTerminal!: () => void;
		const terminalReady = new Promise<void>((resolve) => { releaseTerminal = resolve; });
		mocks.streamChat.mockImplementation(async function* () {
			yield envelope(1, { type: "stream_state", status: "queued" });
			await terminalReady;
			yield envelope(2, { type: "aborted", message: "Stopped", persisted: false });
		});

		const store = createChatStore();
		const sending = store.getState().send("hello");
		await vi.waitFor(() => expect(store.getState().isSending).toBe(true));
		store.getState().cancel();
		await vi.waitFor(() => expect(mocks.abortChat).toHaveBeenCalledWith("session.jsonl", "turn-1"));
		expect(store.getState().isSending).toBe(true);
		releaseTerminal();
		await sending;
		expect(store.getState().isSending).toBe(false);
		expect(store.getState().messages.at(-1)).toMatchObject({ role: "assistant", transient: true, complete: false });
	});

	it("streams a manual job run through runJobStream, tags scheduler user message, and cancels via turnId", async () => {
		let releaseTerminal!: () => void;
		const terminalReady = new Promise<void>((resolve) => { releaseTerminal = resolve; });
		const receivedTypes: string[] = [];
		mocks.streamJobRun.mockImplementationOnce(async function* (id, sessionId, clientRequestId, _signal, occurrenceId) {
			expect(id).toBe("job-1");
			expect(sessionId).toBe("session.jsonl");
			expect(clientRequestId).toBe(CLIENT_REQUEST_ID);
			expect(occurrenceId).toBe("job-1:2026-12-25");
			yield envelope(1, { type: "stream_state", status: "queued" });
			yield envelope(2, { type: "stream_state", status: "running" });
			yield envelope(3, { type: "text_delta", delta: "已开始" });
			await terminalReady;
			yield envelope(4, { type: "aborted", message: "任务已停止", persisted: false });
		});

		const store = createChatStore();
		store.getState().loadHistory([], "session.jsonl");
		const running = store.getState().runJobStream({
			jobId: "job-1",
			prompt: "每日复习",
			sessionId: "session.jsonl",
			occurrenceId: "job-1:2026-12-25",
			onEventEnvelope: (env) => { receivedTypes.push(env.event.type); },
		});

		await vi.waitFor(() => expect(store.getState().streamingText).toBe("已开始"));
		expect(store.getState().isSending).toBe(true);
		expect(store.getState().messages[0]).toMatchObject({
			role: "user",
			content: "每日复习",
			channel: "scheduler",
		});
		expect(receivedTypes).toEqual(["stream_state", "stream_state", "text_delta"]);

		store.getState().cancel();
		await vi.waitFor(() => expect(mocks.abortChat).toHaveBeenCalledWith("session.jsonl", "turn-1"));
		releaseTerminal();
		await running;

		expect(store.getState().isSending).toBe(false);
		expect(store.getState().messages.at(-1)).toMatchObject({
			role: "assistant",
			content: "已开始",
			transient: true,
			complete: false,
		});
	});

	it("rolls back optimistic user message and rethrows 4xx pre-start ApiError in runJobStream", async () => {
		const error = new ApiError(400, "提醒类任务不支持流式执行", { error: "reminder_not_streamable" });
		mocks.streamJobRun.mockImplementationOnce(async function* () {
			throw error;
		});

		const store = createChatStore();
		store.getState().loadHistory([{ role: "user", content: "old", timestamp: 100 }], "session.jsonl");
		await expect(
			store.getState().runJobStream({
				jobId: "job-reminder",
				prompt: "提醒我喝水",
				sessionId: "session.jsonl",
			}),
		).rejects.toBe(error);

		expect(store.getState().isSending).toBe(false);
		expect(store.getState().messages).toEqual([{ role: "user", content: "old", timestamp: 100 }]);
	});

	it("resumes already-terminal turns in resumeStream and handles expectedTurnId mismatch cleanly", async () => {
		const store = createChatStore();

		// 1. expectedTurnId mismatch refreshes canonical history without attaching SSE.
		mocks.getSession.mockResolvedValueOnce({
			messages: [{ role: "assistant", content: "已落盘结果", timestamp: 200 }],
			messageCount: 1,
			sessionRevision: "1:1",
		});
		await store.getState().resumeStream(
			"session.jsonl",
			{ ...activeSnapshot().stream, turnId: "turn-other" },
			undefined,
			{ expectedTurnId: "turn-expected" },
		);
		expect(mocks.streamSessionEvents).not.toHaveBeenCalled();
		expect(store.getState().isSending).toBe(false);
		expect(store.getState().messages).toEqual([{ role: "assistant", content: "已落盘结果", timestamp: 200 }]);

		// 2. Terminal completed snapshot with lastEventId=0 reloads persisted canonical history directly.
		mocks.getSession.mockResolvedValueOnce({
			messages: [
				{ role: "user", content: "hello", timestamp: 1 },
				{ role: "assistant", content: "已结束结果", timestamp: 2 },
			],
			messageCount: 2,
			sessionRevision: "2:2",
		});
		await store.getState().resumeStream(
			"session.jsonl",
			{
				...activeSnapshot().stream,
				status: "completed",
				lastEventId: 0,
				persisted: true,
				finalMessageCount: 2,
				finalSessionRevision: "2:2",
			},
			[],
			{ expectedTurnId: "turn-1" },
		);
		expect(mocks.streamSessionEvents).not.toHaveBeenCalled();
		expect(store.getState().isSending).toBe(false);
		expect(store.getState().messages.at(-1)).toMatchObject({ role: "assistant", content: "已结束结果" });

		// 3. Terminal aborted snapshot with buffered events replays history and settles via snapshotTerminal.
		mocks.streamSessionEvents.mockImplementationOnce(async function* () {
			yield envelope(1, { type: "stream_state", status: "running" });
			yield envelope(2, { type: "text_delta", delta: "半截" });
		});
		await store.getState().resumeStream(
			"session.jsonl",
			{
				...activeSnapshot().stream,
				status: "aborted",
				lastEventId: 2,
				persisted: false,
			},
			[],
			{ expectedTurnId: "turn-1" },
		);
		expect(mocks.streamSessionEvents).toHaveBeenCalledWith("session.jsonl", "turn-1", 0, expect.any(AbortSignal));
		expect(store.getState().isSending).toBe(false);
		expect(store.getState().messages.at(-1)).toMatchObject({ role: "assistant", content: "半截", transient: true });
	});

	it("uses the last cursor for transient reconnect without clearing accumulated text", async () => {
		mocks.streamChat.mockImplementation(async function* () {
			yield envelope(1, { type: "stream_state", status: "queued" });
			yield envelope(2, { type: "stream_state", status: "running" });
			yield envelope(3, { type: "text_delta", delta: "A" });
			throw new Error("network lost");
		});
		mocks.streamSessionEvents.mockImplementation(async function* () {
			yield envelope(4, { type: "text_delta", delta: "B" });
			yield envelope(5, { type: "aborted", message: "Stopped", persisted: false });
		});

		const store = createChatStore();
		await store.getState().send("hello");
		expect(mocks.streamSessionEvents).toHaveBeenCalledWith("session.jsonl", "turn-1", 3, expect.any(AbortSignal));
		expect(store.getState().messages.at(-1)).toMatchObject({ role: "assistant", content: "AB", transient: true });
	});

	// Mobile browsers kill in-flight streams while the page is suspended; the
	// short reconnect backoff is usually exhausted before the network stack
	// wakes. handleAppResume re-arms recovery without a manual tap.
	it("re-arms an exhausted recovery when the page resumes", async () => {
		mocks.streamChat.mockImplementation(async function* () {
			yield envelope(1, { type: "stream_state", status: "running" });
			throw new Error("network lost");
		});
		let attempts = 0;
		mocks.streamSessionEvents.mockImplementation(async function* () {
			attempts += 1;
			if (attempts < 5) throw new Error("still offline");
			yield envelope(2, { type: "text_delta", delta: "B" });
			yield envelope(3, { type: "aborted", message: "Stopped", persisted: false });
		});

		const store = createChatStore();
		await store.getState().send("hello");
		expect(attempts).toBe(4); // the automatic backoff budget is exhausted
		expect(store.getState().canReconnect).toBe(true);

		await store.getState().handleAppResume();
		expect(attempts).toBe(5);
		expect(store.getState().canReconnect).toBe(false);
		expect(store.getState().messages.at(-1)).toMatchObject({ role: "assistant", content: "B", transient: true });
	});

	// A suspended page can leave the original fetch hanging forever without an
	// error. A stream with no events for long enough is proactively restarted.
	it("proactively restarts a stream that went stale while suspended", async () => {
		mocks.streamChat.mockImplementation(async function* () {
			yield envelope(1, { type: "stream_state", status: "running" });
			yield envelope(2, { type: "text_delta", delta: "A" });
			await new Promise(() => {}); // suspended tab: never resolves, never errors
		});
		mocks.streamSessionEvents.mockImplementation(async function* () {
			yield envelope(3, { type: "text_delta", delta: "B" });
			yield envelope(4, { type: "aborted", message: "Stopped", persisted: false });
		});

		const store = createChatStore();
		void store.getState().send("hello");
		await vi.waitFor(() => expect(store.getState().streamingText).toBe("A"));
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 11_000);
		await store.getState().handleAppResume();
		nowSpy.mockRestore();

		expect(mocks.streamSessionEvents).toHaveBeenCalledWith("session.jsonl", "turn-1", 2, expect.any(AbortSignal));
		expect(store.getState().messages.at(-1)).toMatchObject({ role: "assistant", content: "AB", transient: true });
	});

	it("leaves a healthy, actively streaming owner alone on resume", async () => {
		mocks.streamChat.mockImplementation(async function* () {
			yield envelope(1, { type: "stream_state", status: "running" });
			yield envelope(2, { type: "text_delta", delta: "A" });
			await new Promise(() => {});
		});

		const store = createChatStore();
		void store.getState().send("hello");
		await vi.waitFor(() => expect(store.getState().streamingText).toBe("A"));
		await store.getState().handleAppResume();
		expect(mocks.streamSessionEvents).not.toHaveBeenCalled();
	});

	it("records where a tool call interrupted the assistant text", async () => {
		mocks.streamChat.mockImplementation(async function* () {
			yield envelope(1, { type: "stream_state", status: "running" });
			yield envelope(2, { type: "text_delta", delta: "before" });
			yield envelope(3, { type: "tool_start", toolCallId: "question-1", toolName: "ask_user_question", args: { questions: [] } });
			yield envelope(4, { type: "tool_end", toolCallId: "question-1", toolName: "ask_user_question", result: {}, isError: false });
			yield envelope(5, { type: "aborted", message: "Stopped", persisted: false });
		});

		const store = createChatStore();
		await store.getState().send("hello");

		expect(store.getState().messages.at(-1)?.tools?.[0]).toMatchObject({
			toolCallId: "question-1",
			contentOffset: 6,
		});
	});

	it("publishes an ask-user-question row as soon as tool-call generation begins", async () => {
		let release!: () => void;
		const toolCallFinished = new Promise<void>((resolve) => { release = resolve; });
		let sawPreparingRow = false;
		mocks.streamChat.mockImplementation(async function* () {
			yield envelope(1, { type: "stream_state", status: "running" });
			yield envelope(2, { type: "tool_call_start", toolCallId: "question-1", toolName: "ask_user_question" });
			await toolCallFinished;
			yield envelope(3, { type: "aborted", message: "Stopped", persisted: false });
		});

		const store = createChatStore();
		const unsubscribe = store.subscribe((state) => {
			if (state.streamingTrace.some((step) => step.toolCallId === "question-1" && step.status === "preparing")) {
				sawPreparingRow = true;
			}
		});
		const sending = store.getState().send("hello");
		try {
			await vi.waitFor(() => expect(sawPreparingRow).toBe(true));
		} finally {
			release();
			unsubscribe();
		}
		await sending;
	});

	it("keeps opening the streaming preview when native window expansion is unavailable", async () => {
		mocks.appStore.workspaceWidth = 420;
		mocks.appStore.workspaceMode = "collapsed";
		mocks.streamChat.mockImplementation(async function* () {
			yield envelope(1, { type: "stream_state", status: "running" });
			yield envelope(2, {
				type: "tool_start",
				toolCallId: "write-1",
				toolName: "write",
				args: { path: "notes.md", content: "# Generated notes" },
			});
			yield envelope(3, { type: "aborted", message: "Stopped", persisted: false });
		});

		const store = createChatStore();
		await store.getState().send("generate notes");
		await vi.waitFor(() => expect(mocks.ensureWindowForPanel).toHaveBeenCalledWith("right", 480, "half"));
		await vi.waitFor(() => expect(mocks.appStore.setRightPanelTab).toHaveBeenCalledWith("preview"));
		expect(mocks.appStore.setWorkspaceWidth).toHaveBeenCalledWith(480, undefined, "none");
		expect(mocks.appStore.setWorkspaceMode).toHaveBeenCalledWith("half");
	});

	it("preserves a wider workspace width when auto-opening a streaming preview", async () => {
		mocks.appStore.workspaceWidth = 600;
		mocks.appStore.workspaceMode = "collapsed";
		mocks.streamChat.mockImplementation(async function* () {
			yield envelope(1, { type: "stream_state", status: "running" });
			yield envelope(2, {
				type: "tool_start",
				toolCallId: "write-1",
				toolName: "write",
				args: { path: "notes.md", content: "# Generated notes" },
			});
			yield envelope(3, { type: "aborted", message: "Stopped", persisted: false });
		});

		const store = createChatStore();
		await store.getState().send("generate notes");
		await vi.waitFor(() => expect(mocks.ensureWindowForPanel).toHaveBeenCalledWith("right", 600, "half"));
		await vi.waitFor(() => expect(mocks.appStore.setRightPanelTab).toHaveBeenCalledWith("preview"));
		expect(mocks.appStore.setWorkspaceWidth).not.toHaveBeenCalled();
		expect(mocks.appStore.setWorkspaceMode).toHaveBeenCalledWith("half");
	});

	it.each(["report.docx", "deck.pptx", "budget.xlsx", "legacy.doc", "legacy.ppt", "legacy.xls", ".inno-previews/report.pdf", ".inno-previews/report-p0.png"])("keeps generic writes to %s in chat without opening previews", async (path) => {
		mocks.appStore.workspaceMode = "collapsed";
		mocks.streamChat.mockImplementation(async function* () {
			yield envelope(1, { type: "tool_start", toolCallId: "write-1", toolName: "write", args: { path, content: "data" } });
			yield envelope(2, { type: "tool_end", toolCallId: "write-1", toolName: "write", result: { path }, isError: false });
			yield envelope(3, { type: "workspace_change", toolCallId: "write-1", toolName: "write", changes: [{ path, change: "created" }] });
			yield envelope(4, { type: "aborted", persisted: false });
		});
		const store = createChatStore();
		await store.getState().send("create a document");
		expect(useWorkspaceStore.getState().loadTree).toHaveBeenCalled();
		expect(useWorkspaceStore.getState().startStreamingPreview).not.toHaveBeenCalled();
		expect(useWorkspaceStore.getState().selectFile).not.toHaveBeenCalled();
		expect(mocks.ensureWindowForPanel).not.toHaveBeenCalled();
		expect(mocks.appStore.setRightPanelTab).not.toHaveBeenCalled();
	});

	it.each(["office_create_document", "office_edit_document", "office_render_document"])("refreshes files silently for %s, including accompanying output", async (toolName) => {
		mocks.streamChat.mockImplementation(async function* () {
			yield envelope(1, { type: "workspace_change", toolName, changes: [
				{ path: "report.docx", change: "modified" },
				{ path: "report.pdf", change: "created" },
				{ path: "notes.md", change: "created" },
			] });
			yield envelope(2, { type: "aborted", persisted: false });
		});
		await createChatStore().getState().send("edit the document");
		expect(useWorkspaceStore.getState().loadTree).toHaveBeenCalled();
		expect(useWorkspaceStore.getState().selectFile).not.toHaveBeenCalled();
		expect(mocks.ensureWindowForPanel).not.toHaveBeenCalled();
	});

	it.each([false, true])("keeps a pending Office file refresh scoped to its workspace after the turn ends (navigate=%s)", async (navigate) => {
		let releaseTree!: () => void;
		const treeReady = new Promise<void>((resolve) => { releaseTree = resolve; });
		let applied = false;
		vi.mocked(useWorkspaceStore.getState().loadTree).mockImplementationOnce(async (isCurrent = () => true) => {
			await treeReady;
			applied = isCurrent();
		});
		mocks.streamChat.mockImplementation(async function* () {
			yield envelope(1, { type: "workspace_change", toolName: "office_create_document", changes: [{ path: "deck.pptx", change: "created" }] });
			yield envelope(2, { type: "aborted", persisted: false });
		});
		try {
			const store = createChatStore();
			await store.getState().send("create slides");
			expect(store.getState().isSending).toBe(false);
			// Activity must refresh directly, even without a mounted start page or
			// while the tree response is still pending.
			expect(useWorkspaceStore.getState().loadActivity).toHaveBeenCalledOnce();
			if (navigate) useWorkspaceStore.getState().activeWorkspaceId = "workspace-2";
		} finally {
			releaseTree();
		}
		await treeReady;
		expect(applied).toBe(!navigate);
		expect(useWorkspaceStore.getState().selectFile).not.toHaveBeenCalled();
		expect(mocks.ensureWindowForPanel).not.toHaveBeenCalled();
	});

	it("publishes reopened history and its pending questionnaire together after replay", async () => {
		const stream = activeSnapshot().stream;
		const params = {
			questions: [{ question: "Choose one", header: "Choice", options: [{ label: "A", description: "First" }] }],
		};
		const pendingQuestion = { sessionId: stream.sessionId, turnId: stream.turnId, questionId: "question-card", params };
		let reachQuestion!: () => void;
		const replayReady = new Promise<void>((resolve) => { reachQuestion = resolve; });
		let releaseReplay!: () => void;
		const replayPaused = new Promise<void>((resolve) => { releaseReplay = resolve; });
		mocks.streamSessionEvents.mockImplementation(async function* (_sessionId: string, _turnId: string, _after: number, signal: AbortSignal) {
			yield envelope(1, { type: "stream_state", status: "running" });
			yield envelope(2, { type: "tool_start", toolCallId: "question-tool", toolName: "ask_user_question", args: params });
			reachQuestion();
			await replayPaused;
			yield envelope(3, { type: "question", questionId: pendingQuestion.questionId, params });
			if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
		});
		const store = createChatStore();
		const published: Array<{ question: string | undefined; trace: boolean }> = [];
		store.subscribe((state) => {
			if (state.messages.length > 0) {
				published.push({
					question: state.pendingQuestion?.questionId,
					trace: state.streamingTrace.some((step) => step.questionId === pendingQuestion.questionId),
				});
			}
		});
		const resuming = store.getState().resumeStream(stream.sessionId, { ...stream, pendingQuestion, baselineMessageCount: 1 }, [
			{ role: "assistant", content: "Previous reply", timestamp: 1 },
		]);
		try {
			await replayReady;
			expect(store.getState().isRestoringQuestionTurn).toBe(true);
			expect(store.getState().isSending).toBe(true);
			expect(published).toEqual([]);
			releaseReplay();
			await vi.waitFor(() => expect(store.getState().isRestoringQuestionTurn).toBe(false));
			expect(store.getState().messages.map((message) => message.content)).toEqual(["Previous reply", "hello"]);
			expect(published.length).toBeGreaterThan(0);
			expect(published.every((state) => state.question === pendingQuestion.questionId && state.trace)).toBe(true);
		} finally {
			store.getState().detach();
			releaseReplay();
			await resuming;
		}
	});

	it("reveals history when a pending-question replay stalls", async () => {
		vi.useFakeTimers();
		const stream = activeSnapshot().stream;
		const pendingQuestion = {
			sessionId: stream.sessionId,
			turnId: stream.turnId,
			questionId: "question-card",
			params: { questions: [] },
		};
		mocks.streamSessionEvents.mockImplementation(async function* (_sessionId: string, _turnId: string, _after: number, signal: AbortSignal) {
			await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
		});
		const store = createChatStore();
		const resuming = store.getState().resumeStream(stream.sessionId, { ...stream, pendingQuestion });
		try {
			expect(store.getState().isRestoringQuestionTurn).toBe(true);
			await vi.advanceTimersByTimeAsync(5_000);
			expect(store.getState().isRestoringQuestionTurn).toBe(false);
			expect(store.getState().messages.map((message) => message.content)).toEqual(["hello"]);
		} finally {
			store.getState().detach();
			await resuming;
			vi.useRealTimers();
		}
	});

	it("materializes the full answered questionnaire as soon as it is submitted", async () => {
		let releaseTool!: () => void;
		const toolFinished = new Promise<void>((resolve) => { releaseTool = resolve; });
		const params = {
			questions: [{
				question: "Choose one",
				header: "Choice",
				options: [
					{ label: "A", description: "First" },
					{ label: "B", description: "Second" },
				],
			}],
		};
		const result: QuestionnaireResult = {
			answers: [{ questionIndex: 0, question: "Choose one", kind: "option", answer: "B" }],
			cancelled: false,
		};
		mocks.streamChat.mockImplementation(async function* () {
			yield envelope(1, { type: "stream_state", status: "running" });
			yield envelope(2, { type: "text_delta", delta: "before" });
			yield envelope(3, { type: "tool_start", toolCallId: "question-tool", toolName: "ask_user_question", args: params });
			yield envelope(4, { type: "question", questionId: "question-card", params });
			await toolFinished;
			yield envelope(5, { type: "tool_end", toolCallId: "question-tool", toolName: "ask_user_question", result, isError: false });
			yield envelope(6, { type: "aborted", message: "Stopped", persisted: false });
		});

		const store = createChatStore();
		const sending = store.getState().send("hello");
		await vi.waitFor(() => expect(store.getState().pendingQuestion?.questionId).toBe("question-card"));
		await store.getState().submitQuestionResponse("question-card", result);

		expect(store.getState().pendingQuestion).toBeNull();
		expect(store.getState().activeTools).toHaveLength(0);
		expect(store.getState().completedTools).toHaveLength(1);
		expect(answeredQuestionnaireFromTool(store.getState().completedTools[0]!)).toEqual({
			questions: params.questions,
			result,
		});

		releaseTool();
		await sending;
	});

	it("keeps a cold-restored answer as a questionnaire during the continuation and after reload", async () => {
		const sessionId = "session.jsonl";
		const questionId = "restored-card";
		const params = {
			questions: [{ question: "Choose one", header: "Choice", options: [{ label: "B", description: "Second" }] }],
		};
		const result: QuestionnaireResult = {
			answers: [{ questionIndex: 0, question: "Choose one", kind: "option", answer: "B" }],
			cancelled: false,
		};
		const history = [
			{ role: "user" as const, content: "hello", timestamp: 1 },
			{ role: "assistant" as const, content: "before", timestamp: 2 },
		];
		const store = createChatStore();
		store.getState().loadHistory(history, sessionId);
		store.getState().restorePendingQuestion({ questionId, sessionId, turnId: "dead-turn", params });
		mocks.submitChatQuestion.mockRejectedValueOnce(new Error("network down"));
		await store.getState().submitQuestionResponse(questionId, result);
		expect(store.getState().pendingQuestion?.questionId).toBe(questionId);
		expect(mocks.streamChat).not.toHaveBeenCalled();

		mocks.submitChatQuestion.mockResolvedValueOnce({ accepted: true, expired: true, sessionId });
		mocks.streamChat.mockImplementation(async function* (prompt: string) {
			expect(store.getState().pendingQuestion).toBeNull();
			expect(store.getState().messages.at(-1)?.content).toBe(prompt);
			mocks.getSession.mockResolvedValueOnce({
				messageCount: 4,
				messages: [...history,
					{ role: "user", content: prompt, timestamp: 3 },
					{ role: "assistant", content: "after", timestamp: 4 },
				],
			});
			yield envelope(1, { type: "done", fullText: "after", persisted: true, finalMessageCount: 4, finalSessionRevision: "4:1" });
		});
		await store.getState().submitQuestionResponse(questionId, result);

		expect(mocks.streamChat).toHaveBeenCalledOnce();
		const reopened = createChatStore();
		reopened.getState().loadHistory(store.getState().messages, sessionId);
		expect(readRestoredQuestionPrompt(reopened.getState().messages[2]!.content)).toEqual({
			questionId,
			questionnaire: { questions: params.questions, result },
		});
		expect(reopened.getState().messages[3]?.content).toBe("after");
	});

	it("replaces a cancelled cold question with its archived card without sending a prompt", async () => {
		const sessionId = "session.jsonl";
		const pending = {
			questionId: "cold-question", sessionId, turnId: "old-turn", restored: true,
			params: { questions: [{ question: "Choose", header: "Choice", options: [{ label: "A", description: "" }] }] },
			createdAt: "2026-11-29T11:33:00.000Z",
		};
		const cancelledQuestion = { ...pending, anchorEntryId: "old-reply" };
		const store = createChatStore();
		store.getState().loadHistory([{ role: "assistant", content: "", entryId: "old-reply", timestamp: 1 }], sessionId);
		store.getState().restorePendingQuestion(pending);
		mocks.submitChatQuestion.mockRejectedValueOnce(new Error("network down"));
		await store.getState().dismissQuestion(pending.questionId);
		expect(store.getState().pendingQuestion).toBe(pending);

		mocks.submitChatQuestion.mockResolvedValueOnce({ accepted: true, expired: true, sessionId, cancelledQuestion });
		await store.getState().dismissQuestion(pending.questionId);
		expect(mocks.submitChatQuestion).toHaveBeenLastCalledWith(
			sessionId, pending.turnId, pending.questionId, { answers: [], cancelled: true }, "old-reply",
		);
		expect(store.getState().pendingQuestion).toBeNull();
		expect(store.getState().messages).toHaveLength(1);
		expect(store.getState().messages[0]?.cancelledQuestions).toEqual([cancelledQuestion]);
		expect(mocks.streamChat).not.toHaveBeenCalled();
	});

	it("restores the pending question when the submit fails before tool_end", async () => {
		let releaseTool!: () => void;
		let rejectSubmit!: (err: Error) => void;
		const toolFinished = new Promise<void>((resolve) => { releaseTool = resolve; });
		mocks.submitChatQuestion.mockReturnValue(new Promise((_, reject) => { rejectSubmit = reject; }));
		const params = {
			questions: [{
				question: "Choose one",
				header: "Choice",
				options: [{ label: "A", description: "First" }, { label: "B", description: "Second" }],
			}],
		};
		const result: QuestionnaireResult = {
			answers: [{ questionIndex: 0, question: "Choose one", kind: "option", answer: "B" }],
			cancelled: false,
		};
		mocks.streamChat.mockImplementation(async function* () {
			yield envelope(1, { type: "stream_state", status: "running" });
			yield envelope(2, { type: "tool_start", toolCallId: "question-tool", toolName: "ask_user_question", args: params });
			yield envelope(3, { type: "question", questionId: "question-card", params });
			await toolFinished;
			yield envelope(4, { type: "tool_end", toolCallId: "question-tool", toolName: "ask_user_question", result, isError: false });
			yield envelope(5, { type: "aborted", message: "Stopped", persisted: false });
		});

		const store = createChatStore();
		const sending = store.getState().send("hello");
		await vi.waitFor(() => expect(store.getState().pendingQuestion?.questionId).toBe("question-card"));
		const submitting = store.getState().submitQuestionResponse("question-card", result);
		await vi.waitFor(() => expect(store.getState().completedTools).toHaveLength(1));
		rejectSubmit(new Error("network down"));
		await submitting;

		expect(store.getState().pendingQuestion?.questionId).toBe("question-card");
		expect(store.getState().completedTools).toHaveLength(0);
		expect(store.getState().activeTools.map((tool) => tool.toolCallId)).toEqual(["question-tool"]);
		expect(store.getState().streamingError).toBe("network down");

		releaseTool();
		await sending;
	});

	it("keeps the completed card when tool_end lands before a failed submit", async () => {
		let releaseTool!: () => void;
		let rejectSubmit!: (err: Error) => void;
		const toolFinished = new Promise<void>((resolve) => { releaseTool = resolve; });
		mocks.submitChatQuestion.mockReturnValue(new Promise((_, reject) => { rejectSubmit = reject; }));
		const params = {
			questions: [{
				question: "Choose one",
				header: "Choice",
				options: [{ label: "A", description: "First" }, { label: "B", description: "Second" }],
			}],
		};
		const result: QuestionnaireResult = {
			answers: [{ questionIndex: 0, question: "Choose one", kind: "option", answer: "B" }],
			cancelled: false,
		};
		mocks.streamChat.mockImplementation(async function* () {
			yield envelope(1, { type: "stream_state", status: "running" });
			yield envelope(2, { type: "tool_start", toolCallId: "question-tool", toolName: "ask_user_question", args: params });
			yield envelope(3, { type: "question", questionId: "question-card", params });
			await toolFinished;
			yield envelope(4, { type: "tool_end", toolCallId: "question-tool", toolName: "ask_user_question", result, isError: false });
			yield envelope(5, { type: "aborted", message: "Stopped", persisted: false });
		});

		const store = createChatStore();
		const sending = store.getState().send("hello");
		await vi.waitFor(() => expect(store.getState().pendingQuestion?.questionId).toBe("question-card"));
		const submitting = store.getState().submitQuestionResponse("question-card", result);
		releaseTool();
		// tool_end arrives while the answer POST is still in flight: the server
		// has already consumed the answer, so a client-side failure must not
		// resurrect the editable question. Wait for the stream to settle so the
		// trailing aborted event cannot overwrite the submit error.
		await sending;
		expect(store.getState().messages.at(-1)?.tools).toHaveLength(1);
		rejectSubmit(new Error("network down"));
		await submitting;

		expect(store.getState().pendingQuestion).toBeNull();
		expect(store.getState().activeTools).toHaveLength(0);
		expect(store.getState().messages.at(-1)?.tools?.[0]?.result).toEqual(result);
		expect(store.getState().streamingError).toBe("network down");
	});

	it("does not replace a transient turn with stale canonical history", async () => {
		vi.useFakeTimers();
		try {
			mocks.streamChat.mockImplementation(async function* () {
				yield envelope(1, { type: "stream_state", status: "queued" });
				yield envelope(2, { type: "stream_state", status: "running" });
				yield envelope(3, { type: "text_delta", delta: "new reply" });
				yield envelope(4, { type: "done", fullText: "new reply", persisted: true, finalMessageCount: 4, finalSessionRevision: "4:4" });
			});
			mocks.getSession.mockResolvedValue({
				messages: [{ role: "assistant", content: "old", timestamp: 1 }],
				messageCount: 1,
				sessionRevision: "1:1",
			});

			const store = createChatStore();
			const sending = store.getState().send("hello");
			await vi.waitFor(() => expect(mocks.getSession).toHaveBeenCalled());
			await vi.runAllTimersAsync();
			await sending;
			expect(store.getState().isSending).toBe(true);
			expect(store.getState().canReconnect).toBe(true);
			expect(store.getState().messages[0]).toMatchObject({ role: "user", content: "hello", transient: true });
			expect(store.getState().streamingText).toBe("new reply");
			store.getState().detach();
		} finally {
			vi.useRealTimers();
		}
	});

	it("pins a welcome-screen send and its images to the newly created session", async () => {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		mocks.streamChat.mockImplementation(async function* () {
			await gate;
		});
		const images = [{ data: "aW1hZ2U=", mimeType: "image/png" }];
		const store = createChatStore();
		visibleSession = "created-session.jsonl";
		const sending = store.getState().send("describe", images, "created-session.jsonl");

		await vi.waitFor(() => expect(mocks.streamChat).toHaveBeenCalled());
		expect(mocks.streamChat).toHaveBeenCalledWith(
			"describe",
			"created-session.jsonl",
			CLIENT_REQUEST_ID,
			expect.any(AbortSignal),
			images,
			undefined,
		);

		store.getState().detach();
		release();
		await sending;
	});

	it("falls back to a generated request id when crypto.randomUUID is unavailable", async () => {
		vi.mocked(globalThis.crypto.randomUUID).mockImplementationOnce(() => {
			throw new Error("randomUUID unavailable");
		});
		let generatedRequestId = "";
		mocks.streamChat.mockImplementation(async function* (_prompt, sessionId, clientRequestId) {
			generatedRequestId = clientRequestId;
			yield {
				eventId: 1,
				sessionId,
				turnId: "turn-fallback",
				clientRequestId,
				event: { type: "aborted", message: "Stopped", persisted: false },
			};
		});

		const store = createChatStore();
		await store.getState().send("hello");

		expect(generatedRequestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		expect(store.getState().isSending).toBe(false);
	});

	it("removes the edited user turn and every later message from the active branch", () => {
		const store = createChatStore();
		store.getState().loadHistory([
			{ role: "assistant", content: "36 / (9 - 3) * 2 = ?", timestamp: 1, entryId: "question" },
			{ role: "user", content: "12", timestamp: 2, entryId: "answer-12", parentEntryId: "question" },
			{ role: "assistant", content: "Correct. Which option is an equation?", timestamp: 3, entryId: "choice" },
			{ role: "user", content: "8", timestamp: 4, entryId: "appended-8", parentEntryId: "choice" },
		], "session.jsonl");

		expect(store.getState().branchBefore("answer-12")).toBe(true);
		expect(store.getState().messages).toEqual([
			{ role: "assistant", content: "36 / (9 - 3) * 2 = ?", timestamp: 1, entryId: "question" },
		]);
		expect(store.getState().pendingQuestion).toBeNull();
	});

	it("derives the retry prompt from history so regenerate survives a reload", () => {
		const store = createChatStore();
		store.getState().loadHistory([
			{ role: "user", content: "讲解一次函数", timestamp: 1 },
			{ role: "assistant", content: "好的，先看定义。", timestamp: 2 },
		], "session.jsonl");

		expect(store.getState().lastUserPrompt).toBe("讲解一次函数");
	});

	it("keeps regenerate unavailable when the last user turn is not replayable", () => {
		const store = createChatStore();
		store.getState().loadHistory([
			{ role: "user", content: "来自飞书的问题", timestamp: 1, channel: "feishu" },
			{ role: "assistant", content: "回答", timestamp: 2 },
		], "session.jsonl");

		expect(store.getState().lastUserPrompt).toBeNull();
	});

	it("restores a hidden skill row from expanded cold-start history", () => {
		const store = createChatStore();
		store.getState().loadHistory([
			{
				role: "user",
				content: '<skill name="lesson-plan" location="/tmp/skills/lesson-plan/SKILL.md">\nbody\n</skill>\n\n给初二学生讲一次函数',
				timestamp: 1,
			},
			{ role: "assistant", content: "下面是一次函数的讲解。", timestamp: 2 },
		], "session.jsonl");

		expect(store.getState().messages[1]).toMatchObject({
			role: "assistant",
			content: "下面是一次函数的讲解。",
		});
		expect(store.getState().messages[1]?.trace).toEqual([
			expect.objectContaining({
				kind: "skill",
				skillName: "lesson-plan",
				skillArgs: "给初二学生讲一次函数",
				skillState: "expanded",
			}),
		]);
	});

	it("restores a hidden skill row from a compact cold-start command", () => {
		const store = createChatStore();
		store.getState().loadHistory([
			{ role: "user", content: "/skill:lesson-plan 给初二学生讲一次函数", timestamp: 1 },
			{ role: "assistant", content: "下面是一次函数的讲解。", timestamp: 2 },
		], "session.jsonl");

		expect(store.getState().messages[1]?.trace).toEqual([
			expect.objectContaining({ kind: "skill", skillName: "lesson-plan", skillArgs: "给初二学生讲一次函数" }),
		]);
	});

	it("rechecks isSending after the async session-store import", async () => {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		mocks.streamChat.mockImplementation(async function* () {
			await gate;
		});
		const store = createChatStore();
		const first = store.getState().send("first");
		const second = store.getState().send("second");

		await vi.waitFor(() => expect(mocks.streamChat).toHaveBeenCalledTimes(1));
		expect(store.getState().messages.filter((message) => message.role === "user")).toHaveLength(1);

		store.getState().detach();
		release();
		await Promise.all([first, second]);
	});

	it("preserves todo tool_end snapshots with more than 24 tasks and blockedBy for live TodoWidget updates", async () => {
		const buildTasks = (overrides: Record<number, "pending" | "in_progress" | "completed"> = {}) =>
			Array.from({ length: 28 }, (_, index) => {
				const id = index + 1;
				return {
					id,
					subject: `Step ${id}`,
					status: overrides[id] ?? "pending",
					...(overrides[id] === "in_progress" ? { activeForm: `Working on step ${id}` } : {}),
					...(id > 1 ? { blockedBy: [id - 1] } : {}),
				};
			});

		let releaseSecondUpdate!: () => void;
		const secondUpdateGate = new Promise<void>((resolve) => { releaseSecondUpdate = resolve; });
		let releaseDone!: () => void;
		const doneGate = new Promise<void>((resolve) => { releaseDone = resolve; });

		mocks.streamChat.mockImplementation(async function* () {
			yield envelope(1, { type: "stream_state", status: "running" });
			yield envelope(2, { type: "tool_start", toolCallId: "todo-1", toolName: "todo", args: { action: "update", id: 1, status: "in_progress" } });
			yield envelope(3, {
				type: "tool_end",
				toolCallId: "todo-1",
				toolName: "todo",
				result: {
					content: [{ type: "text", text: "Updated #1 (pending → in_progress)" }],
					details: { action: "update", tasks: buildTasks({ 1: "in_progress" }), nextId: 29 },
				},
				isError: false,
			});
			await secondUpdateGate;
			yield envelope(4, { type: "tool_start", toolCallId: "todo-2", toolName: "todo", args: { action: "update", id: 26, status: "in_progress" } });
			yield envelope(5, {
				type: "tool_end",
				toolCallId: "todo-2",
				toolName: "todo",
				result: {
					content: [{ type: "text", text: "Updated #26 (pending → in_progress)" }],
					details: { action: "update", tasks: buildTasks({ 1: "completed", 26: "in_progress" }), nextId: 29 },
				},
				isError: false,
			});
			await doneGate;
			yield envelope(6, { type: "done", fullText: "done", persisted: true, finalMessageCount: 2, finalSessionRevision: "2:2" });
		});

		const store = createChatStore();
		const sending = store.getState().send("run 28-step plan");

		await vi.waitFor(() => {
			const tasks = extractTodoTasks(store.getState());
			expect(tasks).not.toBeNull();
			expect(tasks).toHaveLength(28);
		});
		const firstSnapshot = extractTodoTasks(store.getState())!;
		expect(firstSnapshot[0]).toMatchObject({ id: 1, status: "in_progress", activeForm: "Working on step 1" });
		expect(firstSnapshot[1]).toMatchObject({ id: 2, status: "pending", blockedBy: [1] });
		expect(firstSnapshot[27]).toMatchObject({ id: 28, status: "pending", blockedBy: [27] });

		releaseSecondUpdate();
		await vi.waitFor(() => {
			const tasks = extractTodoTasks(store.getState());
			expect(tasks?.[0]?.status).toBe("completed");
			expect(tasks?.[25]?.status).toBe("in_progress");
		});

		releaseDone();
		await sending;
	});

	it("preserves a 409-blocked pending send across session switches and restores it on return", async () => {
		const { ApiError } = await import("../api/client.js");
		mocks.streamChat.mockImplementationOnce(async function* () {
			throw new ApiError(409, "session_busy", {
				error: "session_busy",
				blocking: { sessionId: "old.jsonl", turnId: "t-old", questionPending: true },
			});
		});

		const store = createChatStore();
		visibleSession = "new.jsonl";
		await store.getState().send("hello from new chat", undefined, "new.jsonl");

		expect(store.getState().queueBlocker).toEqual({ sessionId: "old.jsonl", turnId: "t-old", questionPending: true });
		expect(store.getState().messages).toHaveLength(1);
		expect(store.getState().messages[0]?.content).toBe("hello from new chat");
		expect(store.getState().hasPendingBlockedSend("new.jsonl")).toBe(true);

		// Switch away to inspect the blocking session, then return to the new session.
		store.getState().detach();
		store.getState().loadHistory([], "old.jsonl");
		expect(store.getState().messages).toHaveLength(0);
		expect(store.getState().queueBlocker).toBeNull();

		store.getState().detach();
		store.getState().loadHistory([], "new.jsonl");
		expect(store.getState().messages).toHaveLength(1);
		expect(store.getState().messages[0]?.content).toBe("hello from new chat");
		expect(store.getState().queueBlocker).toEqual({ sessionId: "old.jsonl", turnId: "t-old", questionPending: true });
	});

	it("reuses unchanged canonical message references across consecutive sends in the same session", async () => {
		const initialMessages = [
			{ role: "user" as const, entryId: "e1", content: "turn 1", timestamp: 1000 },
			{ role: "assistant" as const, entryId: "e2", content: "reply 1", timestamp: 2000 },
		];
		mocks.getSession.mockResolvedValueOnce({
			id: "session.jsonl",
			name: "S1",
			messageCount: 4,
			sessionRevision: "4:4",
			messages: [
				{ role: "user", entryId: "e1", content: "turn 1", timestamp: 1000 },
				{ role: "assistant", entryId: "e2", content: "reply 1", timestamp: 2000 },
				{ role: "user", entryId: "e3", content: "turn 2", timestamp: 3000 },
				{ role: "assistant", entryId: "e4", content: "reply 2", timestamp: 4000 },
			],
		});
		mocks.streamChat.mockImplementationOnce(async function* () {
			yield envelope(1, { type: "stream_state", status: "running" });
			yield envelope(2, { type: "text_delta", delta: "reply 2" });
			yield envelope(3, { type: "done", fullText: "reply 2", persisted: true, finalMessageCount: 4, finalSessionRevision: "4:4" });
		});

		const store = createChatStore();
		store.getState().loadHistory(initialMessages, "session.jsonl");
		const prevUser1 = store.getState().messages[0];
		const prevAssistant1 = store.getState().messages[1];

		await store.getState().send("turn 2", undefined, "session.jsonl");

		expect(store.getState().messages).toHaveLength(4);
		expect(store.getState().messages[0]).toBe(prevUser1);
		expect(store.getState().messages[1]).toBe(prevAssistant1);
		expect(store.getState().messages[2]?.entryId).toBe("e3");
		expect(store.getState().messages[3]?.entryId).toBe("e4");
	});

	it("restores the live question card if dismissQuestion fails with a transient error", async () => {
		let releaseStream!: () => void;
		const streamGate = new Promise<void>((resolve) => { releaseStream = resolve; });
		mocks.streamChat.mockImplementationOnce(async function* () {
			yield envelope(1, { type: "stream_state", status: "running" });
			yield envelope(2, {
				type: "question",
				questionId: "q-live-1",
				params: { questions: [{ question: "Continue?", header: "Confirm", options: [] }] },
			});
			await streamGate;
			yield envelope(3, { type: "aborted", message: "done", persisted: false });
		});
		mocks.submitChatQuestion.mockRejectedValueOnce(new Error("network down"));

		const store = createChatStore();
		const sending = store.getState().send("ask", undefined, "session.jsonl");
		await vi.waitFor(() => expect(store.getState().pendingQuestion?.questionId).toBe("q-live-1"));

		await store.getState().dismissQuestion("q-live-1");
		expect(store.getState().pendingQuestion?.questionId).toBe("q-live-1");
		expect(store.getState().streamingError).toBe("network down");

		// Retrying cancel after recovery succeeds.
		mocks.submitChatQuestion.mockResolvedValueOnce({ accepted: true });
		await store.getState().dismissQuestion("q-live-1");
		expect(store.getState().pendingQuestion).toBeNull();

		releaseStream();
		await sending;
	});

	it("aborts the previous stream and prevents concurrent reconnect loops on handleAppResume", async () => {
		const capturedSignals: AbortSignal[] = [];
		mocks.streamChat.mockImplementationOnce(async function* (_p: unknown, _s: unknown, _c: unknown, signal?: AbortSignal) {
			if (signal) capturedSignals.push(signal);
			yield envelope(1, { type: "stream_state", status: "running" });
			yield envelope(2, { type: "text_delta", delta: "hi" });
			await new Promise<void>((resolve) => {
				signal?.addEventListener("abort", () => resolve(), { once: true });
			});
		});
		let resolveStatus!: (value: ReturnType<typeof activeSnapshot>) => void;
		mocks.getChatStatus.mockImplementationOnce(() => new Promise((resolve) => { resolveStatus = resolve; }));
		mocks.getChatStatus.mockResolvedValue(activeSnapshot());
		mocks.streamSessionEvents.mockImplementation(async function* () {
			yield envelope(3, { type: "aborted", message: "stopped", persisted: false });
		});

		const store = createChatStore();
		const sending = store.getState().send("slow turn", undefined, "session.jsonl");
		await vi.waitFor(() => expect(store.getState().streamingText).toBe("hi"));

		// Force the stream to look stale on resume and trigger two overlapping resumes.
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
		try {
			const resume1 = store.getState().handleAppResume();
			const resume2 = store.getState().handleAppResume();

			expect(capturedSignals[0].aborted).toBe(true);
			expect(mocks.getChatStatus).toHaveBeenCalledTimes(1);

			resolveStatus(activeSnapshot());
			await Promise.all([resume1, resume2, sending]);
			expect(mocks.streamSessionEvents).toHaveBeenCalledTimes(1);
		} finally {
			nowSpy.mockRestore();
		}
	});

	it("LRU-caps retryInputBySession and clears per-session transient state on forgetSession", () => {
		const store = createChatStore();
		for (let i = 0; i < CHAT_RETRY_INPUT_CACHE_LIMIT + 2; i++) {
			store.getState().loadHistory([
				{ role: "user", content: `prompt-${i}`, timestamp: i + 1 },
			], `s-${i}`);
		}
		// Load s-0 with empty messages: if its retry input was evicted, lastUserPrompt falls back to null.
		store.getState().loadHistory([], "s-0");
		expect(store.getState().lastUserPrompt).toBeNull();
		// Most recent session still has its cached retry input.
		const newest = `s-${CHAT_RETRY_INPUT_CACHE_LIMIT + 1}`;
		store.getState().loadHistory([], newest);
		expect(store.getState().lastUserPrompt).toBe(`prompt-${CHAT_RETRY_INPUT_CACHE_LIMIT + 1}`);

		store.getState().enqueueFollowUp(newest, { prompt: "follow up" });
		store.setState({ backgroundCompletedSessionIds: new Set([newest]) });
		store.getState().forgetSession(newest);
		expect(store.getState().getFollowUps(newest)).toEqual([]);
		expect(store.getState().backgroundCompletedSessionIds.has(newest)).toBe(false);
		store.getState().loadHistory([], newest);
		expect(store.getState().lastUserPrompt).toBeNull();
	});

	it("releases isSending when cancel() runs after reconnect exhaustion", async () => {
		mocks.streamChat.mockImplementationOnce(async function* () {
			yield envelope(1, { type: "stream_state", status: "running" });
			yield envelope(2, { type: "text_delta", delta: "partial" });
			throw new Error("network lost");
		});
		mocks.streamSessionEvents.mockImplementation(async function* () {
			throw new Error("still offline");
		});

		const store = createChatStore();
		await store.getState().send("hello");
		expect(store.getState().isSending).toBe(true);
		expect(store.getState().canReconnect).toBe(true);

		store.getState().cancel();
		await vi.waitFor(() => expect(store.getState().isSending).toBe(false));
		expect(mocks.abortChat).toHaveBeenCalledWith("session.jsonl", "turn-1");
		expect(store.getState().canReconnect).toBe(false);
		expect(store.getState().messages.at(-1)).toMatchObject({ role: "assistant", content: "partial", transient: true });
	});

	it("recovers canonical history and clears isSending when abortChat returns 404", async () => {
		mocks.streamChat.mockImplementationOnce(async function* (_p: unknown, _s: unknown, _c: unknown, signal?: AbortSignal) {
			yield envelope(1, { type: "stream_state", status: "running" });
			await new Promise<void>((resolve) => {
				if (signal?.aborted) resolve();
				else signal?.addEventListener("abort", () => resolve(), { once: true });
			});
		});
		mocks.abortChat.mockRejectedValueOnce(new ApiError(404, "Turn not found"));
		mocks.getChatStatus.mockResolvedValueOnce({ found: false, stream: null });
		mocks.getSession.mockResolvedValueOnce({
			messages: [
				{ role: "user", content: "hello", timestamp: 1, entryId: "u-1" },
				{ role: "assistant", content: "completed before cancel", timestamp: 2, entryId: "a-1" },
			],
			messageCount: 2,
			sessionRevision: "2:2",
		});

		const store = createChatStore();
		const sending = store.getState().send("hello");
		await vi.waitFor(() => expect(store.getState().isSending).toBe(true));
		store.getState().cancel();

		await sending;
		expect(store.getState().isSending).toBe(false);
		expect(store.getState().canReconnect).toBe(false);
		expect(store.getState().messages.at(-1)).toMatchObject({ role: "assistant", content: "completed before cancel", entryId: "a-1" });
	});

	it("recovers persisted canonical history when reconnect hits terminal or 404 stream", async () => {
		mocks.streamChat.mockImplementationOnce(async function* () {
			yield envelope(1, { type: "stream_state", status: "running" });
			throw new Error("socket dropped");
		});
		mocks.getChatStatus.mockResolvedValue({
			found: true,
			stream: {
				...activeSnapshot().stream,
				status: "completed",
				persisted: true,
				finalMessageCount: 2,
				finalSessionRevision: "2:2",
			},
		});
		mocks.streamSessionEvents.mockImplementationOnce(async function* () {
			throw new ApiError(404, "Stream closed");
		});
		mocks.getSession.mockResolvedValueOnce({
			messages: [
				{ role: "user", content: "hello", timestamp: 1, entryId: "u-1" },
				{ role: "assistant", content: "recovered answer", timestamp: 2, entryId: "a-1" },
			],
			messageCount: 2,
			sessionRevision: "2:2",
		});

		const store = createChatStore();
		await store.getState().send("hello");
		expect(store.getState().isSending).toBe(false);
		expect(store.getState().canReconnect).toBe(false);
		expect(store.getState().messages.at(-1)).toMatchObject({ role: "assistant", content: "recovered answer", entryId: "a-1" });
	});

	it("flushes 40ms buffered trace deltas before cancelling a steer", async () => {
		vi.useFakeTimers();
		try {
			let markBuffered!: () => void;
			const buffered = new Promise<void>((resolve) => { markBuffered = resolve; });
			let releaseFirst!: () => void;
			const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
			mocks.streamChat.mockImplementationOnce(async function* (_p: unknown, _s: unknown, _c: unknown, signal?: AbortSignal) {
				yield envelope(1, { type: "stream_state", status: "running" });
				yield envelope(2, { type: "turn_steered", steerId: "steer-1", prompt: "adjust plan" });
				yield envelope(3, { type: "text_delta", delta: "buffered text" });
				markBuffered();
				await new Promise<void>((resolve) => {
					firstGate.then(resolve);
					signal?.addEventListener("abort", () => resolve(), { once: true });
				});
				if (!signal?.aborted) {
					yield envelope(4, { type: "aborted", message: "Stopped", persisted: false });
				}
			});

			const store = createChatStore();
			const firstSend = store.getState().send("hello");
			await buffered;

			// Before the 40ms throttle fires, streamingText is still buffered; cancelPendingSteer
			// must flush the pending patch & delta first so the later timer cannot clobber it.
			const ok = await store.getState().cancelPendingSteer("steer-1");
			expect(ok).toBe(true);
			expect(store.getState().streamingTrace.some((step) => step.kind === "steer" && step.steerId === "steer-1")).toBe(false);
			expect(store.getState().streamingText).toBe("buffered text");

			await vi.advanceTimersByTimeAsync(100);
			expect(store.getState().streamingTrace.some((step) => step.kind === "steer" && step.steerId === "steer-1")).toBe(false);
			expect(store.getState().streamingText).toBe("buffered text");

			releaseFirst();
			await firstSend;
		} finally {
			vi.useRealTimers();
		}
	});

	it("ignores cancelPendingSteer result if stream ownership changed while request was in flight", async () => {
		let resolveCancelSteer!: (value: boolean) => void;
		mocks.cancelSteerChat.mockImplementationOnce(() => new Promise<boolean>((resolve) => { resolveCancelSteer = resolve; }));
		let markSteerA!: () => void;
		const steerAReady = new Promise<void>((resolve) => { markSteerA = resolve; });
		let markSteerB!: () => void;
		const steerBReady = new Promise<void>((resolve) => { markSteerB = resolve; });
		let releaseOwnerA!: () => void;
		let releaseOwnerB!: () => void;
		mocks.streamChat
			.mockImplementationOnce(async function* (_p: unknown, _s: unknown, _c: unknown, signal?: AbortSignal) {
				yield envelope(1, { type: "stream_state", status: "running" });
				yield envelope(2, { type: "turn_steered", steerId: "steer-shared", prompt: "session A steer" });
				markSteerA();
				await new Promise<void>((resolve) => {
					releaseOwnerA = resolve;
					signal?.addEventListener("abort", () => resolve(), { once: true });
				});
			})
			.mockImplementationOnce(async function* (_p: unknown, _s: unknown, _c: unknown, signal?: AbortSignal) {
				yield { ...envelope(1, { type: "stream_state", status: "running" }), sessionId: "session-2.jsonl", turnId: "turn-2" };
				yield { ...envelope(2, { type: "turn_steered", steerId: "steer-shared", prompt: "session B steer" }), sessionId: "session-2.jsonl", turnId: "turn-2" };
				markSteerB();
				await new Promise<void>((resolve) => {
					releaseOwnerB = resolve;
					signal?.addEventListener("abort", () => resolve(), { once: true });
				});
			});

		const store = createChatStore();
		const sendA = store.getState().send("a", undefined, "session.jsonl");
		await steerAReady;
		const pendingCancel = store.getState().cancelPendingSteer("steer-shared");

		store.getState().detach();
		visibleSession = "session-2.jsonl";
		const sendB = store.getState().send("b", undefined, "session-2.jsonl");
		await steerBReady;
		await vi.waitFor(() => expect(store.getState().streamingTrace.some((step) => step.kind === "steer" && step.steerId === "steer-shared")).toBe(true));

		resolveCancelSteer(true);
		expect(await pendingCancel).toBe(false);
		expect(store.getState().streamingTrace.some((step) => step.kind === "steer" && step.steerId === "steer-shared")).toBe(true);

		releaseOwnerA?.();
		releaseOwnerB?.();
		store.getState().detach();
		await Promise.all([sendA, sendB]);
	});

	it("preserves answeredQuestionIds and answeredPermissionIds across clear() when returning to an active session", async () => {
		let releaseFirst!: () => void;
		let releaseResume!: () => void;
		const params = { questions: [{ question: "Proceed?", header: "Confirm", options: [] }] };
		mocks.streamChat.mockImplementationOnce(async function* (_p: unknown, _s: unknown, _c: unknown, signal?: AbortSignal) {
			yield envelope(1, { type: "stream_state", status: "running" });
			yield envelope(2, { type: "question", questionId: "q-persist-1", params });
			yield envelope(3, { type: "permission_request", requestId: "perm-persist-1", source: "bash", toolName: "bash", command: "ls" });
			await new Promise<void>((resolve) => {
				releaseFirst = resolve;
				signal?.addEventListener("abort", () => resolve(), { once: true });
			});
		});

		const store = createChatStore();
		const sending = store.getState().send("hello");
		await vi.waitFor(() => expect(store.getState().pendingQuestion?.questionId).toBe("q-persist-1"));
		await vi.waitFor(() => expect(store.getState().pendingPermission?.requestId).toBe("perm-persist-1"));

		await store.getState().submitQuestionResponse("q-persist-1", {
			answers: [{ questionIndex: 0, question: "Proceed?", kind: "custom", answer: "yes" }],
			cancelled: false,
		});
		await store.getState().submitPermissionResponse("perm-persist-1", "allow_once");

		// Leaving the session calls clear(); returning calls resumeStream on the same session.
		store.getState().clear();
		releaseFirst?.();
		await sending;

		mocks.streamSessionEvents.mockImplementationOnce(async function* () {
			yield envelope(1, { type: "stream_state", status: "running" });
			yield envelope(2, { type: "question", questionId: "q-persist-1", params });
			yield envelope(3, { type: "permission_request", requestId: "perm-persist-1", source: "bash", toolName: "bash", command: "ls" });
			yield envelope(4, { type: "tool_start", toolCallId: "probe-tool", toolName: "bash" });
			await new Promise<void>((resolve) => { releaseResume = resolve; });
			yield envelope(5, { type: "aborted", message: "Stopped", persisted: false });
		});

		const resuming = store.getState().resumeStream("session.jsonl", {
			...activeSnapshot().stream,
			lastEventId: 0,
			pendingQuestion: { questionId: "q-persist-1", params, sessionId: "session.jsonl", turnId: "turn-1" },
		}, []);
		await vi.waitFor(() => expect(store.getState().activeTools.some((tool) => tool.toolCallId === "probe-tool")).toBe(true));
		expect(store.getState().pendingQuestion).toBeNull();
		expect(store.getState().pendingPermission).toBeNull();

		releaseResume();
		await resuming;
	});

	it("coalesces bursts of tool_call_delta events before flushing trace and streaming file preview", async () => {
		mocks.streamChat.mockImplementationOnce(async function* () {
			yield envelope(1, { type: "stream_state", status: "running" });
			yield envelope(2, { type: "tool_call_start", toolCallId: "tc-write-1", toolName: "write" });
			yield envelope(3, { type: "tool_call_delta", toolCallId: "tc-write-1", toolName: "write", argsDelta: '{"path":"notes.md",' });
			yield envelope(4, { type: "tool_call_delta", toolCallId: "tc-write-1", toolName: "write", argsDelta: '"content":"hello ' });
			yield envelope(5, { type: "tool_call_delta", toolCallId: "tc-write-1", toolName: "write", argsDelta: 'world ' });
			yield envelope(6, { type: "tool_call_delta", toolCallId: "tc-write-1", toolName: "write", argsDelta: 'from burst"}' });
			yield envelope(7, { type: "tool_call_end", toolCallId: "tc-write-1", toolName: "write", args: { path: "notes.md", content: "hello world from burst" } });
			yield envelope(8, { type: "done", fullText: "done", persisted: true, finalMessageCount: 1, finalSessionRevision: "1:1" });
		});
		mocks.getSession.mockResolvedValue({ messages: [{ role: "assistant", content: "done" }], messageCount: 1, sessionRevision: "1:1" });

		const store = createChatStore();
		const wsMock = useWorkspaceStore.getState();
		const traceStepsSeen: string[] = [];
		const unsub = store.subscribe((state) => {
			const step = state.streamingTrace.find((item) => item.toolCallId === "tc-write-1");
			if (step?.argsText) traceStepsSeen.push(step.argsText);
		});

		await store.getState().send("write notes.md");
		unsub();

		// All 4 rapid tool_call_delta events were buffered and flushed together right before
		// tool_call_end, so the first preview call already received the full coalesced text
		// instead of invoking startStreamingPreview 4 separate times per delta.
		expect(wsMock.startStreamingPreview).toHaveBeenCalledTimes(2);
		expect(wsMock.startStreamingPreview).toHaveBeenNthCalledWith(1, expect.objectContaining({
			path: "notes.md",
			content: "hello world from burst",
		}));
		expect(traceStepsSeen.length).toBeGreaterThanOrEqual(1);
	});

	it("does not double-reconnect or clear live connection state when handleAppResume aborts an in-flight send()", async () => {
		let now = 100_000;
		const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
		let finishReplacement!: () => void;
		try {
			// Simulate readSSEStream's clean return when its AbortSignal fires.
			mocks.streamChat.mockImplementationOnce(async function* (_p, _s, _cid, signal: AbortSignal) {
				yield envelope(1, { type: "stream_state", status: "running" });
				await new Promise<void>((resolve) => {
					if (signal.aborted) { resolve(); return; }
					signal.addEventListener("abort", () => resolve(), { once: true });
				});
			});
			mocks.streamSessionEvents.mockImplementationOnce(async function* () {
				yield envelope(2, { type: "text_delta", delta: "resumed ok" });
				await new Promise<void>((resolve) => { finishReplacement = resolve; });
				yield envelope(3, { type: "done", fullText: "resumed ok", persisted: true, finalMessageCount: 2, finalSessionRevision: "2:2" });
			});
			mocks.getSession.mockResolvedValue({
				messages: [
					{ role: "user", content: "hi" },
					{ role: "assistant", content: "resumed ok" },
				],
				messageCount: 2,
				sessionRevision: "2:2",
			});

			const store = createChatStore();
			const sending = store.getState().send("hi");
			await vi.waitFor(() => expect(store.getState().isSending).toBe(true));

			// Simulate page suspension > 10s then foreground resume.
			now += 15_000;
			const resuming = store.getState().handleAppResume();
			await vi.waitFor(() => expect(store.getState().streamingText).toBe("resumed ok"));
			// Wait a tick for the aborted send() finally block to finish running.
			await sending;
			expect(mocks.streamSessionEvents).toHaveBeenCalledTimes(1);

			finishReplacement();
			await resuming;
			expect(store.getState().isSending).toBe(false);
			expect(store.getState().messages.at(-1)?.content).toBe("resumed ok");
		} finally {
			nowSpy.mockRestore();
		}
	});
});
