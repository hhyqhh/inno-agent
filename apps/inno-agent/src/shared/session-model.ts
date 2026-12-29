import type { ChatAttachments } from "./attachments.js";

/** A persistable pending question (no resolve callback), so the card can be
 *  restored after a full process restart. Defined in shared/ so session-model
 *  does not depend on agent/. */
export interface PersistedQuestion {
	questionId: string;
	sessionId: string;
	turnId: string;
	params: unknown;
	createdAt: string;
}

/**
 * Session summary/metadata types and active-branch selection shared across
 * server routes, L3 memory indexer, and skill-generator trace extraction.
 */

export interface TurnModelConfig {
	provider?: string;
	modelId?: string;
	thinkingLevel?: string;
}

export interface ModelSwitchNotice {
	fromProvider?: string;
	fromModelId?: string;
	fromThinkingLevel?: string;
	toProvider?: string;
	toModelId?: string;
	toThinkingLevel?: string;
}

export interface SessionMessageSummary {
	role: "user" | "assistant";
	content: string;
	timestamp: number;
	/** PI session-tree entry backing this visible message. User entry IDs let
	 * the Web UI branch immediately before a question when it is edited. */
	entryId?: string;
	parentEntryId?: string | null;
	thinking?: string;
	/** PI's final reason for ending the assistant message. Kept so cold-start
	 * history can classify legacy traces whose sidecar predates terminal events. */
	stopReason?: string;
	tools?: Array<{
		toolCallId: string;
		toolName: string;
		args: unknown;
		contentOffset?: number;
		result?: unknown;
		isError?: boolean;
	}>;
	/** Normalized PI stream records restored from the UI-only trace sidecar. */
	traceEvents?: SessionTraceEvent[];
	/** Message count before this turn started; lets the UI deterministically fold
	 *  intermediate assistant/user records created by mid-turn `steer` calls. */
	traceBaselineIndex?: number;
	traceStartedAt?: string;
	traceFinishedAt?: string;
	cancelledQuestions?: CancelledSessionQuestion[];
	channel?: SessionChannel;
	/** Distinguishes background-appended notifications (in-app scheduled reminders,
	 *  manual context compaction receipts, or brought-back btw Q/A notes) from normal assistant replies. */
	notificationKind?: "scheduler" | "compaction" | "btw";
	/** Active model/thinking configuration recorded for this user turn. */
	modelConfig?: TurnModelConfig;
	/** Set on user turns (turn 2+) when the effective model or thinking level
	 *  changed compared to the previous user turn on the active branch. */
	modelSwitch?: ModelSwitchNotice;
	images?: Array<{ previewUrl: string; mimeType: string }>;
	/** Structured chat attachments (bubble bindings + loose files) merged in
	 * from the attachments sidecar; not stored in the session JSONL itself. */
	attachments?: ChatAttachments;
}

export interface SessionTraceEvent {
	eventId?: number;
	traceId?: string;
	occurredAt?: string;
	event: Record<string, unknown>;
}

export type SessionChannel = "cli" | "web" | "feishu" | "qq" | "wechat" | "scheduler" | "unknown";

export const TOPIC_UPGRADE_MESSAGE_THRESHOLD = 6;

export interface SessionSummary {
	id: string;
	name: string;
	createdAt: string;
	updatedAt: string;
	messageCount: number;
	preview: string;
	channels: SessionChannel[];
	/** Immutable birthplace of the session (web/cli/feishu/wechat/scheduler). */
	origin?: SessionChannel;
	/** True once a topic (manual or auto-generated) has been recorded. */
	hasTopic?: boolean;
	/** True while an auto-generated preview is waiting for its richer summary. */
	topicPendingUpgrade?: boolean;
	/** True when this session has an unanswered persisted ask_user_question card. */
	hasPendingQuestion?: boolean;
	/** Latest turn when it ended abnormally (crash/restart interruption, error, or non-user abort). */
	lastUnfinishedTurn?: UnfinishedTurnSummary;
}

export interface UnfinishedTurnSummary {
	turnId: string;
	status: "interrupted" | "error" | "aborted";
}

export type SessionTopicMetadata = Record<string, { topic: string; updatedAt: string; generated?: boolean; upgraded?: boolean }>;

export type SessionChannelMetadata = Record<string, { channels: SessionChannel[]; origin?: SessionChannel; updatedAt: string }>;

export interface CancelledSessionQuestion extends PersistedQuestion {
	anchorEntryId?: string;
}

export interface SessionQuestions {
	pending?: PersistedQuestion;
	cancelled?: CancelledSessionQuestion[];
}

export type SessionQuestionMetadata = Record<string, SessionQuestions>;
export type UpdateSessionQuestionMetadata = (update: (metadata: SessionQuestionMetadata) => SessionQuestionMetadata) => Promise<void>;

export function withoutPendingSessionQuestion(metadata: SessionQuestionMetadata, sessionId: string): SessionQuestionMetadata {
	const next = { ...metadata };
	const cancelled = metadata[sessionId]?.cancelled;
	if (cancelled?.length) next[sessionId] = { cancelled };
	else delete next[sessionId];
	return next;
}

/** Keep cancellations on the branch containing the original question. */
export function mergeCancelledSessionQuestions(
	messages: SessionMessageSummary[],
	cancelled: CancelledSessionQuestion[] = [],
): SessionMessageSummary[] {
	if (!cancelled.length) return messages;
	const result = [...messages];
	for (const question of cancelled) {
		const askedAt = Date.parse(question.createdAt);
		const index = question.anchorEntryId
			? messages.findIndex((message) => message.entryId === question.anchorEntryId)
			: messages.reduce((last, message, index) => message.timestamp <= askedAt ? index : last, -1);
		if (index < 0) continue;
		const message = result[index]!;
		result[index] = { ...message, cancelledQuestions: [...(message.cancelledQuestions ?? []), question] };
	}
	return result;
}

export function mergeChannels(a: SessionChannel[], b: SessionChannel[]): SessionChannel[] {
	return Array.from(new Set([...a, ...b])).sort();
}

/**
 * Select the currently active path from PI's append-only session tree.
 */
export function selectActiveSessionEntries(entries: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
	const treeEntries = entries.filter((entry) => entry.type !== "session" && typeof entry.id === "string");
	const leaf = treeEntries.at(-1);
	if (!leaf) return entries;

	const byId = new Map(treeEntries.map((entry) => [entry.id as string, entry]));
	const activeIds = new Set<string>();
	let current: Record<string, unknown> | undefined = leaf;
	while (current && typeof current.id === "string" && !activeIds.has(current.id)) {
		activeIds.add(current.id);
		current = typeof current.parentId === "string" ? byId.get(current.parentId) : undefined;
	}

	return entries.filter((entry) => entry.type === "session" || (typeof entry.id === "string" && activeIds.has(entry.id)));
}
