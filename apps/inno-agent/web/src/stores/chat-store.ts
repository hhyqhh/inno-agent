import { create } from "zustand";
import type { InlineImage } from "../api/chat.js";
import type { ChatAttachments, ChatMessage } from "../types/chat.js";
import { ChatFilePreviewCoordinator } from "./chat-file-preview-coordinator.js";
import { createChatFollowUpSlice } from "./chat-followup-slice.js";
import { createClientRequestId, lastRetryableUserMessage, withTraceMessages } from "./chat-history-helpers.js";
import { createChatInteractionSlice } from "./chat-interaction-slice.js";
import { ChatJobStreamAdapter } from "./chat-job-stream-adapter.js";
import {
	SEEN_COMPLETED_TURNS_STORAGE_KEY,
	SEEN_UNFINISHED_TURNS_STORAGE_KEY,
	createChatQueueSlice,
	readSeenTurns,
	writeSeenTurns,
} from "./chat-queue-slice.js";
import { createChatStreamController } from "./chat-stream-controller.js";
import { createChatStreamEventHandler } from "./chat-stream-events.js";
import { setLruMap, touchLruMap } from "../utils/bounded-cache.js";
import {
	CHAT_RETRY_INPUT_CACHE_LIMIT,
	CHAT_SEEN_COMPLETED_TURNS_LIMIT,
	CHAT_SEEN_UNFINISHED_TURNS_LIMIT,
	type ChatState,
	type ChatStateFields,
	type ChatStoreRuntimeContext,
	type FollowUpItem,
	type PendingBlockedSend,
	type SessionsStoreBridge,
} from "./chat-store-types.js";

export type { ChatState, FollowUpItem, SessionsStoreBridge };

// Flush streaming text and thinking updates about 25 times per second.
const STREAM_CHANGE_INTERVAL_MS = 40;

let sessionsBridge: SessionsStoreBridge | null = null;

export function registerSessionsStoreBridge(bridge: SessionsStoreBridge): void {
	sessionsBridge = bridge;
}

export function createChatStore() {
	return create<ChatState>((set, get) => {
		/** Question IDs the user has already answered. Suppresses stale replays
		 *  (backend may re-push a question event before the answer POST lands) and
		 *  guards restored cards against reappearing from a stale cache. */
		const answeredQuestionIds = new Set<string>();
		/** Permission request IDs the user already decided. Suppresses stale replays. */
		const answeredPermissionIds = new Set<string>();
		/** Tool calls swapped to a completed questionnaire card before the answer
		 *  POST returned. tool_end removes the id; a submit failure may only roll
		 *  the card back while the id is still here — once tool_end landed, the
		 *  server already consumed the answer and restoring the editable card
		 *  would resurrect a resolved question. */
		const optimisticQuestionToolIds = new Set<string>();
		const seenCompletedTurns = readSeenTurns(SEEN_COMPLETED_TURNS_STORAGE_KEY, CHAT_SEEN_COMPLETED_TURNS_LIMIT);
		const seenUnfinishedTurns = readSeenTurns(SEEN_UNFINISHED_TURNS_STORAGE_KEY, CHAT_SEEN_UNFINISHED_TURNS_LIMIT);
		const pendingSendBySession = new Map<string, PendingBlockedSend>();
		const retryInputBySession = new Map<string, { prompt: string; images?: InlineImage[]; attachments?: ChatAttachments }>();

		let streamChangeTimer: ReturnType<typeof setTimeout> | null = null;
		let currentSessionContext: string | null = null;

		/**
		 * Staging buffer for high-frequency throttled stream updates (40ms) and
		 * suppressed replay catch-up events so Zustand `set()` only notifies React
		 * subscribers when an immediate or flushed boundary commits.
		 */
		let pendingPatch: Partial<ChatStateFields> = {};
		let jobStreamDirty = false;

		let streamEvents!: ReturnType<typeof createChatStreamEventHandler>;
		let streamController!: ReturnType<typeof createChatStreamController>;

		const read = <K extends keyof ChatStateFields>(key: K): ChatStateFields[K] =>
			(key in pendingPatch ? pendingPatch[key] as ChatStateFields[K] : get()[key]);

		const stage = (patch: Partial<ChatStateFields>): void => {
			Object.assign(pendingPatch, patch);
		};

		const setCurrentSessionContext = (sessionId: string | null): void => {
			currentSessionContext = sessionId;
			jobStreamDirty = true;
		};

		const jobStreamSnapshot = (): Partial<ChatStateFields> => ({
			jobStreaming: jobStream.streaming,
			jobStreamSessionId: jobStream.sessionId,
			jobStreamTrace: jobStream.trace,
			jobStreamText: jobStream.text,
			jobStreamStartedAt: jobStream.startedAt,
			jobStreamError: jobStream.error,
			jobStreamInCurrentSession: jobStream.inCurrentSession,
			jobStreamSignal: jobStream.signal,
		});

		const commit = (extra?: Partial<ChatStateFields>): void => {
			// Flush buffered trace deltas before reading `pendingPatch` so a direct
			// commit can never tear or drop pending stream trace chunks.
			streamEvents?.flushPendingTraceDelta();
			const merged: Partial<ChatStateFields> = {
				...pendingPatch,
				...(jobStreamDirty ? jobStreamSnapshot() : {}),
				...extra,
			};
			pendingPatch = {};
			jobStreamDirty = false;
			if (!streamEvents?.hasPendingTraceDelta() && streamChangeTimer) {
				clearTimeout(streamChangeTimer);
				streamChangeTimer = null;
			}
			if (Object.keys(merged).length > 0) {
				set(merged);
			}
		};

		const resetStreamTimers = (): void => {
			if (streamChangeTimer) clearTimeout(streamChangeTimer);
			streamChangeTimer = null;
		};

		const emitStreamChange = (): void => {
			if (!streamController.isSuppressingEmits()) commit();
		};

		const flushStreamChange = (): void => {
			streamEvents.flushPendingTraceDelta();
			if (streamController.isSuppressingEmits()) return;
			if (streamChangeTimer) {
				clearTimeout(streamChangeTimer);
				streamChangeTimer = null;
			}
			commit();
		};

		const scheduleStreamChange = (): void => {
			if (streamController.isSuppressingEmits() || streamChangeTimer) return;
			streamChangeTimer = setTimeout(() => flushStreamChange(), STREAM_CHANGE_INTERVAL_MS);
		};

		const setStreamingActivity = (label: string, detail = ""): void => {
			if (read("streamingActivity") === label && read("streamingActivityDetail") === detail) return;
			stage({ streamingActivity: label, streamingActivityDetail: detail });
			scheduleStreamChange();
		};

		const runtime: ChatStoreRuntimeContext = {
			get,
			set,
			read,
			stage,
			commit,
			flushStreamChange: () => flushStreamChange(),
			getActiveOwner: () => streamController.getActiveOwner(),
			owns: (owner) => streamController.owns(owner),
			getOwnerGeneration: () => streamController.getOwnerGeneration(),
			getCurrentSessionContext: () => currentSessionContext,
			getSessionsBridge: () => sessionsBridge,
			pendingSendBySession,
			seenCompletedTurns,
			seenUnfinishedTurns,
			answeredQuestionIds,
			answeredPermissionIds,
			optimisticQuestionToolIds,
		};

		const filePreview = new ChatFilePreviewCoordinator({
			setActivity: (label, detail) => setStreamingActivity(label, detail),
			setStreamingTarget: (target) => stage({ streamingTarget: target }),
			intervalMs: STREAM_CHANGE_INTERVAL_MS,
		});

		const resetTransientStreamState = (): void => {
			resetStreamTimers();
			streamEvents.resetPendingTraceDelta();
			optimisticQuestionToolIds.clear();
			filePreview.clearActivePreview();
			filePreview.reset();
			stage({
				streamingText: "",
				streamingThinking: "",
				streamingTrace: [],
				streamingStartedAt: null,
				streamingFinishedAt: null,
				streamingTarget: "chat",
				streamingActivity: "",
				streamingActivityDetail: "",
				streamingError: "",
				activeTools: [],
				completedTools: [],
				pendingQuestion: null,
				pendingPermission: null,
			});
		};

		const jobStream = new ChatJobStreamAdapter({
			getCurrentSessionId: () => currentSessionContext,
			createClientRequestId,
			getPendingQuestion: () => read("pendingQuestion"),
			setPendingQuestion: (q) => stage({ pendingQuestion: q }),
			getPendingPermission: () => read("pendingPermission"),
			setPendingPermission: (p) => stage({ pendingPermission: p }),
			hasAnsweredPermission: (id) => answeredPermissionIds.has(id),
			appendMessage: (msg) => stage({ messages: [...read("messages"), msg] }),
			removeTransientMessageByTurnId: (turnId) => {
				const msgs = read("messages");
				const index = msgs.findIndex((message) => message.turnId === turnId && message.transient);
				if (index < 0) return;
				stage({ messages: [...msgs.slice(0, index), ...msgs.slice(index + 1)] });
			},
			emitChange: () => {
				jobStreamDirty = true;
				commit();
			},
			scheduleStreamChange: () => {
				jobStreamDirty = true;
				scheduleStreamChange();
			},
			flushStreamChange: () => {
				jobStreamDirty = true;
				flushStreamChange();
			},
		});

		const followUpSlice = createChatFollowUpSlice(runtime);
		const queueSlice = createChatQueueSlice(runtime);
		const interactionSlice = createChatInteractionSlice(runtime);

		streamEvents = createChatStreamEventHandler({
			runtime,
			filePreview,
			isSuppressingEmits: () => streamController.isSuppressingEmits(),
			emitStreamChange,
			flushStreamChange,
			scheduleStreamChange,
			setStreamingActivity,
			markWikiInvalidated: () => streamController.markWikiInvalidated(),
		});

		streamController = createChatStreamController({
			runtime,
			handleStreamEvent: streamEvents.handleStreamEvent,
			setCurrentSessionContext,
			retryInputBySession,
			resetTransientStreamState,
			flushStreamChange,
			setStreamingActivity,
			onTurnFinalized: followUpSlice.handleTurnFinalized,
		});

		return {
			messages: [],
			isSending: false,
			isLoadingHistory: false,
			streamingText: "",
			streamingThinking: "",
			streamingTrace: [],
			streamingStartedAt: null,
			streamingFinishedAt: null,
			streamingTarget: "chat",
			streamingActivity: "",
			streamingActivityDetail: "",
			streamingError: "",
			activeTools: [],
			completedTools: [],
			lastUserPrompt: null,
			lastImages: undefined,
			pendingQuestion: null,
			pendingPermission: null,
			canReconnect: false,
			queueBlocker: null,
			blockerResolved: false,
			chatQueue: [],
			maxConcurrentSessions: 3,
			backgroundCompletedSessionIds: new Set<string>(),
			backgroundUnfinishedSessionIds: new Set<string>(),
			pendingBlockedSessionIds: new Set<string>(),
			seenUnfinishedTurns: new Map(seenUnfinishedTurns),
			pendingComposerDraft: null,
			pendingComposerSkill: null,
			pendingComposerFiles: null,
			isResumedStream: false,
			isRestoringQuestionTurn: false,
			jobStreaming: false,
			jobStreamSessionId: null,
			jobStreamTrace: [],
			jobStreamText: "",
			jobStreamStartedAt: null,
			jobStreamError: "",
			jobStreamInCurrentSession: false,
			jobStreamSignal: null,
			followUpQueues: new Map<string, FollowUpItem[]>(),
			followUpPausedSessions: new Set<string>(),

			...followUpSlice.actions,
			...queueSlice,
			...interactionSlice,
			...streamController.actions,

			bindSessionsBridge: (bridge) => {
				sessionsBridge = bridge;
			},

			beginJobStream: (sessionId) => {
				jobStreamDirty = true;
				jobStream.begin(sessionId);
			},

			cancelJobStream: () => {
				jobStream.cancel();
			},

			applyJobStreamEvent: (event) => {
				jobStreamDirty = true;
				jobStream.applyEvent(event);
			},

			appendJobUserMessage: (sessionId, content) => {
				jobStreamDirty = true;
				return jobStream.appendUserMessage(sessionId, content);
			},

			discardJobStream: () => {
				jobStreamDirty = true;
				jobStream.discard();
				commit();
			},

			settleJobStreamStopped: (jobId, stoppedLabel) => {
				jobStreamDirty = true;
				jobStream.settleStopped(jobId, stoppedLabel);
			},

			settleJobStream: (jobId, content) => {
				jobStreamDirty = true;
				jobStream.settle(jobId, content);
			},

			clear: () => {
				get().detach();
				// Preserve answered question/permission IDs across session switches so
				// resuming an in-flight turn does not re-mount already-submitted cards.
				optimisticQuestionToolIds.clear();
				commit({ messages: [] });
			},

			forgetSession: (sessionId) => {
				if (!sessionId) return;
				if (streamController.getActiveOwner()?.sessionId === sessionId) return;
				retryInputBySession.delete(sessionId);
				const seenCompletedDeleted = seenCompletedTurns.delete(sessionId);
				const seenUnfinishedDeleted = seenUnfinishedTurns.delete(sessionId);
				if (seenCompletedDeleted) writeSeenTurns(SEEN_COMPLETED_TURNS_STORAGE_KEY, seenCompletedTurns);
				if (seenUnfinishedDeleted) writeSeenTurns(SEEN_UNFINISHED_TURNS_STORAGE_KEY, seenUnfinishedTurns);
				const hadPendingBlocked = pendingSendBySession.delete(sessionId);
				followUpSlice.actions.clearFollowUps(sessionId);
				const prevCompleted = get().backgroundCompletedSessionIds;
				const prevUnfinished = get().backgroundUnfinishedSessionIds;
				const hadCompleted = prevCompleted.has(sessionId);
				const hadUnfinished = prevUnfinished.has(sessionId);
				if (hadCompleted || hadUnfinished || seenUnfinishedDeleted || hadPendingBlocked) {
					let nextCompleted: Set<string> | undefined;
					if (hadCompleted) {
						nextCompleted = new Set(prevCompleted);
						nextCompleted.delete(sessionId);
					}
					let nextUnfinished: Set<string> | undefined;
					if (hadUnfinished) {
						nextUnfinished = new Set(prevUnfinished);
						nextUnfinished.delete(sessionId);
					}
					commit({
						...(nextCompleted ? { backgroundCompletedSessionIds: nextCompleted } : {}),
						...(nextUnfinished ? { backgroundUnfinishedSessionIds: nextUnfinished } : {}),
						...(hadPendingBlocked ? { pendingBlockedSessionIds: new Set(pendingSendBySession.keys()) } : {}),
						...(seenUnfinishedDeleted ? { seenUnfinishedTurns: new Map(seenUnfinishedTurns) } : {}),
					});
				}
			},

			loadHistory: (messages, sessionId) => {
				const baseMessages = withTraceMessages(messages);
				const pendingBlocked = sessionId ? pendingSendBySession.get(sessionId) : undefined;
				const nextMessages = pendingBlocked ? [...baseMessages, pendingBlocked.message] : baseMessages;
				setCurrentSessionContext(sessionId ?? null);
				const retryInput = sessionId ? touchLruMap(retryInputBySession, sessionId) : undefined;
				let nextLastUserPrompt: string | null;
				let nextLastImages: InlineImage[] | undefined;
				if (retryInput) {
					nextLastUserPrompt = retryInput.prompt;
					nextLastImages = retryInput.images;
				} else {
					// A cold-loaded session has no in-memory retry input, so without this
					// fallback the regenerate button vanished after every page reload.
					const lastUserMessage = lastRetryableUserMessage(nextMessages);
					nextLastUserPrompt = lastUserMessage?.content ?? null;
					nextLastImages = undefined;
					if (sessionId && lastUserMessage) {
						setLruMap(retryInputBySession, sessionId, { prompt: lastUserMessage.content }, CHAT_RETRY_INPUT_CACHE_LIMIT);
					}
				}
				resetTransientStreamState();
				commit({
					isLoadingHistory: false,
					messages: nextMessages,
					isSending: false,
					canReconnect: false,
					queueBlocker: pendingBlocked ? pendingBlocked.blocking : null,
					blockerResolved: false,
					lastUserPrompt: nextLastUserPrompt,
					lastImages: nextLastImages,
				});
				if (sessionId) void get().refreshQueue();
			},

			branchBefore: (entryId) => {
				const currentMessages = read("messages");
				const index = currentMessages.findIndex((message) => message.entryId === entryId);
				if (index < 0 || currentMessages[index]?.role !== "user") return false;

				const nextMessages = currentMessages.slice(0, index);
				let priorUserMessage: ChatMessage | undefined;
				for (let cursor = nextMessages.length - 1; cursor >= 0; cursor--) {
					if (nextMessages[cursor]?.role === "user") {
						priorUserMessage = nextMessages[cursor];
						break;
					}
				}
				resetTransientStreamState();
				commit({
					messages: nextMessages,
					lastUserPrompt: priorUserMessage?.content ?? null,
					lastImages: undefined,
					pendingQuestion: null,
				});
				return true;
			},

			showError: (message) => {
				commit({ streamingError: message });
			},

			setLoadingHistory: (loading) => {
				commit({ isLoadingHistory: loading });
			},

			setPendingComposerDraft: (text) => {
				set({ pendingComposerDraft: text });
			},

			consumePendingComposerDraft: () => {
				const draft = get().pendingComposerDraft;
				if (draft === null) return null;
				set({ pendingComposerDraft: null });
				return draft;
			},

			setPendingComposerSkill: (skill) => {
				set({ pendingComposerSkill: skill });
			},

			consumePendingComposerSkill: () => {
				const skill = get().pendingComposerSkill;
				if (skill === null) return null;
				set({ pendingComposerSkill: null });
				return skill;
			},

			setPendingComposerFiles: (paths) => {
				set({ pendingComposerFiles: paths });
			},

			consumePendingComposerFiles: () => {
				const paths = get().pendingComposerFiles;
				if (paths === null) return null;
				set({ pendingComposerFiles: null });
				return paths;
			},
		};
	});
}

export const useChatStore = createChatStore();
