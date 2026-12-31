import { randomUUID } from "node:crypto";
import { logger } from "../logger.js";
import type { ChatAttachments } from "../shared/attachments.js";
import { incCounter } from "../telemetry/local-telemetry.js";

export type StreamStatus = "queued" | "running" | "completed" | "error" | "aborted";

export type ChatStreamEvent = Record<string, unknown> & { type: string };

export interface StreamEventEnvelope {
	eventId: number;
	sessionId: string;
	turnId: string;
	clientRequestId: string;
	/** Stable per-turn trace identity used by the UI sidecar and reconnects. */
	traceId: string;
	occurredAt: string;
	event: ChatStreamEvent;
}

interface StreamInputSnapshot {
	prompt: string;
	submittedAt: string;
	images: Array<{ mimeType: string; workspacePath: string; previewUrl?: string }>;
	/** Structured attachments accepted with this turn (bubble bindings + loose files). */
	attachments?: ChatAttachments;
}

interface ActiveStreamTool {
	toolCallId: string;
	toolName: string;
	args?: unknown;
	/** Latest partial result emitted while the tool is still running. */
	partialResult?: unknown;
	startedAt: string;
}

interface CompletedStreamTool extends ActiveStreamTool {
	result?: unknown;
	isError: boolean;
	finishedAt: string;
}

export interface PendingQuestionSnapshot {
	questionId: string;
	params: unknown;
	createdAt: string;
}

export interface StreamPersistence {
	persisted: boolean;
	finalMessageCount?: number;
	finalSessionRevision?: string;
}

export interface TurnLedgerRecord {
	turnId: string;
	sessionId: string;
	clientRequestId: string;
	workspaceId: string;
	status: StreamStatus | "interrupted";
	createdAt: string;
	startedAt?: string;
	finishedAt?: string;
	promptPreview: string;
	pendingQuestionId?: string;
	pendingQuestion?: PendingQuestionSnapshot;
	terminalReason?: string;
	persisted: boolean;
	finalMessageCount?: number;
	finalSessionRevision?: string;
}

/**
 * Optional durable turn-ledger hook plugged into `StreamRegistry` by the server
 * bootstrap (backed by `state.db`). All callbacks are best-effort so persistence
 * errors never disrupt live SSE streaming.
 */
export interface TurnLedgerAdapter {
	recordCreated(state: SessionStreamState): void;
	recordRunning(state: SessionStreamState): void;
	recordPendingQuestion(state: SessionStreamState): void;
	recordFinished(state: SessionStreamState): void;
	getLatestInterruptedForSession(sessionId: string): TurnLedgerRecord | null;
}

export function hasCompleteTurnAfterBaseline(
	messages: ReadonlyArray<{ role: string }>,
	baselineMessageCount: number,
): boolean {
	const tail = messages.slice(baselineMessageCount);
	let latestUserIndex = -1;
	for (let index = tail.length - 1; index >= 0; index--) {
		if (tail[index]?.role === "user") {
			latestUserIndex = index;
			break;
		}
	}
	return latestUserIndex >= 0 &&
		tail.slice(latestUserIndex + 1).some((message) => message.role === "assistant");
}

export interface SessionStreamState {
	sessionId: string;
	turnId: string;
	clientRequestId: string;
	workspaceId: string;
	/** Server-only; omitted from public snapshots. */
	workspaceRoot: string;
	status: StreamStatus;
	createdAt: string;
	startedAt?: string;
	finishedAt?: string;
	inputSnapshot: StreamInputSnapshot;
	activeTools: ActiveStreamTool[];
	completedTools: CompletedStreamTool[];
	pendingQuestion?: PendingQuestionSnapshot;
	lastEventId: number;
	history: StreamEventEnvelope[];
	subscribers: Set<(event: StreamEventEnvelope) => void>;
	cancelRequested: boolean;
	terminalEventPublished: boolean;
	terminalReason?: string;
	baselineMessageCount: number;
	baselineSessionRevision: string;
	persisted: boolean;
	finalMessageCount?: number;
	finalSessionRevision?: string;
}

export interface CreateTurnInput {
	sessionId: string;
	clientRequestId: string;
	workspaceId: string;
	workspaceRoot: string;
	inputSnapshot: StreamInputSnapshot;
	baselineMessageCount: number;
	baselineSessionRevision: string;
}

const TERMINAL_TYPES = new Set(["done", "error", "aborted"]);
const ACTIVE_STATUSES = new Set<StreamStatus>(["queued", "running"]);
const MAX_TEXT = 256_000;
const MAX_PAYLOAD = 64_000;

function compact(value: unknown, limit = MAX_PAYLOAD): unknown {
	if (typeof value === "string") return value.length > limit ? `${value.slice(0, limit)}…[truncated]` : value;
	try {
		const json = JSON.stringify(value);
		if (json.length <= limit) return value;
		return { truncated: true, preview: json.slice(0, limit) };
	} catch {
		return String(value).slice(0, limit);
	}
}

function compactEvent(event: ChatStreamEvent): ChatStreamEvent {
	const next = { ...event };
	if (typeof next.delta === "string") next.delta = compact(next.delta, MAX_TEXT);
	if (typeof next.fullText === "string") next.fullText = compact(next.fullText, MAX_TEXT);
	if ("args" in next) next.args = compact(next.args);
	if ("result" in next) next.result = compact(next.result);
	if ("partialResult" in next) next.partialResult = compact(next.partialResult, 16_000);
	if ("params" in next) next.params = compact(next.params);
	if (Array.isArray(next.changes)) {
		const changes: unknown[] = [];
		let size = 2;
		for (const change of next.changes) {
			const item = compact(change, 8_000);
			const itemSize = (JSON.stringify(item) ?? "").length + 1;
			if (size + itemSize > MAX_PAYLOAD) break;
			changes.push(item);
			size += itemSize;
		}
		if (changes.length < next.changes.length) next.truncated = true;
		next.changes = changes;
	} else if ("changes" in next) {
		next.changes = compact(next.changes);
	}
	if ("preview" in next) next.preview = compact(next.preview);
	if ("content" in next) next.content = compact(next.content);
	if ("detail" in next) next.detail = compact(next.detail);
	if ("skills" in next) next.skills = compact(next.skills);
	return next;
}

function notifySubscriber(
	state: SessionStreamState,
	subscriber: (event: StreamEventEnvelope) => void,
	envelope: StreamEventEnvelope,
): boolean {
	try {
		subscriber(envelope);
		return true;
	} catch (error) {
		state.subscribers.delete(subscriber);
		try {
			logger.warn({ error, sessionId: state.sessionId, turnId: state.turnId }, "chat stream subscriber failed");
		} catch {
			// Observability must never break stream delivery or finalization.
		}
		return false;
	}
}

function reduceStreamState(state: SessionStreamState, event: ChatStreamEvent): void {
	if (event.type === "stream_state") {
		const status = event.status;
		if (status === "running" && state.status === "queued") {
			state.status = "running";
			state.startedAt = new Date().toISOString();
		}
		return;
	}
	if (event.type === "tool_start") {
		const toolCallId = typeof event.toolCallId === "string" ? event.toolCallId : "";
		if (!toolCallId) return;
		const tool: ActiveStreamTool = {
			toolCallId,
			toolName: typeof event.toolName === "string" ? event.toolName : "tool",
			args: event.args,
			startedAt: new Date().toISOString(),
		};
		state.activeTools = [...state.activeTools.filter((item) => item.toolCallId !== toolCallId), tool];
		return;
	}
	if (event.type === "tool_update") {
		const toolCallId = typeof event.toolCallId === "string" ? event.toolCallId : "";
		if (!toolCallId) return;
		const active = state.activeTools.find((item) => item.toolCallId === toolCallId);
		if (active) {
			state.activeTools = state.activeTools.map((item) => item.toolCallId === toolCallId
				? {
					...item,
					...(typeof event.toolName === "string" && event.toolName ? { toolName: event.toolName } : {}),
					...(event.args !== undefined ? { args: event.args } : {}),
					...(event.partialResult !== undefined ? { partialResult: event.partialResult } : {}),
				}
				: item);
		} else {
			// Be tolerant of a reconnect that starts at an update event.
			state.activeTools = [...state.activeTools, {
				toolCallId,
				toolName: typeof event.toolName === "string" && event.toolName ? event.toolName : "tool",
				...(event.args !== undefined ? { args: event.args } : {}),
				...(event.partialResult !== undefined ? { partialResult: event.partialResult } : {}),
				startedAt: new Date().toISOString(),
			}];
		}
		return;
	}
	if (event.type === "tool_end") {
		const toolCallId = typeof event.toolCallId === "string" ? event.toolCallId : "";
		if (!toolCallId) return;
		const active = state.activeTools.find((item) => item.toolCallId === toolCallId);
		state.activeTools = state.activeTools.filter((item) => item.toolCallId !== toolCallId);
		const completed: CompletedStreamTool = {
			...(active ?? {
				toolCallId,
				toolName: typeof event.toolName === "string" ? event.toolName : "tool",
				startedAt: new Date().toISOString(),
			}),
			result: event.result,
			isError: event.isError === true,
			finishedAt: new Date().toISOString(),
		};
		const existingIdx = state.completedTools.findIndex((item) => item.toolCallId === toolCallId);
		if (existingIdx >= 0) {
			state.completedTools.splice(existingIdx, 1);
		}
		state.completedTools.push(completed);
		if (state.completedTools.length > MAX_COMPLETED_STREAM_TOOLS) {
			state.completedTools.splice(0, state.completedTools.length - MAX_COMPLETED_STREAM_TOOLS);
		}
		return;
	}
	if (event.type === "question") {
		if (typeof event.questionId === "string") {
			state.pendingQuestion = {
				questionId: event.questionId,
				params: event.params,
				createdAt: new Date().toISOString(),
			};
		}
		return;
	}
	if (event.type === "question_resolved" && state.pendingQuestion?.questionId === event.questionId) {
		state.pendingQuestion = undefined;
	}
}

export class StreamRegistry {
	private readonly streamsByTurn = new Map<string, SessionStreamState>();
	private readonly latestTurnBySession = new Map<string, string>();
	/** Non-chat streaming runs (e.g. manual job SSE runs) holding a session. */
	private readonly externalSessionRuns = new Map<string, string>();
	private ledger: TurnLedgerAdapter | null = null;

	setLedger(ledger: TurnLedgerAdapter | null): void {
		this.ledger = ledger;
	}

	clearLedgerIf(expected: TurnLedgerAdapter | null): void {
		if (expected && this.ledger === expected) {
			this.ledger = null;
		}
	}

	private notifyLedger(op: string, state: SessionStreamState, fn: (ledger: TurnLedgerAdapter) => void): void {
		const ledger = this.ledger;
		if (!ledger) return;
		try {
			fn(ledger);
		} catch (error) {
			try {
				logger.warn({ error, op, sessionId: state.sessionId, turnId: state.turnId }, "turn ledger persistence failed");
			} catch {
				// Persistence telemetry must never break stream delivery.
			}
		}
	}

	getLatestInterrupted(sessionId: string): TurnLedgerRecord | null {
		const ledger = this.ledger;
		if (!ledger) return null;
		try {
			return ledger.getLatestInterruptedForSession(sessionId);
		} catch (error) {
			try {
				logger.warn({ error, sessionId }, "turn ledger lookup failed");
			} catch {
				// Best effort.
			}
			return null;
		}
	}

	createTurn(input: CreateTurnInput): SessionStreamState {
		if (this.hasActiveSessionWork(input.sessionId)) throw new Error("active_turn_exists");
		const now = new Date().toISOString();
		const state: SessionStreamState = {
			...input,
			turnId: randomUUID(),
			status: "queued",
			createdAt: now,
			activeTools: [],
			completedTools: [],
			lastEventId: 0,
			history: [],
			subscribers: new Set(),
			cancelRequested: false,
			terminalEventPublished: false,
			persisted: false,
		};
		this.streamsByTurn.set(state.turnId, state);
		this.latestTurnBySession.set(state.sessionId, state.turnId);
		incCounter("inno_turns_started_total");
		this.notifyLedger("create", state, (ledger) => ledger.recordCreated(state));
		return state;
	}

	getByTurn(turnId: string): SessionStreamState | undefined { return this.streamsByTurn.get(turnId); }

	getLatest(sessionId: string): SessionStreamState | undefined {
		const turnId = this.latestTurnBySession.get(sessionId);
		return turnId ? this.streamsByTurn.get(turnId) : undefined;
	}

	getActiveForSession(sessionId: string): SessionStreamState | undefined {
		const state = this.getLatest(sessionId);
		return state && ACTIVE_STATUSES.has(state.status) ? state : undefined;
	}

	/** True when either a chat stream turn or a manual job stream is active for this session. */
	hasActiveSessionWork(sessionId: string): boolean {
		return Boolean(this.getActiveForSession(sessionId)) || this.externalSessionRuns.has(sessionId);
	}

	/** Reserve a session for an external streaming run (e.g. POST /api/jobs/:id/run/stream). */
	acquireSessionRun(sessionId: string, runId: string): boolean {
		if (this.hasActiveSessionWork(sessionId)) return false;
		this.externalSessionRuns.set(sessionId, runId);
		return true;
	}

	releaseSessionRun(sessionId: string, runId: string): void {
		if (this.externalSessionRuns.get(sessionId) === runId) {
			this.externalSessionRuns.delete(sessionId);
		}
	}

	getActiveForWorkspace(workspaceId: string): SessionStreamState | undefined {
		for (const state of this.streamsByTurn.values()) {
			if (state.workspaceId === workspaceId && ACTIVE_STATUSES.has(state.status)) return state;
		}
		return undefined;
	}

	listActive(): SessionStreamState[] {
		const active: SessionStreamState[] = [];
		for (const state of this.streamsByTurn.values()) {
			if (ACTIVE_STATUSES.has(state.status)) active.push(state);
		}
		return active.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	}

	listCompleted(): Array<{ sessionId: string; turnId: string }> {
		const completed = [];
		for (const [sessionId, turnId] of this.latestTurnBySession) {
			if (this.streamsByTurn.get(turnId)?.status === "completed") completed.push({ sessionId, turnId });
		}
		return completed;
	}

	/**
	 * List sessions whose latest in-memory turn ended abnormally, excluding
	 * explicit user cancellations where `cancelRequested` is true.
	 */
	listUnfinished(): Array<{ sessionId: string; turnId: string; status: "error" | "aborted" }> {
		const unfinished: Array<{ sessionId: string; turnId: string; status: "error" | "aborted" }> = [];
		for (const [sessionId, turnId] of this.latestTurnBySession) {
			const state = this.streamsByTurn.get(turnId);
			if (!state) continue;
			if (state.status === "error") {
				unfinished.push({ sessionId, turnId, status: "error" });
			} else if (state.status === "aborted" && !state.cancelRequested) {
				unfinished.push({ sessionId, turnId, status: "aborted" });
			}
		}
		return unfinished;
	}

	publishStreamEvent(state: SessionStreamState, event: ChatStreamEvent): StreamEventEnvelope {
		if (TERMINAL_TYPES.has(event.type)) throw new Error(`terminal event ${event.type} must use finishTurn()`);
		if (state.terminalEventPublished) throw new Error("cannot publish after terminal event");
		if (event.type === "stream_state") {
			const nextStatus = event.status;
			const alreadyPublishedQueued = state.history.some((item) => item.event.type === "stream_state" && item.event.status === "queued");
			if (nextStatus === "queued" && state.status === "queued" && !alreadyPublishedQueued) {
				// Initial state announcement; createTurn already owns the queued state.
			} else if (nextStatus === "running" && state.status === "queued") {
				// The only non-terminal state transition.
			} else {
				throw new Error(`invalid stream transition ${state.status} -> ${String(nextStatus)}`);
			}
		} else if (state.status !== "running") {
			throw new Error(`cannot publish ${event.type} while stream is ${state.status}`);
		}
		const prevStatus = state.status;
		const prevQuestionId = state.pendingQuestion?.questionId;
		const compacted = compactEvent(event);
		reduceStreamState(state, compacted);
		if (prevStatus !== "running" && state.status === "running") {
			this.notifyLedger("running", state, (ledger) => ledger.recordRunning(state));
		}
		if (state.pendingQuestion?.questionId !== prevQuestionId) {
			this.notifyLedger("pending_question", state, (ledger) => ledger.recordPendingQuestion(state));
		}
		const envelope: StreamEventEnvelope = {
			eventId: ++state.lastEventId,
			sessionId: state.sessionId,
			turnId: state.turnId,
			clientRequestId: state.clientRequestId,
			traceId: state.turnId,
			occurredAt: new Date().toISOString(),
			event: compacted,
		};
		state.history.push(envelope);
		trimStreamHistory(state);
		for (const subscriber of [...state.subscribers]) notifySubscriber(state, subscriber, envelope);
		return envelope;
	}

	finishTurn(
		state: SessionStreamState,
		status: Exclude<StreamStatus, "queued" | "running">,
		event: ChatStreamEvent,
		persistence: StreamPersistence,
	): StreamEventEnvelope | undefined {
		if (state.terminalEventPublished) return undefined;
		const validTransition = state.status === "queued"
			? status === "aborted"
			: state.status === "running" && (status === "completed" || status === "error" || status === "aborted");
		if (!validTransition) throw new Error(`invalid stream transition ${state.status} -> ${status}`);
		const expectedType = status === "completed" ? "done" : status;
		if (event.type !== expectedType) throw new Error(`terminal status ${status} requires ${expectedType} event`);
		state.terminalEventPublished = true;
		state.status = status;
		state.finishedAt = new Date().toISOString();
		state.terminalReason = typeof event.message === "string" ? event.message : undefined;
		state.persisted = persistence.persisted;
		state.finalMessageCount = persistence.finalMessageCount;
		state.finalSessionRevision = persistence.finalSessionRevision;
		state.pendingQuestion = undefined;
		const terminalEvent = compactEvent({ ...event, ...persistence });
		const envelope: StreamEventEnvelope = {
			eventId: ++state.lastEventId,
			sessionId: state.sessionId,
			turnId: state.turnId,
			clientRequestId: state.clientRequestId,
			traceId: state.turnId,
			occurredAt: new Date().toISOString(),
			event: terminalEvent,
		};
		state.history.push(envelope);
		incCounter(`inno_turns_${status}_total`);
		this.notifyLedger("finish", state, (ledger) => ledger.recordFinished(state));
		for (const subscriber of [...state.subscribers]) notifySubscriber(state, subscriber, envelope);
		state.subscribers.clear();
		this.scheduleExpiredTurnCleanup();
		return envelope;
	}

	private cleanupTimer: ReturnType<typeof setTimeout> | null = null;

	private scheduleExpiredTurnCleanup(ttlMs = 300_000): void {
		if (this.cleanupTimer) return;
		this.cleanupTimer = setTimeout(() => {
			this.cleanupTimer = null;
			this.cleanupExpiredTurns(Date.now(), ttlMs);
			// Re-arm if any non-active turns are still within their TTL window.
			for (const state of this.streamsByTurn.values()) {
				if (!ACTIVE_STATUSES.has(state.status)) {
					this.scheduleExpiredTurnCleanup(ttlMs);
					break;
				}
			}
		}, ttlMs);
		this.cleanupTimer.unref();
	}

	subscribe(state: SessionStreamState, after: number, subscriber: (event: StreamEventEnvelope) => void): () => void {
		// JS execution is single-threaded: replay and registration are atomic with
		// respect to publishStreamEvent(), so no event can fall into a gap here.
		let healthy = true;
		let replayed = 0;
		for (const event of state.history) {
			if (event.eventId <= after) continue;
			// Skip coalesced prefix blocks that already include `after` to avoid
			// replaying duplicate prefix text when a very stale cursor lands inside one.
			const mergedFrom = mergedBlockStartIds.get(event);
			if (mergedFrom !== undefined && after >= mergedFrom) continue;
			if (!notifySubscriber(state, subscriber, event)) {
				healthy = false;
				break;
			}
			replayed += 1;
		}
		if (replayed > 0) incCounter("inno_stream_replay_events_total", replayed);
		if (healthy && !state.terminalEventPublished) state.subscribers.add(subscriber);
		return () => state.subscribers.delete(subscriber);
	}

	requestCancel(state: SessionStreamState): boolean {
		if (!ACTIVE_STATUSES.has(state.status)) return false;
		state.cancelRequested = true;
		return true;
	}

	toPublicSnapshot(state: SessionStreamState) {
		const { workspaceRoot: _workspaceRoot, history: _history, subscribers: _subscribers, ...snapshot } = state;
		return {
			...snapshot,
			inputSnapshot: {
				...snapshot.inputSnapshot,
				images: snapshot.inputSnapshot.images.map((image) => ({
					...image,
					previewUrl: `/api/workspace/raw?workspaceId=${encodeURIComponent(snapshot.workspaceId)}&path=${encodeURIComponent(image.workspacePath)}`,
				})),
			},
		};
	}

	cleanupExpiredTurns(now = Date.now(), ttlMs = 300_000): number {
		let removed = 0;
		for (const [turnId, state] of this.streamsByTurn) {
			if (ACTIVE_STATUSES.has(state.status)) continue;
			const finishedAt = Date.parse(state.finishedAt ?? "");
			if (!Number.isFinite(finishedAt) || now - finishedAt < ttlMs) continue;
			this.streamsByTurn.delete(turnId);
			if (this.latestTurnBySession.get(state.sessionId) === turnId) {
				this.latestTurnBySession.delete(state.sessionId);
				disableGenerativeUiSessions.delete(state.sessionId);
			}
			removed++;
		}
		return removed;
	}
}

export const streamRegistry = new StreamRegistry();

// Single-turn opt-out flags for automatic plain-Markdown fallback retries when
// an OpenUI card fails fatally on the previous turn. Keyed by sessionId (which
// is mutually exclusive per active turn in `chat-stream.ts`).
const MAX_DISABLE_GENUI_SESSIONS = 256;
const disableGenerativeUiSessions = new Set<string>();
const mergedBlockStartIds = new WeakMap<StreamEventEnvelope, number>();

export function markDisableGenerativeUi(sessionId: string): void {
	if (disableGenerativeUiSessions.size >= MAX_DISABLE_GENUI_SESSIONS) {
		const oldest = disableGenerativeUiSessions.values().next().value;
		if (oldest !== undefined) disableGenerativeUiSessions.delete(oldest);
	}
	disableGenerativeUiSessions.add(sessionId);
}

export function consumeDisableGenerativeUi(sessionId: string): boolean {
	return disableGenerativeUiSessions.delete(sessionId);
}

export function clearDisableGenerativeUi(sessionId: string): void {
	disableGenerativeUiSessions.delete(sessionId);
}

/**
 * Locate the final assistant message belonging to the turn that started after
 * `baselineMessageCount`. When auto-retry emits an errored assistant message
 * followed by a successful retry, this targets the final assistant entry
 * instead of hardcoding `baselineMessageCount + 1`.
 */
export function resolveTurnAssistantIndex(
	messages: ReadonlyArray<{ role: string }>,
	baselineMessageCount: number,
): number {
	const safeBaseline = Math.max(0, baselineMessageCount);
	let lastUserIdx = -1;
	for (let i = safeBaseline; i < messages.length; i++) {
		if (messages[i].role === "user") lastUserIdx = i;
	}
	const searchStart = lastUserIdx >= 0 ? lastUserIdx + 1 : safeBaseline;
	for (let i = messages.length - 1; i >= searchStart; i--) {
		if (messages[i].role === "assistant") return i;
	}
	return safeBaseline + 1;
}

const MAX_COMPLETED_STREAM_TOOLS = 200;
const MAX_STREAM_HISTORY_EVENTS = 8_000;
// Hysteresis target gives 2,000 events of headroom after trimming so long streams
// do not trigger an O(8,000) rescan on every subsequent event.
const TRIM_TARGET_STREAM_HISTORY_EVENTS = 6_000;
// Keep a raw tail window unmerged so recent reconnect cursors (`after`) never
// land inside a coalesced delta block and replay already-applied text.
const PRESERVE_RAW_TAIL_EVENTS = 1_000;
const MERGEABLE_DELTA_FIELDS: Record<string, string> = {
	text_delta: "delta",
	thinking_delta: "delta",
	tool_call_delta: "argsDelta",
};

/**
 * Keep per-turn event history bounded on very long streaming turns by
 * coalescing runs of consecutive same-contentIndex text/thinking deltas and
 * same-toolCallId tool argument deltas in the older prefix (leaving a raw tail
 * intact for `after` replay cursors) and trimming oldest entries if needed.
 *
 * Tool argument deltas matter most here: one large `office_create_document`
 * call can stream tens of thousands of chunks, and without coalescing it
 * pushes the head of the turn (including the `ask_user_question` step an
 * answered question card anchors to) out of the bounded history. When the
 * compacted history is still too large, drop old merged delta blocks before
 * any structural envelope so those steps can never be evicted.
 */
function trimStreamHistory(state: SessionStreamState): void {
	if (state.history.length <= MAX_STREAM_HISTORY_EVENTS) return;
	const splitAt = Math.max(0, state.history.length - PRESERVE_RAW_TAIL_EVENTS);
	const compacted: StreamEventEnvelope[] = [];
	for (let i = 0; i < splitAt; i++) {
		const item = state.history[i];
		const field = MERGEABLE_DELTA_FIELDS[item.event.type];
		const prev = compacted[compacted.length - 1];
		const prevField = prev ? MERGEABLE_DELTA_FIELDS[prev.event.type] : undefined;
		if (
			field && prev && prev.event.type === item.event.type && prevField === field
			&& prev.event.contentIndex === item.event.contentIndex
			&& (item.event.type !== "tool_call_delta" || (prev.event as { toolCallId?: string }).toolCallId === (item.event as { toolCallId?: string }).toolCallId)
			&& typeof prev.event[prevField] === "string"
			&& typeof item.event[field] === "string"
		) {
			if (!mergedBlockStartIds.has(prev)) {
				mergedBlockStartIds.set(prev, prev.eventId);
			}
			prev.eventId = item.eventId;
			prev.occurredAt = item.occurredAt;
			prev.event = { ...prev.event, [field]: (prev.event[prevField] as string) + (item.event[field] as string) };
			continue;
		}
		compacted.push(item);
	}
	for (let i = splitAt; i < state.history.length; i++) {
		compacted.push(state.history[i]);
	}
	if (compacted.length > TRIM_TARGET_STREAM_HISTORY_EVENTS) {
		const overflow = compacted.length - TRIM_TARGET_STREAM_HISTORY_EVENTS;
		const prefixEnd = Math.max(0, compacted.length - PRESERVE_RAW_TAIL_EVENTS);
		const dropped = new Set<number>();
		for (let i = 0; i < prefixEnd && dropped.size < overflow; i++) {
			const type = compacted[i]!.event.type;
			if (MERGEABLE_DELTA_FIELDS[type]) dropped.add(i);
		}
		const trimmed = dropped.size > 0 ? compacted.filter((_, index) => !dropped.has(index)) : compacted;
		state.history = trimmed.length > TRIM_TARGET_STREAM_HISTORY_EVENTS
			? trimmed.slice(-TRIM_TARGET_STREAM_HISTORY_EVENTS)
			: trimmed;
	} else {
		state.history = compacted;
	}
}
