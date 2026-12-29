import { createHash } from "node:crypto";
import { readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { StreamEventEnvelope } from "../chat/stream-registry.js";
import type { SessionMessageSummary, SessionTraceEvent } from "../shared/session-model.js";
import {
	flushJsonWrite,
	getFileRevision,
	getFileRevisionAsync,
	hasPendingJsonWrite,
	readJson,
	readJsonAsync,
	scheduleJsonUpdate,
	scheduleJsonWrite,
} from "../storage/file-store.js";
import { resolveContainedPath, resolveContainedPathAsync } from "../utils/path-safety.js";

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

interface TraceShardFile {
	version: 1;
	sessionId: string;
	entries: SessionTraceEntry[];
}

interface CachedSessionTrace {
	sessionId: string;
	revision: string;
	entries: SessionTraceEntry[];
}

export const MAX_CACHED_TRACE_SESSIONS = 32;

const sessionCache = new Map<string, CachedSessionTrace>();
const deletedShardPaths = new Set<string>();
const shardWriteGen = new Map<string, number>();
const inFlightTracePrep = new Map<string, Promise<void>>();

function safeShardFileName(sessionId: string): string {
	const slug = sessionId.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "_").slice(0, 48) || "session";
	const hash = createHash("sha256").update(sessionId).digest("hex").slice(0, 16);
	return `${slug}-${hash}.json`;
}

/** Legacy monolithic sidecar path (`<dataDir>/sessions/traces.json`), retained for auto-migration. */
export function traceMetadataPath(dataDir: string): string {
	return `${dataDir}/sessions/traces.json`.replaceAll("\\", "/");
}

export function traceShardDir(dataDir: string): string {
	return join(dataDir, "sessions", "traces");
}

export function traceSessionPath(dataDir: string, sessionId: string): string {
	const shardDir = traceShardDir(dataDir);
	const resolved = resolveContainedPath(shardDir, safeShardFileName(sessionId));
	if (!resolved) {
		throw new Error("Invalid session trace shard path");
	}
	return resolved;
}

async function traceSessionPathAsync(dataDir: string, sessionId: string): Promise<string> {
	const shardDir = traceShardDir(dataDir);
	const resolved = await resolveContainedPathAsync(shardDir, safeShardFileName(sessionId));
	if (!resolved) {
		throw new Error("Invalid session trace shard path");
	}
	return resolved;
}

function normalizeShardEntries(raw: unknown): SessionTraceEntry[] {
	if (Array.isArray(raw)) return raw as SessionTraceEntry[];
	if (raw && typeof raw === "object" && Array.isArray((raw as { entries?: unknown }).entries)) {
		return (raw as { entries: SessionTraceEntry[] }).entries;
	}
	return [];
}

function setCachedSession(shardPath: string, value: CachedSessionTrace): void {
	sessionCache.delete(shardPath);
	while (sessionCache.size >= MAX_CACHED_TRACE_SESSIONS) {
		const oldest = sessionCache.keys().next().value;
		if (oldest === undefined) break;
		sessionCache.delete(oldest);
	}
	sessionCache.set(shardPath, value);
}

function getCachedSession(shardPath: string): CachedSessionTrace | undefined {
	const cached = sessionCache.get(shardPath);
	if (!cached) return undefined;
	sessionCache.delete(shardPath);
	sessionCache.set(shardPath, cached);
	return cached;
}

function removeLegacySessionKey(dataDir: string, sessionId: string): void {
	const legacyPath = traceMetadataPath(dataDir);
	void scheduleJsonUpdate<SessionTraceMetadata>(
		legacyPath,
		{},
		(disk) => {
			if (!(sessionId in disk)) return disk;
			const next = { ...disk };
			delete next[sessionId];
			return next;
		},
		(merged) => {
			if (Object.keys(merged).length === 0) {
				void unlink(legacyPath).catch(() => {});
			}
		},
		{ compact: true },
	);
}

function migrateLegacyEntriesToShard(
	dataDir: string,
	sessionId: string,
	shardPath: string,
	entries: SessionTraceEntry[],
): void {
	if (deletedShardPaths.has(shardPath)) return;
	const payload: TraceShardFile = { version: 1, sessionId, entries };
	void scheduleJsonWrite<TraceShardFile>(shardPath, payload, { compact: true });
	removeLegacySessionKey(dataDir, sessionId);
}

function nextShardGen(shardPath: string): number {
	const next = (shardWriteGen.get(shardPath) ?? 0) + 1;
	shardWriteGen.set(shardPath, next);
	if (shardWriteGen.size > MAX_CACHED_TRACE_SESSIONS * 4) {
		for (const key of shardWriteGen.keys()) {
			if (!sessionCache.has(key) && !deletedShardPaths.has(key)) {
				shardWriteGen.delete(key);
			}
			if (shardWriteGen.size <= MAX_CACHED_TRACE_SESSIONS * 2) break;
		}
	}
	return next;
}

/** Read traces for a single session from its shard file (auto-migrating from legacy `traces.json` if needed). */
export function readSessionTraces(dataDir: string, sessionId: string): SessionTraceEntry[] {
	if (!sessionId) return [];
	const shardPath = traceSessionPath(dataDir, sessionId);
	if (deletedShardPaths.has(shardPath)) return [];
	const diskRev = getFileRevision(shardPath);
	const cached = getCachedSession(shardPath);
	if (cached && (hasPendingJsonWrite(shardPath) || cached.revision === diskRev)) {
		return cached.entries;
	}
	if (diskRev !== "missing") {
		const entries = normalizeShardEntries(readJson<unknown>(shardPath, []));
		setCachedSession(shardPath, { sessionId, revision: diskRev, entries });
		return entries;
	}
	// Fallback + lazy one-shot migration from legacy monolithic traces.json.
	const legacyPath = traceMetadataPath(dataDir);
	if (getFileRevision(legacyPath) !== "missing") {
		const legacy = readJson<SessionTraceMetadata>(legacyPath, {});
		if (Object.hasOwn(legacy, sessionId)) {
			const entries = normalizeShardEntries(legacy[sessionId]);
			setCachedSession(shardPath, { sessionId, revision: "missing", entries });
			migrateLegacyEntriesToShard(dataDir, sessionId, shardPath, entries);
			return entries;
		}
	}
	setCachedSession(shardPath, { sessionId, revision: "missing", entries: [] });
	return [];
}

/** Non-blocking single-session trace reader for HTTP routes (auto-migrates from legacy `traces.json`). */
export async function readSessionTracesAsync(dataDir: string, sessionId: string): Promise<SessionTraceEntry[]> {
	if (!sessionId) return [];
	const shardPath = await traceSessionPathAsync(dataDir, sessionId);
	const pendingPrep = inFlightTracePrep.get(shardPath);
	if (pendingPrep) {
		await pendingPrep.catch(() => {});
	}
	if (deletedShardPaths.has(shardPath)) return [];
	const diskRev = await getFileRevisionAsync(shardPath);
	const cached = getCachedSession(shardPath);
	if (cached && (hasPendingJsonWrite(shardPath) || cached.revision === diskRev)) {
		return cached.entries;
	}
	if (diskRev !== "missing") {
		const loaded = normalizeShardEntries(await readJsonAsync<unknown>(shardPath, []));
		if (!deletedShardPaths.has(shardPath) && !hasPendingJsonWrite(shardPath)) {
			setCachedSession(shardPath, { sessionId, revision: diskRev, entries: loaded });
		}
		return getCachedSession(shardPath)?.entries ?? loaded;
	}
	const legacyPath = traceMetadataPath(dataDir);
	if ((await getFileRevisionAsync(legacyPath)) !== "missing") {
		const legacy = await readJsonAsync<SessionTraceMetadata>(legacyPath, {});
		if (Object.hasOwn(legacy, sessionId) && !deletedShardPaths.has(shardPath)) {
			const entries = normalizeShardEntries(legacy[sessionId]);
			if (!hasPendingJsonWrite(shardPath)) {
				setCachedSession(shardPath, { sessionId, revision: "missing", entries });
				migrateLegacyEntriesToShard(dataDir, sessionId, shardPath, entries);
			}
			return getCachedSession(shardPath)?.entries ?? entries;
		}
	}
	if (!deletedShardPaths.has(shardPath) && !hasPendingJsonWrite(shardPath)) {
		setCachedSession(shardPath, { sessionId, revision: "missing", entries: [] });
	}
	return [];
}

/** Legacy aggregate read: merges legacy `traces.json` with currently cached shards (no sync `readdirSync`). */
export function readTraceMetadata(dataDir: string): SessionTraceMetadata {
	const legacyPath = traceMetadataPath(dataDir);
	const out: SessionTraceMetadata = getFileRevision(legacyPath) !== "missing"
		? { ...readJson<SessionTraceMetadata>(legacyPath, {}) }
		: {};
	const prefix = `${traceShardDir(dataDir)}`;
	for (const [shardPath, cached] of sessionCache) {
		if (shardPath.startsWith(prefix) && !deletedShardPaths.has(shardPath)) {
			out[cached.sessionId] = cached.entries;
		}
	}
	return out;
}

/** Async aggregate read combining legacy `traces.json` and all on-disk shard files. */
export async function readTraceMetadataAsync(dataDir: string): Promise<SessionTraceMetadata> {
	const legacyPath = traceMetadataPath(dataDir);
	const out: SessionTraceMetadata = (await getFileRevisionAsync(legacyPath)) !== "missing"
		? { ...(await readJsonAsync<SessionTraceMetadata>(legacyPath, {})) }
		: {};
	const shardDir = traceShardDir(dataDir);
	const files = await readdir(shardDir).catch(() => [] as string[]);
	for (const file of files) {
		if (!file.endsWith(".json")) continue;
		const fullPath = await resolveContainedPathAsync(shardDir, file);
		if (!fullPath || deletedShardPaths.has(fullPath)) continue;
		const raw = await readJsonAsync<unknown>(fullPath, null);
		if (raw && typeof raw === "object" && typeof (raw as { sessionId?: unknown }).sessionId === "string") {
			const shard = raw as TraceShardFile;
			out[shard.sessionId] = normalizeShardEntries(shard);
		}
	}
	return out;
}

export function resetTraceStoreForTests(): void {
	sessionCache.clear();
	deletedShardPaths.clear();
	shardWriteGen.clear();
	inFlightTracePrep.clear();
}

export function getTraceCacheStatsForTests(): { entries: number; sessionIds: string[] } {
	return {
		entries: sessionCache.size,
		sessionIds: [...sessionCache.values()].map((item) => item.sessionId),
	};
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
 * per streamed chunk (hundreds of KB per turn). Reducers accumulate deltas by
 * concatenation, so replay produces the exact same steps from the compacted
 * sequence. The run keeps the first envelope's eventId/occurredAt so ordering
 * is unchanged.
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

function buildSessionTraceEntry(entry: {
	assistantIndex: number;
	turnBaselineIndex?: number;
	assistantMessageId?: string;
	startedAt?: string;
	finishedAt?: string;
	workspaceId?: string;
	events: StreamEventEnvelope[];
}): SessionTraceEntry {
	const normalizedEvents = entry.events.map((envelope) => ({
		eventId: envelope.eventId,
		...(envelope.traceId ? { traceId: envelope.traceId } : {}),
		...(envelope.occurredAt ? { occurredAt: envelope.occurredAt } : {}),
		event: {
			...(envelope.event as Record<string, unknown>),
			...(entry.workspaceId ? { workspaceId: entry.workspaceId } : {}),
		},
	}));
	return {
		assistantIndex: entry.assistantIndex,
		...(typeof entry.turnBaselineIndex === "number" && entry.turnBaselineIndex >= 0
			? { turnBaselineIndex: entry.turnBaselineIndex }
			: {}),
		...(entry.assistantMessageId ? { assistantMessageId: entry.assistantMessageId } : {}),
		...(entry.startedAt ? { startedAt: entry.startedAt } : {}),
		...(entry.finishedAt ? { finishedAt: entry.finishedAt } : {}),
		events: compactDeltaEvents(normalizedEvents),
	};
}

function scheduleTraceShardPersist(
	shardPath: string,
	sessionId: string,
	writeGen: number,
	assistantIndex: number,
	nextEntry: SessionTraceEntry,
): void {
	void scheduleJsonUpdate<TraceShardFile>(
		shardPath,
		{ version: 1, sessionId, entries: [] },
		(disk) => {
			const diskEntries = normalizeShardEntries(disk);
			return {
				version: 1,
				sessionId,
				entries: [
					...diskEntries.filter((item) => item.assistantIndex !== assistantIndex),
					nextEntry,
				],
			};
		},
		(merged) => {
			void getFileRevisionAsync(shardPath).then((revision) => {
				if (shardWriteGen.get(shardPath) === writeGen && !deletedShardPaths.has(shardPath)) {
					setCachedSession(shardPath, {
						sessionId,
						revision,
						entries: normalizeShardEntries(merged),
					});
				}
			});
		},
		{ compact: true },
	);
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
	const nextEntry = buildSessionTraceEntry(entry);
	const shardPath = traceSessionPath(dataDir, sessionId);
	deletedShardPaths.delete(shardPath);
	const writeGen = nextShardGen(shardPath);
	const current = readSessionTraces(dataDir, sessionId);
	const nextEntries = [
		...current.filter((item) => item.assistantIndex !== entry.assistantIndex),
		nextEntry,
	];
	const existingRev = getCachedSession(shardPath)?.revision ?? getFileRevision(shardPath);
	setCachedSession(shardPath, { sessionId, revision: existingRev, entries: nextEntries });
	scheduleTraceShardPersist(shardPath, sessionId, writeGen, entry.assistantIndex, nextEntry);
}

/**
 * Non-blocking trace recorder for HTTP / streaming turn completion paths.
 * Avoids sync `statSync`/`readFileSync` while keeping concurrent
 * `readSessionTracesAsync` callers ordered behind the cache update.
 */
export async function recordSessionTraceAsync(
	dataDir: string,
	sessionId: string,
	entry: {
		assistantIndex: number;
		turnBaselineIndex?: number;
		assistantMessageId?: string;
		startedAt?: string;
		finishedAt?: string;
		workspaceId?: string;
		events: StreamEventEnvelope[];
	},
): Promise<void> {
	if (!sessionId || entry.assistantIndex < 0) return;
	const nextEntry = buildSessionTraceEntry(entry);
	const shardPath = await traceSessionPathAsync(dataDir, sessionId);
	const prev = inFlightTracePrep.get(shardPath) ?? Promise.resolve();
	const prep = prev
		.catch(() => {})
		.then(async () => {
			deletedShardPaths.delete(shardPath);
			const writeGen = nextShardGen(shardPath);
			const diskRev = await getFileRevisionAsync(shardPath);
			const cached = getCachedSession(shardPath);
			let current: SessionTraceEntry[];
			if (cached && (hasPendingJsonWrite(shardPath) || cached.revision === diskRev)) {
				current = cached.entries;
			} else if (diskRev !== "missing") {
				current = normalizeShardEntries(await readJsonAsync<unknown>(shardPath, []));
			} else {
				const legacyPath = traceMetadataPath(dataDir);
				if ((await getFileRevisionAsync(legacyPath)) !== "missing") {
					const legacy = await readJsonAsync<SessionTraceMetadata>(legacyPath, {});
					current = Object.hasOwn(legacy, sessionId) ? normalizeShardEntries(legacy[sessionId]) : [];
					if (Object.hasOwn(legacy, sessionId)) removeLegacySessionKey(dataDir, sessionId);
				} else {
					current = [];
				}
			}
			const nextEntries = [
				...current.filter((item) => item.assistantIndex !== entry.assistantIndex),
				nextEntry,
			];
			setCachedSession(shardPath, { sessionId, revision: cached?.revision ?? diskRev, entries: nextEntries });
			scheduleTraceShardPersist(shardPath, sessionId, writeGen, entry.assistantIndex, nextEntry);
		});
	inFlightTracePrep.set(shardPath, prep);
	try {
		await prep;
	} finally {
		if (inFlightTracePrep.get(shardPath) === prep) {
			inFlightTracePrep.delete(shardPath);
		}
	}
}

function applyTraceEntries(
	entries: SessionTraceEntry[] | undefined,
	messages: SessionMessageSummary[],
): SessionMessageSummary[] {
	if (!entries?.length) return messages;
	const byIndex = new Map<number, SessionTraceEntry>();
	const byMessageId = new Map<string, SessionTraceEntry>();
	for (const entry of entries) {
		byIndex.set(entry.assistantIndex, entry);
		if (entry.assistantMessageId && !byMessageId.has(entry.assistantMessageId)) {
			byMessageId.set(entry.assistantMessageId, entry);
		}
	}
	return messages.map((message, index) => {
		const byId = message.role === "assistant" && message.entryId
			? byMessageId.get(message.entryId)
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
	return applyTraceEntries(readSessionTraces(dataDir, sessionId), messages);
}

export async function mergeSessionTracesAsync(
	dataDir: string,
	sessionId: string,
	messages: SessionMessageSummary[],
): Promise<SessionMessageSummary[]> {
	return applyTraceEntries(await readSessionTracesAsync(dataDir, sessionId), messages);
}

function deleteShardAndLegacy(dataDir: string, sessionId: string, shardPath: string): void {
	const deleteGen = nextShardGen(shardPath);
	deletedShardPaths.add(shardPath);
	sessionCache.delete(shardPath);
	void flushJsonWrite(shardPath).then(async () => {
		if (shardWriteGen.get(shardPath) !== deleteGen) return;
		await unlink(shardPath).catch(() => {});
		if (shardWriteGen.get(shardPath) === deleteGen) {
			deletedShardPaths.delete(shardPath);
		}
	});
	if (getFileRevision(traceMetadataPath(dataDir)) !== "missing") {
		removeLegacySessionKey(dataDir, sessionId);
	}
}

export function clearSessionTraces(dataDir: string, sessionId: string): void {
	if (!sessionId) return;
	const shardPath = traceSessionPath(dataDir, sessionId);
	deleteShardAndLegacy(dataDir, sessionId, shardPath);
}

export async function clearSessionTracesAsync(dataDir: string, sessionId: string): Promise<void> {
	if (!sessionId) return;
	const shardPath = await traceSessionPathAsync(dataDir, sessionId);
	const deleteGen = nextShardGen(shardPath);
	deletedShardPaths.add(shardPath);
	sessionCache.delete(shardPath);
	await flushJsonWrite(shardPath);
	if (shardWriteGen.get(shardPath) === deleteGen) {
		await unlink(shardPath).catch(() => {});
		if (shardWriteGen.get(shardPath) === deleteGen) {
			deletedShardPaths.delete(shardPath);
		}
	}
	if ((await getFileRevisionAsync(traceMetadataPath(dataDir))) !== "missing") {
		removeLegacySessionKey(dataDir, sessionId);
	}
}
