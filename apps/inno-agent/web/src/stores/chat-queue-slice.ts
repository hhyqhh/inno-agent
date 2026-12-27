import { abortChat, getChatQueue, getChatStatus } from "../api/chat.js";
import { delay } from "../utils/chat-tool-stream.js";
import { setLruMap } from "../utils/bounded-cache.js";
import { CHAT_SEEN_COMPLETED_TURNS_LIMIT, type ChatState, type ChatStoreRuntimeContext } from "./chat-store-types.js";

type QueueActions = Pick<
	ChatState,
	| "isCurrentTurnQueued"
	| "hasPendingBlockedSend"
	| "acknowledgeSessionCompletion"
	| "refreshQueue"
	| "cancelQueuedTurn"
	| "takeoverQueueBlocker"
	| "cancelPendingBlockedSend"
	| "dismissQueueBlocker"
>;

/**
 * Owns cross-session prompt queue polling, 409 blocker takeover/dismissal, and
 * background completion badges for a `createChatStore()` instance.
 */
export function createChatQueueSlice(ctx: ChatStoreRuntimeContext): QueueActions {
	let latestCompletedTurns = new Map<string, string>();
	let queueRefreshId = 0;

	return {
		isCurrentTurnQueued: () => {
			const state = ctx.get();
			if (state.streamingStartedAt !== null) return false;
			if (state.queueBlocker !== null) return true;
			const sessionId = ctx.getActiveOwner()?.sessionId
				?? ctx.getCurrentSessionContext()
				?? ctx.getSessionsBridge()?.currentSessionId
				?? null;
			if (!sessionId) return false;
			return state.chatQueue.some((item) => item.sessionId === sessionId && item.status === "queued");
		},

		hasPendingBlockedSend: (sessionId) => ctx.pendingSendBySession.has(sessionId),

		acknowledgeSessionCompletion: (sessionId, turnId = latestCompletedTurns.get(sessionId)) => {
			if (turnId) setLruMap(ctx.seenCompletedTurns, sessionId, turnId, CHAT_SEEN_COMPLETED_TURNS_LIMIT);
			const prev = ctx.get().backgroundCompletedSessionIds;
			if (!prev.has(sessionId)) return;
			const remaining = new Set(prev);
			remaining.delete(sessionId);
			ctx.set({ backgroundCompletedSessionIds: remaining });
		},

		refreshQueue: async () => {
			if (typeof getChatQueue !== "function") return;
			const refreshId = ++queueRefreshId;
			try {
				const res = await getChatQueue();
				if (refreshId !== queueRefreshId) return;
				const state = ctx.get();
				const active = Array.isArray(res?.active) ? res.active : [];
				const queueChanged = active.length !== state.chatQueue.length || active.some((item, index) => {
					const previous = state.chatQueue[index];
					return item.sessionId !== previous.sessionId || item.turnId !== previous.turnId || item.status !== previous.status
						|| item.questionPending !== previous.questionPending || item.promptPreview !== previous.promptPreview || item.createdAt !== previous.createdAt;
				});
				const nextMax = res?.maxConcurrentSessions;
				const maxChanged = nextMax !== undefined && nextMax !== state.maxConcurrentSessions;
				const currentSession = ctx.getCurrentSessionContext();
				const nextBlockerResolved = Boolean(state.queueBlocker && currentSession && ctx.pendingSendBySession.has(currentSession)
					&& !active.some((item) => item.turnId === state.queueBlocker?.turnId));
				const blockerChanged = nextBlockerResolved !== state.blockerResolved;

				// The active queue drops aborted and failed turns as well. Only the
				// registry's confirmed completions can produce a success badge.
				latestCompletedTurns = new Map((res.completed ?? []).map(({ sessionId, turnId }) => [sessionId, turnId]));
				const completed = new Set(state.backgroundCompletedSessionIds);
				for (const { sessionId } of active) completed.delete(sessionId);
				const currentBridgeSessionId = ctx.getSessionsBridge()?.currentSessionId;
				for (const [sessionId, turnId] of latestCompletedTurns) {
					if (sessionId === currentBridgeSessionId) setLruMap(ctx.seenCompletedTurns, sessionId, turnId, CHAT_SEEN_COMPLETED_TURNS_LIMIT);
					if (ctx.seenCompletedTurns.get(sessionId) === turnId) completed.delete(sessionId);
					else completed.add(sessionId);
				}
				const completionChanged = completed.size !== state.backgroundCompletedSessionIds.size
					|| [...completed].some((id) => !state.backgroundCompletedSessionIds.has(id));
				if (queueChanged || maxChanged || blockerChanged || completionChanged) {
					ctx.set({
						...(queueChanged ? { chatQueue: active } : {}),
						...(maxChanged ? { maxConcurrentSessions: nextMax } : {}),
						...(blockerChanged ? { blockerResolved: nextBlockerResolved } : {}),
						...(completionChanged ? { backgroundCompletedSessionIds: completed } : {}),
					});
				}
			} catch {
				// Ignore transient queue polling failures.
			}
		},

		cancelQueuedTurn: async (sessionId, turnId) => {
			ctx.set({ chatQueue: ctx.get().chatQueue.filter((item) => item.turnId !== turnId) });
			try {
				await abortChat(sessionId, turnId);
			} catch {
				// The queued turn may have already started or finished.
			} finally {
				void ctx.get().refreshQueue();
			}
		},

		takeoverQueueBlocker: async () => {
			const state = ctx.get();
			const blocker = state.queueBlocker;
			const sessionId = ctx.getCurrentSessionContext();
			const generationAtStart = ctx.getOwnerGeneration();
			const pending = sessionId ? ctx.pendingSendBySession.get(sessionId) : undefined;
			if (!blocker && !pending) return;
			const shouldAbortBlocker = Boolean(blocker) && !state.blockerResolved;
			if (sessionId) ctx.pendingSendBySession.delete(sessionId);
			let nextMessages = state.messages;
			if (pending) {
				// Remove the held optimistic bubble before send() appends a fresh one.
				const last = state.messages[state.messages.length - 1];
				if (last === pending.message || (last?.role === "user" && last.transient && last.content === pending.prompt)) {
					nextMessages = state.messages.slice(0, -1);
				}
			}
			ctx.set({
				queueBlocker: null,
				blockerResolved: false,
				...(nextMessages !== state.messages ? { messages: nextMessages } : {}),
			});
			if (shouldAbortBlocker && blocker) {
				try {
					await abortChat(blocker.sessionId, blocker.turnId);
					for (let attempt = 0; attempt < 12; attempt++) {
						if (ctx.getCurrentSessionContext() !== sessionId || ctx.getOwnerGeneration() !== generationAtStart) return;
						const status = await getChatStatus(blocker.sessionId).catch(() => null);
						const streamState = status?.stream?.status;
						if (!streamState || !["queued", "running"].includes(streamState)) break;
						await delay(250);
					}
				} catch {
					// The blocking turn may have already ended.
				}
			}
			if (ctx.getCurrentSessionContext() !== sessionId || ctx.getOwnerGeneration() !== generationAtStart) return;
			if (pending) {
				await ctx.get().send(pending.prompt, pending.images, pending.sessionId, pending.attachments, { takeover: true });
			} else {
				void ctx.get().refreshQueue();
			}
		},

		cancelPendingBlockedSend: () => {
			const state = ctx.get();
			const sessionId = ctx.getCurrentSessionContext();
			const pending = sessionId ? ctx.pendingSendBySession.get(sessionId) : undefined;
			if (sessionId) ctx.pendingSendBySession.delete(sessionId);
			let nextMessages = state.messages;
			if (pending) {
				const last = state.messages[state.messages.length - 1];
				if (last === pending.message || (last?.role === "user" && last.transient && last.content === pending.prompt)) {
					nextMessages = state.messages.slice(0, -1);
				}
			}
			const isEmptyDraftSession = Boolean(sessionId && nextMessages.length === 0);
			ctx.set({
				queueBlocker: null,
				blockerResolved: false,
				...(nextMessages !== state.messages ? { messages: nextMessages } : {}),
			});
			// If this was a freshly created empty session whose only message was
			// cancelled before sending, remove the empty session and return to welcome.
			if (isEmptyDraftSession && sessionId) {
				void ctx.getSessionsBridge()?.deleteSession?.(sessionId).catch(() => {});
			}
		},

		dismissQueueBlocker: () => {
			const sessionId = ctx.getCurrentSessionContext();
			if (sessionId && ctx.pendingSendBySession.has(sessionId)) {
				ctx.get().cancelPendingBlockedSend();
				return;
			}
			ctx.set({ queueBlocker: null, blockerResolved: false });
		},
	};
}
