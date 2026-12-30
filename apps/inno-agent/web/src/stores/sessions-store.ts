import { create } from "zustand";
import {
	activateSession,
	archiveSession as apiArchiveSession,
	createSession,
	deleteSession,
	generateSessionName,
	getSession,
	listSessions,
	unarchiveSession as apiUnarchiveSession,
	updateSessionName,
	type CreateSessionInput,
	type SessionMeta,
} from "../api/sessions.js";
import { getSessionWorkspace } from "../api/workspaces.js";
import { abortChat, getChatStatus } from "../api/chat.js";
import { createWebLogger } from "../utils/logger.js";
import { ApiError, withTimeout } from "../api/client.js";
import { useChatStore } from "./chat-store.js";
import { useBtwStore } from "./btw-store.js";
import type { ChatMessage, PendingQuestion } from "../types/chat.js";
import { useWorkspaceStore } from "./workspace-store.js";
import { useWorkspacesStore } from "./workspaces-store.js";
import { useTerminalStore } from "./terminal-store.js";
import { setLruMap, touchLruMap } from "../utils/bounded-cache.js";
import { hasMermaidFence, preloadMermaidMarkdownRuntime } from "../utils/mermaid-runtime.js";
import { notifySessionDeleted } from "../utils/session-lifecycle.js";
import { syncNavigationHistory } from "./navigation-history.js";

const sessionsLogger = createWebLogger("sessions");

export const MAX_SESSION_MESSAGE_CACHE_ENTRIES = 20;
export const MAX_PENDING_QUESTION_CACHE_ENTRIES = 32;

export type HistoryMode = "push" | "replace" | "none";

/** Backoff for refreshUntilTopic (~62s total, covering slow topic models). */
const TOPIC_REFRESH_DELAYS_MS = [2_000, 4_000, 8_000, 16_000, 32_000] as const;

function hasMermaidMessage(messages: ChatMessage[]): boolean {
	return messages.some((message) => hasMermaidFence(message.content));
}

async function waitForMermaidRuntime(messages: ChatMessage[]): Promise<void> {
	if (!hasMermaidMessage(messages)) return;
	try {
		// Bound the wait: a hung chunk request must not pin history loading the
		// way a stuck getSession would (#124); the catch below degrades to the
		// plain-markdown path instead.
		await withTimeout(preloadMermaidMarkdownRuntime(), 10_000, "Mermaid runtime load timed out");
	} catch {
		// MarkdownErrorBoundary will fall back to plain text if the optional
		// renderer chunk cannot be loaded.
	}
}

function syncSessionUrl(sessionId: string | null, mode: HistoryMode): void {
	if (mode === "none" || typeof window === "undefined") return;
	const nextUrl = new URL(window.location.href);
	if (sessionId) nextUrl.searchParams.set("session", sessionId);
	else nextUrl.searchParams.delete("session");
	const current = new URL(window.location.href);
	if (nextUrl.href === current.href) return;
	syncNavigationHistory(nextUrl, mode);
}

export function filterSessions(sessions: SessionMeta[], searchQuery: string): SessionMeta[] {
	if (!searchQuery) return sessions;
	const query = searchQuery.toLowerCase();
	return sessions.filter(
		(session) => session.name.toLowerCase().includes(query) || session.preview.toLowerCase().includes(query),
	);
}

export interface SessionsState {
	sessions: SessionMeta[];
	currentSessionId: string | null;
	isLoading: boolean;
	openingSessionId: string | null;
	/** Incremented after the backend runtime finishes activating a session so
	 * context-usage can make one definitive refresh after navigation. */
	contextUsageRevision: number;
	searchQuery: string;
	/** When true, ChatCenter shows the workspace chooser instead of opening a session. */
	pendingNewSession: boolean;
	/** Undefined keeps the default workspace choice. Null explicitly starts a temporary chat. */
	preselectedWorkspaceId: string | null | undefined;
	/** Set when a queue-backed op (create/activate) got a 409 session_busy:
	 *  another session's turn holds the shared prompt queue. The UI offers to
	 *  stop that turn and retry. */
	busyBlocker: { sessionId: string; turnId: string; questionPending: boolean } | null;

	/**
	 * Single source of truth for whether the chat center shows the welcome
	 * screen (new-chat composer + workspace chooser) vs. an open session.
	 * Reads chatStore live at call time.
	 */
	isWelcomeView: () => boolean;
	setSearchQuery: (query: string) => void;
	load: () => Promise<void>;
	refresh: () => Promise<void>;
	showPendingSession: (sessionId: string | null, latestMessage: string) => void;
	refreshUntilTopic: (sessionId: string) => Promise<void>;
	selectSession: (id: string) => void;
	openSession: (id: string, options?: { historyMode?: HistoryMode }) => Promise<void>;
	showWelcomeFromHistory: () => void;
	beginNewSession: (workspaceId?: string | null) => void;
	beginNewSessionIn: (workspaceId: string | null) => void;
	setPreselectedWorkspace: (workspaceId?: string | null) => void;
	createSessionWith: (input?: CreateSessionInput) => Promise<string | null>;
	stopBusyBlockerAndRetry: () => Promise<void>;
	dismissBusyBlocker: () => void;
	clearPendingQuestionFlag: (sessionId: string) => void;
	clearSelection: () => Promise<void>;
	renameSession: (id: string, name: string, generated?: boolean) => Promise<void>;
	generateSessionName: (id: string) => Promise<void>;
	archiveSession: (id: string) => Promise<void>;
	unarchiveSession: (id: string) => Promise<void>;
	deleteSession: (id: string) => Promise<void>;
}

export function createSessionsStore() {
	let openRequestId = 0;
	let listRequestId = 0;
	let activationController: AbortController | null = null;
	let lastCreateInput: CreateSessionInput | null = null;
	const topicPollGeneration = new Map<string, number>();
	const messageCache = new Map<string, Awaited<ReturnType<typeof getSession>>["messages"]>();
	/** Caches an unanswered question card across session switches so it can be
	 *  restored instantly when switching back (the backend replay/persistence
	 *  reconciles it afterwards). Keyed by session id. */
	const pendingQuestionCache = new Map<string, PendingQuestion>();

	return create<SessionsState>()((set, get) => ({
		sessions: [],
		currentSessionId: null,
		isLoading: false,
		openingSessionId: null,
		contextUsageRevision: 0,
		searchQuery: "",
		pendingNewSession: false,
		preselectedWorkspaceId: undefined,
		busyBlocker: null,

		isWelcomeView(): boolean {
			const state = get();
			if (state.pendingNewSession) return true;
			if (state.currentSessionId) return false;
			const chat = useChatStore.getState();
			return chat.messages.length === 0 && !chat.isLoadingHistory && !chat.isSending;
		},

		setSearchQuery(query: string) {
			set({ searchQuery: query });
		},

		async load(): Promise<void> {
			const seq = ++listRequestId;
			set({ isLoading: true });
			try {
				const sessions = await listSessions();
				if (seq !== listRequestId) return;
				set({ sessions });
				const currentId = get().currentSessionId;
				if (currentId && sessions.some((session) => session.id === currentId && session.lastUnfinishedTurn)) {
					useChatStore.getState().acknowledgeSessionCompletion?.(currentId);
				}
			} catch {
				if (seq !== listRequestId) return;
				if (get().sessions.length === 0) set({ sessions: [] });
			} finally {
				if (seq === listRequestId) set({ isLoading: false });
			}
		},

		async refresh(): Promise<void> {
			const seq = ++listRequestId;
			try {
				const sessions = await listSessions();
				if (seq !== listRequestId) return;
				set({ sessions });
				const currentId = get().currentSessionId;
				if (currentId && sessions.some((session) => session.id === currentId && session.lastUnfinishedTurn)) {
					useChatStore.getState().acknowledgeSessionCompletion?.(currentId);
				}
			} catch {
				// ignore — keep previous list
			}
		},

		/** Update the sidebar preview immediately while preserving the conversation title. */
		showPendingSession(sessionId: string | null, latestMessage: string): void {
			const preview = latestMessage.trim();
			if (!sessionId || !preview) return;
			// Supersede any in-flight list fetch started before this optimistic row.
			listRequestId += 1;
			const existing = get().sessions.find((session) => session.id === sessionId);
			const hasStableTitle = existing?.hasTopic === true || (existing !== undefined && existing.messageCount > 0);
			const name = hasStableTitle && existing ? existing.name : (preview.length > 48 ? `${preview.slice(0, 45)}...` : preview);
			const now = new Date().toISOString();
			const optimistic: SessionMeta = {
				...existing,
				id: sessionId,
				name,
				createdAt: existing?.createdAt ?? now,
				updatedAt: now,
				messageCount: Math.max(existing?.messageCount ?? 0, 1),
				preview,
				channels: existing?.channels.length ? existing.channels : ["web"],
				origin: existing?.origin ?? "web",
				hasTopic: existing?.hasTopic ?? false,
			};
			set((state) => ({
				sessions: [optimistic, ...state.sessions.filter((session) => session.id !== sessionId)],
			}));
		},

		/**
		 * Refresh the sidebar until the session's recorded topic/preview lands.
		 *
		 * Topic recording is fire-and-forget on the server, so the refresh that
		 * runs at turn end can race the first-message preview or the later summary.
		 * Poll with bounded backoff and stop once the final topic is visible (or the
		 * session disappears). A recorded first-message preview can still be waiting
		 * for the richer summary after the conversation reaches six messages.
		 */
		async refreshUntilTopic(sessionId: string): Promise<void> {
			const gen = (topicPollGeneration.get(sessionId) ?? 0) + 1;
			topicPollGeneration.set(sessionId, gen);
			try {
				await get().refresh();
				for (const delayMs of TOPIC_REFRESH_DELAYS_MS) {
					if (topicPollGeneration.get(sessionId) !== gen) return;
					const entry = get().sessions.find((session) => session.id === sessionId);
					if (!entry || (entry.hasTopic && entry.topicPendingUpgrade !== true)) return;
					await new Promise((resolve) => setTimeout(resolve, delayMs));
					if (topicPollGeneration.get(sessionId) !== gen) return;
					await get().refresh();
				}
			} finally {
				if (topicPollGeneration.get(sessionId) === gen) {
					topicPollGeneration.delete(sessionId);
				}
			}
		},

		selectSession(id: string) {
			useChatStore.getState().acknowledgeSessionCompletion(id);
			set({ currentSessionId: id });
		},

		async openSession(id: string, options: { historyMode?: HistoryMode } = {}): Promise<void> {
			const requestId = ++openRequestId;
			activationController?.abort();
			activationController = null;
			const prevSessionId = get().currentSessionId;

			if (prevSessionId && prevSessionId !== id) {
				// Replay restores a detached turn and its history together. Caching
				// the draft here used to mount history again when replay arrived.
				messageCache.delete(prevSessionId);
				// Preserve an unanswered question card so it can be restored on
				// return. This applies to streaming sessions (live card) and to
				// restored-but-unanswered cards alike.
				const currentPendingQuestion = useChatStore.getState().pendingQuestion;
				if (currentPendingQuestion) {
					setLruMap(pendingQuestionCache, prevSessionId, currentPendingQuestion, MAX_PENDING_QUESTION_CACHE_ENTRIES);
				} else {
					pendingQuestionCache.delete(prevSessionId);
				}
			}

			useChatStore.getState().acknowledgeSessionCompletion(id);
			syncSessionUrl(id, options.historyMode ?? "push");
			set({
				currentSessionId: id,
				openingSessionId: id,
				pendingNewSession: false,
			});

			// Detach from the current stream without stopping the backend task.
			useChatStore.getState().detach();
			// Drop any terminal bound to the previous session.
			void useTerminalStore.getState().disconnect();

			const cached = touchLruMap(messageCache, id);
			if (cached) {
				// Mermaid history must not paint before its runtime chunk arrives, or
				// the trace rows render first and the diagram pops in a frame later.
				// Wait for the same preload the fresh-fetch path uses, then commit
				// the cache — no need to refetch the whole session to get ordering.
				await waitForMermaidRuntime(cached);
				if (requestId !== openRequestId) return;
				useChatStore.getState().loadHistory(cached, id);
			} else {
				useChatStore.getState().loadHistory([], id);
				useChatStore.getState().setLoadingHistory(true);
			}

			// Sync workspace binding for this session (fire and forget; UI updates via store).
			void getSessionWorkspace(id)
				.then((info) => {
					if (requestId === openRequestId) {
						void useWorkspaceStore.getState().setActiveWorkspace(info.workspaceId || null);
					}
				})
				.catch((err) => {
					sessionsLogger.warn(`failed to load workspace for ${id}`, err instanceof Error ? err.message : err);
				});

			try {
				// Hard bound on history load: without it a stuck request would pin
				// isLoadingHistory forever ("正在加载会话…" with no way out, #124).
				const session = await withTimeout(getSession(id), 15_000, "加载会话超时，请重试");
				if (requestId !== openRequestId) return;
				// History is committed atomically with the optional Mermaid runtime.
				// Otherwise the trace rows render first and the markdown body appears
				// on a later frame when the lazy chunk finishes loading.
				const mermaidRuntimeReady = waitForMermaidRuntime(session.messages);
				const chatStatus = await getChatStatus(id).catch((error) => {
					sessionsLogger.warn(`failed to load chat status for ${id}`, error instanceof Error ? error.message : error);
					return { found: false } as Awaited<ReturnType<typeof getChatStatus>>;
				});
				if (requestId !== openRequestId) return;
				await mermaidRuntimeReady;
				if (requestId !== openRequestId) return;
				if (chatStatus.stream?.status === "completed") {
					useChatStore.getState().acknowledgeSessionCompletion(id, chatStatus.stream.turnId);
				}

				setLruMap(messageCache, id, session.messages, MAX_SESSION_MESSAGE_CACHE_ENTRIES);
				const isLiveStream = Boolean(chatStatus.stream && ["queued", "running"].includes(chatStatus.stream.status));
				if (!isLiveStream) {
					useChatStore.getState().loadHistory(session.messages, id);
				}

				// History is disk-backed and must render while the Agent initializes.
				// Publish runtime-dependent usage only after activation, and ignore a
				// late completion after the user has navigated to another conversation.
				const activation = new AbortController();
				activationController = activation;
				void activateSession(id, activation.signal).then(() => {
					if (requestId === openRequestId && get().currentSessionId === id) {
						set((state) => ({ contextUsageRevision: state.contextUsageRevision + 1 }));
					}
				}).catch((err) => {
					if (activation.signal.aborted) return;
					sessionsLogger.warn(`failed to activate ${id}`, err instanceof Error ? err.message : String(err));
				});

				if (isLiveStream && chatStatus.stream) {
					// The turn is live: combine history + resumed stream state in one
					// atomic update instead of flashing settled history before resuming.
					void useChatStore.getState().resumeStream(id, chatStatus.stream, session.messages);
				} else {
					// No live turn (e.g. after a full restart or after the turn was
					// auto-aborted on switch): only restore a question card when the
					// server still has a persisted pendingQuestion for this session.
					// Otherwise drop any stale local cache so an already-aborted card
					// never resurrects as a dead "ghost" card.
					if (session.pendingQuestion) {
						const cachedQuestion = touchLruMap(pendingQuestionCache, id);
						if (cachedQuestion && cachedQuestion.questionId === session.pendingQuestion.questionId) {
							useChatStore.getState().restorePendingQuestion({
								...cachedQuestion,
								createdAt: session.pendingQuestion.createdAt,
								restored: true,
							});
						} else {
							useChatStore.getState().restorePendingQuestion({
								questionId: session.pendingQuestion.questionId,
								params: session.pendingQuestion.params as PendingQuestion["params"],
								sessionId: session.pendingQuestion.sessionId,
								turnId: session.pendingQuestion.turnId,
								createdAt: session.pendingQuestion.createdAt,
								restored: true,
							});
						}
					} else {
						pendingQuestionCache.delete(id);
					}
				}
			} catch (error) {
				if (requestId !== openRequestId) return;
				messageCache.delete(id);
				useChatStore.getState().detach();
				useChatStore.getState().loadHistory([]);
				useChatStore.getState().showError(error instanceof Error ? `无法打开会话：${error.message}` : "无法打开会话");
				syncSessionUrl(null, "replace");
				set({ currentSessionId: null, pendingNewSession: true });
			} finally {
				if (requestId === openRequestId) {
					useChatStore.getState().setLoadingHistory(false);
					set({ openingSessionId: null });
				}
			}
		},

		/** Apply a browser back/forward navigation to the welcome page. */
		showWelcomeFromHistory(): void {
			openRequestId++;
			activationController?.abort();
			activationController = null;
			useChatStore.getState().detach();
			useChatStore.getState().loadHistory([]);
			void useTerminalStore.getState().disconnect();
			set({
				currentSessionId: null,
				openingSessionId: null,
				pendingNewSession: true,
				preselectedWorkspaceId: undefined,
			});
		},

		/**
		 * Enter "new session" mode without yet creating a backend session.
		 * The actual session is created when the user chooses a workspace.
		 *
		 * Also detaches from any in-flight chat stream so a stuck/streaming turn
		 * can't keep `useChatStore.getState().isSending` true and block the chooser / input.
		 */
		beginNewSession(workspaceId?: string | null): void {
			// Invalidate any in-flight openSession so its late completion can't
			// clobber the new-session state (load old messages into it, or leave
			// isLoadingHistory stuck on). Matches showWelcomeFromHistory.
			openRequestId++;
			activationController?.abort();
			activationController = null;
			useChatStore.getState().setLoadingHistory(false);
			const prevSessionId = get().currentSessionId;
			if (prevSessionId) {
				messageCache.delete(prevSessionId);
				const prevPending = useChatStore.getState().pendingQuestion;
				if (prevPending) {
					setLruMap(pendingQuestionCache, prevSessionId, prevPending, MAX_PENDING_QUESTION_CACHE_ENTRIES);
				} else {
					pendingQuestionCache.delete(prevSessionId);
				}
			}
			syncSessionUrl(null, "replace");
			useChatStore.getState().detach();
			useChatStore.getState().clear();
			void useTerminalStore.getState().disconnect();
			set({
				currentSessionId: null,
				pendingNewSession: true,
				preselectedWorkspaceId: workspaceId,
			});
		},

		/**
		 * Enter "new session" mode pre-bound to a specific workspace (from the
		 * sidebar). ChatCenter's chooser reads `preselectedWorkspaceId` to default to
		 * that workspace and previews it immediately.
		 */
		beginNewSessionIn(workspaceId: string | null): void {
			get().beginNewSession(workspaceId);
		},

		setPreselectedWorkspace(workspaceId?: string | null): void {
			if (get().preselectedWorkspaceId === workspaceId) return;
			set({ preselectedWorkspaceId: workspaceId });
		},

		/**
		 * Create a session bound to a specific workspace (or new workspace), then open it.
		 */
		async createSessionWith(input: CreateSessionInput = {}): Promise<string | null> {
			const requestId = ++openRequestId;
			activationController?.abort();
			activationController = null;
			const prevSessionId = get().currentSessionId;
			// Make sure no previous stream / terminal lingers.
			if (prevSessionId) {
				const chatState = useChatStore.getState();
				if (chatState.isSending) messageCache.delete(prevSessionId);
				if (chatState.pendingQuestion) {
					setLruMap(pendingQuestionCache, prevSessionId, chatState.pendingQuestion, MAX_PENDING_QUESTION_CACHE_ENTRIES);
				} else {
					pendingQuestionCache.delete(prevSessionId);
				}
			}
			useChatStore.getState().detach();
			void useTerminalStore.getState().disconnect();
			set({ pendingNewSession: false, preselectedWorkspaceId: undefined });
			try {
				// Server answers 409 session_busy within ~8s when another session's
				// turn holds the queue; the 45s ceiling is only a last-resort guard
				// (first-time preset downloads can legitimately take a while).
				const created = await withTimeout(createSession(input), 45_000, "创建会话超时，请重试");
				// Refresh side panels so the new session/workspace shows up even if the user switched away.
				void useWorkspacesStore.getState().load();
				// If the user switched away or started another navigation while
				// creation was in flight, do not clobber the active session.
				if (requestId !== openRequestId) {
					void get().refresh();
					return null;
				}
				lastCreateInput = null;
				messageCache.delete(created.id);
				useChatStore.getState().clear();
				set({ busyBlocker: null });
				// Session creation is a background transition for the sidebar. Keep its
				// current rows visible while syncing instead of replacing them with the
				// full-page loading state used during initial load.
				await get().refresh();
				if (requestId !== openRequestId) return null;
				syncSessionUrl(created.id, "replace");
				if (created.workspaceId) {
					void useWorkspaceStore.getState().setActiveWorkspace(created.workspaceId);
				}
				set({ currentSessionId: created.id });
				return created.id;
			} catch (err) {
				if (requestId !== openRequestId) return null;
				const blocking = err instanceof ApiError && err.status === 409
					? (err.data?.blocking as { sessionId: string; turnId: string; questionPending?: boolean } | undefined)
					: undefined;
				if (blocking?.sessionId && blocking.turnId) {
					// Another session's turn holds the queue — offer to stop it and retry.
					lastCreateInput = input;
					set({
						busyBlocker: {
							sessionId: blocking.sessionId,
							turnId: blocking.turnId,
							questionPending: blocking.questionPending === true,
						},
					});
				} else {
					// ChatWelcome's preset cards own the inline error and stale-card
					// removal. Re-throw preset failures so they can distinguish them
					// from generic session errors.
					if (input.presetId) throw err;
					useChatStore.getState().showError(err instanceof Error ? err.message : "创建会话失败");
				}
				return null;
			}
		},

		/** Stop the turn holding the prompt queue, then retry the session creation it blocked. */
		async stopBusyBlockerAndRetry(): Promise<void> {
			const blocker = get().busyBlocker;
			if (!blocker) return;
			try {
				await abortChat(blocker.sessionId, blocker.turnId);
				// abortChat returns 202 before the turn finishes unwinding its queue
				// slot; poll briefly so the retried op does not immediately hit 409.
				for (let attempt = 0; attempt < 12; attempt++) {
					const status = await getChatStatus(blocker.sessionId).catch(() => null);
					const state = status?.stream?.status;
					if (!state || !["queued", "running"].includes(state)) break;
					await new Promise((resolve) => setTimeout(resolve, 250));
				}
			} catch {
				// The turn may have ended on its own — proceed to retry regardless.
			}
			const input = lastCreateInput;
			lastCreateInput = null;
			set({ busyBlocker: null });
			if (input) await get().createSessionWith(input);
		},

		dismissBusyBlocker(): void {
			lastCreateInput = null;
			set({ busyBlocker: null });
		},

		clearPendingQuestionFlag(sessionId: string): void {
			const current = get().sessions;
			let changed = false;
			const next = current.map((session) => {
				if (session.id !== sessionId || !session.hasPendingQuestion) return session;
				changed = true;
				return { ...session, hasPendingQuestion: false };
			});
			if (changed) set({ sessions: next });
		},

		async clearSelection() {
			// Show the workspace chooser; do not create the backend session yet.
			get().beginNewSession();
		},

		async renameSession(id: string, name: string, generated = false): Promise<void> {
			const updated = await updateSessionName(id, name, generated);
			listRequestId += 1;
			set((state) => ({
				sessions: state.sessions.map((session) => (session.id === id ? updated : session)),
			}));
		},

		async generateSessionName(id: string): Promise<void> {
			const updated = await generateSessionName(id);
			listRequestId += 1;
			set((state) => ({
				sessions: state.sessions.map((session) => (session.id === id ? updated : session)),
			}));
		},

		async archiveSession(id: string): Promise<void> {
			await apiArchiveSession(id);
			listRequestId += 1;
			set((state) => ({
				sessions: state.sessions.map((s) => (s.id === id ? { ...s, archived: true } : s)),
			}));
		},

		async unarchiveSession(id: string): Promise<void> {
			await apiUnarchiveSession(id);
			listRequestId += 1;
			set((state) => ({
				sessions: state.sessions.map((s) => (s.id === id ? { ...s, archived: false } : s)),
			}));
		},

		async deleteSession(id: string): Promise<void> {
			await deleteSession(id);
			listRequestId += 1;
			topicPollGeneration.delete(id);
			messageCache.delete(id);
			pendingQuestionCache.delete(id);
			const wasCurrent = get().currentSessionId === id;
			set((state) => ({
				sessions: state.sessions.filter((session) => session.id !== id),
			}));
			if (wasCurrent) {
				// Detach any active stream owner for the deleted session BEFORE calling
				// `forgetSession(id)` so per-session caches (retry input, follow-ups,
				// seen turn maps) are not short-circuited by the active-owner guard.
				syncSessionUrl(null, "replace");
				get().showWelcomeFromHistory();
			}
			useChatStore.getState().acknowledgeSessionCompletion?.(id);
			useChatStore.getState().forgetSession?.(id);
			useBtwStore.getState().forgetSession?.(id);
			notifySessionDeleted(id);
		},
	}));
}

export const useSessionsStore = createSessionsStore();
useChatStore.getState().bindSessionsBridge?.({
	get currentSessionId() {
		return useSessionsStore.getState().currentSessionId;
	},
	refreshUntilTopic: (sessionId) => useSessionsStore.getState().refreshUntilTopic(sessionId),
	deleteSession: (id) => useSessionsStore.getState().deleteSession(id),
	clearPendingQuestionFlag: (sessionId) => useSessionsStore.getState().clearPendingQuestionFlag(sessionId),
	getSessionUnfinishedTurnId: (sessionId) =>
		useSessionsStore.getState().sessions.find((session) => session.id === sessionId)?.lastUnfinishedTurn?.turnId,
});
