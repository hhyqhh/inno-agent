import { create } from "zustand";
import { ApiError } from "../api/client.js";
import { abortChat, getChatStatus, streamChat, streamSessionEvents, type InlineImage } from "../api/chat.js";
import { getSession } from "../api/sessions.js";
import type { ChatAttachments, ChatMessage, StreamEventEnvelope } from "../types/chat.js";
import { finalizeTraceSteps } from "../utils/chat-trace.js";
import { delay } from "../utils/chat-tool-stream.js";
import { diffModelConfigs, resolveEffectiveModelConfig } from "../utils/model-switch.js";
import { ChatFilePreviewCoordinator } from "./chat-file-preview-coordinator.js";
import { createChatFollowUpSlice } from "./chat-followup-slice.js";
import {
	createClientRequestId,
	hasAttachmentFiles,
	lastRetryableUserMessage,
	mergeCanonicalMessages,
	withTraceMessages,
} from "./chat-history-helpers.js";
import { createChatInteractionSlice } from "./chat-interaction-slice.js";
import { ChatJobStreamAdapter } from "./chat-job-stream-adapter.js";
import { createChatQueueSlice } from "./chat-queue-slice.js";
import { createChatStreamEventHandler } from "./chat-stream-events.js";
import type {
	ActiveStreamOwner,
	ChatState,
	ChatStateFields,
	ChatStoreRuntimeContext,
	FollowUpItem,
	PendingBlockedSend,
	SessionsStoreBridge,
	TerminalChatStreamEvent,
} from "./chat-store-types.js";
import { useNotebookStore } from "./notebook-store.js";
import { useSettingsStore } from "./settings-store.js";

export type { ChatState, FollowUpItem, SessionsStoreBridge };

// Flush streaming text and thinking updates about 25 times per second.
const STREAM_CHANGE_INTERVAL_MS = 40;
const QUESTION_REPLAY_TIMEOUT_MS = 5_000;
const RECONNECT_DELAYS_MS = [250, 500, 1_000, 2_000] as const;

/** A stream with no events for this long after a page resume is presumed dead. */
const STREAM_STALE_AFTER_RESUME_MS = 10_000;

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
		const seenCompletedTurns = new Map<string, string>();
		const pendingSendBySession = new Map<string, PendingBlockedSend>();
		const retryInputBySession = new Map<string, { prompt: string; images?: InlineImage[]; attachments?: ChatAttachments }>();

		let wikiInvalidated = false;
		let streamChangeTimer: ReturnType<typeof setTimeout> | null = null;
		let suppressStreamEmits = false;
		let activeOwner: ActiveStreamOwner | null = null;
		let reconnectingOwner: ActiveStreamOwner | null = null;
		let ownerGeneration = 0;
		let currentSessionContext: string | null = null;
		/** Last time any stream envelope was applied; a stale value after a page
		 *  resume means the in-flight stream likely died while suspended. */
		let lastStreamActivityAt = 0;

		/**
		 * Staging buffer for high-frequency throttled stream updates (40ms) and
		 * suppressed replay catch-up events so Zustand `set()` only notifies React
		 * subscribers when an immediate or flushed boundary commits.
		 */
		let pendingPatch: Partial<ChatStateFields> = {};
		let jobStreamDirty = false;

		const read = <K extends keyof ChatStateFields>(key: K): ChatStateFields[K] =>
			(key in pendingPatch ? pendingPatch[key] as ChatStateFields[K] : get()[key]);

		const stage = (patch: Partial<ChatStateFields>): void => {
			Object.assign(pendingPatch, patch);
		};

		const owns = (owner: ActiveStreamOwner): boolean =>
			activeOwner === owner && activeOwner.generation === owner.generation;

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
			const merged: Partial<ChatStateFields> = {
				...pendingPatch,
				...(jobStreamDirty ? jobStreamSnapshot() : {}),
				...extra,
			};
			pendingPatch = {};
			jobStreamDirty = false;
			if (!streamEvents.hasPendingTraceDelta() && streamChangeTimer) {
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
			if (!suppressStreamEmits) commit();
		};

		const flushStreamChange = (): void => {
			streamEvents.flushPendingTraceDelta();
			if (suppressStreamEmits) return;
			if (streamChangeTimer) {
				clearTimeout(streamChangeTimer);
				streamChangeTimer = null;
			}
			commit();
		};

		const scheduleStreamChange = (): void => {
			if (suppressStreamEmits || streamChangeTimer) return;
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
			getActiveOwner: () => activeOwner,
			owns,
			getOwnerGeneration: () => ownerGeneration,
			getCurrentSessionContext: () => currentSessionContext,
			getSessionsBridge: () => sessionsBridge,
			pendingSendBySession,
			seenCompletedTurns,
			answeredQuestionIds,
			answeredPermissionIds,
			optimisticQuestionToolIds,
		};

		const filePreview = new ChatFilePreviewCoordinator({
			setActivity: (label, detail) => setStreamingActivity(label, detail),
			setStreamingTarget: (target) => stage({ streamingTarget: target }),
			intervalMs: STREAM_CHANGE_INTERVAL_MS,
		});

		const streamEvents = createChatStreamEventHandler({
			runtime,
			filePreview,
			isSuppressingEmits: () => suppressStreamEmits,
			emitStreamChange,
			flushStreamChange,
			scheduleStreamChange,
			setStreamingActivity,
			markWikiInvalidated: () => { wikiInvalidated = true; },
		});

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

		const bindOwnerFromStatus = async (owner: ActiveStreamOwner): Promise<boolean> => {
			for (let attempt = 0; attempt < RECONNECT_DELAYS_MS.length; attempt++) {
				if (!owns(owner)) return false;
				try {
					const status = await getChatStatus(owner.sessionId);
					if (status.stream?.clientRequestId === owner.clientRequestId) {
						owner.turnId = status.stream.turnId;
						return true;
					}
				} catch {
					// A just-submitted request may not be visible yet; retry below.
				}
				if (attempt < RECONNECT_DELAYS_MS.length - 1) await delay(RECONNECT_DELAYS_MS[attempt]);
			}
			return false;
		};

		const publishResumedQuestionTurn = (owner: ActiveStreamOwner): void => {
			const replay = owner.questionReplay;
			if (!replay) return;
			clearTimeout(replay.timeout);
			owner.questionReplay = undefined;
			stage({ messages: replay.messages, isRestoringQuestionTurn: false });
		};

		const materializeTransientTurn = (owner: ActiveStreamOwner, error: string): void => {
			if (!owns(owner)) return;
			const completedTools = read("completedTools");
			const streamingTrace = read("streamingTrace");
			stage({
				messages: [...read("messages"), {
					role: "assistant",
					content: read("streamingText"),
					timestamp: Date.now(),
					thinking: read("streamingThinking") || undefined,
					tools: completedTools.length ? completedTools : undefined,
					trace: streamingTrace.length ? finalizeTraceSteps(streamingTrace) : undefined,
					traceStartedAt: read("streamingStartedAt") ?? undefined,
					traceFinishedAt: read("streamingFinishedAt") ?? new Date().toISOString(),
					error,
					turnId: owner.turnId ?? undefined,
					transient: true,
					complete: false,
				}],
			});
		};

		const failRecovery = (owner: ActiveStreamOwner, error: unknown, prefix: string): void => {
			if (!owns(owner)) return;
			publishResumedQuestionTurn(owner);
			const detail = error instanceof Error ? error.message : String(error);
			commit({
				canReconnect: true,
				streamingError: detail && detail !== prefix ? `${prefix}：${detail}` : prefix,
			});
		};

		const finalizeOwner = (owner: ActiveStreamOwner): void => {
			if (!owns(owner)) return;
			flushStreamChange();
			activeOwner = null;
			const nextQueue = read("chatQueue").filter((item) =>
				item.turnId !== owner.turnId && item.sessionId !== owner.sessionId,
			);
			resetTransientStreamState();
			const shouldRefreshWiki = wikiInvalidated;
			wikiInvalidated = false;
			commit({
				isSending: false,
				canReconnect: false,
				isResumedStream: false,
				isRestoringQuestionTurn: false,
				chatQueue: nextQueue,
			});
			if (shouldRefreshWiki) void useNotebookStore.getState().loadAll();
			void sessionsBridge?.refreshUntilTopic?.(owner.sessionId);
			void get().refreshQueue();
			followUpSlice.handleTurnFinalized(owner);
		};

		const reloadCanonicalHistory = async (owner: ActiveStreamOwner, finalMessageCount?: number, finalRevision?: string): Promise<boolean> => {
			for (let attempt = 0; attempt < RECONNECT_DELAYS_MS.length; attempt++) {
				try {
					const session = await getSession(owner.sessionId);
					if (!owns(owner)) return false;
					const countMatches = finalMessageCount !== undefined && session.messageCount >= finalMessageCount;
					const revisionMatches = Boolean(finalRevision) && session.sessionRevision === finalRevision;
					if (countMatches || revisionMatches) {
						const history = withTraceMessages(session.messages);
						// Showcase replay and older servers do not return the new sidecar
						// fields. Keep the just-rendered live trace attached to the newest
						// canonical assistant message so the timeline does not disappear at
						// the done -> history swap boundary.
						let assistantIndex = -1;
						for (let index = history.length - 1; index >= 0; index -= 1) {
							if (history[index]?.role === "assistant") {
								assistantIndex = index;
								break;
							}
						}
						const canonicalTrace = assistantIndex >= 0 ? history[assistantIndex] : undefined;
						const hasCanonicalTrace = Boolean(
							canonicalTrace?.traceEvents?.length
							|| canonicalTrace?.trace?.some((step) => step.kind !== "skill"),
						);
						const currentStreamingTrace = read("streamingTrace");
						if (currentStreamingTrace.length && !hasCanonicalTrace && canonicalTrace?.notificationKind !== "compaction") {
							if (assistantIndex >= 0) {
								history[assistantIndex] = {
									...history[assistantIndex]!,
									trace: finalizeTraceSteps(currentStreamingTrace),
									traceStartedAt: read("streamingStartedAt") ?? undefined,
									traceFinishedAt: read("streamingFinishedAt") ?? new Date().toISOString(),
								};
							}
						}
						commit({ messages: mergeCanonicalMessages(read("messages"), history) });
						return true;
					}
				} catch {
					// The JSONL write may not be visible to this request yet.
				}
				if (attempt < RECONNECT_DELAYS_MS.length - 1) await delay(RECONNECT_DELAYS_MS[attempt]);
			}
			return false;
		};

		const handleTerminal = async (owner: ActiveStreamOwner, terminal: TerminalChatStreamEvent): Promise<void> => {
			if (!owns(owner)) return;
			owner.terminalEvent = terminal;
			owner.phase = "reloading_history";
			if (!terminal.persisted) {
				const message = terminal.type === "error" ? terminal.message : terminal.message ?? "最终记录尚未确认";
				materializeTransientTurn(owner, message);
				finalizeOwner(owner);
				return;
			}
			const loaded = await reloadCanonicalHistory(owner, terminal.finalMessageCount, terminal.finalSessionRevision);
			if (loaded) finalizeOwner(owner);
			else failRecovery(owner, new Error("最终记录尚未确认"), "最终记录尚未确认，请重新加载");
		};

		const handleStreamEnvelope = async (owner: ActiveStreamOwner, envelope: StreamEventEnvelope): Promise<void> => {
			if (!owns(owner) || envelope.sessionId !== owner.sessionId || envelope.clientRequestId !== owner.clientRequestId) return;
			lastStreamActivityAt = Date.now();
			if (owner.turnId === null) owner.turnId = envelope.turnId;
			if (owner.turnId !== envelope.turnId || envelope.eventId <= owner.lastAppliedEventId) return;
			owner.lastAppliedEventId = envelope.eventId;
			if (envelope.event.type === "stream_state" && envelope.event.status === "running") owner.phase = "streaming";
			const isTerminal = ["done", "error", "aborted"].includes(envelope.event.type);
			const isReplaying = Boolean(owner.replayUntilEventId && envelope.eventId <= owner.replayUntilEventId && !isTerminal);
			const caughtUp = Boolean(owner.replayUntilEventId && (envelope.eventId >= owner.replayUntilEventId || isTerminal));
			suppressStreamEmits = isReplaying;
			try {
				streamEvents.handleStreamEvent(envelope.event, owner, envelope.occurredAt);
			} finally {
				suppressStreamEmits = false;
			}
			if (caughtUp) {
				owner.replayUntilEventId = undefined;
				publishResumedQuestionTurn(owner);
				if (!isTerminal) {
					flushStreamChange();
					void get().refreshQueue();
				}
			}
			if (!isTerminal) return;
			await handleTerminal(owner, envelope.event as TerminalChatStreamEvent);
		};

		const reconnectOwner = async (owner: ActiveStreamOwner, cause: unknown): Promise<void> => {
			if (!owns(owner) || owner.terminalEvent || reconnectingOwner === owner) return;
			reconnectingOwner = owner;
			owner.phase = "reconnecting";
			// Abort any previous in-flight stream before opening a replacement SSE connection
			// so the old reader cannot leak or trigger a duplicate reconnect loop on error.
			owner.controller.abort();
			setStreamingActivity("连接中断，正在重连");
			commit();
			let lastError = cause;
			try {
				for (let attempt = 0; attempt < RECONNECT_DELAYS_MS.length; attempt++) {
					if (!owns(owner) || owner.terminalEvent) return;
					if (attempt > 0) await delay(RECONNECT_DELAYS_MS[attempt - 1]);
					let attemptController: AbortController | null = null;
					try {
						if (!owner.turnId && !(await bindOwnerFromStatus(owner))) continue;
						if (!owner.turnId || !owns(owner)) return;
						const status = await getChatStatus(owner.sessionId);
						if (!status.stream || status.stream.turnId !== owner.turnId || status.stream.clientRequestId !== owner.clientRequestId) {
							throw new Error("服务端任务状态已不可用");
						}
						attemptController = new AbortController();
						owner.controller.abort();
						owner.controller = attemptController;
						for await (const envelope of streamSessionEvents(owner.sessionId, owner.turnId, owner.lastAppliedEventId, attemptController.signal)) {
							await handleStreamEnvelope(owner, envelope);
						}
						if (!owns(owner) || owner.terminalEvent) return;
						lastError = new Error("重连后事件流提前结束");
					} catch (error) {
						if (!owns(owner) || attemptController?.signal.aborted) return;
						lastError = error;
					}
				}
				failRecovery(owner, lastError, "实时连接恢复失败，请重新连接");
			} finally {
				if (reconnectingOwner === owner) reconnectingOwner = null;
			}
		};

		const cancelOwnedTurn = async (owner: ActiveStreamOwner): Promise<void> => {
			try {
				if (!owner.turnId) await bindOwnerFromStatus(owner);
				if (!owns(owner)) return;
				if (!owner.turnId) throw new Error("尚未确认服务端任务，请重试停止操作");
				await abortChat(owner.sessionId, owner.turnId);
				if (!owns(owner)) return;
				setStreamingActivity("正在等待任务停止");
				commit();
			} catch (err) {
				if (owns(owner)) {
					commit({
						canReconnect: true,
						streamingError: err instanceof Error ? err.message : "无法停止该任务",
					});
				}
			}
		};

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
			pendingComposerDraft: null,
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

			bindSessionsBridge: (bridge) => {
				sessionsBridge = bridge;
			},

			send: async (prompt, images, sessionIdOverride, attachments, options) => {
				if ((!prompt.trim() && !images?.length && !hasAttachmentFiles(attachments)) || get().isSending) return;
				const targetSessionId = sessionIdOverride === undefined
					? (sessionsBridge?.currentSessionId ?? null)
					: sessionIdOverride;
				if (!targetSessionId || get().isSending) return;

				currentSessionContext = targetSessionId;
				jobStreamDirty = true;
				pendingSendBySession.delete(targetSessionId);
				retryInputBySession.set(targetSessionId, { prompt, images, attachments });
				const clientRequestId = createClientRequestId();
				const isManualCompactionPrompt = prompt.trim() === "/compact-now";
				const prevMessages = read("messages");
				let previousModelConfig: ChatMessage["modelConfig"];
				if (!isManualCompactionPrompt) {
					for (let idx = prevMessages.length - 1; idx >= 0; idx -= 1) {
						const candidate = prevMessages[idx];
						if (candidate?.role === "user" && candidate.modelConfig) {
							previousModelConfig = candidate.modelConfig;
							break;
						}
					}
				}
				const currentModelConfig = isManualCompactionPrompt
					? undefined
					: resolveEffectiveModelConfig(useSettingsStore.getState().settings);
				const modelSwitch = isManualCompactionPrompt
					? undefined
					: diffModelConfigs(previousModelConfig, currentModelConfig);
				const nextMessages: ChatMessage[] = [...prevMessages, {
					role: "user",
					content: prompt,
					timestamp: Date.now(),
					renderKey: `client:${clientRequestId}`,
					images: images?.map(({ data, mimeType }) => ({
						previewUrl: `data:${mimeType};base64,${data}`,
						mimeType,
					})),
					attachments,
					...(currentModelConfig ? { modelConfig: currentModelConfig } : {}),
					...(modelSwitch ? { modelSwitch } : {}),
					transient: true,
					complete: false,
				}];
				resetTransientStreamState();
				wikiInvalidated = false;
				const controller = new AbortController();
				const owner: ActiveStreamOwner = {
					sessionId: targetSessionId,
					clientRequestId,
					turnId: null,
					generation: ++ownerGeneration,
					controller,
					lastAppliedEventId: 0,
					cancellationRequested: false,
					phase: "submitting",
				};
				activeOwner = owner;
				lastStreamActivityAt = Date.now();
				setStreamingActivity("等待执行");
				commit({
					messages: nextMessages,
					queueBlocker: null,
					blockerResolved: false,
					lastUserPrompt: prompt,
					lastImages: images,
					isSending: true,
					isResumedStream: false,
					isRestoringQuestionTurn: false,
				});

				try {
					const stream = options?.takeover
						? streamChat(prompt, targetSessionId, owner.clientRequestId, controller.signal, images, attachments, options)
						: streamChat(prompt, targetSessionId, owner.clientRequestId, controller.signal, images, attachments);
					for await (const envelope of stream) {
						await handleStreamEnvelope(owner, envelope);
					}
					if (owns(owner) && !owner.terminalEvent) {
						await reconnectOwner(owner, new Error("实时连接提前结束"));
					}
				} catch (err) {
					if (!owns(owner) || owner.controller.signal.aborted || owner.terminalEvent) return;
					if (err instanceof ApiError && err.status === 409 && err.data?.error === "session_busy") {
						const blocking = err.data.blocking as { sessionId?: string; turnId?: string; questionPending?: boolean } | undefined;
						if (blocking?.sessionId && blocking.turnId) {
							// Keep the user's optimistic message visible in this session and
							// persist it per-session so navigating away to check/answer the
							// blocking session and returning does not blank out this chat.
							const currentMessages = read("messages");
							const optimisticMsg = currentMessages[currentMessages.length - 1];
							const blockerInfo = {
								sessionId: blocking.sessionId,
								turnId: blocking.turnId,
								questionPending: blocking.questionPending === true,
							};
							activeOwner = null;
							resetTransientStreamState();
							if (optimisticMsg && optimisticMsg.role === "user") {
								pendingSendBySession.set(targetSessionId, {
									prompt,
									images,
									sessionId: targetSessionId,
									attachments,
									blocking: blockerInfo,
									message: optimisticMsg,
								});
							}
							commit({
								isSending: false,
								canReconnect: false,
								isResumedStream: false,
								isRestoringQuestionTurn: false,
								queueBlocker: blockerInfo,
								blockerResolved: false,
							});
							void get().refreshQueue();
							return;
						}
					}
					const bound = await bindOwnerFromStatus(owner);
					if (!owns(owner)) return;
					if (!bound) {
						const message = err instanceof Error ? err.message : "提交请求失败";
						materializeTransientTurn(owner, message);
						finalizeOwner(owner);
						return;
					}
					await reconnectOwner(owner, err);
				}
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

			cancel: () => {
				const owner = activeOwner;
				if (!owner) return;
				owner.cancellationRequested = true;
				owner.phase = "cancelling";
				setStreamingActivity("正在取消");
				commit({ canReconnect: false });
				void cancelOwnedTurn(owner);
			},

			detach: () => {
				if (activeOwner?.questionReplay) clearTimeout(activeOwner.questionReplay.timeout);
				activeOwner?.controller.abort();
				activeOwner = null;
				ownerGeneration++;
				currentSessionContext = null;
				jobStreamDirty = true;
				resetTransientStreamState();
				commit({
					isSending: false,
					canReconnect: false,
					isResumedStream: false,
					isRestoringQuestionTurn: false,
					queueBlocker: null,
					blockerResolved: false,
					lastUserPrompt: null,
					lastImages: undefined,
				});
			},

			resumeStream: async (sessionId, snapshot, historyMessages) => {
				if (get().isSending) return;
				const generationAtStart = ownerGeneration;
				const sessionAtStart = currentSessionContext;
				const stream = snapshot ?? (await getChatStatus(sessionId)).stream;
				if (!snapshot && (get().isSending || ownerGeneration !== generationAtStart || (sessionAtStart !== null && currentSessionContext !== sessionAtStart && currentSessionContext !== sessionId))) {
					return;
				}
				if (!stream || !["queued", "running"].includes(stream.status)) return;
				if (!Number.isInteger(stream.baselineMessageCount) || stream.baselineMessageCount < 0) {
					set({ streamingError: "该任务缺少恢复基线，无法安全恢复实时内容" });
					return;
				}
				const history = historyMessages ? withTraceMessages(historyMessages) : read("messages");
				currentSessionContext = sessionId;
				jobStreamDirty = true;
				resetTransientStreamState();
				const controller = new AbortController();
				const owner: ActiveStreamOwner = {
					resumed: true,
					sessionId,
					clientRequestId: stream.clientRequestId,
					turnId: stream.turnId,
					generation: ++ownerGeneration,
					controller,
					lastAppliedEventId: 0,
					replayUntilEventId: stream.lastEventId > 0 ? stream.lastEventId : undefined,
					cancellationRequested: stream.cancelRequested,
					phase: "reconnecting",
				};
				activeOwner = owner;
				const resumedMessages: ChatMessage[] = [
					...history.slice(0, stream.baselineMessageCount),
					{
						role: "user",
						content: stream.inputSnapshot.prompt,
						timestamp: Date.parse(stream.inputSnapshot.submittedAt) || Date.now(),
						images: stream.inputSnapshot.images
							.filter((image) => image.previewUrl)
							.map((image) => ({ previewUrl: image.previewUrl!, mimeType: image.mimeType })),
						attachments: stream.inputSnapshot.attachments,
						turnId: stream.turnId,
						// Preserve a stable renderKey across the resumed-transient -> canonical
						// history handoff so React keeps the existing user bubble mounted instead
						// of remounting and replaying its entry animation on `done`.
						renderKey: stream.clientRequestId ? `client:${stream.clientRequestId}` : `turn:${stream.turnId}`,
						transient: true,
						complete: false,
					},
				];
				// The status snapshot can already be parked on a question. Publishing
				// its prompt before replay mounts a processing row, then shifts the
				// viewport again when the trace and questionnaire arrive.
				let restoringQuestionTurn = false;
				if (stream.pendingQuestion && !answeredQuestionIds.has(stream.pendingQuestion.questionId) && owner.replayUntilEventId) {
					restoringQuestionTurn = true;
					owner.questionReplay = {
						messages: resumedMessages,
						timeout: setTimeout(() => {
							if (!owns(owner)) return;
							publishResumedQuestionTurn(owner);
							flushStreamChange();
						}, QUESTION_REPLAY_TIMEOUT_MS),
					};
				}
				commit({
					...(historyMessages ? { isLoadingHistory: false } : {}),
					...(restoringQuestionTurn ? {} : { messages: resumedMessages }),
					streamingStartedAt: stream.status === "running" ? stream.startedAt ?? new Date().toISOString() : null,
					isSending: true,
					isResumedStream: true,
					isRestoringQuestionTurn: restoringQuestionTurn,
					streamingActivity: stream.status === "queued" ? "等待执行" : "正在恢复生成",
				});

				try {
					for await (const envelope of streamSessionEvents(sessionId, stream.turnId, 0, controller.signal)) {
						await handleStreamEnvelope(owner, envelope);
					}
					if (owns(owner) && !owner.terminalEvent) {
						await reconnectOwner(owner, new Error("恢复连接提前结束"));
					}
				} catch (err) {
					if (owns(owner) && !controller.signal.aborted && !owner.terminalEvent) {
						await reconnectOwner(owner, err);
					}
				} finally {
					if (owns(owner) && owner.replayUntilEventId) {
						owner.replayUntilEventId = undefined;
						publishResumedQuestionTurn(owner);
						flushStreamChange();
					}
				}
			},

			retry: async () => {
				if (get().isSending || !currentSessionContext) return;
				const input = retryInputBySession.get(currentSessionContext);
				if (!input) return;
				await get().send(input.prompt, input.images, undefined, input.attachments);
			},

			reconnect: async () => {
				const owner = activeOwner;
				if (!owner || !get().canReconnect) return;
				set({ canReconnect: false, streamingError: "" });
				if (owner.terminalEvent) {
					await handleTerminal(owner, owner.terminalEvent);
				} else {
					await reconnectOwner(owner, new Error("用户请求重新连接"));
				}
			},

			handleAppResume: async () => {
				const owner = activeOwner;
				if (!owner) return;
				if (get().canReconnect) {
					await get().reconnect();
					return;
				}
				if (owner.terminalEvent || reconnectingOwner === owner) return;
				if (Date.now() - lastStreamActivityAt < STREAM_STALE_AFTER_RESUME_MS) return;
				await reconnectOwner(owner, new Error("页面回到前台，主动恢复连接"));
			},

			clear: () => {
				get().detach();
				answeredQuestionIds.clear();
				answeredPermissionIds.clear();
				optimisticQuestionToolIds.clear();
				set({ messages: [] });
			},

			loadHistory: (messages, sessionId) => {
				const baseMessages = withTraceMessages(messages);
				const pendingBlocked = sessionId ? pendingSendBySession.get(sessionId) : undefined;
				const nextMessages = pendingBlocked ? [...baseMessages, pendingBlocked.message] : baseMessages;
				currentSessionContext = sessionId ?? null;
				jobStreamDirty = true;
				const retryInput = sessionId ? retryInputBySession.get(sessionId) : undefined;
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
						retryInputBySession.set(sessionId, { prompt: lastUserMessage.content });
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
				set({ streamingError: message });
			},

			setLoadingHistory: (loading) => {
				set({ isLoadingHistory: loading });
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
		};
	});
}

export const useChatStore = createChatStore();
