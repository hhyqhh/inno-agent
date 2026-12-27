import { ApiError } from "../api/client.js";
import { abortChat, getChatStatus, streamChat, streamSessionEvents, type InlineImage } from "../api/chat.js";
import { getSession } from "../api/sessions.js";
import type { ChatAttachments, ChatStreamEvent, StreamEventEnvelope } from "../types/chat.js";
import { delay } from "../utils/chat-tool-stream.js";
import { setLruMap, touchLruMap } from "../utils/bounded-cache.js";
import {
	attachLiveTraceToCanonicalHistory,
	buildOptimisticUserMessage,
	buildResumedMessages,
	buildTransientAssistantMessage,
	createClientRequestId,
	hasAttachmentFiles,
	mergeCanonicalMessages,
	withTraceMessages,
} from "./chat-history-helpers.js";
import {
	CHAT_RETRY_INPUT_CACHE_LIMIT,
	type ActiveStreamOwner,
	type ChatState,
	type ChatStoreRuntimeContext,
	type TerminalChatStreamEvent,
} from "./chat-store-types.js";
import { useNotebookStore } from "./notebook-store.js";
import { useSettingsStore } from "./settings-store.js";

const QUESTION_REPLAY_TIMEOUT_MS = 5_000;
const RECONNECT_DELAYS_MS = [250, 500, 1_000, 2_000] as const;

/** A stream with no events for this long after a page resume is presumed dead. */
const STREAM_STALE_AFTER_RESUME_MS = 10_000;

type StreamControllerActions = Pick<
	ChatState,
	"send" | "resumeStream" | "cancel" | "detach" | "retry" | "reconnect" | "handleAppResume"
>;

interface ChatStreamControllerHost {
	runtime: ChatStoreRuntimeContext;
	handleStreamEvent: (event: ChatStreamEvent, owner: ActiveStreamOwner, occurredAt?: string) => void;
	setCurrentSessionContext: (sessionId: string | null) => void;
	retryInputBySession: Map<string, { prompt: string; images?: InlineImage[]; attachments?: ChatAttachments }>;
	resetTransientStreamState: () => void;
	flushStreamChange: () => void;
	setStreamingActivity: (label: string, detail?: string) => void;
	onTurnFinalized: (owner: ActiveStreamOwner) => void;
}

/**
 * Single owner of the in-flight SSE stream lifecycle (`ActiveStreamOwner`,
 * `ownerGeneration`, replay suppression, reconnect backoff, canonical history
 * handoff, and foreground resume) for a `createChatStore()` instance.
 */
export function createChatStreamController(host: ChatStreamControllerHost): {
	getActiveOwner: () => ActiveStreamOwner | null;
	owns: (owner: ActiveStreamOwner) => boolean;
	getOwnerGeneration: () => number;
	isSuppressingEmits: () => boolean;
	markWikiInvalidated: () => void;
	actions: StreamControllerActions;
} {
	const { runtime } = host;

	let activeOwner: ActiveStreamOwner | null = null;
	let reconnectingOwner: ActiveStreamOwner | null = null;
	let ownerGeneration = 0;
	let suppressStreamEmits = false;
	/** Last time any stream envelope was applied; a stale value after a page
	 *  resume means the in-flight stream likely died while suspended. */
	let lastStreamActivityAt = 0;
	let wikiInvalidated = false;

	const owns = (owner: ActiveStreamOwner): boolean =>
		activeOwner === owner && activeOwner.generation === owner.generation;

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
		runtime.stage({ messages: replay.messages, isRestoringQuestionTurn: false });
	};

	const materializeTransientTurn = (owner: ActiveStreamOwner, error: string): void => {
		if (!owns(owner)) return;
		runtime.stage({
			messages: [
				...runtime.read("messages"),
				buildTransientAssistantMessage({
					content: runtime.read("streamingText"),
					thinking: runtime.read("streamingThinking"),
					completedTools: runtime.read("completedTools"),
					streamingTrace: runtime.read("streamingTrace"),
					startedAt: runtime.read("streamingStartedAt"),
					finishedAt: runtime.read("streamingFinishedAt"),
					error,
					turnId: owner.turnId,
				}),
			],
		});
	};

	const failRecovery = (owner: ActiveStreamOwner, error: unknown, prefix: string): void => {
		if (!owns(owner)) return;
		publishResumedQuestionTurn(owner);
		const detail = error instanceof Error ? error.message : String(error);
		runtime.commit({
			canReconnect: true,
			streamingError: detail && detail !== prefix ? `${prefix}：${detail}` : prefix,
		});
	};

	const finalizeOwner = (owner: ActiveStreamOwner): void => {
		if (!owns(owner)) return;
		host.flushStreamChange();
		activeOwner = null;
		const nextQueue = runtime.read("chatQueue").filter((item) =>
			item.turnId !== owner.turnId && item.sessionId !== owner.sessionId,
		);
		host.resetTransientStreamState();
		const shouldRefreshWiki = wikiInvalidated;
		wikiInvalidated = false;
		runtime.commit({
			isSending: false,
			canReconnect: false,
			isResumedStream: false,
			isRestoringQuestionTurn: false,
			chatQueue: nextQueue,
		});
		if (shouldRefreshWiki) void useNotebookStore.getState().loadAll();
		void runtime.getSessionsBridge()?.refreshUntilTopic?.(owner.sessionId);
		void runtime.get().refreshQueue();
		host.onTurnFinalized(owner);
	};

	const reloadCanonicalHistory = async (
		owner: ActiveStreamOwner,
		finalMessageCount?: number,
		finalRevision?: string,
	): Promise<boolean> => {
		for (let attempt = 0; attempt < RECONNECT_DELAYS_MS.length; attempt++) {
			try {
				const session = await getSession(owner.sessionId);
				if (!owns(owner)) return false;
				const countMatches = finalMessageCount !== undefined && session.messageCount >= finalMessageCount;
				const revisionMatches = Boolean(finalRevision) && session.sessionRevision === finalRevision;
				if (countMatches || revisionMatches) {
					const history = attachLiveTraceToCanonicalHistory(withTraceMessages(session.messages), {
						steps: runtime.read("streamingTrace"),
						startedAt: runtime.read("streamingStartedAt"),
						finishedAt: runtime.read("streamingFinishedAt"),
					});
					runtime.commit({ messages: mergeCanonicalMessages(runtime.read("messages"), history) });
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
			host.handleStreamEvent(envelope.event, owner, envelope.occurredAt);
		} finally {
			suppressStreamEmits = false;
		}
		if (caughtUp) {
			owner.replayUntilEventId = undefined;
			publishResumedQuestionTurn(owner);
			if (!isTerminal) {
				host.flushStreamChange();
				void runtime.get().refreshQueue();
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
		host.setStreamingActivity("连接中断，正在重连");
		runtime.commit();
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
			host.setStreamingActivity("正在等待任务停止");
			runtime.commit();
		} catch (err) {
			if (owns(owner)) {
				runtime.commit({
					canReconnect: true,
					streamingError: err instanceof Error ? err.message : "无法停止该任务",
				});
			}
		}
	};

	const actions: StreamControllerActions = {
		send: async (prompt, images, sessionIdOverride, attachments, options) => {
			if ((!prompt.trim() && !images?.length && !hasAttachmentFiles(attachments)) || runtime.get().isSending) return;
			const targetSessionId = sessionIdOverride === undefined
				? (runtime.getSessionsBridge()?.currentSessionId ?? null)
				: sessionIdOverride;
			if (!targetSessionId || runtime.get().isSending) return;

			host.setCurrentSessionContext(targetSessionId);
			runtime.pendingSendBySession.delete(targetSessionId);
			setLruMap(host.retryInputBySession, targetSessionId, { prompt, images, attachments }, CHAT_RETRY_INPUT_CACHE_LIMIT);
			const clientRequestId = createClientRequestId();
			const prevMessages = runtime.read("messages");
			const nextMessages = [
				...prevMessages,
				buildOptimisticUserMessage({
					prevMessages,
					prompt,
					clientRequestId,
					images,
					attachments,
					settings: useSettingsStore.getState().settings,
				}),
			];
			host.resetTransientStreamState();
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
			host.setStreamingActivity("等待执行");
			runtime.commit({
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
						const currentMessages = runtime.read("messages");
						const optimisticMsg = currentMessages[currentMessages.length - 1];
						const blockerInfo = {
							sessionId: blocking.sessionId,
							turnId: blocking.turnId,
							questionPending: blocking.questionPending === true,
						};
						activeOwner = null;
						host.resetTransientStreamState();
						if (optimisticMsg && optimisticMsg.role === "user") {
							runtime.pendingSendBySession.set(targetSessionId, {
								prompt,
								images,
								sessionId: targetSessionId,
								attachments,
								blocking: blockerInfo,
								message: optimisticMsg,
							});
						}
						runtime.commit({
							isSending: false,
							canReconnect: false,
							isResumedStream: false,
							isRestoringQuestionTurn: false,
							queueBlocker: blockerInfo,
							blockerResolved: false,
						});
						void runtime.get().refreshQueue();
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

		resumeStream: async (sessionId, snapshot, historyMessages) => {
			if (runtime.get().isSending) return;
			const generationAtStart = ownerGeneration;
			const sessionAtStart = runtime.getCurrentSessionContext();
			const stream = snapshot ?? (await getChatStatus(sessionId)).stream;
			const currentContext = runtime.getCurrentSessionContext();
			if (!snapshot && (runtime.get().isSending || ownerGeneration !== generationAtStart || (sessionAtStart !== null && currentContext !== sessionAtStart && currentContext !== sessionId))) {
				return;
			}
			if (!stream || !["queued", "running"].includes(stream.status)) return;
			if (!Number.isInteger(stream.baselineMessageCount) || stream.baselineMessageCount < 0) {
				runtime.set({ streamingError: "该任务缺少恢复基线，无法安全恢复实时内容" });
				return;
			}
			const history = historyMessages ? withTraceMessages(historyMessages) : runtime.read("messages");
			host.setCurrentSessionContext(sessionId);
			host.resetTransientStreamState();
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
			const resumedMessages = buildResumedMessages(history, stream);
			// The status snapshot can already be parked on a question. Publishing
			// its prompt before replay mounts a processing row, then shifts the
			// viewport again when the trace and questionnaire arrive.
			let restoringQuestionTurn = false;
			if (stream.pendingQuestion && !runtime.answeredQuestionIds.has(stream.pendingQuestion.questionId) && owner.replayUntilEventId) {
				restoringQuestionTurn = true;
				owner.questionReplay = {
					messages: resumedMessages,
					timeout: setTimeout(() => {
						if (!owns(owner)) return;
						publishResumedQuestionTurn(owner);
						host.flushStreamChange();
					}, QUESTION_REPLAY_TIMEOUT_MS),
				};
			}
			runtime.commit({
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
					host.flushStreamChange();
				}
			}
		},

		cancel: () => {
			const owner = activeOwner;
			if (!owner) return;
			owner.cancellationRequested = true;
			owner.phase = "cancelling";
			host.setStreamingActivity("正在取消");
			runtime.commit({ canReconnect: false });
			void cancelOwnedTurn(owner);
		},

		detach: () => {
			if (activeOwner?.questionReplay) clearTimeout(activeOwner.questionReplay.timeout);
			activeOwner?.controller.abort();
			activeOwner = null;
			ownerGeneration++;
			host.setCurrentSessionContext(null);
			host.resetTransientStreamState();
			runtime.commit({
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

		retry: async () => {
			const sessionId = runtime.getCurrentSessionContext();
			if (runtime.get().isSending || !sessionId) return;
			const input = touchLruMap(host.retryInputBySession, sessionId);
			if (!input) return;
			await runtime.get().send(input.prompt, input.images, undefined, input.attachments);
		},

		reconnect: async () => {
			const owner = activeOwner;
			if (!owner || !runtime.get().canReconnect) return;
			runtime.set({ canReconnect: false, streamingError: "" });
			if (owner.terminalEvent) {
				await handleTerminal(owner, owner.terminalEvent);
			} else {
				await reconnectOwner(owner, new Error("用户请求重新连接"));
			}
		},

		handleAppResume: async () => {
			const owner = activeOwner;
			if (!owner) return;
			if (runtime.get().canReconnect) {
				await runtime.get().reconnect();
				return;
			}
			if (owner.terminalEvent || reconnectingOwner === owner) return;
			if (Date.now() - lastStreamActivityAt < STREAM_STALE_AFTER_RESUME_MS) return;
			await reconnectOwner(owner, new Error("页面回到前台，主动恢复连接"));
		},
	};

	return {
		getActiveOwner: () => activeOwner,
		owns,
		getOwnerGeneration: () => ownerGeneration,
		isSuppressingEmits: () => suppressStreamEmits,
		markWikiInvalidated: () => { wikiInvalidated = true; },
		actions,
	};
}
