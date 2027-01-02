import { submitChatPermission, submitChatQuestion } from "../api/chat.js";
import { ApiError } from "../api/client.js";
import { restoredQuestionPrompt } from "../utils/questionnaire.js";
import { addBoundedSet } from "../utils/bounded-cache.js";
import { CHAT_ANSWERED_IDS_LIMIT, type ChatState, type ChatStateFields, type ChatStoreRuntimeContext } from "./chat-store-types.js";

type InteractionActions = Pick<
	ChatState,
	| "submitQuestionResponse"
	| "dismissQuestion"
	| "submitPermissionResponse"
	| "restorePendingQuestion"
>;

/**
 * Owns interactive question-card and permission-approval submission, optimistic
 * UI transitions, and scope-guarded rollback for a `createChatStore()` instance.
 */
export function createChatInteractionSlice(ctx: ChatStoreRuntimeContext): InteractionActions {
	return {
		submitQuestionResponse: async (questionId, result) => {
			const pending = ctx.read("pendingQuestion");
			if (pending?.questionId !== questionId || ctx.answeredQuestionIds.has(questionId)) return false;
			// Live cards take the scope from the active stream owner; restored cards
			// (persisted across a restart) carry their own stale scope — the backend
			// detects the dead turn and allows a continuation with the saved card.
			const activeOwner = ctx.getActiveOwner();
			const sessionId = activeOwner?.sessionId ?? pending.sessionId;
			const turnId = activeOwner?.turnId ?? pending.turnId;
			if (!sessionId || !turnId) return false;
			addBoundedSet(ctx.answeredQuestionIds, questionId, CHAT_ANSWERED_IDS_LIMIT);
			const currentActiveTools = ctx.read("activeTools");
			const activeQuestionTool = currentActiveTools.find((tool) => tool.toolName === "ask_user_question");
			const optimisticToolCallId = !result.cancelled ? activeQuestionTool?.toolCallId : undefined;
			const restored = !activeOwner && pending.sessionId === sessionId && !activeQuestionTool;
			// Swap the editable card for a complete read-only card immediately. The
			// eventual tool_end event reuses this record and replaces only its result,
			// so subsequent streamed text grows below it without changing the card.
			// Keep a restored card mounted until the server accepts its answer.
			const patch: Partial<ChatStateFields> = {};
			if (!restored) patch.pendingQuestion = null;
			if (activeQuestionTool && !result.cancelled) {
				ctx.optimisticQuestionToolIds.add(activeQuestionTool.toolCallId);
				patch.activeTools = currentActiveTools.filter((tool) => tool.toolCallId !== activeQuestionTool.toolCallId);
				patch.completedTools = [
					...ctx.read("completedTools").filter((tool) => tool.toolCallId !== activeQuestionTool.toolCallId),
					{
						...activeQuestionTool,
						args: pending.params,
						result,
						isError: false,
					},
				];
			}
			// Capture owner & session context before awaiting so a failed submit
			// after switching to another session never rolls back into the new session.
			const ownerAtSubmit = activeOwner;
			const sessionAtSubmit = ctx.getCurrentSessionContext();
			const stillOwnsSubmitScope = () =>
				ctx.getCurrentSessionContext() === sessionAtSubmit
				&& (!ctx.getActiveOwner() || (ownerAtSubmit !== null && ctx.owns(ownerAtSubmit)));
			ctx.commit(patch);
			try {
				// Persist the cancelled card beside the original history entry. Its
				// position must survive later messages and branch edits.
				const anchorEntryId = restored && result.cancelled ? ctx.read("messages").at(-1)?.entryId : undefined;
				const response = anchorEntryId
					? await submitChatQuestion(sessionId, turnId, questionId, result, anchorEntryId)
					: await submitChatQuestion(sessionId, turnId, questionId, result);
				if (!stillOwnsSubmitScope()) return false;
				if (response.expired && !result.cancelled
					&& (ctx.getCurrentSessionContext() !== sessionId || ctx.read("pendingQuestion")?.questionId !== questionId)) {
					ctx.answeredQuestionIds.delete(questionId);
					return false;
				}
				if (ctx.read("pendingQuestion")?.questionId === questionId) {
					const cancelled = response.cancelledQuestion;
					const nextPatch: Partial<ChatStateFields> = { pendingQuestion: null };
					if (cancelled && ctx.getCurrentSessionContext() === sessionId) {
						const msgs = ctx.read("messages");
						const index = cancelled.anchorEntryId
							? msgs.findIndex((message) => message.entryId === cancelled.anchorEntryId)
							: msgs.reduce((last, message, pos) => message.timestamp <= Date.parse(cancelled.createdAt) ? pos : last, -1);
						const message = msgs[index];
						if (message && !message.cancelledQuestions?.some((item) => item.questionId === questionId)) {
							nextPatch.messages = msgs.map((item, position) => position === index
								? { ...item, cancelledQuestions: [...(item.cancelledQuestions ?? []), cancelled] }
								: item);
						}
					}
					ctx.commit(nextPatch);
				}
				const bridge = ctx.getSessionsBridge();
				if (response.expired && !result.cancelled) {
					await ctx.get().send(restoredQuestionPrompt(questionId, pending.params, result, pending.createdAt), undefined, sessionId);
				} else if (typeof bridge?.clearPendingQuestionFlag === "function") {
					bridge.clearPendingQuestionFlag(sessionId);
				}
				return response.accepted;
			} catch (err) {
				if (restored && ctx.read("pendingQuestion")?.questionId !== questionId) {
					ctx.answeredQuestionIds.delete(questionId);
					return false;
				}
				if (stillOwnsSubmitScope()) {
					// If the server reports 404, the question turn already ended or
					// was aborted — do not resurrect the dead card on screen.
					const isExpiredOnServer = err instanceof ApiError && err.status === 404;
					const rollbackPatch: Partial<ChatStateFields> = {};
					if (restored && ctx.read("pendingQuestion")?.questionId === questionId) {
						if (isExpiredOnServer) rollbackPatch.pendingQuestion = null;
						else ctx.answeredQuestionIds.delete(questionId);
					} else if (!restored && !optimisticToolCallId && !isExpiredOnServer) {
						// Restore the live question card when there was no optimistic tool row
						// (e.g. dismissQuestion cancellation), so transient network errors never
						// hide the card while the backend keeps holding the session queue.
						rollbackPatch.pendingQuestion = pending;
						ctx.answeredQuestionIds.delete(questionId);
					}
					if (optimisticToolCallId && ctx.optimisticQuestionToolIds.has(optimisticToolCallId)) {
						ctx.optimisticQuestionToolIds.delete(optimisticToolCallId);
						if (!isExpiredOnServer) {
							rollbackPatch.completedTools = ctx.read("completedTools").filter((tool) => tool.toolCallId !== optimisticToolCallId);
							if (activeQuestionTool) rollbackPatch.activeTools = [...ctx.read("activeTools"), activeQuestionTool];
							rollbackPatch.pendingQuestion = pending;
							ctx.answeredQuestionIds.delete(questionId);
						}
					}
					rollbackPatch.streamingError = isExpiredOnServer
						? "该提问已失效或已被中止"
						: (err instanceof Error ? err.message : "提交回答失败");
					ctx.commit(rollbackPatch);
				}
				return false;
			}
		},

		dismissQuestion: async (questionId) => {
			return ctx.get().submitQuestionResponse(questionId, { answers: [], cancelled: true });
		},

		submitPermissionResponse: async (requestId, decision, reason) => {
			const pending = ctx.read("pendingPermission");
			if (pending?.requestId !== requestId) return;
			// Live cards take the scope from the active stream owner; job-stream
			// cards carry their own run scope on the pending record.
			const activeOwner = ctx.getActiveOwner();
			const sessionId = activeOwner?.sessionId ?? pending.sessionId;
			const turnId = activeOwner?.turnId ?? pending.turnId;
			if (!sessionId || !turnId) return;
			const ownerAtSubmit = activeOwner;
			const sessionAtSubmit = ctx.getCurrentSessionContext();
			const stillOwnsSubmitScope = () =>
				ctx.getCurrentSessionContext() === sessionAtSubmit
				&& (!ctx.getActiveOwner() || (ownerAtSubmit !== null && ctx.owns(ownerAtSubmit)));
			addBoundedSet(ctx.answeredPermissionIds, requestId, CHAT_ANSWERED_IDS_LIMIT);
			ctx.commit({ pendingPermission: null });
			try {
				await submitChatPermission(sessionId, turnId, requestId, decision, reason);
			} catch (err) {
				if (stillOwnsSubmitScope()) {
					ctx.answeredPermissionIds.delete(requestId);
					ctx.commit({
						pendingPermission: pending,
						streamingError: err instanceof Error ? err.message : "提交审批失败",
					});
				}
			}
		},

		restorePendingQuestion: (question) => {
			if (ctx.read("pendingQuestion")) return;
			if (!question || ctx.answeredQuestionIds.has(question.questionId)) return;
			ctx.set({ pendingQuestion: question });
		},
	};
}
