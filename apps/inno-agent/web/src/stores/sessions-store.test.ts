import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	listSessions: vi.fn(),
	getSession: vi.fn(),
	createSession: vi.fn(),
	deleteSession: vi.fn(),
	activateSession: vi.fn(),
	getChatStatus: vi.fn(),
	preloadMermaidMarkdownRuntime: vi.fn(),
	abortChat: vi.fn(),
	chatDetach: vi.fn(),
	chatClear: vi.fn(),
	chatForgetSession: vi.fn(),
	chatLoadHistory: vi.fn(),
	chatSetLoadingHistory: vi.fn(),
	chatShowError: vi.fn(),
	chatRestorePendingQuestion: vi.fn(),
}));

vi.mock("../api/sessions.js", () => ({
	listSessions: mocks.listSessions,
	getSession: mocks.getSession,
	createSession: mocks.createSession,
	activateSession: mocks.activateSession,
	archiveSession: vi.fn(),
	deleteSession: mocks.deleteSession,
	generateSessionName: vi.fn(),
	unarchiveSession: vi.fn(),
	updateSessionName: vi.fn(),
}));
vi.mock("../api/chat.js", () => ({ getChatStatus: mocks.getChatStatus, abortChat: mocks.abortChat }));
vi.mock("../api/workspaces.js", () => ({ getSessionWorkspace: vi.fn().mockResolvedValue({ workspaceId: "workspace-1" }) }));
vi.mock("./chat-store.js", () => {
	const chatState = {
		messages: [] as unknown[],
		isLoadingHistory: false,
		isSending: false,
		pendingQuestion: null as { questionId: string; params: unknown; sessionId: string; turnId?: string } | null,
		acknowledgeSessionCompletion: vi.fn(),
		detach: mocks.chatDetach,
		clear: mocks.chatClear,
		forgetSession: mocks.chatForgetSession,
		loadHistory: mocks.chatLoadHistory,
		setLoadingHistory: mocks.chatSetLoadingHistory,
		showError: mocks.chatShowError,
		restorePendingQuestion: mocks.chatRestorePendingQuestion,
		resumeStream: vi.fn(),
	};
	return { useChatStore: { getState: () => chatState } };
});
vi.mock("./workspace-store.js", () => ({ useWorkspaceStore: { getState: () => ({ setActiveWorkspace: vi.fn() }) } }));
vi.mock("./workspaces-store.js", () => {
	const load = vi.fn();
	return { useWorkspacesStore: { getState: () => ({ load }) } };
});
vi.mock("./terminal-store.js", () => ({ useTerminalStore: { getState: () => ({ disconnect: vi.fn() }) } }));
vi.mock("../utils/mermaid-runtime.js", () => ({
	hasMermaidFence: (content: string) => /```mermaid\b/i.test(content),
	preloadMermaidMarkdownRuntime: mocks.preloadMermaidMarkdownRuntime,
}));

import {
	createSessionsStore,
	MAX_PENDING_QUESTION_CACHE_ENTRIES,
	MAX_SESSION_MESSAGE_CACHE_ENTRIES,
} from "./sessions-store.js";
import { onSessionDeleted } from "../utils/session-lifecycle.js";
import { useChatStore } from "./chat-store.js";
import { ApiError } from "../api/client.js";

function session(id: string) {
	return {
		id,
		name: id,
		createdAt: "2026-01-01",
		updatedAt: "2026-01-01",
		messageCount: 0,
		preview: "",
		channels: [],
		messages: [],
		sessionRevision: "0:0",
	};
}

describe("SessionsStore navigation", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		let href = "http://localhost/";
		Object.defineProperty(globalThis, "window", {
			configurable: true,
			value: {
				location: { get href() { return href; }, set href(value: string) { href = value; } },
				history: {
					pushState: vi.fn((_state, _title, url: URL) => { href = url.toString(); }),
					replaceState: vi.fn((_state, _title, url: URL) => { href = url.toString(); }),
				},
				dispatchEvent: vi.fn(),
			},
		});
		mocks.listSessions.mockResolvedValue([]);
		mocks.activateSession.mockResolvedValue({ active: true });
		mocks.getChatStatus.mockResolvedValue({ found: false });
		mocks.preloadMermaidMarkdownRuntime.mockResolvedValue(undefined);
	});

	it("writes the created session to the URL before the first send can continue", async () => {
		mocks.createSession.mockResolvedValue({ id: "created.jsonl", active: true, workspaceId: "workspace-1" });
		const store = createSessionsStore();
		await store.getState().createSessionWith({ workspaceId: "workspace-1" });
		expect(store.getState().currentSessionId).toBe("created.jsonl");
		expect(new URL(window.location.href).searchParams.get("session")).toBe("created.jsonl");
		expect(window.history.replaceState).toHaveBeenCalled();
	});

	it("signals context usage after the session runtime is activated", async () => {
		mocks.getSession.mockResolvedValue(session("active.jsonl"));
		const store = createSessionsStore();
		await store.getState().openSession("active.jsonl", { historyMode: "none" });
		await vi.waitFor(() => expect(store.getState().contextUsageRevision).toBe(1));
	});

	it("finishes history loading before Agent activation and ignores stale activation", async () => {
		let finishActivation!: () => void;
		mocks.activateSession.mockImplementationOnce(() => new Promise<void>((resolve) => { finishActivation = resolve; }));
		mocks.getSession.mockImplementation(async (id) => session(id));
		const store = createSessionsStore();
		await store.getState().openSession("slow.jsonl", { historyMode: "none" });
		expect(mocks.chatLoadHistory).toHaveBeenCalledWith([], "slow.jsonl");
		expect(mocks.chatSetLoadingHistory).toHaveBeenLastCalledWith(false);
		expect(store.getState().contextUsageRevision).toBe(0);
		const activationSignal = mocks.activateSession.mock.calls[0][1] as AbortSignal;
		expect(activationSignal.aborted).toBe(false);
		await store.getState().openSession("next.jsonl", { historyMode: "none" });
		expect(activationSignal.aborted).toBe(true);
		const revision = store.getState().contextUsageRevision;
		finishActivation();
		await Promise.resolve();
		await Promise.resolve();
		expect(store.getState().currentSessionId).toBe("next.jsonl");
		expect(store.getState().contextUsageRevision).toBe(revision);
	});

	it("shows a first message immediately without duplicating the pending session", () => {
		const store = createSessionsStore();
		store.getState().showPendingSession("pending.jsonl", "  First prompt  ");
		store.getState().showPendingSession("pending.jsonl", "Latest preview");
		expect(store.getState().sessions).toHaveLength(1);
		expect(store.getState().sessions[0]).toMatchObject({ id: "pending.jsonl", name: "First prompt", preview: "Latest preview", messageCount: 1, channels: ["web"], origin: "web" });
	});

	it("keeps a recorded session title and channel when moving its latest preview to the top", () => {
		const store = createSessionsStore();
		store.setState({
			sessions: [{ ...session("old.jsonl"), name: "Manual title", hasTopic: true, channels: ["feishu"], origin: "feishu", messageCount: 4 }, session("other.jsonl")],
		});
		store.getState().showPendingSession("old.jsonl", "New message");
		expect(store.getState().sessions.map((item) => item.id)).toEqual(["old.jsonl", "other.jsonl"]);
		expect(store.getState().sessions[0]).toMatchObject({ name: "Manual title", preview: "New message", messageCount: 4, channels: ["feishu"], origin: "feishu" });
	});

	it("keeps refreshing while a preview topic waits for its upgrade", async () => {
		vi.useFakeTimers();
		try {
			const preview = { ...session("topic.jsonl"), hasTopic: true, topicPendingUpgrade: true };
			mocks.listSessions
				.mockResolvedValueOnce([preview])
				.mockResolvedValueOnce([{ ...preview, topicPendingUpgrade: false }]);
			const store = createSessionsStore();
			const refreshing = store.getState().refreshUntilTopic("topic.jsonl");

			await Promise.resolve();
			await Promise.resolve();
			expect(mocks.listSessions).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(2_000);
			await refreshing;

			expect(mocks.listSessions).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it("returns to the welcome page on a popstate URL without a session", () => {
		const store = createSessionsStore();
		store.setState({ currentSessionId: "a.jsonl" });
		store.getState().showWelcomeFromHistory();
		expect(store.getState().currentSessionId).toBeNull();
		expect(store.getState().pendingNewSession).toBe(true);
		expect(mocks.chatDetach).toHaveBeenCalled();
		expect(window.history.replaceState).not.toHaveBeenCalled();
	});

	it("does not let a stale open request overwrite a newer session", async () => {
		let resolveA!: (value: ReturnType<typeof session>) => void;
		const a = new Promise<ReturnType<typeof session>>((resolve) => { resolveA = resolve; });
		mocks.getSession.mockImplementation((id: string) => id === "a.jsonl" ? a : Promise.resolve(session("b.jsonl")));
		const store = createSessionsStore();
		const openingA = store.getState().openSession("a.jsonl", { historyMode: "none" });
		await Promise.resolve();
		await store.getState().openSession("b.jsonl", { historyMode: "none" });
		resolveA(session("a.jsonl"));
		await openingA;
		expect(store.getState().currentSessionId).toBe("b.jsonl");
		expect(mocks.chatLoadHistory).toHaveBeenLastCalledWith([], "b.jsonl");
	});

	it("waits for the Mermaid runtime before publishing Mermaid history", async () => {
		const messages = [{
			role: "assistant" as const,
			content: "```mermaid\nflowchart LR\nA-->B\n```",
			timestamp: Date.now(),
		}];
		mocks.getSession.mockResolvedValue({ ...session("mermaid.jsonl"), messages });

		let resolveRuntime!: () => void;
		mocks.preloadMermaidMarkdownRuntime.mockReturnValue(new Promise<void>((resolve) => { resolveRuntime = resolve; }));
		const store = createSessionsStore();
		const opening = store.getState().openSession("mermaid.jsonl", { historyMode: "none" });
		await vi.waitFor(() => expect(mocks.preloadMermaidMarkdownRuntime).toHaveBeenCalled());
		expect(mocks.chatLoadHistory).toHaveBeenLastCalledWith([], "mermaid.jsonl");

		resolveRuntime();
		await opening;
		expect(mocks.chatLoadHistory).toHaveBeenLastCalledWith(messages, "mermaid.jsonl");
	});

	it("restores a background stream without publishing its cached draft first", async () => {
		const store = createSessionsStore();
		const messages = [{ role: "user" as const, content: "Streaming prompt", timestamp: 1 }];
		mocks.getSession.mockImplementation(async (id: string) => ({
			...session(id), messages: id === "live.jsonl" ? messages : [],
		}));
		await store.getState().openSession("live.jsonl", { historyMode: "none" });
		useChatStore.getState().isSending = true;
		useChatStore.getState().messages = messages;
		await store.getState().openSession("other.jsonl", { historyMode: "none" });
		useChatStore.getState().isSending = false;

		mocks.getChatStatus.mockResolvedValue({ found: true, stream: { status: "running" } });
		mocks.chatLoadHistory.mockClear();
		await store.getState().openSession("live.jsonl", { historyMode: "none" });

		expect(mocks.chatLoadHistory.mock.calls).toEqual([[[], "live.jsonl"]]);
		expect(useChatStore.getState().resumeStream).toHaveBeenCalledWith("live.jsonl", { status: "running" }, messages);
	});

	it("publishes cached Mermaid history after the runtime preload instead of clearing the view", async () => {
		const messages = [{
			role: "assistant" as const,
			content: "```mermaid\nflowchart LR\nA-->B\n```",
			timestamp: Date.now(),
		}];
		mocks.getSession.mockResolvedValue({ ...session("mermaid.jsonl"), messages });
		mocks.preloadMermaidMarkdownRuntime.mockResolvedValue(undefined);
		const store = createSessionsStore();
		await store.getState().openSession("mermaid.jsonl", { historyMode: "none" });
		expect(mocks.chatLoadHistory).toHaveBeenLastCalledWith(messages, "mermaid.jsonl");

		// Re-opening the same session hits the message cache. The cached history
		// must wait for the Mermaid runtime, but the view is never cleared into
		// the empty loading state and no refetch is needed to get the ordering.
		mocks.chatLoadHistory.mockClear();
		mocks.chatSetLoadingHistory.mockClear();
		let resolveRuntime!: () => void;
		mocks.preloadMermaidMarkdownRuntime.mockReturnValue(new Promise<void>((resolve) => { resolveRuntime = resolve; }));
		const reopening = store.getState().openSession("mermaid.jsonl", { historyMode: "none" });
		await vi.waitFor(() => expect(mocks.preloadMermaidMarkdownRuntime).toHaveBeenCalledTimes(2));
		expect(mocks.chatLoadHistory).not.toHaveBeenCalled();
		expect(mocks.chatSetLoadingHistory).not.toHaveBeenCalledWith(true);

		resolveRuntime();
		await vi.waitFor(() => expect(mocks.chatLoadHistory).toHaveBeenCalledWith(messages, "mermaid.jsonl"));
		await reopening;
	});

	it("beginNewSession invalidates an in-flight openSession", async () => {
		let resolveA!: (value: ReturnType<typeof session>) => void;
		const a = new Promise<ReturnType<typeof session>>((resolve) => { resolveA = resolve; });
		mocks.getSession.mockImplementation((id: string) => id === "a.jsonl" ? a : Promise.resolve(session(id)));
		const store = createSessionsStore();
		store.setState({ currentSessionId: "x.jsonl" });
		const openingA = store.getState().openSession("a.jsonl", { historyMode: "none" });
		await Promise.resolve();
		store.getState().beginNewSession();
		resolveA(session("a.jsonl"));
		await openingA;
		expect(store.getState().currentSessionId).toBeNull();
		expect(store.getState().pendingNewSession).toBe(true);
		expect(mocks.chatSetLoadingHistory).toHaveBeenCalledWith(false);
	});

	it("surfaces a busy blocker when session creation hits a queue-blocked 409", async () => {
		mocks.createSession.mockRejectedValue(
			new ApiError(409, "session_busy", { error: "session_busy", blocking: { sessionId: "old.jsonl", turnId: "t-1", questionPending: true } }),
		);
		const store = createSessionsStore();
		await store.getState().createSessionWith({ workspaceId: "workspace-1" });
		expect(store.getState().busyBlocker).toEqual({ sessionId: "old.jsonl", turnId: "t-1", questionPending: true });
		expect(store.getState().currentSessionId).toBeNull();
		expect(mocks.chatShowError).not.toHaveBeenCalled();
	});

	it("stopBusyBlockerAndRetry aborts the blocking turn and retries creation", async () => {
		mocks.createSession
			.mockRejectedValueOnce(new ApiError(409, "session_busy", { error: "session_busy", blocking: { sessionId: "old.jsonl", turnId: "t-1" } }))
			.mockResolvedValueOnce({ id: "new.jsonl", active: true, workspaceId: "workspace-1" });
		mocks.abortChat.mockResolvedValue(undefined);
		const store = createSessionsStore();
		await store.getState().createSessionWith({ workspaceId: "workspace-1" });
		expect(store.getState().busyBlocker?.turnId).toBe("t-1");
		await store.getState().stopBusyBlockerAndRetry();
		expect(mocks.abortChat).toHaveBeenCalledWith("old.jsonl", "t-1");
		expect(store.getState().currentSessionId).toBe("new.jsonl");
		expect(store.getState().busyBlocker).toBeNull();
	});

	it("re-fetches session history when chatStatus reports completed with newer messages", async () => {
		mocks.getSession
			.mockResolvedValueOnce({
				...session("race.jsonl"),
				messages: [{ role: "user", content: "q", timestamp: 1 }],
			})
			.mockResolvedValueOnce({
				...session("race.jsonl"),
				messages: [
					{ role: "user", content: "q", timestamp: 1 },
					{ role: "assistant", content: "a", timestamp: 2 },
				],
			});
		mocks.getChatStatus.mockResolvedValueOnce({
			found: true,
			stream: {
				sessionId: "race.jsonl",
				turnId: "t-race",
				status: "completed",
				persisted: true,
				finalMessageCount: 2,
			},
		});
		const store = createSessionsStore();
		await store.getState().openSession("race.jsonl");
		expect(mocks.getSession).toHaveBeenCalledTimes(2);
		expect(mocks.chatLoadHistory).toHaveBeenLastCalledWith(
			[
				{ role: "user", content: "q", timestamp: 1 },
				{ role: "assistant", content: "a", timestamp: 2 },
			],
			"race.jsonl",
		);
	});

	it("does not resurrect a stale cached question card when returning to an aborted session", async () => {
		const chatState = useChatStore.getState() as { pendingQuestion: unknown };
		chatState.pendingQuestion = {
			questionId: "q-1",
			params: { questions: [] },
			sessionId: "a.jsonl",
			turnId: "t-1",
		};
		mocks.getSession.mockResolvedValue({ ...session("b.jsonl"), pendingQuestion: null });
		const store = createSessionsStore();
		store.setState({ currentSessionId: "a.jsonl" });

		// Switch away from A (caches q-1 locally).
		await store.getState().openSession("b.jsonl", { historyMode: "none" });
		chatState.pendingQuestion = null;

		// Return to A after the backend already aborted its parked turn (no live
		// stream and no server-persisted pendingQuestion).
		mocks.getSession.mockResolvedValue({ ...session("a.jsonl"), pendingQuestion: null });
		mocks.getChatStatus.mockResolvedValue({ found: false });
		await store.getState().openSession("a.jsonl", { historyMode: "none" });
		expect(mocks.chatRestorePendingQuestion).not.toHaveBeenCalled();
	});

	it("ignores stale createSessionWith completion after user navigates elsewhere", async () => {
		let resolveCreate!: (value: { id: string; active: boolean; workspaceId: string }) => void;
		mocks.createSession.mockImplementationOnce(
			() => new Promise((resolve) => { resolveCreate = resolve; }),
		);
		mocks.getSession.mockResolvedValue(session("existing.jsonl"));
		const store = createSessionsStore();
		const pendingCreate = store.getState().createSessionWith({ workspaceId: "workspace-1" });
		await Promise.resolve();

		await store.getState().openSession("existing.jsonl", { historyMode: "none" });
		resolveCreate({ id: "new.jsonl", active: false, workspaceId: "workspace-1" });
		const createdId = await pendingCreate;

		expect(createdId).toBeNull();
		expect(store.getState().currentSessionId).toBe("existing.jsonl");
		const { useWorkspacesStore } = await import("./workspaces-store.js");
		expect(useWorkspacesStore.getState().load).toHaveBeenCalledTimes(1);
		expect(mocks.listSessions).toHaveBeenCalledTimes(1);
	});

	it("returns directly to the welcome home page after deleting the active session", async () => {
		mocks.getSession.mockResolvedValue(session("active.jsonl"));
		mocks.deleteSession.mockResolvedValue({ id: "active.jsonl", deleted: true, newActiveId: null });
		const store = createSessionsStore();
		store.setState({ sessions: [session("active.jsonl"), session("other.jsonl")] });
		await store.getState().openSession("active.jsonl", { historyMode: "replace" });
		expect(store.getState().currentSessionId).toBe("active.jsonl");
		expect(store.getState().isWelcomeView()).toBe(false);

		await store.getState().deleteSession("active.jsonl");

		expect(mocks.deleteSession).toHaveBeenCalledWith("active.jsonl");
		expect(store.getState().currentSessionId).toBeNull();
		expect(store.getState().isWelcomeView()).toBe(true);
		expect(store.getState().sessions.map((s) => s.id)).toEqual(["other.jsonl"]);
		expect(new URL(window.location.href).searchParams.get("session")).toBeNull();
		expect(mocks.chatDetach).toHaveBeenCalled();
		expect(mocks.chatLoadHistory).toHaveBeenLastCalledWith([]);
		expect(mocks.chatForgetSession).toHaveBeenCalledWith("active.jsonl");
	});

	it("bounds messageCache and pendingQuestionCache with LRU eviction and notifies session delete listeners", async () => {
		const deleted: string[] = [];
		const off = onSessionDeleted((id) => deleted.push(id));
		try {
			mocks.getSession.mockImplementation(async (id: string) => ({
				...session(id),
				messages: [{ role: "user", content: `msg-${id}`, timestamp: 1 }],
			}));
			const store = createSessionsStore();
			// Fill messageCache via openSession -> createSessionWith (keeps prevSessionId cached when not sending).
			mocks.createSession.mockImplementation(async () => ({ id: "next.jsonl", active: false, workspaceId: "workspace-1" }));
			for (let i = 0; i < MAX_SESSION_MESSAGE_CACHE_ENTRIES + 2; i++) {
				const id = `m-${i}.jsonl`;
				await store.getState().openSession(id, { historyMode: "none" });
				await store.getState().createSessionWith({ workspaceId: "workspace-1" });
			}
			// Reopening m-0 (evicted) hits loading-history=true before fresh fetch; newest m-21 hits cache immediately.
			mocks.chatSetLoadingHistory.mockClear();
			await store.getState().openSession("m-0.jsonl", { historyMode: "none" });
			expect(mocks.chatSetLoadingHistory).toHaveBeenCalledWith(true);
			mocks.chatSetLoadingHistory.mockClear();
			await store.getState().openSession(`m-${MAX_SESSION_MESSAGE_CACHE_ENTRIES + 1}.jsonl`, { historyMode: "none" });
			expect(mocks.chatSetLoadingHistory).not.toHaveBeenCalledWith(true);

			// Fill pendingQuestionCache past MAX_PENDING_QUESTION_CACHE_ENTRIES.
			for (let i = 0; i < MAX_PENDING_QUESTION_CACHE_ENTRIES + 2; i++) {
				const id = `q-${i}.jsonl`;
				await store.getState().openSession(id, { historyMode: "none" });
				(useChatStore.getState() as { pendingQuestion: unknown }).pendingQuestion = {
					questionId: `qid-${i}`,
					params: { questions: [{ id: `cached-${i}` }] },
					sessionId: id,
				};
			}
			// Opening one more session flushes the last question into the cache, evicting q-0 (keeping q-2..q-33 = 32 entries).
			await store.getState().openSession("q-sentinel.jsonl", { historyMode: "none" });
			(useChatStore.getState() as { pendingQuestion: unknown }).pendingQuestion = null;
			// Reopening evicted q-0 falls back to server params; newest cached q-33 uses cached params.
			mocks.getSession.mockResolvedValueOnce({
				...session("q-0.jsonl"),
				messages: [],
				pendingQuestion: { questionId: "qid-0", params: { questions: [{ id: "server-0" }] }, sessionId: "q-0.jsonl", turnId: "t-0", createdAt: "2026-01-01" },
			});
			await store.getState().openSession("q-0.jsonl", { historyMode: "none" });
			expect(mocks.chatRestorePendingQuestion).toHaveBeenLastCalledWith(expect.objectContaining({
				questionId: "qid-0",
				params: { questions: [{ id: "server-0" }] },
				restored: true,
			}));
			const newestQ = MAX_PENDING_QUESTION_CACHE_ENTRIES + 1;
			mocks.getSession.mockResolvedValueOnce({
				...session(`q-${newestQ}.jsonl`),
				messages: [],
				pendingQuestion: { questionId: `qid-${newestQ}`, params: { questions: [{ id: "server-new" }] }, sessionId: `q-${newestQ}.jsonl`, turnId: "t-n", createdAt: "2026-01-01" },
			});
			await store.getState().openSession(`q-${newestQ}.jsonl`, { historyMode: "none" });
			expect(mocks.chatRestorePendingQuestion).toHaveBeenLastCalledWith(expect.objectContaining({
				questionId: `qid-${newestQ}`,
				params: { questions: [{ id: `cached-${newestQ}` }] },
				restored: true,
			}));

			// Delete triggers external lifecycle notification (e.g. composer runtime cleanup).
			mocks.deleteSession.mockResolvedValueOnce({ id: "q-0.jsonl", deleted: true, newActiveId: null });
			await store.getState().deleteSession("q-0.jsonl");
			expect(deleted).toEqual(["q-0.jsonl"]);
		} finally {
			(useChatStore.getState() as { pendingQuestion: unknown }).pendingQuestion = null;
			off();
		}
	});

	it("ignores stale refresh responses that resolve after deleteSession mutates the list", async () => {
		let resolveRefresh!: (list: ReturnType<typeof session>[]) => void;
		mocks.listSessions.mockImplementationOnce(() => new Promise((resolve) => { resolveRefresh = resolve; }));
		mocks.deleteSession.mockResolvedValueOnce({ id: "a.jsonl", deleted: true, newActiveId: null });

		const store = createSessionsStore();
		store.setState({ sessions: [session("a.jsonl"), session("b.jsonl")] });

		const staleRefresh = store.getState().refresh();
		await store.getState().deleteSession("a.jsonl");
		expect(store.getState().sessions.map((s) => s.id)).toEqual(["b.jsonl"]);

		// Late stale refresh containing the deleted session must be discarded.
		resolveRefresh([session("a.jsonl"), session("b.jsonl")]);
		await staleRefresh;
		expect(store.getState().sessions.map((s) => s.id)).toEqual(["b.jsonl"]);
	});

	it("deduplicates concurrent refreshUntilTopic loops for the same session", async () => {
		vi.useFakeTimers();
		try {
			const pending = { ...session("dup.jsonl"), hasTopic: false };
			const ready = { ...session("dup.jsonl"), hasTopic: true, topicPendingUpgrade: false };
			mocks.listSessions
				.mockResolvedValueOnce([pending])
				.mockResolvedValueOnce([pending])
				.mockResolvedValueOnce([ready]);

			const store = createSessionsStore();
			const firstLoop = store.getState().refreshUntilTopic("dup.jsonl");
			const secondLoop = store.getState().refreshUntilTopic("dup.jsonl");

			await vi.advanceTimersByTimeAsync(2_500);
			await Promise.all([firstLoop, secondLoop]);
			// First loop was superseded by secondLoop instead of running a parallel polling chain.
			expect(mocks.listSessions).toHaveBeenCalledTimes(3);
		} finally {
			vi.useRealTimers();
		}
	});

	it("detaches the active session before calling forgetSession during deleteSession", async () => {
		const order: string[] = [];
		mocks.chatDetach.mockImplementation(() => { order.push("detach"); });
		mocks.chatForgetSession.mockImplementation(() => { order.push("forget"); });
		mocks.deleteSession.mockResolvedValueOnce({ id: "active.jsonl", deleted: true, newActiveId: null });

		const store = createSessionsStore();
		store.setState({ currentSessionId: "active.jsonl", sessions: [session("active.jsonl")] });
		await store.getState().deleteSession("active.jsonl");

		expect(order).toEqual(["detach", "forget"]);
		expect(store.getState().currentSessionId).toBeNull();
	});
});
