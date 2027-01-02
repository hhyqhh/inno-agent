import {
	activateSession,
	createSession,
	deleteSession as apiDeleteSession,
	getSession,
	type CreateSessionInput,
	type SessionMeta,
} from "../api/sessions.js";
import { getChatStatus as getChatStatusApi } from "../api/chat.js";
import { getSessionWorkspace as getWorkspaceForSession } from "../api/workspaces.js";
import { ApiError, withTimeout } from "../api/client.js";
import { createWebLogger } from "../utils/logger.js";
import { hasMermaidFence, preloadMermaidMarkdownRuntime } from "../utils/mermaid-runtime.js";
import { notifySessionDeleted } from "../utils/session-lifecycle.js";
import { setLruMap, touchLruMap } from "../utils/bounded-cache.js";
import { syncNavigationHistory } from "./navigation-history.js";
import { useChatStore } from "./chat-store.js";
import { useTerminalStore } from "./terminal-store.js";
import { useWorkspaceStore } from "./workspace-store.js";
import { useWorkspacesStore } from "./workspaces-store.js";
import type { ChatMessage, PendingQuestion } from "../types/chat.js";

const sessionsLogger = createWebLogger("sessions");

export type HistoryMode = "push" | "replace" | "none";

type SessionMessages = Awaited<ReturnType<typeof getSession>>["messages"];

export interface SessionLifecycleStateSnapshot {
	currentSessionId: string | null;
	sessions: SessionMeta[];
}

export interface SessionLifecycleStatePatch {
	currentSessionId?: string | null;
	openingSessionId?: string | null;
	pendingNewSession?: boolean;
	preselectedWorkspaceId?: string | null | undefined;
	busyBlocker?: { sessionId: string; turnId: string; questionPending: boolean } | null;
	sessions?: SessionMeta[];
}

export interface SessionLifecycleCoordinatorContext {
	getState: () => SessionLifecycleStateSnapshot;
	setState: (patch: SessionLifecycleStatePatch) => void;
	getOpenRequestId: () => number;
	nextOpenRequestId: () => number;
	abortActivation: () => void;
	setActivationController: (controller: AbortController | null) => void;
	onSessionActivated: () => void;
	invalidateListRequest: () => void;
	refresh: () => Promise<void>;
	messageCache: Map<string, SessionMessages>;
	pendingQuestionCache: Map<string, PendingQuestion>;
	topicPollGeneration: Map<string, number>;
	maxMessageCacheEntries: number;
	maxPendingQuestionCacheEntries: number;
	setLastCreateInput: (input: CreateSessionInput | null) => void;
}

function hasMermaidMessage(messages: ChatMessage[]): boolean {
	return messages.some((message) => hasMermaidFence(message.content));
}

async function waitForMermaidRuntime(messages: ChatMessage[]): Promise<void> {
	if (!hasMermaidMessage(messages)) return;
	try {
		await withTimeout(preloadMermaidMarkdownRuntime(), 10_000, "Mermaid runtime load timed out");
	} catch {
		// MarkdownErrorBoundary falls back to plain text if the optional chunk fails.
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

export function createSessionLifecycleCoordinator(context: SessionLifecycleCoordinatorContext) {
	const isCurrentOpenRequest = (requestId: number, sessionId?: string): boolean =>
		requestId === context.getOpenRequestId()
		&& (sessionId === undefined || context.getState().currentSessionId === sessionId);

	const showWelcomeFromHistory = (): void => {
		context.nextOpenRequestId();
		context.abortActivation();
		useChatStore.getState().detach();
		useChatStore.getState().loadHistory([]);
		void useTerminalStore.getState().disconnect();
		context.setState({
			currentSessionId: null,
			openingSessionId: null,
			pendingNewSession: true,
			preselectedWorkspaceId: undefined,
		});
	};

	const openSession = async (id: string, options: { historyMode?: HistoryMode } = {}): Promise<void> => {
		const requestId = context.nextOpenRequestId();
		context.abortActivation();
		const prevSessionId = context.getState().currentSessionId;

		if (prevSessionId && prevSessionId !== id) {
			// Preserve the existing replay safety rule for an abandoned stream.
			context.messageCache.delete(prevSessionId);
			const currentPendingQuestion = useChatStore.getState().pendingQuestion;
			if (currentPendingQuestion) {
				setLruMap(
					context.pendingQuestionCache,
					prevSessionId,
					currentPendingQuestion,
					context.maxPendingQuestionCacheEntries,
				);
			} else {
				context.pendingQuestionCache.delete(prevSessionId);
			}
		}

		useChatStore.getState().acknowledgeSessionCompletion(id);
		syncSessionUrl(id, options.historyMode ?? "push");
		context.setState({ currentSessionId: id, openingSessionId: id, pendingNewSession: false });

		useChatStore.getState().detach();
		void useTerminalStore.getState().disconnect();

		const cached = touchLruMap(context.messageCache, id);
		if (cached) {
			await waitForMermaidRuntime(cached);
			if (!isCurrentOpenRequest(requestId)) return;
			useChatStore.getState().loadHistory(cached, id);
		} else {
			useChatStore.getState().loadHistory([], id);
			useChatStore.getState().setLoadingHistory(true);
		}

		void getWorkspaceForSession(id)
			.then((info) => {
				if (isCurrentOpenRequest(requestId)) {
					void useWorkspaceStore.getState().setActiveWorkspace(info.workspaceId || null);
				}
			})
			.catch((err) => {
				sessionsLogger.warn(`failed to load workspace for ${id}`, err instanceof Error ? err.message : err);
			});

		try {
			let loadedSession = await withTimeout(getSession(id), 15_000, "加载会话超时，请重试");
			if (!isCurrentOpenRequest(requestId)) return;
			let mermaidRuntimeReady = waitForMermaidRuntime(loadedSession.messages);
			const chatStatus = await getChatStatusApi(id).catch((error) => {
				sessionsLogger.warn(`failed to load chat status for ${id}`, error instanceof Error ? error.message : error);
				return { found: false } as Awaited<ReturnType<typeof getChatStatusApi>>;
			});
			if (!isCurrentOpenRequest(requestId)) return;

			// Close the TOCTOU window where the turn completes after getSession()
			// returns stale history but before getChatStatus() reports `completed`.
			const completedStream = chatStatus.stream?.status === "completed" ? chatStatus.stream : null;
			if (
				completedStream
				&& typeof completedStream.finalMessageCount === "number"
				&& completedStream.finalMessageCount > loadedSession.messages.length
			) {
				const refreshed = await withTimeout(getSession(id), 15_000, "加载会话超时，请重试").catch(() => null);
				if (!isCurrentOpenRequest(requestId)) return;
				if (refreshed && refreshed.messages.length >= loadedSession.messages.length) {
					loadedSession = refreshed;
					mermaidRuntimeReady = waitForMermaidRuntime(loadedSession.messages);
				}
			}

			await mermaidRuntimeReady;
			if (!isCurrentOpenRequest(requestId)) return;

			const isStaleCompletedHistory = Boolean(
				completedStream
				&& typeof completedStream.finalMessageCount === "number"
				&& loadedSession.messages.length < completedStream.finalMessageCount,
			);
			if (completedStream && !isStaleCompletedHistory) {
				useChatStore.getState().acknowledgeSessionCompletion(id, completedStream.turnId);
			}

			setLruMap(context.messageCache, id, loadedSession.messages, context.maxMessageCacheEntries);
			const isLiveStream = Boolean(chatStatus.stream && ["queued", "running"].includes(chatStatus.stream.status));
			if (!isLiveStream) useChatStore.getState().loadHistory(loadedSession.messages, id);

			const activation = new AbortController();
			context.setActivationController(activation);
			void activateSession(id, activation.signal)
				.then(() => {
					if (isCurrentOpenRequest(requestId, id)) {
						context.onSessionActivated();
					}
				})
				.catch((err) => {
					if (activation.signal.aborted) return;
					sessionsLogger.warn(`failed to activate ${id}`, err instanceof Error ? err.message : String(err));
				});

			if (isLiveStream && chatStatus.stream) {
				void useChatStore.getState().resumeStream(id, chatStatus.stream, loadedSession.messages);
			} else if (loadedSession.pendingQuestion) {
				const cachedQuestion = touchLruMap(context.pendingQuestionCache, id);
				if (cachedQuestion && cachedQuestion.questionId === loadedSession.pendingQuestion.questionId) {
					useChatStore.getState().restorePendingQuestion({
						...cachedQuestion,
						createdAt: loadedSession.pendingQuestion.createdAt,
						restored: true,
					});
				} else {
					useChatStore.getState().restorePendingQuestion({
						questionId: loadedSession.pendingQuestion.questionId,
						params: loadedSession.pendingQuestion.params as PendingQuestion["params"],
						sessionId: loadedSession.pendingQuestion.sessionId,
						turnId: loadedSession.pendingQuestion.turnId,
						createdAt: loadedSession.pendingQuestion.createdAt,
						restored: true,
					});
				}
			} else {
				context.pendingQuestionCache.delete(id);
			}
		} catch (error) {
			if (!isCurrentOpenRequest(requestId)) return;
			context.messageCache.delete(id);
			useChatStore.getState().detach();
			useChatStore.getState().loadHistory([]);
			useChatStore.getState().showError(error instanceof Error ? `无法打开会话：${error.message}` : "无法打开会话");
			syncSessionUrl(null, "replace");
			context.setState({ currentSessionId: null, pendingNewSession: true });
		} finally {
			if (isCurrentOpenRequest(requestId)) {
				useChatStore.getState().setLoadingHistory(false);
				context.setState({ openingSessionId: null });
			}
		}
	};

	const beginNewSession = (workspaceId?: string | null): void => {
		context.nextOpenRequestId();
		context.abortActivation();
		useChatStore.getState().setLoadingHistory(false);
		const prevSessionId = context.getState().currentSessionId;
		if (prevSessionId) {
			context.messageCache.delete(prevSessionId);
			const prevPending = useChatStore.getState().pendingQuestion;
			if (prevPending) {
				setLruMap(
					context.pendingQuestionCache,
					prevSessionId,
					prevPending,
					context.maxPendingQuestionCacheEntries,
				);
			} else {
				context.pendingQuestionCache.delete(prevSessionId);
			}
		}
		syncSessionUrl(null, "replace");
		useChatStore.getState().detach();
		useChatStore.getState().clear();
		void useTerminalStore.getState().disconnect();
		context.setState({
			currentSessionId: null,
			pendingNewSession: true,
			preselectedWorkspaceId: workspaceId,
		});
	};

	const createSessionWith = async (input: CreateSessionInput = {}): Promise<string | null> => {
		const requestId = context.nextOpenRequestId();
		context.abortActivation();
		const prevSessionId = context.getState().currentSessionId;
		if (prevSessionId) {
			const chatState = useChatStore.getState();
			if (chatState.isSending) context.messageCache.delete(prevSessionId);
			if (chatState.pendingQuestion) {
				setLruMap(
					context.pendingQuestionCache,
					prevSessionId,
					chatState.pendingQuestion,
					context.maxPendingQuestionCacheEntries,
				);
			} else {
				context.pendingQuestionCache.delete(prevSessionId);
			}
		}
		useChatStore.getState().detach();
		void useTerminalStore.getState().disconnect();
		context.setState({ pendingNewSession: false, preselectedWorkspaceId: undefined });

		try {
			const created = await withTimeout(createSession(input), 45_000, "创建会话超时，请重试");
			void useWorkspacesStore.getState().load();
			if (requestId !== context.getOpenRequestId()) {
				void context.refresh();
				return null;
			}
			context.setLastCreateInput(null);
			context.messageCache.delete(created.id);
			useChatStore.getState().clear();
			context.setState({ busyBlocker: null });
			await context.refresh();
			if (requestId !== context.getOpenRequestId()) return null;
			syncSessionUrl(created.id, "replace");
			if (created.workspaceId) void useWorkspaceStore.getState().setActiveWorkspace(created.workspaceId);
			context.setState({ currentSessionId: created.id });
			return created.id;
		} catch (err) {
			if (requestId !== context.getOpenRequestId()) return null;
			const blocking = err instanceof ApiError && err.status === 409
				? (err.data?.blocking as { sessionId: string; turnId: string; questionPending?: boolean } | undefined)
				: undefined;
			if (blocking?.sessionId && blocking.turnId) {
				context.setLastCreateInput(input);
				context.setState({
					busyBlocker: {
						sessionId: blocking.sessionId,
						turnId: blocking.turnId,
						questionPending: blocking.questionPending === true,
					},
				});
			} else {
				if (input.presetId) throw err;
				useChatStore.getState().showError(err instanceof Error ? err.message : "创建会话失败");
			}
			return null;
		}
	};

	const deleteSession = async (id: string): Promise<void> => {
		await apiDeleteSession(id);
		context.invalidateListRequest();
		context.topicPollGeneration.delete(id);
		context.messageCache.delete(id);
		context.pendingQuestionCache.delete(id);
		const wasCurrent = context.getState().currentSessionId === id;
		context.setState({ sessions: context.getState().sessions.filter((session) => session.id !== id) });
		if (wasCurrent) {
			syncSessionUrl(null, "replace");
			showWelcomeFromHistory();
		}
		useChatStore.getState().acknowledgeSessionCompletion?.(id);
		useChatStore.getState().forgetSession?.(id);
		notifySessionDeleted(id);
	};

	return {
		openSession,
		showWelcomeFromHistory,
		beginNewSession,
		createSessionWith,
		deleteSession,
	};
}
