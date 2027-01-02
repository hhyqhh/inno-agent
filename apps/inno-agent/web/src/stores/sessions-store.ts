import { create } from "zustand";
import {
	archiveSession as apiArchiveSession,
	generateSessionName,
	getSession,
	listSessions,
	unarchiveSession as apiUnarchiveSession,
	updateSessionName,
	type CreateSessionInput,
	type SessionMeta,
} from "../api/sessions.js";
import { abortChat, getChatStatus } from "../api/chat.js";
import { useChatStore } from "./chat-store.js";
import type { PendingQuestion } from "../types/chat.js";
import { createSessionLifecycleCoordinator, type HistoryMode } from "./session-lifecycle-coordinator.js";

export type { HistoryMode };

export const MAX_SESSION_MESSAGE_CACHE_ENTRIES = 20;
export const MAX_PENDING_QUESTION_CACHE_ENTRIES = 32;

/** Backoff for refreshUntilTopic (~62s total, covering slow topic models). */
const TOPIC_REFRESH_DELAYS_MS = [2_000, 4_000, 8_000, 16_000, 32_000] as const;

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

	return create<SessionsState>()((set, get) => {
		const coordinator = createSessionLifecycleCoordinator({
			getState: () => ({ currentSessionId: get().currentSessionId, sessions: get().sessions }),
			setState: (patch) => set(patch),
			getOpenRequestId: () => openRequestId,
			nextOpenRequestId: () => ++openRequestId,
			abortActivation: () => {
				activationController?.abort();
				activationController = null;
			},
			setActivationController: (controller) => {
				activationController = controller;
			},
			onSessionActivated: () => {
				set((state) => ({ contextUsageRevision: state.contextUsageRevision + 1 }));
			},
			invalidateListRequest: () => {
				listRequestId += 1;
			},
			refresh: () => get().refresh(),
			messageCache,
			pendingQuestionCache,
			topicPollGeneration,
			maxMessageCacheEntries: MAX_SESSION_MESSAGE_CACHE_ENTRIES,
			maxPendingQuestionCacheEntries: MAX_PENDING_QUESTION_CACHE_ENTRIES,
			setLastCreateInput: (input) => {
				lastCreateInput = input;
			},
		});

		return ({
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

		openSession: coordinator.openSession,
		showWelcomeFromHistory: coordinator.showWelcomeFromHistory,
		beginNewSession: coordinator.beginNewSession,

		/** Enter new-session mode with a workspace preselected by the sidebar. */
		beginNewSessionIn(workspaceId: string | null): void {
			coordinator.beginNewSession(workspaceId);
		},

		setPreselectedWorkspace(workspaceId?: string | null): void {
			if (get().preselectedWorkspaceId === workspaceId) return;
			set({ preselectedWorkspaceId: workspaceId });
		},

		createSessionWith: coordinator.createSessionWith,

		/** Stop the turn holding the prompt queue, then retry the session creation it blocked. */
		async stopBusyBlockerAndRetry(): Promise<void> {
			const blocker = get().busyBlocker;
			if (!blocker) return;
			const startOpenRequestId = openRequestId;
			try {
				await abortChat(blocker.sessionId, blocker.turnId);
				// abortChat returns 202 before the turn finishes unwinding its queue
				// slot; poll briefly so the retried op does not immediately hit 409.
				for (let attempt = 0; attempt < 12; attempt++) {
					if (openRequestId !== startOpenRequestId) return;
					const status = await getChatStatus(blocker.sessionId).catch(() => null);
					const state = status?.stream?.status;
					if (!state || !["queued", "running"].includes(state)) break;
					await new Promise((resolve) => setTimeout(resolve, 250));
				}
			} catch {
				// The turn may have ended on its own — proceed to retry regardless.
			}
			if (openRequestId !== startOpenRequestId) return;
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

		deleteSession: coordinator.deleteSession,
		});
	});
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
