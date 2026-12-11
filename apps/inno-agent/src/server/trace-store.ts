import {
	getFileRevision,
	getFileRevisionAsync,
	hasPendingJsonWrite,
	readJson,
	readJsonAsync,
	scheduleJsonUpdate,
} from "../storage/file-store.js";
import type { StreamEventEnvelope } from "../chat/stream-registry.js";
import type { SessionMessageSummary, SessionTraceEvent } from "../shared/session-model.js";

/** UI-only trace storage. PI owns the session JSONL; this sidecar is deliberately
 * kept out of the model context and can be dropped without damaging a session. */
export interface SessionTraceEntry {
	/** Index of the assistant message in the parsed visible session history. */
	assistantIndex: number;
	/** Message count before this turn began (index of the turn's initial user message). */
	turnBaselineIndex?: number;
	/** Stable PI session-tree entry id when the parser can provide one. */
	assistantMessageId?: string;
	startedAt?: string;
	finishedAt?: string;
	events: SessionTraceEvent[];
}

export type SessionTraceMetadata = Record<string, SessionTraceEntry[]>;

interface TraceCache {
	dataDir: string;
	revision: string;
	metadata: SessionTraceMetadata;
}

let cache: TraceCache | null = null;

export function traceMetadataPath(dataDir: string): string {
	return `${dataDir}/sessions/traces.json`.replaceAll("\\", "/");
}

export function readTraceMetadata(dataDir: string): SessionTraceMetadata {
	const path = traceMetadataPath(dataDir);
	const diskRev = getFileRevision(path);
	if (!cache || cache.dataDir !== dataDir || (!hasPendingJsonWrite(path) && diskRev !== cache.revision)) {
		cache = { dataDir, revision: diskRev, metadata: readJson<SessionTraceMetadata>(path, {}) };
	}
	return cache.metadata;
}

/** Non-blocking variant for HTTP routes so cache cold-starts do not block the event loop. */
export async function readTraceMetadataAsync(dataDir: string): Promise<SessionTraceMetadata> {
	const path = traceMetadataPath(dataDir);
	const diskRev = await getFileRevisionAsync(path);
	if (cache && cache.dataDir === dataDir && (hasPendingJsonWrite(path) || diskRev === cache.revision)) {
		return cache.metadata;
	}
	const loaded = await readJsonAsync<SessionTraceMetadata>(path, {});
	if (!hasPendingJsonWrite(path)) {
		cache = { dataDir, revision: diskRev, metadata: loaded };
	}
	return cache?.dataDir === dataDir ? cache.metadata : loaded;
}

function mutateTraceMetadata(
	dataDir: string,
	updater: (current: SessionTraceMetadata) => SessionTraceMetadata,
): void {
	const path = traceMetadataPath(dataDir);
	const current = readTraceMetadata(dataDir);
	const next = updater(current);
	cache = { dataDir, revision: cache?.revision ?? getFileRevision(path), metadata: next };
	void scheduleJsonUpdate<SessionTraceMetadata>(
		path,
		{},
		(disk) => updater(disk),
		(merged) => {
			if (cache?.dataDir === dataDir) {
				cache = { dataDir, revision: getFileRevision(path), metadata: merged };
			}
		},
	);
}

export function resetTraceStoreForTests(): void {
	cache = null;
}

/** Delta event types carry their incremental payload in these fields. */
const DELTA_FIELDS: Record<string, string> = {
	text_delta: "delta",
	thinking_delta: "delta",
	tool_call_delta: "argsDelta",
};

/**
 * Collapse runs of consecutive same-kind deltas into a single event before
 * persistence. A multi-thousand-token turn would otherwise write one envelope
 * per streamed chunk (hundreds of KB per turn into a single growing file).
 * Reducers accumulate deltas by concatenation, so replay produces the exact
 * same steps from the compacted sequence. The run keeps the first envelope's
 * eventId/occurredAt so ordering is unchanged.
 */
function compactDeltaEvents(events: SessionTraceEvent[]): SessionTraceEvent[] {
	const out: SessionTraceEvent[] = [];
	for (const item of events) {
		const type = item.event?.type as string | undefined;
		const field = type ? DELTA_FIELDS[type] : undefined;
		const prev = out[out.length - 1];
		const prevField = prev?.event?.type ? DELTA_FIELDS[prev.event.type as string] : undefined;
		if (
			field && prev && prev.event?.type === type && prevField === field
			&& prev.event?.contentIndex === item.event?.contentIndex
			&& (type !== "tool_call_delta" || prev.event?.toolCallId === item.event?.toolCallId)
			&& typeof prev.event?.[prevField!] === "string"
			&& typeof item.event?.[field] === "string"
		) {
			prev.event = { ...prev.event, [field]: (prev.event[prevField!] as string) + (item.event[field] as string) };
			continue;
		}
		out.push({ ...item, event: { ...item.event } });
	}
	return out;
}

export function recordSessionTrace(
	dataDir: string,
	sessionId: string,
	entry: {
		assistantIndex: number;
		turnBaselineIndex?: number;
		assistantMessageId?: string;
		startedAt?: string;
		finishedAt?: string;
		/** Workspace active for this turn; persisted onto each trace event. */
		workspaceId?: string;
		events: StreamEventEnvelope[];
	},
): void {
	if (!sessionId || entry.assistantIndex < 0) return;
	const normalizedEvents = entry.events.map((envelope) => ({
		eventId: envelope.eventId,
		...(envelope.traceId ? { traceId: envelope.traceId } : {}),
		...(envelope.occurredAt ? { occurredAt: envelope.occurredAt } : {}),
		event: {
			...(envelope.event as Record<string, unknown>),
			...(entry.workspaceId ? { workspaceId: entry.workspaceId } : {}),
		},
	}));
	const nextEntry: SessionTraceEntry = {
		assistantIndex: entry.assistantIndex,
		...(typeof entry.turnBaselineIndex === "number" && entry.turnBaselineIndex >= 0
			? { turnBaselineIndex: entry.turnBaselineIndex }
			: {}),
		...(entry.assistantMessageId ? { assistantMessageId: entry.assistantMessageId } : {}),
		...(entry.startedAt ? { startedAt: entry.startedAt } : {}),
		...(entry.finishedAt ? { finishedAt: entry.finishedAt } : {}),
		events: compactDeltaEvents(normalizedEvents),
	};
	mutateTraceMetadata(dataDir, (current) => ({
		...current,
		[sessionId]: [
			...(current[sessionId] ?? []).filter((item) => item.assistantIndex !== entry.assistantIndex),
			nextEntry,
		],
	}));
}

function applyTraceEntries(
	entries: SessionTraceEntry[] | undefined,
	messages: SessionMessageSummary[],
): SessionMessageSummary[] {
	if (!entries?.length) return messages;
	const byIndex = new Map(entries.map((entry) => [entry.assistantIndex, entry]));
	return messages.map((message, index) => {
		const byId = message.role === "assistant" && message.entryId
			? entries.find((candidate) => candidate.assistantMessageId === message.entryId)
			: undefined;
		const byPosition = byIndex.get(index);
		// Position is only a compatibility fallback for old sidecars that were
		// written before assistant message ids were recorded. Once an entry has
		// an id, never let a branched session inherit it by index.
		const entry = byId ?? (byPosition && !byPosition.assistantMessageId ? byPosition : undefined);
		if (!entry || message.role !== "assistant") return message;
		return {
			...message,
			traceEvents: entry.events,
			...(typeof entry.turnBaselineIndex === "number" ? { traceBaselineIndex: entry.turnBaselineIndex } : {}),
			traceStartedAt: entry.startedAt,
			traceFinishedAt: entry.finishedAt,
		};
	});
}

export function mergeSessionTraces(
	dataDir: string,
	sessionId: string,
	messages: SessionMessageSummary[],
): SessionMessageSummary[] {
	return applyTraceEntries(readTraceMetadata(dataDir)[sessionId], messages);
}

export async function mergeSessionTracesAsync(
	dataDir: string,
	sessionId: string,
	messages: SessionMessageSummary[],
): Promise<SessionMessageSummary[]> {
	return applyTraceEntries((await readTraceMetadataAsync(dataDir))[sessionId], messages);
}

export function clearSessionTraces(dataDir: string, sessionId: string): void {
	const metadata = readTraceMetadata(dataDir);
	if (!(sessionId in metadata)) return;
	mutateTraceMetadata(dataDir, (current) => {
		if (!(sessionId in current)) return current;
		const next = { ...current };
		delete next[sessionId];
		return next;
	});
}

export async function clearSessionTracesAsync(dataDir: string, sessionId: string): Promise<void> {
	const metadata = await readTraceMetadataAsync(dataDir);
	if (!(sessionId in metadata)) return;
	const path = traceMetadataPath(dataDir);
	const next = { ...metadata };
	delete next[sessionId];
	cache = { dataDir, revision: cache?.revision ?? await getFileRevisionAsync(path), metadata: next };
	void scheduleJsonUpdate<SessionTraceMetadata>(
		path,
		{},
		(disk) => {
			if (!(sessionId in disk)) return disk;
			const updated = { ...disk };
			delete updated[sessionId];
			return updated;
		},
		(merged) => {
			if (cache?.dataDir === dataDir) {
				cache = { dataDir, revision: getFileRevision(path), metadata: merged };
			}
		},
	);
}
