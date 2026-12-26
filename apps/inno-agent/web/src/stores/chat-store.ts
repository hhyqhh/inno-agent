import { create } from "zustand";
import { ApiError } from "../api/client.js";
import { streamChat, abortChat, steerChat, getChatStatus, getChatQueue, streamSessionEvents, submitChatQuestion, submitChatPermission, type ChatQueueItem } from "../api/chat.js";
import { getSession } from "../api/sessions.js";
import type { InlineImage } from "../api/chat.js";
import type { ChatAttachments, ChatMessage, ChatStreamEvent, ChatToolRecord, ChatTraceStep, PendingPermission, PendingQuestion, PermissionDecisionKind, QuestionnaireResult, StreamEventEnvelope, StreamSnapshot } from "../types/chat.js";
import { useNotebookStore } from "./notebook-store.js";
import { useSettingsStore } from "./settings-store.js";
import { diffModelConfigs, resolveEffectiveModelConfig } from "../utils/model-switch.js";
import { applyChatTraceEvent, finalizeTraceSteps, traceStepsFromEvents, traceTerminalState } from "../utils/chat-trace.js";
import type { JobRunStreamEvent } from "../types/jobs.js";
import { restoredQuestionPrompt } from "../utils/questionnaire.js";
import { skillMessageFromContent } from "../utils/skill-message-collapse.js";
import { compactToolPayload, delay, mutatesWiki } from "../utils/chat-tool-stream.js";
import { ChatFilePreviewCoordinator, type StreamingTarget } from "./chat-file-preview-coordinator.js";
import { ChatJobStreamAdapter } from "./chat-job-stream-adapter.js";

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
		if (!Object.hasOwn(bRecord, key)) return false;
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
	return Boolean(
		attachments && (
			attachments.bindings.some((binding) => binding.files.length > 0)
			|| attachments.loose.length > 0
			|| (attachments.sessionRefs?.length ?? 0) > 0
		),
	);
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

// Flush streaming text and thinking updates about 25 times per second.
const STREAM_CHANGE_INTERVAL_MS = 40;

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

export interface FollowUpItem {
	id: string;
	sessionId: string;
	prompt: string;
	images?: InlineImage[];
	attachments?: ChatAttachments;
	createdAt: number;
}

const MAX_FOLLOW_UPS_PER_SESSION = 5;
const EMPTY_FOLLOW_UPS: FollowUpItem[] = [];

export interface ChatStateFields {
	messages: ChatMessage[];
	isSending: boolean;
	/** Set while fetching persisted history for a session. */
	isLoadingHistory: boolean;
	streamingText: string;
	streamingThinking: string;
	/** Ordered logical process rows for the in-flight PI turn. */
	streamingTrace: ChatTraceStep[];
	streamingStartedAt: string | null;
	streamingFinishedAt: string | null;
	streamingTarget: StreamingTarget;
	streamingActivity: string;
	streamingActivityDetail: string;
	/** Backend/model error for the in-flight turn, surfaced in the UI (collapsible). */
	streamingError: string;
	/** Active tool calls in progress */
	activeTools: ChatToolRecord[];
	completedTools: ChatToolRecord[];
	/** Last user prompt sent, kept so users can Retry. */
	lastUserPrompt: string | null;
	/** Images from the last send, kept so users can Retry. */
	lastImages: InlineImage[] | undefined;
	/** Pending question from agent's ask_user_question tool */
	pendingQuestion: PendingQuestion | null;
	/** Pending permission ask from pi-permission-system's gate (web approval card). */
	pendingPermission: PendingPermission | null;
	canReconnect: boolean;
	/** Set when another session's turn is holding the shared queue (either
	 *  actively streaming while this turn is queued, or parked on a question
	 *  card awaiting explicit takeover confirmation). */
	queueBlocker: { sessionId: string; turnId: string; questionPending: boolean } | null;
	/** True when a previously parked blocker has finished on its own (e.g. user
	 *  answered it and came back), so the pending message can be sent directly. */
	blockerResolved: boolean;
	/** Snapshot of all active turns across sessions, for rendering the queue bar. */
	chatQueue: ChatQueueItem[];
	maxConcurrentSessions: number | "unlimited";
	backgroundCompletedSessionIds: ReadonlySet<string>;
	/** Optional draft text queued from another page (e.g. Skills -> Use in workspace) to prefill the composer without auto-sending. */
	pendingComposerDraft: string | null;
	isResumedStream: boolean;
	isRestoringQuestionTurn: boolean;
	jobStreaming: boolean;
	jobStreamSessionId: string | null;
	jobStreamTrace: ChatTraceStep[];
	jobStreamText: string;
	jobStreamStartedAt: string | null;
	jobStreamError: string;
	jobStreamInCurrentSession: boolean;
	jobStreamSignal: AbortSignal | null;
	/** Per-session follow-up capsules queued while the active turn is streaming. */
	followUpQueues: ReadonlyMap<string, FollowUpItem[]>;
	/** Sessions whose follow-up auto-dispatch paused after an abort/error. */
	followUpPausedSessions: ReadonlySet<string>;
}

export interface ChatState extends ChatStateFields {
	isCurrentTurnQueued: () => boolean;
	getFollowUps: (sessionId: string | null | undefined) => FollowUpItem[];
	isFollowUpPaused: (sessionId: string | null | undefined) => boolean;
	enqueueFollowUp: (
		sessionId: string,
		input: { prompt: string; images?: InlineImage[]; attachments?: ChatAttachments },
	) => FollowUpItem | null;
	removeFollowUp: (sessionId: string, id: string) => void;
	popFollowUpForEdit: (sessionId: string, id: string) => FollowUpItem | null;
	clearFollowUps: (sessionId: string) => void;
	resumeFollowUps: (sessionId: string) => void;
	steerCurrentTurn: (prompt: string, images?: InlineImage[], attachments?: ChatAttachments) => Promise<boolean>;
	steerFollowUp: (sessionId: string, id: string) => Promise<boolean>;
	bindSessionsBridge: (bridge: SessionsStoreBridge) => void;
	send: (
		prompt: string,
		images?: InlineImage[],
		sessionIdOverride?: string | null,
		attachments?: ChatAttachments,
		options?: { takeover?: boolean },
	) => Promise<void>;
	beginJobStream: (sessionId: string) => void;
	cancelJobStream: () => void;
	applyJobStreamEvent: (event: JobRunStreamEvent) => void;
	appendJobUserMessage: (sessionId: string, content: string) => string | null;
	discardJobStream: () => void;
	settleJobStreamStopped: (jobId: string, stoppedLabel: string) => void;
	settleJobStream: (jobId: string, content: string) => void;
	cancel: () => void;
	detach: () => void;
	hasPendingBlockedSend: (sessionId: string) => boolean;
	acknowledgeSessionCompletion: (sessionId: string, turnId?: string) => void;
	refreshQueue: () => Promise<void>;
	cancelQueuedTurn: (sessionId: string, turnId: string) => Promise<void>;
	takeoverQueueBlocker: () => Promise<void>;
	cancelPendingBlockedSend: () => void;
	dismissQueueBlocker: () => void;
	resumeStream: (sessionId: string, snapshot?: StreamSnapshot, historyMessages?: ChatMessage[]) => Promise<void>;
	retry: () => Promise<void>;
	reconnect: () => Promise<void>;
	handleAppResume: () => Promise<void>;
	submitQuestionResponse: (questionId: string, result: QuestionnaireResult) => Promise<void>;
	dismissQuestion: (questionId: string) => Promise<void>;
	submitPermissionResponse: (requestId: string, decision: PermissionDecisionKind, reason?: string) => Promise<void>;
	clear: () => void;
	loadHistory: (messages: ChatMessage[], sessionId?: string) => void;
	branchBefore: (entryId: string) => boolean;
	showError: (message: string) => void;
	setLoadingHistory: (loading: boolean) => void;
	restorePendingQuestion: (question: PendingQuestion | null) => void;
	setPendingComposerDraft: (text: string | null) => void;
	consumePendingComposerDraft: () => string | null;
}

function withTraceMessages(messages: ChatMessage[]): ChatMessage[] {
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
		let latestCompletedTurns = new Map<string, string>();
		const seenCompletedTurns = new Map<string, string>();
		let queueRefreshId = 0;
		const pendingSendBySession = new Map<string, {
			prompt: string;
			images?: InlineImage[];
			sessionId: string;
			attachments?: ChatAttachments;
			blocking: { sessionId: string; turnId: string; questionPending: boolean };
			message: ChatMessage;
		}>();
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
		const retryInputBySession = new Map<string, { prompt: string; images?: InlineImage[]; attachments?: ChatAttachments }>();
		let followUpSeq = 0;

		let pendingTraceDelta: {
			type: "text_delta" | "thinking_delta";
			delta: string;
			contentIndex?: number;
			occurredAt?: string;
		} | null = null;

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
			if (!pendingTraceDelta && streamChangeTimer) {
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

		const flushPendingTraceDelta = (): void => {
			const pending = pendingTraceDelta;
			if (!pending) return;
			pendingTraceDelta = null;
			stage({
				streamingTrace: applyChatTraceEvent(
					read("streamingTrace"),
					pending.type === "text_delta"
						? { type: "text_delta", delta: pending.delta, ...(pending.contentIndex !== undefined ? { contentIndex: pending.contentIndex } : {}) }
						: { type: "thinking_delta", delta: pending.delta, ...(pending.contentIndex !== undefined ? { contentIndex: pending.contentIndex } : {}) },
					pending.occurredAt,
				),
			});
		};

		const emitStreamChange = (): void => {
			if (!suppressStreamEmits) commit();
		};

		const flushStreamChange = (): void => {
			flushPendingTraceDelta();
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

		const filePreview = new ChatFilePreviewCoordinator({
			setActivity: (label, detail) => setStreamingActivity(label, detail),
			setStreamingTarget: (target) => stage({ streamingTarget: target }),
			intervalMs: STREAM_CHANGE_INTERVAL_MS,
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

		const owns = (owner: ActiveStreamOwner): boolean =>
			activeOwner === owner && activeOwner.generation === owner.generation;

		const resetTransientStreamState = (): void => {
			resetStreamTimers();
			pendingTraceDelta = null;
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

		const dispatchNextFollowUp = (sessionId: string): void => {
			const state = get();
			if (state.followUpPausedSessions.has(sessionId)) return;
			const list = state.followUpQueues.get(sessionId);
			if (!list || list.length === 0) return;
			const [next, ...rest] = list;
			const nextQueues = new Map(state.followUpQueues);
			if (rest.length === 0) nextQueues.delete(sessionId);
			else nextQueues.set(sessionId, rest);
			set({ followUpQueues: nextQueues });
			void get().send(next.prompt, next.images, sessionId, next.attachments);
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

			const pendingFollowUps = get().followUpQueues.get(owner.sessionId);
			if (pendingFollowUps && pendingFollowUps.length > 0) {
				if (owner.terminalEvent?.type === "done" && !get().followUpPausedSessions.has(owner.sessionId)) {
					queueMicrotask(() => {
						if (!get().isSending && !activeOwner && currentSessionContext === owner.sessionId) {
							dispatchNextFollowUp(owner.sessionId);
						}
					});
				} else if (owner.terminalEvent?.type !== "done") {
					const nextPaused = new Set(get().followUpPausedSessions);
					nextPaused.add(owner.sessionId);
					set({ followUpPausedSessions: nextPaused });
				}
			}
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

		const handleStreamEvent = (event: ChatStreamEvent, owner: ActiveStreamOwner, occurredAt?: string): void => {
			// Coalesce high-frequency text/thinking deltas before cloning/reclassifying
			// streamingTrace; non-delta events and 40ms flushes drain the buffer first.
			if (event.type === "text_delta" || event.type === "thinking_delta") {
				const contentIndex = "contentIndex" in event ? event.contentIndex : undefined;
				if (
					pendingTraceDelta
					&& pendingTraceDelta.type === event.type
					&& pendingTraceDelta.contentIndex === contentIndex
				) {
					pendingTraceDelta.delta += event.delta;
					if (occurredAt) pendingTraceDelta.occurredAt = occurredAt;
				} else {
					flushPendingTraceDelta();
					pendingTraceDelta = { type: event.type, delta: event.delta, contentIndex, occurredAt };
				}
			} else {
				flushPendingTraceDelta();
				stage({ streamingTrace: applyChatTraceEvent(read("streamingTrace"), event, occurredAt) });
			}
			if (event.type === "stream_state" && event.status === "running") {
				// The queue wait is outside the turn's elapsed processing time.
				stage({ streamingStartedAt: occurredAt ?? read("streamingStartedAt") ?? new Date().toISOString() });
			}
			if (["done", "error", "aborted"].includes(event.type)) {
				if (event.type === "done" && owner.turnId) seenCompletedTurns.set(owner.sessionId, owner.turnId);
				stage({
					streamingFinishedAt: occurredAt ?? new Date().toISOString(),
					chatQueue: read("chatQueue").filter((item) =>
						item.turnId !== owner.turnId && item.sessionId !== owner.sessionId,
					),
				});
				void get().refreshQueue();
			}
			switch (event.type) {
				case "stream_state":
					if (event.status === "queued" && event.blocking) {
						stage({ queueBlocker: event.blocking, blockerResolved: false });
					} else if (event.status === "running") {
						stage({ queueBlocker: null, blockerResolved: false });
					}
					setStreamingActivity(event.status === "queued" ? "等待执行" : "正在分析请求");
					if (!suppressStreamEmits) {
						emitStreamChange();
						void get().refreshQueue();
					}
					break;
				case "text_delta":
					stage({ streamingText: read("streamingText") + event.delta });
					if (!filePreview.activePreviewId) setStreamingActivity("正在组织回复");
					scheduleStreamChange();
					break;
				case "thinking_delta":
					stage({ streamingThinking: read("streamingThinking") + event.delta });
					scheduleStreamChange();
					break;
				case "tool_call_start":
				case "tool_call_delta":
				case "tool_call_end":
					filePreview.maybePrepare(
						event.toolCallId,
						event.toolName,
						event.args,
						"argsDelta" in event ? event.argsDelta : undefined,
					);
					if (event.type === "tool_call_delta") scheduleStreamChange();
					else flushStreamChange();
					break;
				case "tool_start":
					flushStreamChange();
					filePreview.maybeStart(event.toolCallId, event.toolName, event.args);
					stage({
						activeTools: [...read("activeTools").filter((tool) => tool.toolCallId !== event.toolCallId), {
							toolCallId: event.toolCallId,
							toolName: event.toolName,
							// Questionnaire options sit one level deeper than the generic tool
							// payload compactor keeps. Preserve this small, bounded payload so
							// the completed card can render every option immediately.
							args: event.toolName === "ask_user_question" ? event.args : compactToolPayload(event.args),
							contentOffset: read("streamingText").length,
						}],
					});
					emitStreamChange();
					break;
				case "tool_update": {
					if (event.args !== undefined) {
						filePreview.maybePrepare(event.toolCallId, event.toolName, event.args);
					}
					const currentActiveTools = read("activeTools");
					const existingTool = currentActiveTools.find((tool) => tool.toolCallId === event.toolCallId);
					const updatedTool: ChatToolRecord = {
						...(existingTool ?? {
							toolCallId: event.toolCallId,
							toolName: event.toolName,
							args: undefined,
							contentOffset: read("streamingText").length,
						}),
						toolName: event.toolName || existingTool?.toolName || "tool",
						...(event.args !== undefined
							? { args: event.toolName === "ask_user_question" ? event.args : compactToolPayload(event.args) }
							: {}),
						...(event.partialResult !== undefined ? { partialResult: compactToolPayload(event.partialResult) } : {}),
					};
					stage({
						activeTools: [
							...currentActiveTools.filter((tool) => tool.toolCallId !== event.toolCallId),
							updatedTool,
						],
					});
					scheduleStreamChange();
					break;
				}
				case "tool_end": {
					flushStreamChange();
					filePreview.maybeFinish(event.toolCallId, event.toolName, event.result, event.isError, () => owns(owner));
					optimisticQuestionToolIds.delete(event.toolCallId);
					const currentCompletedTools = read("completedTools");
					const currentActiveTools = read("activeTools");
					const existingTool = currentCompletedTools.find((tool) => tool.toolCallId === event.toolCallId)
						?? currentActiveTools.find((tool) => tool.toolCallId === event.toolCallId);
					stage({
						completedTools: [
							...currentCompletedTools.filter((tool) => tool.toolCallId !== event.toolCallId),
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
						],
						activeTools: currentActiveTools.filter(
							(t) => t.toolCallId !== event.toolCallId,
						),
					});
					if (mutatesWiki(event.toolName)) {
						wikiInvalidated = true;
					}
					emitStreamChange();
					break;
				}
				case "workspace_change":
					filePreview.handleWorkspaceChange(event, () => owns(owner));
					break;
				case "error": {
					flushStreamChange();
					filePreview.markActivePreviewError();
					// Keep the error separate from the reply text so the UI can render
					// it as a distinct, collapsible block rather than inline markdown.
					const existingError = read("streamingError");
					stage({
						streamingError: existingError ? `${existingError}\n${event.message}` : event.message,
					});
					emitStreamChange();
					break;
				}
				case "question":
					// Skip replays of questions the user already answered (the backend
					// may still hold the pending question briefly after the answer POST).
					if (answeredQuestionIds.has(event.questionId)) break;
					flushStreamChange();
					stage({
						pendingQuestion: {
							questionId: event.questionId,
							params: event.params,
							sessionId: owner.sessionId,
							turnId: owner.turnId ?? undefined,
						},
					});
					emitStreamChange();
					break;
				case "question_resolved":
					if (read("pendingQuestion")?.questionId === event.questionId) {
						stage({ pendingQuestion: null });
					}
					emitStreamChange();
					break;
				case "permission_request":
					// Skip replays of asks the user already decided (the backend may
					// re-push the event briefly after the decision POST lands).
					if (answeredPermissionIds.has(event.requestId)) break;
					flushStreamChange();
					stage({
						pendingPermission: {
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
						},
					});
					emitStreamChange();
					break;
				case "permission_resolved":
					if (read("pendingPermission")?.requestId === event.requestId) {
						stage({ pendingPermission: null });
					}
					emitStreamChange();
					break;
				case "turn_steered":
					setStreamingActivity("已注入转向指令", event.prompt.slice(0, 60));
					break;
				case "done":
					flushStreamChange();
					// Final message set with full content
					if (event.fullText) {
						stage({ streamingText: event.fullText });
					}
					emitStreamChange();
					break;
				case "aborted":
					stage({ streamingError: event.message ?? "Stopped by user" });
					emitStreamChange();
					break;
				default:
					// Trace-only events (system_event, skill_loaded, skill_invoked,
					// text/thinking boundaries) still mutate streamingTrace via
					// applyChatTraceEvent above — publish so the UI renders them even
					// when no other event follows (e.g. auto_retry_start during a
					// long provider stall).
					scheduleStreamChange();
					break;
			}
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
				handleStreamEvent(envelope.event, owner, envelope.occurredAt);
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

			isCurrentTurnQueued: () => {
				const state = get();
				if (state.streamingStartedAt !== null) return false;
				if (state.queueBlocker !== null) return true;
				const sessionId = activeOwner?.sessionId ?? currentSessionContext ?? sessionsBridge?.currentSessionId ?? null;
				if (!sessionId) return false;
				return state.chatQueue.some((item) => item.sessionId === sessionId && item.status === "queued");
			},

			getFollowUps: (sessionId) => {
				if (!sessionId) return EMPTY_FOLLOW_UPS;
				return get().followUpQueues.get(sessionId) ?? EMPTY_FOLLOW_UPS;
			},

			isFollowUpPaused: (sessionId) => {
				if (!sessionId) return false;
				return get().followUpPausedSessions.has(sessionId);
			},

			enqueueFollowUp: (sessionId, input) => {
				if (!sessionId) return null;
				const trimmed = input.prompt.trim();
				if (!trimmed && !(input.images?.length) && !hasAttachmentFiles(input.attachments)) return null;
				const state = get();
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
				set({ followUpQueues: nextQueues, followUpPausedSessions: nextPaused });
				return item;
			},

			removeFollowUp: (sessionId, id) => {
				const state = get();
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
				set({ followUpQueues: nextQueues, followUpPausedSessions: nextPaused });
			},

			popFollowUpForEdit: (sessionId, id) => {
				const list = get().followUpQueues.get(sessionId);
				if (!list) return null;
				const target = list.find((item) => item.id === id) ?? null;
				if (!target) return null;
				get().removeFollowUp(sessionId, id);
				return target;
			},

			clearFollowUps: (sessionId) => {
				const state = get();
				const hadQueue = state.followUpQueues.has(sessionId);
				const hadPause = state.followUpPausedSessions.has(sessionId);
				if (!hadQueue && !hadPause) return;
				const nextQueues = hadQueue ? new Map(state.followUpQueues) : state.followUpQueues;
				if (hadQueue) (nextQueues as Map<string, FollowUpItem[]>).delete(sessionId);
				const nextPaused = hadPause ? new Set(state.followUpPausedSessions) : state.followUpPausedSessions;
				if (hadPause) (nextPaused as Set<string>).delete(sessionId);
				set({ followUpQueues: nextQueues, followUpPausedSessions: nextPaused });
			},

			resumeFollowUps: (sessionId) => {
				if (!sessionId) return;
				const state = get();
				if (state.followUpPausedSessions.has(sessionId)) {
					const nextPaused = new Set(state.followUpPausedSessions);
					nextPaused.delete(sessionId);
					set({ followUpPausedSessions: nextPaused });
				}
				const list = get().followUpQueues.get(sessionId);
				if (!list || list.length === 0) return;
				if (!get().isSending && !activeOwner) {
					dispatchNextFollowUp(sessionId);
				}
			},

			steerCurrentTurn: async (prompt, images, attachments) => {
				const owner = activeOwner;
				if (!owner || !owner.turnId || !get().isSending) return false;
				const trimmed = prompt.trim();
				if (!trimmed && !images?.length && !hasAttachmentFiles(attachments)) return false;
				try {
					const res = await steerChat(owner.sessionId, owner.turnId, trimmed, images, attachments);
					return res.steered === true;
				} catch {
					return false;
				}
			},

			steerFollowUp: async (sessionId, id) => {
				const state = get();
				const list = state.followUpQueues.get(sessionId);
				if (!list) return false;
				const index = list.findIndex((item) => item.id === id);
				if (index < 0) return false;
				const item = list[index];
				const remaining = [...list.slice(0, index), ...list.slice(index + 1)];
				const nextQueues = new Map(state.followUpQueues);
				if (remaining.length === 0) nextQueues.delete(sessionId);
				else nextQueues.set(sessionId, remaining);
				set({ followUpQueues: nextQueues });

				const ok = await get().steerCurrentTurn(item.prompt, item.images, item.attachments);
				if (!ok) {
					// Restore the capsule at the front of the queue so user input is never lost.
					const latestQueues = new Map(get().followUpQueues);
					const current = latestQueues.get(sessionId) ?? EMPTY_FOLLOW_UPS;
					latestQueues.set(sessionId, [item, ...current]);
					set({ followUpQueues: latestQueues });
				}
				return ok;
			},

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

			hasPendingBlockedSend: (sessionId) => pendingSendBySession.has(sessionId),

			acknowledgeSessionCompletion: (sessionId, turnId = latestCompletedTurns.get(sessionId)) => {
				if (turnId) seenCompletedTurns.set(sessionId, turnId);
				const prev = get().backgroundCompletedSessionIds;
				if (!prev.has(sessionId)) return;
				const remaining = new Set(prev);
				remaining.delete(sessionId);
				set({ backgroundCompletedSessionIds: remaining });
			},

			refreshQueue: async () => {
				if (typeof getChatQueue !== "function") return;
				const refreshId = ++queueRefreshId;
				try {
					const res = await getChatQueue();
					if (refreshId !== queueRefreshId) return;
					const state = get();
					const active = Array.isArray(res?.active) ? res.active : [];
					const queueChanged = active.length !== state.chatQueue.length || active.some((item, index) => {
						const previous = state.chatQueue[index];
						return item.sessionId !== previous.sessionId || item.turnId !== previous.turnId || item.status !== previous.status
							|| item.questionPending !== previous.questionPending || item.promptPreview !== previous.promptPreview || item.createdAt !== previous.createdAt;
					});
					const nextMax = res?.maxConcurrentSessions;
					const maxChanged = nextMax !== undefined && nextMax !== state.maxConcurrentSessions;
					const nextBlockerResolved = Boolean(state.queueBlocker && currentSessionContext && pendingSendBySession.has(currentSessionContext)
						&& !active.some((item) => item.turnId === state.queueBlocker?.turnId));
					const blockerChanged = nextBlockerResolved !== state.blockerResolved;

					// The active queue drops aborted and failed turns as well. Only the
					// registry's confirmed completions can produce a success badge.
					latestCompletedTurns = new Map((res.completed ?? []).map(({ sessionId, turnId }) => [sessionId, turnId]));
					const completed = new Set(state.backgroundCompletedSessionIds);
					for (const { sessionId } of active) completed.delete(sessionId);
					for (const [sessionId, turnId] of latestCompletedTurns) {
						if (sessionId === sessionsBridge?.currentSessionId) seenCompletedTurns.set(sessionId, turnId);
						if (seenCompletedTurns.get(sessionId) === turnId) completed.delete(sessionId);
						else completed.add(sessionId);
					}
					const completionChanged = completed.size !== state.backgroundCompletedSessionIds.size
						|| [...completed].some((id) => !state.backgroundCompletedSessionIds.has(id));
					if (queueChanged || maxChanged || blockerChanged || completionChanged) {
						set({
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
				set({ chatQueue: get().chatQueue.filter((item) => item.turnId !== turnId) });
				try {
					await abortChat(sessionId, turnId);
				} catch {
					// The queued turn may have already started or finished.
				} finally {
					void get().refreshQueue();
				}
			},

			takeoverQueueBlocker: async () => {
				const state = get();
				const blocker = state.queueBlocker;
				const sessionId = currentSessionContext;
				const generationAtStart = ownerGeneration;
				const pending = sessionId ? pendingSendBySession.get(sessionId) : undefined;
				if (!blocker && !pending) return;
				const shouldAbortBlocker = Boolean(blocker) && !state.blockerResolved;
				if (sessionId) pendingSendBySession.delete(sessionId);
				let nextMessages = state.messages;
				if (pending) {
					// Remove the held optimistic bubble before send() appends a fresh one.
					const last = state.messages[state.messages.length - 1];
					if (last === pending.message || (last?.role === "user" && last.transient && last.content === pending.prompt)) {
						nextMessages = state.messages.slice(0, -1);
					}
				}
				set({
					queueBlocker: null,
					blockerResolved: false,
					...(nextMessages !== state.messages ? { messages: nextMessages } : {}),
				});
				if (shouldAbortBlocker && blocker) {
					try {
						await abortChat(blocker.sessionId, blocker.turnId);
						for (let attempt = 0; attempt < 12; attempt++) {
							if (currentSessionContext !== sessionId || ownerGeneration !== generationAtStart) return;
							const status = await getChatStatus(blocker.sessionId).catch(() => null);
							const streamState = status?.stream?.status;
							if (!streamState || !["queued", "running"].includes(streamState)) break;
							await delay(250);
						}
					} catch {
						// The blocking turn may have already ended.
					}
				}
				if (currentSessionContext !== sessionId || ownerGeneration !== generationAtStart) return;
				if (pending) {
					await get().send(pending.prompt, pending.images, pending.sessionId, pending.attachments, { takeover: true });
				} else {
					void get().refreshQueue();
				}
			},

			cancelPendingBlockedSend: () => {
				const state = get();
				const sessionId = currentSessionContext;
				const pending = sessionId ? pendingSendBySession.get(sessionId) : undefined;
				if (sessionId) pendingSendBySession.delete(sessionId);
				let nextMessages = state.messages;
				if (pending) {
					const last = state.messages[state.messages.length - 1];
					if (last === pending.message || (last?.role === "user" && last.transient && last.content === pending.prompt)) {
						nextMessages = state.messages.slice(0, -1);
					}
				}
				const isEmptyDraftSession = Boolean(sessionId && nextMessages.length === 0);
				set({
					queueBlocker: null,
					blockerResolved: false,
					...(nextMessages !== state.messages ? { messages: nextMessages } : {}),
				});
				// If this was a freshly created empty session whose only message was
				// cancelled before sending, remove the empty session and return to welcome.
				if (isEmptyDraftSession && sessionId) {
					void sessionsBridge?.deleteSession?.(sessionId).catch(() => {});
				}
			},

			dismissQueueBlocker: () => {
				const sessionId = currentSessionContext;
				if (sessionId && pendingSendBySession.has(sessionId)) {
					get().cancelPendingBlockedSend();
					return;
				}
				set({ queueBlocker: null, blockerResolved: false });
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

			submitQuestionResponse: async (questionId, result) => {
				const pending = read("pendingQuestion");
				if (pending?.questionId !== questionId || answeredQuestionIds.has(questionId)) return;
				// Live cards take the scope from the active stream owner; restored cards
				// (persisted across a restart) carry their own stale scope — the backend
				// detects the dead turn and allows a continuation with the saved card.
				const sessionId = activeOwner?.sessionId ?? pending.sessionId;
				const turnId = activeOwner?.turnId ?? pending.turnId;
				if (!sessionId || !turnId) return;
				answeredQuestionIds.add(questionId);
				const currentActiveTools = read("activeTools");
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
					optimisticQuestionToolIds.add(activeQuestionTool.toolCallId);
					patch.activeTools = currentActiveTools.filter((tool) => tool.toolCallId !== activeQuestionTool.toolCallId);
					patch.completedTools = [
						...read("completedTools").filter((tool) => tool.toolCallId !== activeQuestionTool.toolCallId),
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
				const sessionAtSubmit = currentSessionContext;
				const stillOwnsSubmitScope = () =>
					currentSessionContext === sessionAtSubmit
					&& (!activeOwner || (ownerAtSubmit !== null && owns(ownerAtSubmit)));
				commit(patch);
				try {
					// Persist the cancelled card beside the original history entry. Its
					// position must survive later messages and branch edits.
					const anchorEntryId = restored && result.cancelled ? read("messages").at(-1)?.entryId : undefined;
					const response = anchorEntryId
						? await submitChatQuestion(sessionId, turnId, questionId, result, anchorEntryId)
						: await submitChatQuestion(sessionId, turnId, questionId, result);
					if (response.expired && !result.cancelled
						&& (currentSessionContext !== sessionId || read("pendingQuestion")?.questionId !== questionId)) {
						answeredQuestionIds.delete(questionId);
						return;
					}
					if (read("pendingQuestion")?.questionId === questionId) {
						const cancelled = response.cancelledQuestion;
						const nextPatch: Partial<ChatStateFields> = { pendingQuestion: null };
						if (cancelled && currentSessionContext === sessionId) {
							const msgs = read("messages");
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
						commit(nextPatch);
					}
					if (response.expired && !result.cancelled) {
						await get().send(restoredQuestionPrompt(questionId, pending.params, result, pending.createdAt), undefined, sessionId);
					} else if (typeof sessionsBridge?.clearPendingQuestionFlag === "function") {
						sessionsBridge.clearPendingQuestionFlag(sessionId);
					}
				} catch (err) {
					if (restored && read("pendingQuestion")?.questionId !== questionId) {
						answeredQuestionIds.delete(questionId);
						return;
					}
					if (stillOwnsSubmitScope()) {
						// If the server reports 404, the question turn already ended or
						// was aborted — do not resurrect the dead card on screen.
						const isExpiredOnServer = err instanceof ApiError && err.status === 404;
						const rollbackPatch: Partial<ChatStateFields> = {};
						if (restored && read("pendingQuestion")?.questionId === questionId) {
							if (isExpiredOnServer) rollbackPatch.pendingQuestion = null;
							else answeredQuestionIds.delete(questionId);
						} else if (!restored && !optimisticToolCallId && !isExpiredOnServer) {
							// Restore the live question card when there was no optimistic tool row
							// (e.g. dismissQuestion cancellation), so transient network errors never
							// hide the card while the backend keeps holding the session queue.
							rollbackPatch.pendingQuestion = pending;
							answeredQuestionIds.delete(questionId);
						}
						if (optimisticToolCallId && optimisticQuestionToolIds.has(optimisticToolCallId)) {
							optimisticQuestionToolIds.delete(optimisticToolCallId);
							if (!isExpiredOnServer) {
								rollbackPatch.completedTools = read("completedTools").filter((tool) => tool.toolCallId !== optimisticToolCallId);
								if (activeQuestionTool) rollbackPatch.activeTools = [...read("activeTools"), activeQuestionTool];
								rollbackPatch.pendingQuestion = pending;
								answeredQuestionIds.delete(questionId);
							}
						}
						rollbackPatch.streamingError = isExpiredOnServer
							? "该提问已失效或已被中止"
							: (err instanceof Error ? err.message : "提交回答失败");
						commit(rollbackPatch);
					}
				}
			},

			dismissQuestion: async (questionId) => {
				await get().submitQuestionResponse(questionId, { answers: [], cancelled: true });
			},

			submitPermissionResponse: async (requestId, decision, reason) => {
				const pending = read("pendingPermission");
				if (pending?.requestId !== requestId) return;
				// Live cards take the scope from the active stream owner; job-stream
				// cards carry their own run scope on the pending record.
				const sessionId = activeOwner?.sessionId ?? pending.sessionId;
				const turnId = activeOwner?.turnId ?? pending.turnId;
				if (!sessionId || !turnId) return;
				const ownerAtSubmit = activeOwner;
				const sessionAtSubmit = currentSessionContext;
				const stillOwnsSubmitScope = () =>
					currentSessionContext === sessionAtSubmit
					&& (!activeOwner || (ownerAtSubmit !== null && owns(ownerAtSubmit)));
				answeredPermissionIds.add(requestId);
				commit({ pendingPermission: null });
				try {
					await submitChatPermission(sessionId, turnId, requestId, decision, reason);
				} catch (err) {
					if (stillOwnsSubmitScope()) {
						answeredPermissionIds.delete(requestId);
						commit({
							pendingPermission: pending,
							streamingError: err instanceof Error ? err.message : "提交审批失败",
						});
					}
				}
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

			restorePendingQuestion: (question) => {
				if (read("pendingQuestion")) return;
				if (!question || answeredQuestionIds.has(question.questionId)) return;
				set({ pendingQuestion: question });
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
