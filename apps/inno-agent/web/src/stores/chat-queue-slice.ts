import { abortChat, getChatQueue, getChatStatus } from "../api/chat.js";
import { delay } from "../utils/chat-tool-stream.js";
import { setLruMap } from "../utils/bounded-cache.js";
import {
	CHAT_SEEN_COMPLETED_TURNS_LIMIT,
	CHAT_SEEN_UNFINISHED_TURNS_LIMIT,
	type ChatState,
	type ChatStoreRuntimeContext,
} from "./chat-store-types.js";

export const SEEN_COMPLETED_TURNS_STORAGE_KEY = "inno.seenCompletedTurns";
export const SEEN_UNFINISHED_TURNS_STORAGE_KEY = "inno.seenUnfinishedTurns";

export function readSeenTurns(storageKey: string, maxEntries: number): Map<string, string> {
	const result = new Map<string, string>();
	if (typeof window === "undefined") return result;
	try {
		const raw = window.localStorage.getItem(storageKey);
		if (!raw) return result;
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return result;
		for (const [sessionId, turnId] of Object.entries(parsed)) {
			if (typeof sessionId === "string" && typeof turnId === "string" && turnId) {
				setLruMap(result, sessionId, turnId, maxEntries);
			}
		}
	} catch {
		// Ignore corrupted or unavailable localStorage.
	}
	return result;
}

export function writeSeenTurns(storageKey: string, map: ReadonlyMap<string, string>): void {
	if (typeof window === "undefined") return;
	try {
		window.localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(map)));
	} catch {
		// Ignore storage quota or privacy-mode errors.
	}
}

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
	let latestUnfinishedTurns = new Map<string, string>();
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
			if (turnId && ctx.seenCompletedTurns.get(sessionId) !== turnId) {
				setLruMap(ctx.seenCompletedTurns, sessionId, turnId, CHAT_SEEN_COMPLETED_TURNS_LIMIT);
				writeSeenTurns(SEEN_COMPLETED_TURNS_STORAGE_KEY, ctx.seenCompletedTurns);
			}
			const unfinishedTurnId = latestUnfinishedTurns.get(sessionId)
				?? ctx.getSessionsBridge()?.getSessionUnfinishedTurnId?.(sessionId);
			let seenUnfinishedChanged = false;
			if (unfinishedTurnId && ctx.seenUnfinishedTurns.get(sessionId) !== unfinishedTurnId) {
				setLruMap(ctx.seenUnfinishedTurns, sessionId, unfinishedTurnId, CHAT_SEEN_UNFINISHED_TURNS_LIMIT);
				writeSeenTurns(SEEN_UNFINISHED_TURNS_STORAGE_KEY, ctx.seenUnfinishedTurns);
				seenUnfinishedChanged = true;
			}
			const state = ctx.get();
			const hadCompleted = state.backgroundCompletedSessionIds.has(sessionId);
			const hadUnfinished = state.backgroundUnfinishedSessionIds.has(sessionId);
			if (!hadCompleted && !hadUnfinished && !seenUnfinishedChanged) return;
			let nextCompleted: Set<string> | undefined;
			if (hadCompleted) {
				nextCompleted = new Set(state.backgroundCompletedSessionIds);
				nextCompleted.delete(sessionId);
			}
			let nextUnfinished: Set<string> | undefined;
			if (hadUnfinished) {
				nextUnfinished = new Set(state.backgroundUnfinishedSessionIds);
				nextUnfinished.delete(sessionId);
			}
			ctx.set({
				...(nextCompleted ? { backgroundCompletedSessionIds: nextCompleted } : {}),
				...(nextUnfinished ? { backgroundUnfinishedSessionIds: nextUnfinished } : {}),
				...(seenUnfinishedChanged ? { seenUnfinishedTurns: new Map(ctx.seenUnfinishedTurns) } : {}),
			});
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

				// Completed and non-user-cancelled unfinished turns are tracked separately
				// by turnId so opening a conversation once clears its badge durably.
				latestCompletedTurns = new Map((res.completed ?? []).map(({ sessionId, turnId }) => [sessionId, turnId]));
				latestUnfinishedTurns = new Map((res.unfinished ?? []).map(({ sessionId, turnId }) => [sessionId, turnId]));
				const completed = new Set(state.backgroundCompletedSessionIds);
				const unfinished = new Set(state.backgroundUnfinishedSessionIds);
				for (const { sessionId } of active) {
					completed.delete(sessionId);
					unfinished.delete(sessionId);
				}
				const currentBridgeSessionId = ctx.getSessionsBridge()?.currentSessionId;
				let seenCompletedDirty = false;
				let seenUnfinishedDirty = false;
				for (const [sessionId, turnId] of latestCompletedTurns) {
					unfinished.delete(sessionId);
					if (sessionId === currentBridgeSessionId && ctx.seenCompletedTurns.get(sessionId) !== turnId) {
						setLruMap(ctx.seenCompletedTurns, sessionId, turnId, CHAT_SEEN_COMPLETED_TURNS_LIMIT);
						seenCompletedDirty = true;
					}
					if (ctx.seenCompletedTurns.get(sessionId) === turnId) completed.delete(sessionId);
					else completed.add(sessionId);
				}
				for (const [sessionId, turnId] of latestUnfinishedTurns) {
					if (sessionId === currentBridgeSessionId && ctx.seenUnfinishedTurns.get(sessionId) !== turnId) {
						setLruMap(ctx.seenUnfinishedTurns, sessionId, turnId, CHAT_SEEN_UNFINISHED_TURNS_LIMIT);
						seenUnfinishedDirty = true;
					}
					if (ctx.seenUnfinishedTurns.get(sessionId) === turnId) unfinished.delete(sessionId);
					else unfinished.add(sessionId);
				}
				// Drop in-memory unfinished flags no longer reported (expired TTL or superseded by a newer turn).
				for (const sessionId of [...unfinished]) {
					if (!latestUnfinishedTurns.has(sessionId)) unfinished.delete(sessionId);
				}
				if (seenCompletedDirty) writeSeenTurns(SEEN_COMPLETED_TURNS_STORAGE_KEY, ctx.seenCompletedTurns);
				if (seenUnfinishedDirty) writeSeenTurns(SEEN_UNFINISHED_TURNS_STORAGE_KEY, ctx.seenUnfinishedTurns);
				const completionChanged = completed.size !== state.backgroundCompletedSessionIds.size
					|| [...completed].some((id) => !state.backgroundCompletedSessionIds.has(id));
				const unfinishedChanged = unfinished.size !== state.backgroundUnfinishedSessionIds.size
					|| [...unfinished].some((id) => !state.backgroundUnfinishedSessionIds.has(id));
				if (queueChanged || maxChanged || blockerChanged || completionChanged || unfinishedChanged || seenUnfinishedDirty) {
					ctx.set({
						...(queueChanged ? { chatQueue: active } : {}),
						...(maxChanged ? { maxConcurrentSessions: nextMax } : {}),
						...(blockerChanged ? { blockerResolved: nextBlockerResolved } : {}),
						...(completionChanged ? { backgroundCompletedSessionIds: completed } : {}),
						...(unfinishedChanged ? { backgroundUnfinishedSessionIds: unfinished } : {}),
						...(seenUnfinishedDirty ? { seenUnfinishedTurns: new Map(ctx.seenUnfinishedTurns) } : {}),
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
			const removedPending = Boolean(sessionId && ctx.pendingSendBySession.delete(sessionId));
			let nextMessages = state.messages;
			if (pending) {
				// Remove the held optimistic bubble before send() appends a fresh one.
				const last = state.messages[state.messages.length - 1];
				if (last === pending.message || (last?.role === "user" && last.transient && last.content === pending.prompt)) {
					nextMessages = state.messages.slice(0, -1);
				}
			}
			ctx.commit({
				queueBlocker: null,
				blockerResolved: false,
				...(removedPending ? { pendingBlockedSessionIds: new Set(ctx.pendingSendBySession.keys()) } : {}),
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
			const removedPending = Boolean(sessionId && ctx.pendingSendBySession.delete(sessionId));
			let nextMessages = state.messages;
			if (pending) {
				const last = state.messages[state.messages.length - 1];
				if (last === pending.message || (last?.role === "user" && last.transient && last.content === pending.prompt)) {
					nextMessages = state.messages.slice(0, -1);
				}
			}
			const isEmptyDraftSession = Boolean(sessionId && nextMessages.length === 0);
			ctx.commit({
				queueBlocker: null,
				blockerResolved: false,
				...(removedPending ? { pendingBlockedSessionIds: new Set(ctx.pendingSendBySession.keys()) } : {}),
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
