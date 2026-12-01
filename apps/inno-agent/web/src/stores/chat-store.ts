import { EventEmitter } from "./event-emitter.js";
import { ApiError } from "../api/client.js";
import { streamChat, abortChat, getChatStatus, getChatQueue, streamSessionEvents, submitChatQuestion, submitChatPermission, type ChatQueueItem } from "../api/chat.js";
import { stopJobRun } from "../api/jobs.js";
import { getSession } from "../api/sessions.js";
import type { InlineImage } from "../api/chat.js";
import type { ChatAttachments, ChatMessage, ChatStreamEvent, ChatToolRecord, ChatTraceStep, PendingPermission, PendingQuestion, PermissionDecisionKind, QuestionnaireResult, StreamEventEnvelope, StreamSnapshot, WorkspaceFileChange } from "../types/chat.js";
import { notebookStore } from "./notebook-store.js";
import { appStore } from "./app-store.js";
import { workspaceStore, type StreamingWorkspacePreview } from "./workspace-store.js";
import { ensureWindowForPanel } from "./window-expansion.js";
import { applyChatTraceEvent, finalizeTraceSteps, traceStepsFromEvents, traceTerminalState } from "../utils/chat-trace.js";
import type { JobRunStreamEvent } from "../types/jobs.js";
import { restoredQuestionPrompt } from "../utils/questionnaire.js";
import { skillMessageFromContent } from "../utils/skill-message-collapse.js";
import { isOfficePreviewAsset, officeFileType } from "../utils/office-deliverables.js";
import {
	compactToolPayload,
	delay,
	extractToolContent,
	extractToolFilePath,
	fileToolActionLabel,
	fileToolExecutionLabel,
	isFileWritingTool,
	languageFromPath,
	mutatesWiki,
	pickOpenableWorkspaceChange,
} from "../utils/chat-tool-stream.js";

function valuesStructurallyEqual(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		for (let i = 0; i < a.length; i += 1) {
			if (!valuesStructurallyEqual(a[i], b[i])) return false;
		}
		return true;
	}
	const aRecord = a as Record<string, unknown>;
	const bRecord = b as Record<string, unknown>;
	const aKeys = Object.keys(aRecord);
	const bKeys = Object.keys(bRecord);
	if (aKeys.length !== bKeys.length) return false;
	for (const key of aKeys) {
		if (!Object.prototype.hasOwnProperty.call(bRecord, key)) return false;
		if (!valuesStructurallyEqual(aRecord[key], bRecord[key])) return false;
	}
	return true;
}

/**
 * Reuse unchanged canonical message object references across end-of-turn
 * reloads so React.memo on settled history rows stays intact instead of
 * re-rendering the entire conversation after every reply.
 */
function isSettledCanonicalMessage(message: ChatMessage | undefined): message is ChatMessage {
	return Boolean(message) && !message!.transient && message!.complete !== false;
}

function mergeCanonicalMessages(previous: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
	const byEntryId = new Map<string, ChatMessage>();
	for (const message of previous) {
		if (isSettledCanonicalMessage(message) && message.entryId) {
			byEntryId.set(message.entryId, message);
		}
	}
	return incoming.map((message, index) => {
		const prevAtIndex = previous[index];
		const candidate = message.entryId
			? byEntryId.get(message.entryId)
			: (isSettledCanonicalMessage(prevAtIndex) ? prevAtIndex : undefined);
		const inheritedRenderKey = candidate?.renderKey
			?? (prevAtIndex?.renderKey && prevAtIndex.transient && prevAtIndex.role === message.role
				? prevAtIndex.renderKey
				: undefined);
		const normalized: ChatMessage = {
			...message,
			...(inheritedRenderKey ? { renderKey: inheritedRenderKey } : {}),
			complete: true,
			transient: false,
		};
		if (candidate && valuesStructurallyEqual({ ...candidate, complete: true, transient: false }, normalized)) {
			return candidate;
		}
		return normalized;
	});
}

function hasAttachmentFiles(attachments?: ChatAttachments): boolean {
	return Boolean(attachments && (attachments.bindings.some((binding) => binding.files.length > 0) || attachments.loose.length > 0));
}

/**
 * The user message "regenerate" would re-send for a cold-loaded session.
 * Only the most recent user turn qualifies, and only when the history alone
 * can replay it: channel/scheduler turns, image uploads and file-attachment
 * turns all carry context that is lost on reload, so they stay non-retryable.
 */
function lastRetryableUserMessage(messages: ChatMessage[]): ChatMessage | undefined {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message?.role !== "user") continue;
		if (message.channel && message.channel !== "web") return undefined;
		if (message.images?.length) return undefined;
		if (hasAttachmentFiles(message.attachments)) return undefined;
		if (!message.content.trim()) return undefined;
		return message;
	}
	return undefined;
}

function createClientRequestId(): string {
	try {
		if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
	} catch {
		// randomUUID is unavailable in some non-secure or embedded browser contexts.
	}

	const bytes = new Uint8Array(16);
	try {
		if (typeof globalThis.crypto?.getRandomValues === "function") globalThis.crypto.getRandomValues(bytes);
		else throw new Error("Web Crypto unavailable");
	} catch {
		for (let index = 0; index < bytes.length; index++) bytes[index] = Math.floor(Math.random() * 256);
	}
	bytes[6] = (bytes[6] & 0x0f) | 0x40;
	bytes[8] = (bytes[8] & 0x3f) | 0x80;
	const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

type StreamingTarget = "chat" | "workspace";

// Flush interval for streaming text/thinking updates. 40ms (~25fps) is the
// floor for motion to read as continuous rather than stepped; rendering cost
// per flush is bounded by the block-split in StreamingBubbles (only the
// incomplete tail re-parses), so a faster cadence is affordable.
const STREAM_CHANGE_INTERVAL_MS = 40;

type StreamingPreviewPatch = Partial<Pick<StreamingWorkspacePreview, "title" | "path" | "language" | "content" | "status" | "stage">>;

interface ChatStoreEvents {
	change: void;
}

interface ActiveStreamOwner {
	resumed?: boolean;
	sessionId: string;
	clientRequestId: string;
	turnId: string | null;
	generation: number;
	controller: AbortController;
	lastAppliedEventId: number;
	/** Suppress per-event React notifications while catching up through
	 *  already-buffered historical events on stream resume. */
	replayUntilEventId?: number;
	questionReplay?: { messages: ChatMessage[]; timeout: ReturnType<typeof setTimeout> };
	cancellationRequested: boolean;
	terminalEvent?: TerminalChatStreamEvent;
	phase: "submitting" | "streaming" | "cancelling" | "reconnecting" | "reloading_history";
}

type TerminalChatStreamEvent = Extract<ChatStreamEvent, { type: "done" | "error" | "aborted" }>;

const QUESTION_REPLAY_TIMEOUT_MS = 5_000;
const RECONNECT_DELAYS_MS = [250, 500, 1_000, 2_000] as const;

/** A stream with no events for this long after a page resume is presumed dead. */
const STREAM_STALE_AFTER_RESUME_MS = 10_000;

/**
 * Minimal interface `chat-store` needs from `sessions-store`, registered at
 * module initialization by `sessions-store.ts` to keep store dependencies acyclic.
 */
export interface SessionsStoreBridge {
	readonly currentSessionId: string | null;
	deleteSession?(id: string): Promise<void>;
	refreshUntilTopic?(sessionId: string): Promise<void>;
	clearPendingQuestionFlag?(sessionId: string): void;
}

let sessionsBridge: SessionsStoreBridge | null = null;

export function registerSessionsStoreBridge(bridge: SessionsStoreBridge): void {
	sessionsBridge = bridge;
}

export class ChatStoreImpl extends EventEmitter<ChatStoreEvents> {
	messages: ChatMessage[] = [];
	isSending = false;
	/** Set while fetching persisted history for a session. */
	isLoadingHistory = false;
	streamingText = "";
	streamingThinking = "";
	/** Ordered logical process rows for the in-flight PI turn. */
	streamingTrace: ChatTraceStep[] = [];
	streamingStartedAt: string | null = null;
	streamingFinishedAt: string | null = null;
	streamingTarget: StreamingTarget = "chat";
	streamingActivity = "";
	streamingActivityDetail = "";
	/** Backend/model error for the in-flight turn, surfaced in the UI (collapsible). */
	streamingError = "";
	/** Active tool calls in progress */
	activeTools: ChatToolRecord[] = [];
	completedTools: ChatToolRecord[] = [];
	/** Last user prompt sent, kept so users can Retry. */
	lastUserPrompt: string | null = null;
	/** Images from the last send, kept so users can Retry. */
	lastImages: InlineImage[] | undefined = undefined;
	/** Pending question from agent's ask_user_question tool */
	pendingQuestion: PendingQuestion | null = null;
	/** Question IDs the user has already answered. Suppresses stale replays
	 *  (backend may re-push a question event before the answer POST lands) and
	 *  guards restored cards against reappearing from a stale cache. */
	private answeredQuestionIds = new Set<string>();
	/** Pending permission ask from pi-permission-system's gate (web approval card). */
	pendingPermission: PendingPermission | null = null;
	/** Permission request IDs the user already decided. Suppresses stale replays. */
	private answeredPermissionIds = new Set<string>();
	/** Tool calls swapped to a completed questionnaire card before the answer
	 *  POST returned. tool_end removes the id; a submit failure may only roll
	 *  the card back while the id is still here — once tool_end landed, the
	 *  server already consumed the answer and restoring the editable card
	 *  would resurrect a resolved question. */
	private optimisticQuestionToolIds = new Set<string>();
	canReconnect = false;
	/** Set when another session's turn is holding the shared queue (either
	 *  actively streaming while this turn is queued, or parked on a question
	 *  card awaiting explicit takeover confirmation). */
	queueBlocker: { sessionId: string; turnId: string; questionPending: boolean } | null = null;
	/** True when a previously parked blocker has finished on its own (e.g. user
	 *  answered it and came back), so the pending message can be sent directly. */
	blockerResolved = false;
	/** Snapshot of all active turns across sessions, for rendering the queue bar. */
	chatQueue: ChatQueueItem[] = [];
	backgroundCompletedSessionIds: ReadonlySet<string> = new Set();
	private latestCompletedTurns = new Map<string, string>();
	private seenCompletedTurns = new Map<string, string>();
	private queueRefreshId = 0;
	private pendingSendBySession = new Map<string, {
		prompt: string;
		images?: InlineImage[];
		sessionId: string;
		attachments?: ChatAttachments;
		blocking: { sessionId: string; turnId: string; questionPending: boolean };
		message: ChatMessage;
	}>();
	/** Live manual job run — same trace rendering as a chat turn, but a separate
	 *  namespace so it never fights (or locks) an active chat stream. */
	jobStreaming = false;
	jobStreamSessionId: string | null = null;
	jobStreamTrace: ChatTraceStep[] = [];
	jobStreamText = "";
	jobStreamStartedAt: string | null = null;
	jobStreamError = "";
	private jobUserMessageId: string | null = null;
	private wikiInvalidated = false;
	private streamChangeTimer: ReturnType<typeof setTimeout> | null = null;
	private suppressStreamEmits = false;
	private workspacePreviewId: string | null = null;
	private fileToolPaths = new Map<string, string>();
	private fileToolArgText = new Map<string, string>();
	private completedFileToolIds = new Set<string>();
	private previewChangeTimer: ReturnType<typeof setTimeout> | null = null;
	private pendingPreviewUpdate: { id: string; patch: StreamingPreviewPatch } | null = null;
	private activeOwner: ActiveStreamOwner | null = null;
	private ownerGeneration = 0;
	private currentSessionContext: string | null = null;
	/** Last time any stream envelope was applied; a stale value after a page
	 *  resume means the in-flight stream likely died while suspended. */
	private lastStreamActivityAt = 0;
	private retryInputBySession = new Map<string, { prompt: string; images?: InlineImage[]; attachments?: ChatAttachments }>();

	/** True only while the active turn is waiting behind a blocker or queued in chatQueue. */
	get isCurrentTurnQueued(): boolean {
		if (this.streamingStartedAt !== null) return false;
		if (this.queueBlocker !== null) return true;
		const sessionId = this.activeOwner?.sessionId ?? this.currentSessionContext ?? sessionsBridge?.currentSessionId ?? null;
		if (!sessionId) return false;
		return this.chatQueue.some((item) => item.sessionId === sessionId && item.status === "queued");
	}

	bindSessionsBridge(bridge: SessionsStoreBridge): void {
		sessionsBridge = bridge;
	}

	async send(prompt: string, images?: InlineImage[], sessionIdOverride?: string | null, attachments?: ChatAttachments, options?: { takeover?: boolean }): Promise<void> {
		if ((!prompt.trim() && !images?.length && !hasAttachmentFiles(attachments)) || this.isSending) return;
		const targetSessionId = sessionIdOverride === undefined
			? (sessionsBridge?.currentSessionId ?? null)
			: sessionIdOverride;
		if (!targetSessionId || this.isSending) return;

		this.currentSessionContext = targetSessionId;
		this.queueBlocker = null;
		this.blockerResolved = false;
		this.pendingSendBySession.delete(targetSessionId);
		this.retryInputBySession.set(targetSessionId, { prompt, images, attachments });
		this.lastUserPrompt = prompt;
		this.lastImages = images;
		const clientRequestId = createClientRequestId();
		this.messages = [...this.messages, {
			role: "user",
			content: prompt,
			timestamp: Date.now(),
			renderKey: `client:${clientRequestId}`,
			images: images?.map(({ data, mimeType }) => ({
				previewUrl: `data:${mimeType};base64,${data}`,
				mimeType,
			})),
			attachments,
			transient: true,
			complete: false,
		}];
		this.resetTransientStreamState();
		this.isSending = true;
		this.setStreamingActivity("等待执行");
		this.wikiInvalidated = false;
		const controller = new AbortController();
		const owner: ActiveStreamOwner = {
			sessionId: targetSessionId,
			clientRequestId,
			turnId: null,
			generation: ++this.ownerGeneration,
			controller,
			lastAppliedEventId: 0,
			cancellationRequested: false,
			phase: "submitting",
		};
		this.activeOwner = owner;
		this.lastStreamActivityAt = Date.now();
		this.emit("change", undefined);

		try {
			const stream = options?.takeover
				? streamChat(prompt, targetSessionId, owner.clientRequestId, controller.signal, images, attachments, options)
				: streamChat(prompt, targetSessionId, owner.clientRequestId, controller.signal, images, attachments);
			for await (const envelope of stream) {
				await this._handleStreamEnvelope(owner, envelope);
			}
			if (this.owns(owner) && !owner.terminalEvent) {
				await this.reconnectOwner(owner, new Error("实时连接提前结束"));
			}
		} catch (err) {
			if (!this.owns(owner) || owner.controller.signal.aborted || owner.terminalEvent) return;
			if (err instanceof ApiError && err.status === 409 && err.data?.error === "session_busy") {
				const blocking = err.data.blocking as { sessionId?: string; turnId?: string; questionPending?: boolean } | undefined;
				if (blocking?.sessionId && blocking.turnId) {
					// Keep the user's optimistic message visible in this session and
					// persist it per-session so navigating away to check/answer the
					// blocking session and returning does not blank out this chat.
					const optimisticMsg = this.messages[this.messages.length - 1];
					const blockerInfo = {
						sessionId: blocking.sessionId,
						turnId: blocking.turnId,
						questionPending: blocking.questionPending === true,
					};
					this.activeOwner = null;
					this.isSending = false;
					this.canReconnect = false;
					this.resetTransientStreamState();
					this.queueBlocker = blockerInfo;
					this.blockerResolved = false;
					if (optimisticMsg && optimisticMsg.role === "user") {
						this.pendingSendBySession.set(targetSessionId, {
							prompt,
							images,
							sessionId: targetSessionId,
							attachments,
							blocking: blockerInfo,
							message: optimisticMsg,
						});
					}
					this.emit("change", undefined);
					void this.refreshQueue();
					return;
				}
			}
			const bound = await this.bindOwnerFromStatus(owner);
			if (!this.owns(owner)) return;
			if (!bound) {
				const message = err instanceof Error ? err.message : "提交请求失败";
				this.materializeTransientTurn(owner, message);
				this.finalizeOwner(owner);
				return;
			}
			await this.reconnectOwner(owner, err);
		}
	}

	/** Start the live trace for a manual job run in the given conversation. */
	beginJobStream(sessionId: string): void {
		if (!sessionId || this.currentSessionContext !== sessionId) return;
		this.jobStreaming = true;
		this.jobStreamSessionId = sessionId;
		this.jobStreamController = new AbortController();
		this.jobStreamTrace = [];
		this.jobStreamText = "";
		this.jobStreamStartedAt = new Date().toISOString();
		this.jobStreamError = "";
		this.emit("change", undefined);
	}

	/** Abort signal of the live job run, consumed by the SSE reader. */
	get jobStreamSignal(): AbortSignal | null {
		return this.jobStreamController?.signal ?? null;
	}

	/** Stop button for a live job run: close the SSE stream and tell the
	 *  server to abort the in-flight prompt. */
	cancelJobStream(): void {
		const sessionId = this.jobStreamSessionId;
		this.jobStreamController?.abort();
		if (sessionId) {
			void stopJobRun(sessionId).catch(() => {});
		}
	}

	/** Whether the live job run belongs to the conversation being viewed. */
	get jobStreamInCurrentSession(): boolean {
		return this.jobStreamSessionId !== null && this.jobStreamSessionId === this.currentSessionContext;
	}

	private jobStreamController: AbortController | null = null;

	/** Feed one job-run SSE event into the live trace with the same reducer a
	 *  normal chat turn uses, so the process timeline is identical. */
	applyJobStreamEvent(event: JobRunStreamEvent): void {
		if (!this.jobStreaming) return;
		if (event.type === "job_state" || event.type === "job_result") return;
		// The shared reducer types tool_end.result/isError and error.persisted as
		// required — the job SSE keeps them optional, so normalize first.
		const chatEvent: ChatStreamEvent | null = event.type === "tool_end"
			? { type: "tool_end", toolCallId: event.toolCallId, toolName: event.toolName, result: event.result, isError: event.isError === true }
			: event.type === "error"
				? { type: "error", message: event.message, persisted: false }
				: event;
		this.jobStreamTrace = applyChatTraceEvent(this.jobStreamTrace, chatEvent, new Date().toISOString());
		if (event.type === "text_delta") this.jobStreamText += event.delta;
		else if (event.type === "error") {
			this.jobStreamError = this.jobStreamError ? `${this.jobStreamError}\n${event.message}` : event.message;
		}
		// ask_user_question parks the run — surface the same dialog card a chat
		// turn would show, scoped to the run turn so the answer routes back.
		else if (event.type === "question") {
			this.pendingQuestion = {
				questionId: event.questionId,
				params: event.params,
				sessionId: this.jobStreamSessionId ?? undefined,
				turnId: event.turnId,
			};
		} else if (event.type === "question_resolved") {
			if (this.pendingQuestion?.questionId === event.questionId) this.pendingQuestion = null;
		}
		// A permission gate parks the run the same way — surface the approval
		// card, scoped to the run turn so the decision routes back.
		else if (event.type === "permission_request") {
			if (!this.answeredPermissionIds.has(event.requestId)) {
				this.pendingPermission = {
					requestId: event.requestId,
					source: event.source ?? "tool_call",
					surface: event.surface ?? null,
					value: event.value ?? null,
					toolName: event.toolName ?? null,
					command: event.command ?? null,
					path: event.path ?? null,
					agentName: event.agentName ?? null,
					forwardedFrom: event.forwardedFrom ?? null,
					preview: event.preview ?? null,
					sessionId: this.jobStreamSessionId ?? undefined,
					turnId: event.turnId,
				};
			}
		} else if (event.type === "permission_resolved") {
			if (this.pendingPermission?.requestId === event.requestId) this.pendingPermission = null;
		}
		this.scheduleStreamChange();
	}

	/** Show the job prompt as the user turn of the run conversation right away
	 *  (the server persists the same turn; history reload converges later).
	 *  Returns the message id so a raced-out run can roll the bubble back. */
	appendJobUserMessage(sessionId: string, content: string): string | null {
		const trimmed = content.trim();
		if (!sessionId || !trimmed || this.currentSessionContext !== sessionId) return null;
		const messageId = `job-user:${createClientRequestId()}`;
		this.messages = [...this.messages, {
			role: "user",
			content,
			timestamp: Date.now(),
			channel: "scheduler",
			turnId: messageId,
			transient: true,
			complete: false,
		}];
		this.jobUserMessageId = messageId;
		this.emit("change", undefined);
		return messageId;
	}

	/** Silent bail-out for a run that lost a race with the server (slot
	 *  already settled): remove the optimistic user bubble and leave — no
	 *  result message, no error, nothing. */
	discardJobStream(): void {
		this.flushStreamChange();
		this.jobStreaming = false;
		const messageId = this.jobUserMessageId;
		const sessionId = this.jobStreamSessionId;
		this.jobStreamSessionId = null;
		this.jobStreamController = null;
		this.jobStreamTrace = [];
		this.jobStreamText = "";
		this.jobStreamError = "";
		// Question/permission state is shared with normal chat turns — only
		// clear cards that belong to this job run's session.
		if (this.pendingQuestion?.sessionId === sessionId) this.pendingQuestion = null;
		if (this.pendingPermission?.sessionId === sessionId) this.pendingPermission = null;
		this.jobUserMessageId = null;
		if (!messageId) return;
		const index = this.messages.findIndex((message) => message.turnId === messageId && message.transient);
		if (index < 0) return;
		this.messages = [...this.messages.slice(0, index), ...this.messages.slice(index + 1)];
		this.emit("change", undefined);
	}

	/** Common tail of the job-run paths: clear the live namespace and append
	 *  the settled assistant record, keeping the finalized process timeline so
	 *  the run history renders exactly like it did while streaming. */
	private appendSettledJobMessage(
		jobId: string,
		content: string,
		trace: ChatTraceStep[],
		piStopReason: "stop" | "aborted",
	): void {
		const sessionId = this.jobStreamSessionId;
		const startedAt = this.jobStreamStartedAt;
		this.jobStreamSessionId = null;
		this.jobStreamController = null;
		this.jobStreamTrace = [];
		this.jobStreamText = "";
		this.jobStreamError = "";
		// Question/permission state is shared with normal chat turns — only
		// clear cards that belong to this job run's session.
		if (this.pendingQuestion?.sessionId === sessionId) this.pendingQuestion = null;
		if (this.pendingPermission?.sessionId === sessionId) this.pendingPermission = null;
		// The settled record belongs to the run's conversation only — never to
		// whatever other session the user may be viewing by then.
		if (!sessionId || sessionId !== this.currentSessionContext) return;
		this.messages = [...this.messages, {
			role: "assistant",
			content,
			timestamp: Date.now(),
			channel: "scheduler",
			turnId: `job:${jobId}:${createClientRequestId()}`,
			trace,
			traceStartedAt: startedAt ?? undefined,
			traceFinishedAt: new Date().toISOString(),
			stopReason: piStopReason,
			transient: false,
			complete: true,
		}];
		this.emit("change", undefined);
	}

	/** Stop path: keep the live process timeline as a settled record (tool
	 *  rows + partial answer) instead of collapsing it into plain text. */
	settleJobStreamStopped(jobId: string, stoppedLabel: string): void {
		this.flushStreamChange();
		this.jobStreaming = false;
		const text = this.jobStreamText.trim();
		const trace = applyChatTraceEvent(
			this.jobStreamTrace,
			{ type: "aborted", message: stoppedLabel, persisted: false },
			new Date().toISOString(),
		);
		this.appendSettledJobMessage(jobId, text || stoppedLabel, trace, "aborted");
	}

	/** Swap the live job trace for the settled result message. The finalized
	 *  timeline travels with the message so the run stays inspectable. */
	settleJobStream(jobId: string, content: string): void {
		this.flushStreamChange();
		this.jobStreaming = false;
		const trace = finalizeTraceSteps(this.jobStreamTrace);
		this.appendSettledJobMessage(jobId, content, trace, "stop");
	}

	/**
	 * Abort the in-flight stream. Called when user clicks the stop button —
	 * the only path that actually stops the backend task.
	 */
	cancel(): void {
		const owner = this.activeOwner;
		if (!owner) return;
		owner.cancellationRequested = true;
		owner.phase = "cancelling";
		this.canReconnect = false;
		this.setStreamingActivity("正在取消");
		this.emit("change", undefined);
		void this.cancelOwnedTurn(owner);
	}

	/**
	 * Detach from the current stream without stopping the backend task.
	 * Used when the user navigates to a different session.
	 */
	detach(): void {
		if (this.activeOwner?.questionReplay) clearTimeout(this.activeOwner.questionReplay.timeout);
		this.activeOwner?.controller.abort();
		this.activeOwner = null;
		this.ownerGeneration++;
		this.isSending = false;
		this.canReconnect = false;
		this.queueBlocker = null;
		this.blockerResolved = false;
		this.currentSessionContext = null;
		this.lastUserPrompt = null;
		this.lastImages = undefined;
		this.resetTransientStreamState();
		this.emit("change", undefined);
	}

	hasPendingBlockedSend(sessionId: string): boolean {
		return this.pendingSendBySession.has(sessionId);
	}

	acknowledgeSessionCompletion(sessionId: string, turnId = this.latestCompletedTurns.get(sessionId)): void {
		if (turnId) this.seenCompletedTurns.set(sessionId, turnId);
		if (!this.backgroundCompletedSessionIds.has(sessionId)) return;
		const remaining = new Set(this.backgroundCompletedSessionIds);
		remaining.delete(sessionId);
		this.backgroundCompletedSessionIds = remaining;
		this.emit("change", undefined);
	}

	async refreshQueue(): Promise<void> {
		if (typeof getChatQueue !== "function") return;
		const refreshId = ++this.queueRefreshId;
		try {
			const res = await getChatQueue();
			if (refreshId !== this.queueRefreshId) return;
			const active = Array.isArray(res?.active) ? res.active : [];
			const queueChanged = active.length !== this.chatQueue.length || active.some((item, index) => {
				const previous = this.chatQueue[index];
				return item.sessionId !== previous.sessionId || item.turnId !== previous.turnId || item.status !== previous.status
					|| item.questionPending !== previous.questionPending || item.promptPreview !== previous.promptPreview || item.createdAt !== previous.createdAt;
			});
			if (queueChanged) this.chatQueue = active;
			const blockerResolved = Boolean(this.queueBlocker && this.currentSessionContext && this.pendingSendBySession.has(this.currentSessionContext)
				&& !active.some((item) => item.turnId === this.queueBlocker?.turnId));
			const blockerChanged = blockerResolved !== this.blockerResolved;
			this.blockerResolved = blockerResolved;

			// The active queue drops aborted and failed turns as well. Only the
			// registry's confirmed completions can produce a success badge.
			this.latestCompletedTurns = new Map((res.completed ?? []).map(({ sessionId, turnId }) => [sessionId, turnId]));
			const completed = new Set(this.backgroundCompletedSessionIds);
			for (const { sessionId } of active) completed.delete(sessionId);
			for (const [sessionId, turnId] of this.latestCompletedTurns) {
				if (sessionId === sessionsBridge?.currentSessionId) this.seenCompletedTurns.set(sessionId, turnId);
				if (this.seenCompletedTurns.get(sessionId) === turnId) completed.delete(sessionId);
				else completed.add(sessionId);
			}
			const completionChanged = completed.size !== this.backgroundCompletedSessionIds.size
				|| [...completed].some((id) => !this.backgroundCompletedSessionIds.has(id));
			if (completionChanged) this.backgroundCompletedSessionIds = completed;
			if (queueChanged || blockerChanged || completionChanged) this.emit("change", undefined);
		} catch {
			// Ignore transient queue polling failures.
		}
	}

	async takeoverQueueBlocker(): Promise<void> {
		const blocker = this.queueBlocker;
		const sessionId = this.currentSessionContext;
		const pending = sessionId ? this.pendingSendBySession.get(sessionId) : undefined;
		if (!blocker && !pending) return;
		const shouldAbortBlocker = Boolean(blocker) && !this.blockerResolved;
		this.queueBlocker = null;
		this.blockerResolved = false;
		if (sessionId) this.pendingSendBySession.delete(sessionId);
		if (pending) {
			// Remove the held optimistic bubble before send() appends a fresh one.
			const last = this.messages[this.messages.length - 1];
			if (last === pending.message || (last?.role === "user" && last.transient && last.content === pending.prompt)) {
				this.messages = this.messages.slice(0, -1);
			}
		}
		this.emit("change", undefined);
		if (shouldAbortBlocker && blocker) {
			try {
				await abortChat(blocker.sessionId, blocker.turnId);
				for (let attempt = 0; attempt < 12; attempt++) {
					const status = await getChatStatus(blocker.sessionId).catch(() => null);
					const state = status?.stream?.status;
					if (!state || !["queued", "running"].includes(state)) break;
					await delay(250);
				}
			} catch {
				// The blocking turn may have already ended.
			}
		}
		if (pending) {
			await this.send(pending.prompt, pending.images, pending.sessionId, pending.attachments, { takeover: true });
		} else {
			void this.refreshQueue();
		}
	}

	cancelPendingBlockedSend(): void {
		const sessionId = this.currentSessionContext;
		const pending = sessionId ? this.pendingSendBySession.get(sessionId) : undefined;
		if (sessionId) this.pendingSendBySession.delete(sessionId);
		if (pending) {
			const last = this.messages[this.messages.length - 1];
			if (last === pending.message || (last?.role === "user" && last.transient && last.content === pending.prompt)) {
				this.messages = this.messages.slice(0, -1);
			}
		}
		this.queueBlocker = null;
		this.blockerResolved = false;
		const isEmptyDraftSession = Boolean(sessionId && this.messages.length === 0);
		this.emit("change", undefined);
		// If this was a freshly created empty session whose only message was
		// cancelled before sending, remove the empty session and return to welcome.
		if (isEmptyDraftSession && sessionId) {
			void sessionsBridge?.deleteSession?.(sessionId).catch(() => {});
		}
	}

	dismissQueueBlocker(): void {
		const sessionId = this.currentSessionContext;
		if (sessionId && this.pendingSendBySession.has(sessionId)) {
			this.cancelPendingBlockedSend();
			return;
		}
		this.queueBlocker = null;
		this.blockerResolved = false;
		this.emit("change", undefined);
	}

	private async cancelOwnedTurn(owner: ActiveStreamOwner): Promise<void> {
		try {
			if (!owner.turnId) await this.bindOwnerFromStatus(owner);
			if (!this.owns(owner)) return;
			if (!owner.turnId) throw new Error("尚未确认服务端任务，请重试停止操作");
			await abortChat(owner.sessionId, owner.turnId);
			if (!this.owns(owner)) return;
			this.setStreamingActivity("正在等待任务停止");
			this.emit("change", undefined);
		} catch (err) {
			if (this.owns(owner)) {
				this.canReconnect = true;
				this.streamingError = err instanceof Error ? err.message : "无法停止该任务";
				this.emit("change", undefined);
			}
		}
	}

	get isResumedStream(): boolean {
		return this.activeOwner?.resumed === true;
	}

	get isRestoringQuestionTurn(): boolean {
		return Boolean(this.activeOwner?.questionReplay);
	}

	/**
	 * Reconnect to an in-progress session's backend event stream.
	 * Replays history and continues receiving live events.
	 */
	async resumeStream(sessionId: string, snapshot?: StreamSnapshot, historyMessages?: ChatMessage[]): Promise<void> {
		if (this.isSending) return;
		const stream = snapshot ?? (await getChatStatus(sessionId)).stream;
		if (!stream || !["queued", "running"].includes(stream.status)) return;
		if (!Number.isInteger(stream.baselineMessageCount) || stream.baselineMessageCount < 0) {
			this.streamingError = "该任务缺少恢复基线，无法安全恢复实时内容";
			this.emit("change", undefined);
			return;
		}
		const history = historyMessages ? this.withTraceMessages(historyMessages) : this.messages;
		if (historyMessages) this.isLoadingHistory = false;
		this.currentSessionContext = sessionId;
		this.resetTransientStreamState();
		this.streamingStartedAt = stream.status === "running" ? stream.startedAt ?? new Date().toISOString() : null;
		this.isSending = true;
		this.streamingActivity = stream.status === "queued" ? "等待执行" : "正在恢复生成";
		const controller = new AbortController();
		const owner: ActiveStreamOwner = {
			resumed: true,
			sessionId,
			clientRequestId: stream.clientRequestId,
			turnId: stream.turnId,
			generation: ++this.ownerGeneration,
			controller,
			lastAppliedEventId: 0,
			replayUntilEventId: stream.lastEventId > 0 ? stream.lastEventId : undefined,
			cancellationRequested: stream.cancelRequested,
			phase: "reconnecting",
		};
		this.activeOwner = owner;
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
				transient: true,
				complete: false,
			},
		];
		// The status snapshot can already be parked on a question. Publishing
		// its prompt before replay mounts a processing row, then shifts the
		// viewport again when the trace and questionnaire arrive.
		if (stream.pendingQuestion && !this.answeredQuestionIds.has(stream.pendingQuestion.questionId) && owner.replayUntilEventId) {
			owner.questionReplay = {
				messages: resumedMessages,
				timeout: setTimeout(() => {
					if (!this.owns(owner)) return;
					this.publishResumedQuestionTurn(owner);
					this.flushStreamChange();
				}, QUESTION_REPLAY_TIMEOUT_MS),
			};
		} else {
			this.messages = resumedMessages;
		}
		this.emit("change", undefined);

		try {
			for await (const envelope of streamSessionEvents(sessionId, stream.turnId, 0, controller.signal)) {
				await this._handleStreamEnvelope(owner, envelope);
			}
			if (this.owns(owner) && !owner.terminalEvent) {
				await this.reconnectOwner(owner, new Error("恢复连接提前结束"));
			}
		} catch (err) {
			if (this.owns(owner) && !controller.signal.aborted && !owner.terminalEvent) {
				await this.reconnectOwner(owner, err);
			}
		} finally {
			if (this.owns(owner) && owner.replayUntilEventId) {
				owner.replayUntilEventId = undefined;
				this.publishResumedQuestionTurn(owner);
				this.flushStreamChange();
			}
		}
	}

	/** Re-send the last user prompt. No-op while a send is in flight. */
	async retry(): Promise<void> {
		if (this.isSending || !this.currentSessionContext) return;
		const input = this.retryInputBySession.get(this.currentSessionContext);
		if (!input) return;
		await this.send(input.prompt, input.images, undefined, input.attachments);
	}

	/** Retry a failed event reconnect or final-history confirmation. */
	async reconnect(): Promise<void> {
		const owner = this.activeOwner;
		if (!owner || !this.canReconnect) return;
		this.canReconnect = false;
		this.streamingError = "";
		if (owner.terminalEvent) {
			await this.handleTerminal(owner, owner.terminalEvent);
		} else {
			await this.reconnectOwner(owner, new Error("用户请求重新连接"));
		}
	}

	/**
	 * Re-arm stream recovery when a backgrounded page returns to the foreground.
	 * Mobile browsers suspend timers and kill in-flight fetch streams while
	 * hidden, and the short reconnect backoff is usually exhausted before the OS
	 * wakes the network stack — leaving recovery to a manual tap. On resume we
	 * either retry an already-failed recovery, or proactively restart a stream
	 * that has gone stale. Event application is idempotent (eventId dedupe in
	 * _handleStreamEnvelope), so racing a still-alive stream cannot double-apply.
	 */
	async handleAppResume(): Promise<void> {
		const owner = this.activeOwner;
		if (!owner) return;
		if (this.canReconnect) {
			await this.reconnect();
			return;
		}
		if (owner.terminalEvent || this.reconnectingOwner === owner) return;
		if (Date.now() - this.lastStreamActivityAt < STREAM_STALE_AFTER_RESUME_MS) return;
		await this.reconnectOwner(owner, new Error("页面回到前台，主动恢复连接"));
	}

	private owns(owner: ActiveStreamOwner): boolean {
		return this.activeOwner === owner && this.activeOwner.generation === owner.generation;
	}

	private async bindOwnerFromStatus(owner: ActiveStreamOwner): Promise<boolean> {
		for (let attempt = 0; attempt < RECONNECT_DELAYS_MS.length; attempt++) {
			if (!this.owns(owner)) return false;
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
	}

	private reconnectingOwner: ActiveStreamOwner | null = null;

	private async reconnectOwner(owner: ActiveStreamOwner, cause: unknown): Promise<void> {
		if (!this.owns(owner) || owner.terminalEvent || this.reconnectingOwner === owner) return;
		this.reconnectingOwner = owner;
		owner.phase = "reconnecting";
		// Abort any previous in-flight stream before opening a replacement SSE connection
		// so the old reader cannot leak or trigger a duplicate reconnect loop on error.
		owner.controller.abort();
		this.setStreamingActivity("连接中断，正在重连");
		this.emit("change", undefined);
		let lastError = cause;
		try {
			for (let attempt = 0; attempt < RECONNECT_DELAYS_MS.length; attempt++) {
				if (!this.owns(owner) || owner.terminalEvent) return;
				if (attempt > 0) await delay(RECONNECT_DELAYS_MS[attempt - 1]);
				let attemptController: AbortController | null = null;
				try {
					if (!owner.turnId && !(await this.bindOwnerFromStatus(owner))) continue;
					if (!owner.turnId || !this.owns(owner)) return;
					const status = await getChatStatus(owner.sessionId);
					if (!status.stream || status.stream.turnId !== owner.turnId || status.stream.clientRequestId !== owner.clientRequestId) {
						throw new Error("服务端任务状态已不可用");
					}
					attemptController = new AbortController();
					owner.controller.abort();
					owner.controller = attemptController;
					for await (const envelope of streamSessionEvents(owner.sessionId, owner.turnId, owner.lastAppliedEventId, attemptController.signal)) {
						await this._handleStreamEnvelope(owner, envelope);
					}
					if (!this.owns(owner) || owner.terminalEvent) return;
					lastError = new Error("重连后事件流提前结束");
				} catch (error) {
					if (!this.owns(owner) || attemptController?.signal.aborted) return;
					lastError = error;
				}
			}
			this.failRecovery(owner, lastError, "实时连接恢复失败，请重新连接");
		} finally {
			if (this.reconnectingOwner === owner) this.reconnectingOwner = null;
		}
	}

	private publishResumedQuestionTurn(owner: ActiveStreamOwner): void {
		const replay = owner.questionReplay;
		if (!replay) return;
		clearTimeout(replay.timeout);
		owner.questionReplay = undefined;
		this.messages = replay.messages;
	}

	private async _handleStreamEnvelope(owner: ActiveStreamOwner, envelope: StreamEventEnvelope): Promise<void> {
		if (!this.owns(owner) || envelope.sessionId !== owner.sessionId || envelope.clientRequestId !== owner.clientRequestId) return;
		this.lastStreamActivityAt = Date.now();
		if (owner.turnId === null) owner.turnId = envelope.turnId;
		if (owner.turnId !== envelope.turnId || envelope.eventId <= owner.lastAppliedEventId) return;
		owner.lastAppliedEventId = envelope.eventId;
		if (envelope.event.type === "stream_state" && envelope.event.status === "running") owner.phase = "streaming";
		const isTerminal = ["done", "error", "aborted"].includes(envelope.event.type);
		const isReplaying = Boolean(owner.replayUntilEventId && envelope.eventId <= owner.replayUntilEventId && !isTerminal);
		const caughtUp = Boolean(owner.replayUntilEventId && (envelope.eventId >= owner.replayUntilEventId || isTerminal));
		this.suppressStreamEmits = isReplaying;
		try {
			this._handleStreamEvent(envelope.event, owner, envelope.occurredAt);
		} finally {
			this.suppressStreamEmits = false;
		}
		if (caughtUp) {
			owner.replayUntilEventId = undefined;
			this.publishResumedQuestionTurn(owner);
			if (!isTerminal) {
				this.flushStreamChange();
				void this.refreshQueue();
			}
		}
		if (!isTerminal) return;
		await this.handleTerminal(owner, envelope.event as TerminalChatStreamEvent);
	}

	private async handleTerminal(owner: ActiveStreamOwner, terminal: TerminalChatStreamEvent): Promise<void> {
		if (!this.owns(owner)) return;
		owner.terminalEvent = terminal;
		owner.phase = "reloading_history";
		if (!terminal.persisted) {
			const message = terminal.type === "error" ? terminal.message : terminal.message ?? "最终记录尚未确认";
			this.materializeTransientTurn(owner, message);
			this.finalizeOwner(owner);
			return;
		}
		const loaded = await this.reloadCanonicalHistory(owner, terminal.finalMessageCount, terminal.finalSessionRevision);
		if (loaded) this.finalizeOwner(owner);
		else this.failRecovery(owner, new Error("最终记录尚未确认"), "最终记录尚未确认，请重新加载");
	}

	private async reloadCanonicalHistory(owner: ActiveStreamOwner, finalMessageCount?: number, finalRevision?: string): Promise<boolean> {
		for (let attempt = 0; attempt < RECONNECT_DELAYS_MS.length; attempt++) {
			try {
				const session = await getSession(owner.sessionId);
				if (!this.owns(owner)) return false;
				const countMatches = finalMessageCount !== undefined && session.messageCount >= finalMessageCount;
				const revisionMatches = Boolean(finalRevision) && session.sessionRevision === finalRevision;
				if (countMatches || revisionMatches) {
					const history = this.withTraceMessages(session.messages);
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
					if (this.streamingTrace.length && !hasCanonicalTrace) {
						if (assistantIndex >= 0) {
							history[assistantIndex] = {
								...history[assistantIndex]!,
								trace: finalizeTraceSteps(this.streamingTrace),
								traceStartedAt: this.streamingStartedAt ?? undefined,
								traceFinishedAt: this.streamingFinishedAt ?? new Date().toISOString(),
							};
						}
					}
					this.messages = mergeCanonicalMessages(this.messages, history);
					this.emit("change", undefined);
					return true;
				}
			} catch {
				// The JSONL write may not be visible to this request yet.
			}
			if (attempt < RECONNECT_DELAYS_MS.length - 1) await delay(RECONNECT_DELAYS_MS[attempt]);
		}
		return false;
	}

	private withTraceMessages(messages: ChatMessage[]): ChatMessage[] {
		const tracedMessages = messages.map((message) => {
			if (message.role !== "assistant" || message.trace || !message.traceEvents?.length) return message;
			const terminalState = traceTerminalState(message.traceEvents, message.stopReason, message.error);
			const traceSteps = traceStepsFromEvents(message.traceEvents);
			return {
				...message,
				trace: terminalState?.status === "unknown" ? traceSteps : finalizeTraceSteps(traceSteps),
			};
		});

		// Skill user messages are intentionally hidden in the conversation. If a
		// cold-start history predates trace sidecars (or the sidecar is missing),
		// keep the skill invocation visible in the assistant timeline instead of
		// losing both the skill row and the answer that follows it.
		return tracedMessages.map((message, index) => {
			if (message.role !== "assistant") return message;

			const skillMessage = skillMessageFromContent(tracedMessages[index - 1]?.content ?? "");
			if (!skillMessage) return message;

			const hasSkillStep = message.trace?.some(
				(step) => step.kind === "skill" && step.skillName === skillMessage.skillName,
			);
			if (hasSkillStep) return message;

			const skillStep: ChatTraceStep = {
				id: `skill:restored:${index}:${skillMessage.skillName}`,
				kind: "skill",
				status: "completed",
				title: `已展开技能 · ${skillMessage.skillName}`,
				titleKey: "chat.trace.steps.skillExpanded",
				titleParams: { skillName: skillMessage.skillName },
				skillName: skillMessage.skillName,
				...(skillMessage.args ? { skillArgs: skillMessage.args } : {}),
				skillState: "expanded",
			};

			return {
				...message,
				trace: [skillStep, ...(message.trace ?? [])],
			};
		});
	}

	private materializeTransientTurn(owner: ActiveStreamOwner, error: string): void {
		if (!this.owns(owner)) return;
		this.messages = [...this.messages, {
			role: "assistant",
			content: this.streamingText,
			timestamp: Date.now(),
			thinking: this.streamingThinking || undefined,
			tools: this.completedTools.length ? this.completedTools : undefined,
			trace: this.streamingTrace.length ? finalizeTraceSteps(this.streamingTrace) : undefined,
			traceStartedAt: this.streamingStartedAt ?? undefined,
			traceFinishedAt: this.streamingFinishedAt ?? new Date().toISOString(),
			error,
			turnId: owner.turnId ?? undefined,
			transient: true,
			complete: false,
		}];
	}

	private failRecovery(owner: ActiveStreamOwner, error: unknown, prefix: string): void {
		if (!this.owns(owner)) return;
		this.publishResumedQuestionTurn(owner);
		this.canReconnect = true;
		const detail = error instanceof Error ? error.message : String(error);
		this.streamingError = detail && detail !== prefix ? `${prefix}：${detail}` : prefix;
		this.emit("change", undefined);
	}

	private finalizeOwner(owner: ActiveStreamOwner): void {
		if (!this.owns(owner)) return;
		this.flushStreamChange();
		this.activeOwner = null;
		this.isSending = false;
		this.canReconnect = false;
		this.chatQueue = this.chatQueue.filter((item) =>
			item.turnId !== owner.turnId && item.sessionId !== owner.sessionId,
		);
		this.resetTransientStreamState();
		const shouldRefreshWiki = this.wikiInvalidated;
		this.wikiInvalidated = false;
		this.emit("change", undefined);
		if (shouldRefreshWiki) void notebookStore.loadAll();
		void sessionsBridge?.refreshUntilTopic?.(owner.sessionId);
		void this.refreshQueue();
	}

	private _handleStreamEvent(event: ChatStreamEvent, owner: ActiveStreamOwner, occurredAt?: string) {
		this.streamingTrace = applyChatTraceEvent(this.streamingTrace, event, occurredAt);
		if (event.type === "stream_state" && event.status === "running") {
			// The queue wait is outside the turn's elapsed processing time.
			this.streamingStartedAt = occurredAt ?? this.streamingStartedAt ?? new Date().toISOString();
		}
		if (["done", "error", "aborted"].includes(event.type)) {
			if (event.type === "done" && owner.turnId) this.seenCompletedTurns.set(owner.sessionId, owner.turnId);
			this.streamingFinishedAt = occurredAt ?? new Date().toISOString();
			this.chatQueue = this.chatQueue.filter((item) =>
				item.turnId !== owner.turnId && item.sessionId !== owner.sessionId,
			);
			void this.refreshQueue();
		}
		switch (event.type) {
			case "stream_state":
				if (event.status === "queued" && event.blocking) {
					this.queueBlocker = event.blocking;
					this.blockerResolved = false;
				} else if (event.status === "running") {
					this.queueBlocker = null;
					this.blockerResolved = false;
				}
				this.setStreamingActivity(event.status === "queued" ? "等待执行" : "正在分析请求");
				if (!this.suppressStreamEmits) {
					this.emitStreamChange();
					void this.refreshQueue();
				}
				break;
			case "text_delta":
				this.streamingText += event.delta;
				if (!this.workspacePreviewId) this.setStreamingActivity("正在组织回复");
				this.scheduleStreamChange();
				break;
			case "thinking_delta":
				this.streamingThinking += event.delta;
				this.scheduleStreamChange();
				break;
			case "tool_call_start":
			case "tool_call_delta":
			case "tool_call_end":
				this.maybePrepareFileToolPreview(
					event.toolCallId,
					event.toolName,
					event.args,
					"argsDelta" in event ? event.argsDelta : undefined,
				);
				// The trace row is created from the assistant's tool-call events,
				// before the tool has finished generating its arguments or emitted
				// the question event. Publish the start immediately so the row stays
				// above the question card for the whole interaction.
				if (event.type === "tool_call_delta") this.scheduleStreamChange();
				else this.flushStreamChange();
				break;
			case "tool_start":
				this.flushStreamChange();
				this.maybeStartFileToolPreview(event.toolCallId, event.toolName, event.args);
					this.activeTools = [...this.activeTools.filter((tool) => tool.toolCallId !== event.toolCallId), {
						toolCallId: event.toolCallId,
						toolName: event.toolName,
					// Questionnaire options sit one level deeper than the generic tool
					// payload compactor keeps. Preserve this small, bounded payload so
					// the completed card can render every option immediately.
					args: event.toolName === "ask_user_question" ? event.args : compactToolPayload(event.args),
					contentOffset: this.streamingText.length,
				}];
					this.emitStreamChange();
					break;
			case "tool_update": {
				if (event.args !== undefined) {
					this.maybePrepareFileToolPreview(event.toolCallId, event.toolName, event.args);
				}
				const existingTool = this.activeTools.find((tool) => tool.toolCallId === event.toolCallId);
				const updatedTool: ChatToolRecord = {
					...(existingTool ?? {
						toolCallId: event.toolCallId,
						toolName: event.toolName,
						args: undefined,
						contentOffset: this.streamingText.length,
					}),
					toolName: event.toolName || existingTool?.toolName || "tool",
					...(event.args !== undefined
						? { args: event.toolName === "ask_user_question" ? event.args : compactToolPayload(event.args) }
						: {}),
					...(event.partialResult !== undefined ? { partialResult: compactToolPayload(event.partialResult) } : {}),
				};
				this.activeTools = [
					...this.activeTools.filter((tool) => tool.toolCallId !== event.toolCallId),
					updatedTool,
				];
				this.scheduleStreamChange();
				break;
			}
			case "tool_end":
				this.flushStreamChange();
				this.maybeFinishFileToolPreview(event.toolCallId, event.toolName, event.result, event.isError, owner);
				this.optimisticQuestionToolIds.delete(event.toolCallId);
				const existingTool = this.completedTools.find((tool) => tool.toolCallId === event.toolCallId)
					?? this.activeTools.find((tool) => tool.toolCallId === event.toolCallId);
				this.completedTools = [
					...this.completedTools.filter((tool) => tool.toolCallId !== event.toolCallId),
					{
						...(existingTool ?? {
							toolCallId: event.toolCallId,
							toolName: event.toolName,
							args: undefined,
						}),
						// Preserve full result for ask_user_question (nested options) and todo
						// (full task-list snapshots). Generic compactToolPayload truncates arrays
						// beyond 24 items by appending a string marker and folds depth>=4 fields
						// like blockedBy, which causes TodoWidget's parseTasks to reject the
						// entire snapshot and stall live progress updates.
						result: event.toolName === "ask_user_question" || event.toolName === "todo"
							? event.result
							: compactToolPayload(event.result),
						isError: event.isError,
					},
				];
				this.activeTools = this.activeTools.filter(
					(t) => t.toolCallId !== event.toolCallId,
				);
				if (mutatesWiki(event.toolName)) {
					this.wikiInvalidated = true;
				}
				this.emitStreamChange();
				break;
			case "workspace_change":
				this.handleWorkspaceChange(event, owner);
				break;
			case "error":
				this.flushStreamChange();
				this.flushPreviewChange();
				// Keep the error separate from the reply text so the UI can render
				// it as a distinct, collapsible block rather than inline markdown.
				this.streamingError = this.streamingError
					? `${this.streamingError}\n${event.message}`
					: event.message;
				this.emitStreamChange();
				if (this.workspacePreviewId) workspaceStore.finishStreamingPreview(this.workspacePreviewId, "error");
				break;
			case "question":
				// Skip replays of questions the user already answered (the backend
				// may still hold the pending question briefly after the answer POST).
				if (this.answeredQuestionIds.has(event.questionId)) break;
				this.flushStreamChange();
				this.pendingQuestion = {
					questionId: event.questionId,
					params: event.params,
					sessionId: owner.sessionId,
					turnId: owner.turnId ?? undefined,
				};
				this.emitStreamChange();
				break;
			case "question_resolved":
				if (this.pendingQuestion?.questionId === event.questionId) this.pendingQuestion = null;
				this.emitStreamChange();
				break;
			case "permission_request":
				// Skip replays of asks the user already decided (the backend may
				// re-push the event briefly after the decision POST lands).
				if (this.answeredPermissionIds.has(event.requestId)) break;
				this.flushStreamChange();
				this.pendingPermission = {
					requestId: event.requestId,
					source: event.source ?? "tool_call",
					surface: event.surface ?? null,
					value: event.value ?? null,
					toolName: event.toolName ?? null,
					command: event.command ?? null,
					path: event.path ?? null,
					agentName: event.agentName ?? null,
					forwardedFrom: event.forwardedFrom ?? null,
					preview: event.preview ?? null,
					sessionId: owner.sessionId,
					turnId: owner.turnId ?? undefined,
				};
				this.emitStreamChange();
				break;
			case "permission_resolved":
				if (this.pendingPermission?.requestId === event.requestId) this.pendingPermission = null;
				this.emitStreamChange();
				break;
			case "done":
				this.flushStreamChange();
				// Final message set with full content
				if (event.fullText) {
					this.streamingText = event.fullText;
				}
				this.emitStreamChange();
				break;
			case "aborted":
				this.streamingError = event.message ?? "Stopped by user";
				this.emitStreamChange();
				break;
			default:
				// Trace-only events (system_event, skill_loaded, skill_invoked,
				// text/thinking boundaries) still mutate streamingTrace via
				// applyChatTraceEvent above — publish so the UI renders them even
				// when no other event follows (e.g. auto_retry_start during a
				// long provider stall).
				this.scheduleStreamChange();
				break;
		}
	}

	private emitStreamChange(): void {
		if (!this.suppressStreamEmits) this.emit("change", undefined);
	}

	private scheduleStreamChange(): void {
		if (this.suppressStreamEmits || this.streamChangeTimer) return;
		this.streamChangeTimer = setTimeout(() => this.flushStreamChange(), STREAM_CHANGE_INTERVAL_MS);
	}

	private flushStreamChange(): void {
		if (this.suppressStreamEmits) return;
		if (this.streamChangeTimer) {
			clearTimeout(this.streamChangeTimer);
			this.streamChangeTimer = null;
		}
		this.emit("change", undefined);
	}

	private resetStreamTimers(): void {
		if (this.streamChangeTimer) clearTimeout(this.streamChangeTimer);
		this.streamChangeTimer = null;
	}

	private resetTransientStreamState(): void {
		this.resetStreamTimers();
		this.streamingText = "";
		this.streamingThinking = "";
		this.streamingTrace = [];
		this.streamingStartedAt = null;
		this.streamingFinishedAt = null;
		this.streamingTarget = "chat";
		this.streamingActivity = "";
		this.streamingActivityDetail = "";
		this.streamingError = "";
		this.activeTools = [];
		this.completedTools = [];
		this.optimisticQuestionToolIds.clear();
		this.pendingQuestion = null;
		this.pendingPermission = null;
		if (this.workspacePreviewId) workspaceStore.clearStreamingPreview(this.workspacePreviewId);
		this.resetWorkspaceStreamState();
	}

	private setStreamingActivity(label: string, detail = ""): void {
		if (this.streamingActivity === label && this.streamingActivityDetail === detail) return;
		this.streamingActivity = label;
		this.streamingActivityDetail = detail;
		this.scheduleStreamChange();
	}

	private maybeStartFileToolPreview(toolCallId: string, toolName: string, args: unknown): void {
		if (!isFileWritingTool(toolName)) {
			this.setStreamingActivity("正在执行工具", toolName);
			return;
		}
		this.maybePrepareFileToolPreview(toolCallId, toolName, args);
		this.flushPreviewChange();
		const rawArgsText = this.fileToolArgText.get(toolCallId);
		const filePath = this.fileToolPaths.get(toolCallId) ?? extractToolFilePath(args) ?? extractToolFilePath(rawArgsText);
		this.setStreamingActivity(fileToolExecutionLabel(toolName), filePath ?? "");
		const previewId = `tool-${toolCallId}`;
		if (this.workspacePreviewId === previewId) {
			workspaceStore.updateStreamingPreview(previewId, {
				stage: fileToolExecutionLabel(toolName),
				status: "streaming",
			});
		}
	}

	private maybePrepareFileToolPreview(toolCallId: string, toolName: string, args: unknown, argsDelta?: string): void {
		if (!isFileWritingTool(toolName)) return;
		const rawArgsText = this.updateToolArgText(toolCallId, argsDelta);
		const filePath = extractToolFilePath(args) ?? extractToolFilePath(rawArgsText);
		if (filePath) this.fileToolPaths.set(toolCallId, filePath);
		const resolvedPath = this.fileToolPaths.get(toolCallId);
		// Office writes used to steal focus before completion (and render output
		// opened a second PDF tab). Deliver them as chat cards after the turn.
		if (resolvedPath && (officeFileType(resolvedPath) || isOfficePreviewAsset(resolvedPath))) return;
		const content = extractToolContent(args) ?? extractToolContent(rawArgsText);
		if (!resolvedPath && content === undefined) return;
		const hasContent = typeof content === "string" && content.length > 0;
		const id = `tool-${toolCallId}`;
		const title = resolvedPath
			? `${fileToolActionLabel(toolName)} ${resolvedPath}`
			: `${fileToolActionLabel(toolName)}文件`;
		const language = resolvedPath ? languageFromPath(resolvedPath) : "plaintext";
		const stage = hasContent ? "正在生成内容" : "正在准备文件";
		this.setStreamingActivity(stage, resolvedPath ?? "");
		this.streamingTarget = "workspace";
		this.workspacePreviewId = id;
		if (workspaceStore.streamingPreview?.id === id) {
			this.schedulePreviewChange(id, {
				title,
				path: resolvedPath,
				language,
				content: content ?? workspaceStore.streamingPreview.content,
				status: "streaming",
				stage,
			});
		} else {
			this.flushPreviewChange();
			void revealWorkspacePreview();
			workspaceStore.startStreamingPreview({
				id,
				title,
				path: resolvedPath,
				language,
				content: content ?? "",
				stage,
				source: "tool",
			});
		}
	}

	private maybeFinishFileToolPreview(toolCallId: string, toolName: string, result: unknown, isError: boolean, owner: ActiveStreamOwner): void {
		if (!isFileWritingTool(toolName)) return;
		this.flushPreviewChange();
		const rawArgsText = this.fileToolArgText.get(toolCallId);
		const filePath = this.fileToolPaths.get(toolCallId) ?? extractToolFilePath(result) ?? extractToolFilePath(rawArgsText);
		if (filePath && (officeFileType(filePath) || isOfficePreviewAsset(filePath))) {
			this.fileToolArgText.delete(toolCallId);
			this.fileToolPaths.delete(toolCallId);
			return;
		}
		if (!filePath && this.workspacePreviewId !== `tool-${toolCallId}`) return;
		const previewId = `tool-${toolCallId}`;
		const isActivePreview = this.workspacePreviewId === previewId;
		if (isActivePreview) {
			workspaceStore.finishStreamingPreview(previewId, isError ? "error" : "done");
		}
		this.fileToolArgText.delete(toolCallId);
		this.fileToolPaths.delete(toolCallId);
		if (isActivePreview) this.workspacePreviewId = null;
		this.streamingTarget = "chat";
		if (!isError && filePath) {
			this.completedFileToolIds.add(toolCallId);
			this.setStreamingActivity("正在刷新文件预览", filePath);
			void openChangedWorkspacePath(filePath, isActivePreview ? previewId : undefined, () => this.owns(owner));
		}
	}

	private handleWorkspaceChange(event: Extract<ChatStreamEvent, { type: "workspace_change" }>, owner: ActiveStreamOwner): void {
		if (!event.changes.length || (event.toolCallId && this.completedFileToolIds.has(event.toolCallId))) return;
		const eventPreviewId = event.toolCallId ? `tool-${event.toolCallId}` : null;
		const previewId = eventPreviewId && this.workspacePreviewId === eventPreviewId ? eventPreviewId : null;
		const quietOfficeChange = event.toolName?.startsWith("office_") === true;
		const target = quietOfficeChange ? undefined : pickOpenableWorkspaceChange(event.changes.filter((change) =>
			!officeFileType(change.path) && !isOfficePreviewAsset(change.path)));
		this.setStreamingActivity(target ? "正在刷新文件预览" : "正在更新文件列表", target?.path ?? "");
		if (previewId) workspaceStore.finishStreamingPreview(previewId, "done");
		if (previewId) {
			this.streamingTarget = "chat";
			this.workspacePreviewId = null;
		}
		void openChangedWorkspacePath(target?.path, previewId ?? undefined, () => this.owns(owner));
	}

	private updateToolArgText(toolCallId: string, argsDelta?: string): string {
		const previous = this.fileToolArgText.get(toolCallId) ?? "";
		const next = typeof argsDelta === "string" && argsDelta.length > 0 ? previous + argsDelta : previous;
		if (next !== previous) this.fileToolArgText.set(toolCallId, next);
		return next;
	}

	private schedulePreviewChange(id: string, patch: StreamingPreviewPatch): void {
		if (this.pendingPreviewUpdate && this.pendingPreviewUpdate.id !== id) this.flushPreviewChange();
		this.pendingPreviewUpdate = {
			id,
			patch: { ...(this.pendingPreviewUpdate?.patch ?? {}), ...patch },
		};
		if (this.previewChangeTimer) return;
		this.previewChangeTimer = setTimeout(() => this.flushPreviewChange(), STREAM_CHANGE_INTERVAL_MS);
	}

	private flushPreviewChange(): void {
		if (this.previewChangeTimer) clearTimeout(this.previewChangeTimer);
		this.previewChangeTimer = null;
		const pending = this.pendingPreviewUpdate;
		this.pendingPreviewUpdate = null;
		if (pending) workspaceStore.updateStreamingPreview(pending.id, pending.patch);
	}

	private resetWorkspaceStreamState(options: { flushPreview?: boolean } = {}): void {
		if (options.flushPreview) this.flushPreviewChange();
		else {
			if (this.previewChangeTimer) clearTimeout(this.previewChangeTimer);
			this.previewChangeTimer = null;
			this.pendingPreviewUpdate = null;
		}
		this.workspacePreviewId = null;
		this.fileToolPaths.clear();
		this.fileToolArgText.clear();
		this.completedFileToolIds.clear();
	}

	async submitQuestionResponse(questionId: string, result: QuestionnaireResult): Promise<void> {
		const pending = this.pendingQuestion;
		if (pending?.questionId !== questionId || this.answeredQuestionIds.has(questionId)) return;
		// Live cards take the scope from the active stream owner; restored cards
		// (persisted across a restart) carry their own stale scope — the backend
		// detects the dead turn and allows a continuation with the saved card.
		const sessionId = this.activeOwner?.sessionId ?? pending.sessionId;
		const turnId = this.activeOwner?.turnId ?? pending.turnId;
		if (!sessionId || !turnId) return;
		this.answeredQuestionIds.add(questionId);
		const activeQuestionTool = this.activeTools.find((tool) => tool.toolName === "ask_user_question");
		const optimisticToolCallId = !result.cancelled ? activeQuestionTool?.toolCallId : undefined;
		const restored = !this.activeOwner && pending.sessionId === sessionId && !activeQuestionTool;
		// Swap the editable card for a complete read-only card immediately. The
		// eventual tool_end event reuses this record and replaces only its result,
		// so subsequent streamed text grows below it without changing the card.
		// Keep a restored card mounted until the server accepts its answer.
		if (!restored) this.pendingQuestion = null;
		if (activeQuestionTool && !result.cancelled) {
			this.optimisticQuestionToolIds.add(activeQuestionTool.toolCallId);
			this.activeTools = this.activeTools.filter((tool) => tool.toolCallId !== activeQuestionTool.toolCallId);
			this.completedTools = [
				...this.completedTools.filter((tool) => tool.toolCallId !== activeQuestionTool.toolCallId),
				{
					...activeQuestionTool,
					args: pending.params,
					result,
					isError: false,
				},
			];
		}
		this.emit("change", undefined);
		try {
			// Persist the cancelled card beside the original history entry. Its
			// position must survive later messages and branch edits.
			const anchorEntryId = restored && result.cancelled ? this.messages.at(-1)?.entryId : undefined;
			const response = anchorEntryId
				? await submitChatQuestion(sessionId, turnId, questionId, result, anchorEntryId)
				: await submitChatQuestion(sessionId, turnId, questionId, result);
			if (response.expired && !result.cancelled
				&& (this.currentSessionContext !== sessionId || this.pendingQuestion?.questionId !== questionId)) {
				this.answeredQuestionIds.delete(questionId);
				return;
			}
			if (this.pendingQuestion?.questionId === questionId) {
				const cancelled = response.cancelledQuestion;
				if (cancelled && this.currentSessionContext === sessionId) {
					const index = cancelled.anchorEntryId
						? this.messages.findIndex((message) => message.entryId === cancelled.anchorEntryId)
						: this.messages.reduce((last, message, index) => message.timestamp <= Date.parse(cancelled.createdAt) ? index : last, -1);
					const message = this.messages[index];
					if (message && !message.cancelledQuestions?.some((item) => item.questionId === questionId)) {
						this.messages = this.messages.map((item, position) => position === index
							? { ...item, cancelledQuestions: [...(item.cancelledQuestions ?? []), cancelled] }
							: item);
					}
				}
				this.pendingQuestion = null;
				this.emit("change", undefined);
			}
			if (response.expired && !result.cancelled) {
				await this.send(restoredQuestionPrompt(questionId, pending.params, result, pending.createdAt), undefined, sessionId);
			} else if (typeof sessionsBridge?.clearPendingQuestionFlag === "function") {
				sessionsBridge.clearPendingQuestionFlag(sessionId);
			}
		} catch (err) {
			if (restored && this.pendingQuestion?.questionId !== questionId) {
				this.answeredQuestionIds.delete(questionId);
				return;
			}
			if (!this.activeOwner || this.owns(this.activeOwner)) {
				// If the server reports 404, the question turn already ended or
				// was aborted — do not resurrect the dead card on screen.
				const isExpiredOnServer = err instanceof ApiError && err.status === 404;
				if (restored && this.pendingQuestion?.questionId === questionId) {
					if (isExpiredOnServer) this.pendingQuestion = null;
					else this.answeredQuestionIds.delete(questionId);
				} else if (!restored && !optimisticToolCallId && !isExpiredOnServer) {
					// Restore the live question card when there was no optimistic tool row
					// (e.g. dismissQuestion cancellation), so transient network errors never
					// hide the card while the backend keeps holding the session queue.
					this.pendingQuestion = pending;
					this.answeredQuestionIds.delete(questionId);
				}
				if (optimisticToolCallId && this.optimisticQuestionToolIds.has(optimisticToolCallId)) {
					this.optimisticQuestionToolIds.delete(optimisticToolCallId);
					if (!isExpiredOnServer) {
						this.completedTools = this.completedTools.filter((tool) => tool.toolCallId !== optimisticToolCallId);
						if (activeQuestionTool) this.activeTools = [...this.activeTools, activeQuestionTool];
						this.pendingQuestion = pending;
						this.answeredQuestionIds.delete(questionId);
					}
				}
				this.streamingError = isExpiredOnServer
					? "该提问已失效或已被中止"
					: (err instanceof Error ? err.message : "提交回答失败");
				this.emit("change", undefined);
			}
		}
	}

	async dismissQuestion(questionId: string): Promise<void> {
		await this.submitQuestionResponse(questionId, { answers: [], cancelled: true });
	}

	async submitPermissionResponse(requestId: string, decision: PermissionDecisionKind, reason?: string): Promise<void> {
		const pending = this.pendingPermission;
		if (pending?.requestId !== requestId) return;
		// Live cards take the scope from the active stream owner; job-stream
		// cards carry their own run scope on the pending record.
		const sessionId = this.activeOwner?.sessionId ?? pending.sessionId;
		const turnId = this.activeOwner?.turnId ?? pending.turnId;
		if (!sessionId || !turnId) return;
		this.answeredPermissionIds.add(requestId);
		this.pendingPermission = null;
		this.emit("change", undefined);
		try {
			await submitChatPermission(sessionId, turnId, requestId, decision, reason);
		} catch (err) {
			if (!this.activeOwner || this.owns(this.activeOwner)) {
				this.pendingPermission = pending;
				this.answeredPermissionIds.delete(requestId);
				this.streamingError = err instanceof Error ? err.message : "提交审批失败";
				this.emit("change", undefined);
			}
		}
	}

	clear() {
		this.detach();
		this.messages = [];
		this.answeredQuestionIds.clear();
		this.answeredPermissionIds.clear();
		this.optimisticQuestionToolIds.clear();
		this.emit("change", undefined);
	}

	loadHistory(messages: ChatMessage[], sessionId?: string) {
		this.isLoadingHistory = false;
		const baseMessages = this.withTraceMessages(messages);
		const pendingBlocked = sessionId ? this.pendingSendBySession.get(sessionId) : undefined;
		this.messages = pendingBlocked ? [...baseMessages, pendingBlocked.message] : baseMessages;
		this.isSending = false;
		this.canReconnect = false;
		this.currentSessionContext = sessionId ?? null;
		this.queueBlocker = pendingBlocked ? pendingBlocked.blocking : null;
		this.blockerResolved = false;
		const retryInput = sessionId ? this.retryInputBySession.get(sessionId) : undefined;
		if (retryInput) {
			this.lastUserPrompt = retryInput.prompt;
			this.lastImages = retryInput.images;
		} else {
			// A cold-loaded session has no in-memory retry input, so without this
			// fallback the regenerate button vanished after every page reload.
			const lastUserMessage = lastRetryableUserMessage(this.messages);
			this.lastUserPrompt = lastUserMessage?.content ?? null;
			this.lastImages = undefined;
			if (sessionId && lastUserMessage) {
				this.retryInputBySession.set(sessionId, { prompt: lastUserMessage.content });
			}
		}
		this.resetTransientStreamState();
		this.emit("change", undefined);
		if (sessionId) void this.refreshQueue();
	}

	/**
	 * Mirror a server-side session branch in the visible conversation.
	 * The edited user message and every response after it belong to the
	 * abandoned branch and must disappear before the replacement is sent.
	 */
	branchBefore(entryId: string): boolean {
		const index = this.messages.findIndex((message) => message.entryId === entryId);
		if (index < 0 || this.messages[index]?.role !== "user") return false;

		this.messages = this.messages.slice(0, index);
		let priorUserMessage: ChatMessage | undefined;
		for (let cursor = this.messages.length - 1; cursor >= 0; cursor--) {
			if (this.messages[cursor]?.role === "user") {
				priorUserMessage = this.messages[cursor];
				break;
			}
		}
		this.lastUserPrompt = priorUserMessage?.content ?? null;
		this.lastImages = undefined;
		this.pendingQuestion = null;
		this.resetTransientStreamState();
		this.emit("change", undefined);
		return true;
	}

	showError(message: string): void {
		this.streamingError = message;
		this.emit("change", undefined);
	}

	setLoadingHistory(loading: boolean) {
		this.isLoadingHistory = loading;
		this.emit("change", undefined);
	}

	/** Restore a previously-shown question card after switching back to a
	 *  session (from the local per-session cache or the server-persisted
	 *  record). No-op if a newer question is already shown — the live stream
	 *  replay wins. Skips cards the user already answered. */
	restorePendingQuestion(question: PendingQuestion | null): void {
		if (this.pendingQuestion) return;
		if (!question || this.answeredQuestionIds.has(question.questionId)) return;
		this.pendingQuestion = question;
		this.emit("change", undefined);
	}
}

export const chatStore = new ChatStoreImpl();

async function revealWorkspacePreview(): Promise<void> {
	const currentMode = appStore.workspaceMode;
	const opensSplitPanel = currentMode !== "full";
	const targetMode = currentMode === "collapsed" || currentMode === "quarter" ? "half" : currentMode;
	const targetWidth = appStore.workspaceWidth < 560 ? 640 : appStore.workspaceWidth;

	if (opensSplitPanel) {
		await ensureWindowForPanel("right", targetWidth, targetMode);
	}

	appStore.setRightPanelTab("preview");
	if (appStore.workspaceWidth < 560) appStore.setWorkspaceWidth(640);
	if (appStore.workspaceMode === "collapsed" || appStore.workspaceMode === "quarter") {
		appStore.setWorkspaceMode("half");
	}
}

async function openChangedWorkspacePath(filePath?: string, previewId?: string, isCurrent: () => boolean = () => true): Promise<void> {
	try {
		if (!isCurrent()) return;
		const workspaceId = workspaceStore.activeWorkspaceId;
		if (filePath) await revealWorkspacePreview();
		if (!isCurrent() || workspaceStore.activeWorkspaceId !== workspaceId) return;
		if (previewId) workspaceStore.clearStreamingPreview(previewId);
		await Promise.all([
			workspaceStore.loadTree(() => workspaceStore.activeWorkspaceId === workspaceId),
			workspaceStore.loadActivity(),
		]);
		if (!isCurrent() || workspaceStore.activeWorkspaceId !== workspaceId) return;
		if (filePath) await workspaceStore.selectFile(filePath, isCurrent);
	} catch {
		if (previewId && isCurrent()) workspaceStore.finishStreamingPreview(previewId, "error");
	}
}
