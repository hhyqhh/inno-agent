import { cancelSteerChat, steerChat } from "../api/chat.js";
import { addBoundedSet } from "../utils/bounded-cache.js";
import { applyChatTraceEvent } from "../utils/chat-trace.js";
import { hasAttachmentFiles } from "./chat-history-helpers.js";
import {
	CHAT_ANSWERED_IDS_LIMIT,
	type ActiveStreamOwner,
	type ChatState,
	type ChatStoreRuntimeContext,
	type FollowUpItem,
} from "./chat-store-types.js";

const MAX_FOLLOW_UPS_PER_SESSION = 5;
const EMPTY_FOLLOW_UPS: FollowUpItem[] = [];

type FollowUpActions = Pick<
	ChatState,
	| "getFollowUps"
	| "isFollowUpPaused"
	| "enqueueFollowUp"
	| "removeFollowUp"
	| "reorderFollowUps"
	| "popFollowUpForEdit"
	| "clearFollowUps"
	| "resumeFollowUps"
	| "steerCurrentTurn"
	| "steerFollowUp"
	| "cancelPendingSteer"
>;

/**
 * Owns per-session follow-up queues and mid-turn steering promotions for a
 * `createChatStore()` instance.
 */
export function createChatFollowUpSlice(ctx: ChatStoreRuntimeContext): {
	actions: FollowUpActions;
	handleTurnFinalized: (owner: ActiveStreamOwner) => void;
} {
	let followUpSeq = 0;

	const dismissing = new Set<string>();
	const dispatchNextFollowUp = async (sessionId: string): Promise<void> => {
		const generation = ctx.getOwnerGeneration();
		const canDispatch = () => {
			const bridge = ctx.getSessionsBridge();
			return !ctx.get().isSending && !ctx.getActiveOwner() && !ctx.get().followUpPausedSessions.has(sessionId)
				&& ctx.getCurrentSessionContext() === sessionId && (!bridge || bridge.currentSessionId === sessionId)
				&& ctx.getOwnerGeneration() === generation;
		};
		if (!canDispatch() || dismissing.has(sessionId)) return;
		const next = ctx.get().followUpQueues.get(sessionId)?.[0];
		if (!next) return;
		const question = ctx.get().pendingQuestion;
		if (question) {
			if (question.sessionId !== sessionId) return;
			dismissing.add(sessionId);
			try {
				if (!await ctx.get().dismissQuestion(question.questionId)) return;
			} catch {
				return;
			} finally {
				dismissing.delete(sessionId);
			}
		}
		// Keep the item queued until the card is actually gone and the original session is still idle.
		if (!canDispatch() || ctx.get().pendingQuestion || ctx.get().followUpQueues.get(sessionId)?.[0] !== next) return;
		ctx.get().removeFollowUp(sessionId, next.id);
		void ctx.get().send(next.prompt, next.images, sessionId, next.attachments);
	};

	const handleTurnFinalized = (owner: ActiveStreamOwner): void => {
		const pendingFollowUps = ctx.get().followUpQueues.get(owner.sessionId);
		if (!pendingFollowUps || pendingFollowUps.length === 0) return;
		if (owner.terminalEvent?.type === "done" && !ctx.get().followUpPausedSessions.has(owner.sessionId)) {
			queueMicrotask(() => {
				if (!ctx.get().isSending && !ctx.getActiveOwner() && ctx.getCurrentSessionContext() === owner.sessionId) {
					dispatchNextFollowUp(owner.sessionId);
				}
			});
		} else if (owner.terminalEvent?.type !== "done") {
			const nextPaused = new Set(ctx.get().followUpPausedSessions);
			nextPaused.add(owner.sessionId);
			ctx.set({ followUpPausedSessions: nextPaused });
		}
	};

	const actions: FollowUpActions = {
		getFollowUps: (sessionId) => {
			if (!sessionId) return EMPTY_FOLLOW_UPS;
			return ctx.get().followUpQueues.get(sessionId) ?? EMPTY_FOLLOW_UPS;
		},

		isFollowUpPaused: (sessionId) => {
			if (!sessionId) return false;
			return ctx.get().followUpPausedSessions.has(sessionId);
		},

		enqueueFollowUp: (sessionId, input) => {
			if (!sessionId) return null;
			const trimmed = input.prompt.trim();
			if (!trimmed && !(input.images?.length) && !hasAttachmentFiles(input.attachments)) return null;
			const state = ctx.get();
			const list = state.followUpQueues.get(sessionId) ?? EMPTY_FOLLOW_UPS;
			if (list.length >= MAX_FOLLOW_UPS_PER_SESSION) return null;
			const item: FollowUpItem = {
				id: `fu-${Date.now()}-${++followUpSeq}`,
				sessionId,
				prompt: trimmed,
				...(input.images?.length ? { images: input.images } : {}),
				...(input.attachments ? { attachments: input.attachments } : {}),
				createdAt: Date.now(),
			};
			const nextQueues = new Map(state.followUpQueues);
			nextQueues.set(sessionId, [...list, item]);
			const nextPaused = state.followUpPausedSessions.has(sessionId)
				? (() => {
					const copy = new Set(state.followUpPausedSessions);
					copy.delete(sessionId);
					return copy;
				})()
				: state.followUpPausedSessions;
			ctx.set({ followUpQueues: nextQueues, followUpPausedSessions: nextPaused });
			return item;
		},

		removeFollowUp: (sessionId, id) => {
			const state = ctx.get();
			const list = state.followUpQueues.get(sessionId);
			if (!list) return;
			const next = list.filter((item) => item.id !== id);
			if (next.length === list.length) return;
			const nextQueues = new Map(state.followUpQueues);
			let nextPaused = state.followUpPausedSessions;
			if (next.length === 0) {
				nextQueues.delete(sessionId);
				if (nextPaused.has(sessionId)) {
					const copy = new Set(nextPaused);
					copy.delete(sessionId);
					nextPaused = copy;
				}
			} else {
				nextQueues.set(sessionId, next);
			}
			ctx.set({ followUpQueues: nextQueues, followUpPausedSessions: nextPaused });
		},

		reorderFollowUps: (sessionId, orderedIds) => {
			const state = ctx.get();
			const list = state.followUpQueues.get(sessionId);
			if (!list || list.length <= 1) return;
			const byId = new Map(list.map((item) => [item.id, item]));
			const next: FollowUpItem[] = [];
			for (const id of orderedIds) {
				const item = byId.get(id);
				if (item) {
					next.push(item);
					byId.delete(id);
				}
			}
			for (const remaining of byId.values()) next.push(remaining);
			const unchanged = next.length === list.length && next.every((item, idx) => item.id === list[idx]?.id);
			if (unchanged) return;
			const nextQueues = new Map(state.followUpQueues);
			nextQueues.set(sessionId, next);
			ctx.set({ followUpQueues: nextQueues });
		},

		popFollowUpForEdit: (sessionId, id) => {
			const list = ctx.get().followUpQueues.get(sessionId);
			if (!list) return null;
			const target = list.find((item) => item.id === id) ?? null;
			if (!target) return null;
			ctx.get().removeFollowUp(sessionId, id);
			return target;
		},

		clearFollowUps: (sessionId) => {
			const state = ctx.get();
			const hadQueue = state.followUpQueues.has(sessionId);
			const hadPause = state.followUpPausedSessions.has(sessionId);
			if (!hadQueue && !hadPause) return;
			const nextQueues = hadQueue ? new Map(state.followUpQueues) : state.followUpQueues;
			if (hadQueue) (nextQueues as Map<string, FollowUpItem[]>).delete(sessionId);
			const nextPaused = hadPause ? new Set(state.followUpPausedSessions) : state.followUpPausedSessions;
			if (hadPause) (nextPaused as Set<string>).delete(sessionId);
			ctx.set({ followUpQueues: nextQueues, followUpPausedSessions: nextPaused });
		},

		resumeFollowUps: (sessionId) => {
			if (!sessionId) return;
			const state = ctx.get();
			if (state.followUpPausedSessions.has(sessionId)) {
				const nextPaused = new Set(state.followUpPausedSessions);
				nextPaused.delete(sessionId);
				ctx.set({ followUpPausedSessions: nextPaused });
			}
			const list = ctx.get().followUpQueues.get(sessionId);
			if (!list || list.length === 0) return;
			if (!ctx.get().isSending && !ctx.getActiveOwner()) {
				dispatchNextFollowUp(sessionId);
			}
		},

		steerCurrentTurn: async (prompt, images, attachments, expectedSessionId) => {
			const owner = ctx.getActiveOwner();
			if (!owner || !owner.turnId || !ctx.get().isSending) return false;
			if (expectedSessionId && owner.sessionId !== expectedSessionId) return false;
			const bridge = ctx.getSessionsBridge();
			if (bridge && owner.sessionId !== bridge.currentSessionId) return false;
			const trimmed = prompt.trim();
			if (!trimmed && !images?.length && !hasAttachmentFiles(attachments)) return false;
			const pendingQuestion = ctx.read("pendingQuestion");
			const liveQuestionId = pendingQuestion && !pendingQuestion.restored && pendingQuestion.sessionId === owner.sessionId
				? pendingQuestion.questionId
				: null;
			try {
				const res = await steerChat(owner.sessionId, owner.turnId, trimmed, images, attachments);
				if (res.steered !== true) return false;
				// Backend TurnOrchestrator.steerTurn atomically cancels any live pending
				// question right after enqueueing the steer; clear it optimistically here
				// so the card dismisses immediately without waiting for the SSE round-trip.
				if (liveQuestionId && ctx.owns(owner) && ctx.read("pendingQuestion")?.questionId === liveQuestionId) {
					addBoundedSet(ctx.answeredQuestionIds, liveQuestionId, CHAT_ANSWERED_IDS_LIMIT);
					ctx.commit({ pendingQuestion: null });
					ctx.getSessionsBridge()?.clearPendingQuestionFlag?.(owner.sessionId);
				}
				return true;
			} catch {
				return false;
			}
		},

		steerFollowUp: async (sessionId, id) => {
			const state = ctx.get();
			const list = state.followUpQueues.get(sessionId);
			if (!list) return false;
			const index = list.findIndex((item) => item.id === id);
			if (index < 0) return false;
			const item = list[index];
			const remaining = [...list.slice(0, index), ...list.slice(index + 1)];
			const nextQueues = new Map(state.followUpQueues);
			if (remaining.length === 0) nextQueues.delete(sessionId);
			else nextQueues.set(sessionId, remaining);
			ctx.set({ followUpQueues: nextQueues });

			const ok = await ctx.get().steerCurrentTurn(item.prompt, item.images, item.attachments, sessionId);
			if (!ok) {
				// Restore the capsule at the front of the queue so user input is never lost.
				const latestQueues = new Map(ctx.get().followUpQueues);
				const current = latestQueues.get(sessionId) ?? EMPTY_FOLLOW_UPS;
				latestQueues.set(sessionId, [item, ...current]);
				ctx.set({ followUpQueues: latestQueues });
			}
			return ok;
		},

		cancelPendingSteer: async (steerId) => {
			const owner = ctx.getActiveOwner();
			if (!owner || !owner.turnId || !ctx.read("isSending") || !steerId) return false;
			const turnId = owner.turnId;
			const ok = await cancelSteerChat(owner.sessionId, turnId, steerId);
			if (!ok || !ctx.owns(owner) || ctx.getActiveOwner()?.turnId !== turnId || !ctx.read("isSending")) {
				return false;
			}
			// Drain buffered 40ms trace deltas and pendingPatch before updating
			// streamingTrace so a pending timer commit cannot overwrite turn_steer_cancelled.
			ctx.flushStreamChange();
			ctx.stage({
				streamingTrace: applyChatTraceEvent(ctx.read("streamingTrace"), {
					type: "turn_steer_cancelled",
					steerId,
				}),
			});
			ctx.commit();
			return true;
		},
	};

	return { actions, handleTurnFinalized };
}
