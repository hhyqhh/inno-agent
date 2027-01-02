import { ApiError } from "../api/client.js";
import { abortChat, getChatStatus, streamChat, streamSessionEvents, type InlineImage } from "../api/chat.js";
import { streamJobRun } from "../api/jobs.js";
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
import {
	RECONNECT_DELAYS_MS,
	bindOwnerFromStatusWithBackoff,
	hasPersistedTurnInSession,
	reloadCanonicalHistoryWithBackoff,
	terminalFromSnapshot,
} from "./chat-stream-recovery.js";
import { useNotebookStore } from "./notebook-store.js";
import { useSettingsStore } from "./settings-store.js";

const QUESTION_REPLAY_TIMEOUT_MS = 5_000;

/** A stream with no events for this long after a page resume is presumed dead. */
const STREAM_STALE_AFTER_RESUME_MS = 10_000;

type StreamControllerActions = Pick<
	ChatState,
	"send" | "runJobStream" | "resumeStream" | "cancel" | "detach" | "retry" | "reconnect" | "handleAppResume"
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
	let liveStreamConnection: { owner: ActiveStreamOwner; controller: AbortController } | null = null;
	let reconnectingOwner: ActiveStreamOwner | null = null;
	let cancellingOwner: ActiveStreamOwner | null = null;
	let ownerGeneration = 0;
	let suppressStreamEmits = false;
	/** Last time any stream envelope was applied; a stale value after a page
	 *  resume means the in-flight stream likely died while suspended. */
	let lastStreamActivityAt = 0;
	let wikiInvalidated = false;

	const owns = (owner: ActiveStreamOwner): boolean =>
		activeOwner === owner && activeOwner.generation === owner.generation;

	const bindOwnerFromStatus = async (owner: ActiveStreamOwner): Promise<boolean> => {
		const matched = await bindOwnerFromStatusWithBackoff(
			owner.sessionId,
			owner.clientRequestId,
			() => owns(owner),
		);
		if (!matched || !owns(owner)) return false;
		owner.turnId = matched.turnId;
		owner.baselineMessageCount = matched.baselineMessageCount;
		return true;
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

	const applyCanonicalSessionHistory = (
		sessionMessages: Awaited<ReturnType<typeof getSession>>["messages"],
	): void => {
		const history = attachLiveTraceToCanonicalHistory(withTraceMessages(sessionMessages), {
			steps: runtime.read("streamingTrace"),
			startedAt: runtime.read("streamingStartedAt"),
			finishedAt: runtime.read("streamingFinishedAt"),
		});
		runtime.commit({ messages: mergeCanonicalMessages(runtime.read("messages"), history) });
	};

	const reloadCanonicalHistory = async (
		owner: ActiveStreamOwner,
		finalMessageCount?: number,
		finalRevision?: string,
	): Promise<boolean> => {
		const messages = await reloadCanonicalHistoryWithBackoff({
			sessionId: owner.sessionId,
			finalMessageCount,
			finalRevision,
			shouldContinue: () => owns(owner),
		});
		if (!messages || !owns(owner)) return false;
		applyCanonicalSessionHistory(messages);
		return true;
	};

	const recoverAndFinalizeOwner = async (owner: ActiveStreamOwner, fallbackMessage: string): Promise<void> => {
		if (!owns(owner)) return;
		owner.controller.abort();
		try {
			const status = await getChatStatus(owner.sessionId);
			if (!owns(owner)) return;
			if (status.stream?.turnId === owner.turnId && status.stream?.clientRequestId === owner.clientRequestId) {
				owner.baselineMessageCount = status.stream.baselineMessageCount;
				const snapshotTerminal = terminalFromSnapshot(status.stream);
				if (snapshotTerminal) {
					if (snapshotTerminal.persisted) {
						const loaded = await reloadCanonicalHistory(
							owner,
							snapshotTerminal.finalMessageCount,
							snapshotTerminal.finalSessionRevision,
						);
						if (!owns(owner)) return;
						if (loaded) {
							finalizeOwner(owner);
							return;
						}
					} else {
						materializeTransientTurn(owner, fallbackMessage);
						finalizeOwner(owner);
						return;
					}
				}
			}
		} catch {
			// Fall back to canonical session inspection or transient finalization below.
		}
		if (!owns(owner)) return;
		try {
			const session = await getSession(owner.sessionId);
			if (!owns(owner)) return;
			if (hasPersistedTurnInSession(owner.baselineMessageCount, session)) {
				applyCanonicalSessionHistory(session.messages);
				finalizeOwner(owner);
				return;
			}
		} catch {
			// Keep transient assistant state if canonical history cannot be read right now.
		}
		if (!owns(owner)) return;
		materializeTransientTurn(owner, fallbackMessage);
		finalizeOwner(owner);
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

	const hasActiveStreamOrReconnect = (owner: ActiveStreamOwner): boolean =>
		liveStreamConnection?.owner === owner || reconnectingOwner === owner;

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
					if (!owner.turnId && !(await bindOwnerFromStatus(owner))) {
						await recoverAndFinalizeOwner(
							owner,
							owner.cancellationRequested ? "任务已停止" : "服务端任务状态已不可用",
						);
						return;
					}
					if (!owner.turnId || !owns(owner)) return;
					const status = await getChatStatus(owner.sessionId);
					if (!owns(owner) || owner.terminalEvent) return;
					if (!status.stream || status.stream.turnId !== owner.turnId || status.stream.clientRequestId !== owner.clientRequestId) {
						// Once a turnId was known, a missing or superseded stream means this turn
						// already ended on the server; recover history instead of wedging isSending.
						await recoverAndFinalizeOwner(
							owner,
							owner.cancellationRequested ? "任务已停止" : "服务端任务已结束",
						);
						return;
					}
					owner.baselineMessageCount = status.stream.baselineMessageCount;
					const snapshotTerminal = terminalFromSnapshot(status.stream);
					attemptController = new AbortController();
					owner.controller.abort();
					owner.controller = attemptController;
					try {
						liveStreamConnection = { owner, controller: attemptController };
						for await (const envelope of streamSessionEvents(owner.sessionId, owner.turnId, owner.lastAppliedEventId, attemptController.signal)) {
							await handleStreamEnvelope(owner, envelope);
						}
					} finally {
						if (liveStreamConnection?.controller === attemptController) liveStreamConnection = null;
					}
					if (!owns(owner) || attemptController.signal.aborted || owner.terminalEvent) return;
					if (snapshotTerminal) {
						await handleTerminal(owner, snapshotTerminal);
						return;
					}
					lastError = new Error("重连后事件流提前结束");
				} catch (error) {
					if (!owns(owner) || attemptController?.signal.aborted) return;
					if (error instanceof ApiError && error.status === 404) {
						await recoverAndFinalizeOwner(
							owner,
							owner.cancellationRequested ? "任务已停止" : "服务端任务已结束",
						);
						return;
					}
					lastError = error;
				}
			}
			if (owner.cancellationRequested) {
				await recoverAndFinalizeOwner(owner, "任务已停止");
				return;
			}
			failRecovery(owner, lastError, "实时连接恢复失败，请重新连接");
		} finally {
			if (reconnectingOwner === owner) reconnectingOwner = null;
		}
	};

	const cancelOwnedTurn = async (owner: ActiveStreamOwner): Promise<void> => {
		if (!owns(owner) || cancellingOwner === owner) return;
		cancellingOwner = owner;
		try {
			if (owner.terminalEvent) {
				await recoverAndFinalizeOwner(
					owner,
					owner.terminalEvent.type === "done"
						? "任务已完成"
						: (owner.terminalEvent.message ?? "任务已停止"),
				);
				return;
			}
			if (!owner.turnId) await bindOwnerFromStatus(owner);
			if (!owns(owner)) return;
			if (!owner.turnId) {
				await recoverAndFinalizeOwner(owner, "任务已停止");
				return;
			}
			await abortChat(owner.sessionId, owner.turnId);
			if (!owns(owner)) return;
			if (!hasActiveStreamOrReconnect(owner)) {
				// Reconnect already gave up so no SSE listener remains to deliver `aborted`.
				await recoverAndFinalizeOwner(owner, "任务已停止");
				return;
			}
			host.setStreamingActivity("正在等待任务停止");
			runtime.commit();
		} catch (err) {
			if (!owns(owner)) return;
			if ((err instanceof ApiError && err.status === 404) || !hasActiveStreamOrReconnect(owner)) {
				await recoverAndFinalizeOwner(
					owner,
					err instanceof ApiError && err.status === 404
						? "任务已停止"
						: err instanceof Error
							? err.message
							: "无法停止该任务",
				);
				return;
			}
			runtime.commit({
				canReconnect: true,
				streamingError: err instanceof Error ? err.message : "无法停止该任务",
			});
		} finally {
			if (cancellingOwner === owner) cancellingOwner = null;
		}
	};

	const runOwnedStream = async (params: {
		targetSessionId: string;
		prompt: string;
		images?: InlineImage[];
		attachments?: ChatAttachments;
		channel?: string;
		openStream: (clientRequestId: string, signal: AbortSignal) => AsyncGenerator<StreamEventEnvelope>;
		onEventEnvelope?: (envelope: StreamEventEnvelope) => void;
		rethrowPreStartError?: boolean;
	}): Promise<void> => {
		const {
			targetSessionId,
			prompt,
			images,
			attachments,
			channel,
			openStream,
			onEventEnvelope,
			rethrowPreStartError = false,
		} = params;
		host.setCurrentSessionContext(targetSessionId);
		if (runtime.pendingSendBySession.delete(targetSessionId)) {
			runtime.stage({ pendingBlockedSessionIds: new Set(runtime.pendingSendBySession.keys()) });
		}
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
				channel,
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
			baselineMessageCount: prevMessages.filter((message) => !message.transient).length,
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
			const stream = openStream(owner.clientRequestId, controller.signal);
			liveStreamConnection = { owner, controller };
			try {
				for await (const envelope of stream) {
					onEventEnvelope?.(envelope);
					await handleStreamEnvelope(owner, envelope);
				}
			} finally {
				if (liveStreamConnection?.controller === controller) liveStreamConnection = null;
			}
			// `readSSEStream` returns cleanly when aborted (e.g. superseded by
			// `handleAppResume -> reconnectOwner`), so check local `controller.signal`.
			if (owns(owner) && !controller.signal.aborted && !owner.terminalEvent) {
				await reconnectOwner(owner, new Error("实时连接提前结束"));
			}
		} catch (err) {
			if (!owns(owner) || controller.signal.aborted || owner.terminalEvent) return;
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
						pendingBlockedSessionIds: new Set(runtime.pendingSendBySession.keys()),
					});
					void runtime.get().refreshQueue();
					return;
				}
			}
			if (rethrowPreStartError && err instanceof ApiError && err.status >= 400 && err.status < 500) {
				activeOwner = null;
				host.resetTransientStreamState();
				runtime.commit({
					messages: prevMessages,
					isSending: false,
					canReconnect: false,
					isResumedStream: false,
					isRestoringQuestionTurn: false,
				});
				throw err;
			}
			const bound = await bindOwnerFromStatus(owner);
			if (!owns(owner)) return;
			if (!bound) {
				if (rethrowPreStartError) {
					activeOwner = null;
					host.resetTransientStreamState();
					runtime.commit({
						messages: prevMessages,
						isSending: false,
						canReconnect: false,
						isResumedStream: false,
						isRestoringQuestionTurn: false,
					});
					throw err;
				}
				const message = err instanceof Error ? err.message : "提交请求失败";
				materializeTransientTurn(owner, message);
				finalizeOwner(owner);
				return;
			}
			await reconnectOwner(owner, err);
		}
	};

	const actions: StreamControllerActions = {
		send: async (prompt, images, sessionIdOverride, attachments, options) => {
			if ((!prompt.trim() && !images?.length && !hasAttachmentFiles(attachments)) || runtime.get().isSending) return;
			const targetSessionId = sessionIdOverride === undefined
				? (runtime.getSessionsBridge()?.currentSessionId ?? null)
				: sessionIdOverride;
			const bridge = runtime.getSessionsBridge();
			// A late upload or question dismissal must never replace another session's visible stream.
			if (!targetSessionId || (bridge && bridge.currentSessionId !== targetSessionId)) return;
			await runOwnedStream({
				targetSessionId,
				prompt,
				images,
				attachments,
				openStream: (clientRequestId, signal) => options?.takeover || options?.disableGenerativeUi
					? streamChat(prompt, targetSessionId, clientRequestId, signal, images, attachments, options)
					: streamChat(prompt, targetSessionId, clientRequestId, signal, images, attachments),
			});
		},

		runJobStream: async ({ jobId, prompt, sessionId, occurrenceId, onEventEnvelope }) => {
			if (!sessionId || runtime.get().isSending) return;
			await runOwnedStream({
				targetSessionId: sessionId,
				prompt,
				channel: "scheduler",
				rethrowPreStartError: true,
				onEventEnvelope,
				openStream: (clientRequestId, signal) =>
					streamJobRun(jobId, sessionId, clientRequestId, signal, occurrenceId),
			});
		},

		resumeStream: async (sessionId, snapshot, historyMessages, options) => {
			if (runtime.get().isSending) return;
			const generationAtStart = ownerGeneration;
			const sessionAtStart = runtime.getCurrentSessionContext();
			const stream = snapshot ?? (await getChatStatus(sessionId)).stream;
			const currentContext = runtime.getCurrentSessionContext();
			if (!snapshot && (runtime.get().isSending || ownerGeneration !== generationAtStart || (sessionAtStart !== null && currentContext !== sessionAtStart && currentContext !== sessionId))) {
				return;
			}
			const expectedTurnId = options?.expectedTurnId;
			if (!stream || (expectedTurnId && stream.turnId !== expectedTurnId)) {
				if (expectedTurnId) {
					try {
						const session = await getSession(sessionId);
						const activeCtx = runtime.getCurrentSessionContext();
						if (runtime.get().isSending || ownerGeneration !== generationAtStart || (activeCtx !== null && activeCtx !== sessionId)) {
							return;
						}
						runtime.commit({
							isLoadingHistory: false,
							messages: withTraceMessages(session.messages),
						});
					} catch {
						// Best-effort history refresh.
					}
				}
				return;
			}
			const isTerminalStatus = stream.status === "completed" || stream.status === "aborted" || stream.status === "error";
			if (!isTerminalStatus && stream.status !== "queued" && stream.status !== "running") return;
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
				baselineMessageCount: stream.baselineMessageCount,
				controller,
				lastAppliedEventId: 0,
				replayUntilEventId: stream.lastEventId > 0 ? stream.lastEventId : undefined,
				cancellationRequested: stream.cancelRequested,
				phase: isTerminalStatus ? "reloading_history" : "reconnecting",
			};
			activeOwner = owner;
			lastStreamActivityAt = Date.now();
			const resumedMessages = buildResumedMessages(history, stream);
			// The status snapshot can already be parked on a question. Publishing
			// its prompt before replay mounts a processing row, then shifts the
			// viewport again when the trace and questionnaire arrive.
			let restoringQuestionTurn = false;
			if (!isTerminalStatus && stream.pendingQuestion && !runtime.answeredQuestionIds.has(stream.pendingQuestion.questionId) && owner.replayUntilEventId) {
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
				streamingStartedAt: stream.status === "running" || isTerminalStatus ? stream.startedAt ?? new Date().toISOString() : null,
				isSending: true,
				isResumedStream: true,
				isRestoringQuestionTurn: restoringQuestionTurn,
				streamingActivity: stream.status === "queued"
					? "等待执行"
					: isTerminalStatus
						? "正在恢复结果"
						: "正在恢复生成",
			});

			const snapshotTerminal = isTerminalStatus ? terminalFromSnapshot(stream) : null;
			if (isTerminalStatus && stream.lastEventId <= 0 && snapshotTerminal) {
				await handleTerminal(owner, snapshotTerminal);
				return;
			}

			try {
				liveStreamConnection = { owner, controller };
				try {
					for await (const envelope of streamSessionEvents(sessionId, stream.turnId, 0, controller.signal)) {
						await handleStreamEnvelope(owner, envelope);
					}
				} finally {
					if (liveStreamConnection?.controller === controller) liveStreamConnection = null;
				}
				if (owns(owner) && !controller.signal.aborted && !owner.terminalEvent) {
					if (snapshotTerminal) {
						await handleTerminal(owner, snapshotTerminal);
					} else {
						await reconnectOwner(owner, new Error("恢复连接提前结束"));
					}
				}
			} catch (err) {
				if (owns(owner) && !controller.signal.aborted && !owner.terminalEvent) {
					if (snapshotTerminal) {
						await handleTerminal(owner, snapshotTerminal);
					} else {
						await reconnectOwner(owner, err);
					}
				}
			} finally {
				// Only clear `replayUntilEventId` if this connection was not aborted
				// by a replacement reconnect stream that still needs to finish replay.
				if (owns(owner) && !controller.signal.aborted && owner.replayUntilEventId) {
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
