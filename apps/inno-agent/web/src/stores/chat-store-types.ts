import type { ChatQueueItem, InlineImage } from "../api/chat.js";
import type {
	ChatAttachments,
	ChatMessage,
	ChatStreamEvent,
	ChatToolRecord,
	ChatTraceStep,
	PendingPermission,
	PendingQuestion,
	PermissionDecisionKind,
	QuestionnaireResult,
	StreamSnapshot,
} from "../types/chat.js";
import type { JobRunStreamEvent } from "../types/jobs.js";
import type { StreamingTarget } from "./chat-file-preview-coordinator.js";

export type TerminalChatStreamEvent = Extract<ChatStreamEvent, { type: "done" | "error" | "aborted" }>;

export interface ActiveStreamOwner {
	resumed?: boolean;
	sessionId: string;
	clientRequestId: string;
	turnId: string | null;
	generation: number;
	baselineMessageCount?: number;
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

export interface PendingBlockedSend {
	prompt: string;
	images?: InlineImage[];
	sessionId: string;
	attachments?: ChatAttachments;
	blocking: { sessionId: string; turnId: string; questionPending: boolean };
	message: ChatMessage;
}

/**
 * Minimal interface `chat-store` needs from `sessions-store`, registered at
 * module initialization by `sessions-store.ts` to keep store dependencies acyclic.
 */
export interface SessionsStoreBridge {
	readonly currentSessionId: string | null;
	deleteSession?(id: string): Promise<void>;
	refreshUntilTopic?(sessionId: string): Promise<void>;
	clearPendingQuestionFlag?(sessionId: string): void;
	getSessionUnfinishedTurnId?(sessionId: string): string | undefined;
}

export interface FollowUpItem {
	id: string;
	sessionId: string;
	prompt: string;
	images?: InlineImage[];
	attachments?: ChatAttachments;
	createdAt: number;
}

interface PendingComposerSkill {
	key: string;
	prompt?: string;
	displayName?: string;
}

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
	backgroundUnfinishedSessionIds: ReadonlySet<string>;
	/** Reactive set of session IDs currently holding a blocked optimistic send. */
	pendingBlockedSessionIds: ReadonlySet<string>;
	/** Durable map of sessionId -> last acknowledged unfinished turnId (persisted in localStorage). */
	seenUnfinishedTurns: ReadonlyMap<string, string>;
	/** Optional draft text queued from another page (e.g. Skills -> Use in workspace) to prefill the composer without auto-sending. */
	pendingComposerDraft: string | null;
	/** Optional skill request queued from the sidebar private skills panel or Skills library to insert a skill bubble. */
	pendingComposerSkill: PendingComposerSkill | null;
	/** Optional workspace-relative file paths queued from the sidebar "Add to conversation" action. */
	pendingComposerFiles: string[] | null;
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

export const CHAT_RETRY_INPUT_CACHE_LIMIT = 24;
export const CHAT_SEEN_COMPLETED_TURNS_LIMIT = 100;
export const CHAT_SEEN_UNFINISHED_TURNS_LIMIT = 200;
export const CHAT_ANSWERED_IDS_LIMIT = 512;

export interface ChatState extends ChatStateFields {
	isCurrentTurnQueued: () => boolean;
	getFollowUps: (sessionId: string | null | undefined) => FollowUpItem[];
	isFollowUpPaused: (sessionId: string | null | undefined) => boolean;
	enqueueFollowUp: (
		sessionId: string,
		input: { prompt: string; images?: InlineImage[]; attachments?: ChatAttachments },
	) => FollowUpItem | null;
	removeFollowUp: (sessionId: string, id: string) => void;
	reorderFollowUps: (sessionId: string, orderedIds: string[]) => void;
	popFollowUpForEdit: (sessionId: string, id: string) => FollowUpItem | null;
	clearFollowUps: (sessionId: string) => void;
	resumeFollowUps: (sessionId: string) => void;
	steerCurrentTurn: (prompt: string, images?: InlineImage[], attachments?: ChatAttachments) => Promise<boolean>;
	steerFollowUp: (sessionId: string, id: string) => Promise<boolean>;
	cancelPendingSteer: (steerId: string) => Promise<boolean>;
	bindSessionsBridge: (bridge: SessionsStoreBridge) => void;
	send: (
		prompt: string,
		images?: InlineImage[],
		sessionIdOverride?: string | null,
		attachments?: ChatAttachments,
		options?: { takeover?: boolean; disableGenerativeUi?: boolean },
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
	forgetSession: (sessionId: string) => void;
	loadHistory: (messages: ChatMessage[], sessionId?: string) => void;
	branchBefore: (entryId: string) => boolean;
	showError: (message: string) => void;
	setLoadingHistory: (loading: boolean) => void;
	restorePendingQuestion: (question: PendingQuestion | null) => void;
	setPendingComposerDraft: (text: string | null) => void;
	consumePendingComposerDraft: () => string | null;
	setPendingComposerSkill: (skill: PendingComposerSkill | null) => void;
	consumePendingComposerSkill: () => PendingComposerSkill | null;
	setPendingComposerFiles: (paths: string[] | null) => void;
	consumePendingComposerFiles: () => string[] | null;
}

/** Internal runtime context shared by chat-store slices within a single store instance. */
export interface ChatStoreRuntimeContext {
	get: () => ChatState;
	set: (partial: Partial<ChatStateFields>) => void;
	read: <K extends keyof ChatStateFields>(key: K) => ChatStateFields[K];
	stage: (patch: Partial<ChatStateFields>) => void;
	commit: (extra?: Partial<ChatStateFields>) => void;
	flushStreamChange: () => void;
	getActiveOwner: () => ActiveStreamOwner | null;
	owns: (owner: ActiveStreamOwner) => boolean;
	getOwnerGeneration: () => number;
	getCurrentSessionContext: () => string | null;
	getSessionsBridge: () => SessionsStoreBridge | null;
	pendingSendBySession: Map<string, PendingBlockedSend>;
	seenCompletedTurns: Map<string, string>;
	seenUnfinishedTurns: Map<string, string>;
	answeredQuestionIds: Set<string>;
	answeredPermissionIds: Set<string>;
	optimisticQuestionToolIds: Set<string>;
}
