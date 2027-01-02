import {
	getFileRevision,
	getFileRevisionAsync,
	hasPendingJsonWrite,
	readJson,
	readJsonAsync,
	scheduleJsonUpdate,
	updateJsonLockedAsync,
} from "../storage/file-store.js";
import {
	closeAllStateDbs,
	closeStateDb,
	getOpenStateDb,
	getOrOpenStateDbSync,
	openStateDb,
	type SessionAttachmentStateRow,
} from "../storage/state-db.js";
import { collapseExpandedSkillMessage } from "../shared/inline-skills.js";
import type { ChatAttachments } from "./attachments.js";
import type { SessionMessageSummary } from "../shared/session-model.js";

/**
 * Durable persistence for chat attachment metadata (primary `state.db` table
 * `session_attachments`, with locked async JSON fallback when `node:sqlite` is
 * unavailable).
 *
 * The PI SDK owns the session JSONL and only stores the user's raw prompt, so
 * bubble bindings / loose attachments are keyed by session file, recorded when
 * a chat turn is accepted, and merged FIFO into GET /api/sessions/:id.
 */

export interface SessionAttachmentEntry {
	promptContent: string;
	attachments: ChatAttachments;
	timestamp: number;
	/** Workspace that contained the attached files when the turn was accepted. */
	workspaceId?: string;
}

export type SessionAttachmentsMetadata = Record<string, SessionAttachmentEntry[]>;

interface AttachmentsCache {
	dataDir: string;
	revision: string;
	metadata: SessionAttachmentsMetadata;
}

// In-memory cache used only when `node:sqlite` is unavailable.
let cache: AttachmentsCache | null = null;

function attachmentsMetadataPath(dataDir: string): string {
	return `${dataDir}/sessions/attachments.json`.replaceAll("\\", "/");
}

function fromStateRow(row: SessionAttachmentStateRow): SessionAttachmentEntry | null {
	try {
		const attachments = JSON.parse(row.attachmentsJson) as ChatAttachments;
		if (!attachments || typeof attachments !== "object") return null;
		return {
			promptContent: row.promptContent,
			attachments,
			timestamp: row.timestamp,
			...(row.workspaceId ? { workspaceId: row.workspaceId } : {}),
		};
	} catch {
		return null;
	}
}

function toStateRow(entry: SessionAttachmentEntry): SessionAttachmentStateRow {
	return {
		promptContent: entry.promptContent,
		attachmentsJson: JSON.stringify(entry.attachments),
		timestamp: entry.timestamp,
		...(entry.workspaceId ? { workspaceId: entry.workspaceId } : {}),
	};
}

function mapRowsMap(raw: Record<string, SessionAttachmentStateRow[]>): SessionAttachmentsMetadata {
	const out: SessionAttachmentsMetadata = {};
	for (const [sessionId, rows] of Object.entries(raw)) {
		const entries = rows.map(fromStateRow).filter((item): item is SessionAttachmentEntry => item !== null);
		if (entries.length > 0) out[sessionId] = entries;
	}
	return out;
}

export function readAttachmentsMetadata(dataDir: string): SessionAttachmentsMetadata {
	const db = getOpenStateDb(dataDir) ?? getOrOpenStateDbSync(dataDir, { createIfMissing: false });
	if (db) {
		return mapRowsMap(db.sessionExtras.listAllAttachments());
	}
	const path = attachmentsMetadataPath(dataDir);
	const diskRev = getFileRevision(path);
	if (!cache || cache.dataDir !== dataDir || (!hasPendingJsonWrite(path) && diskRev !== cache.revision)) {
		cache = { dataDir, revision: diskRev, metadata: readJson<SessionAttachmentsMetadata>(path, {}) };
	}
	return cache.metadata;
}

/** Non-blocking fallback reader when `node:sqlite` is unavailable. */
async function readAttachmentsMetadataFallbackAsync(dataDir: string): Promise<SessionAttachmentsMetadata> {
	const path = attachmentsMetadataPath(dataDir);
	const diskRev = await getFileRevisionAsync(path);
	if (cache && cache.dataDir === dataDir && (hasPendingJsonWrite(path) || diskRev === cache.revision)) {
		return cache.metadata;
	}
	const loaded = await readJsonAsync<SessionAttachmentsMetadata>(path, {});
	if (!hasPendingJsonWrite(path)) {
		cache = { dataDir, revision: diskRev, metadata: loaded };
	}
	return cache?.dataDir === dataDir ? cache.metadata : loaded;
}

function mutateAttachmentsFallbackSync(
	dataDir: string,
	updater: (current: SessionAttachmentsMetadata) => SessionAttachmentsMetadata,
): void {
	const path = attachmentsMetadataPath(dataDir);
	const current = readAttachmentsMetadata(dataDir);
	const next = updater(current);
	cache = { dataDir, revision: cache?.revision ?? getFileRevision(path), metadata: next };
	void scheduleJsonUpdate<SessionAttachmentsMetadata>(
		path,
		{},
		(disk) => updater(disk),
		(merged) => {
			void getFileRevisionAsync(path).then((revision) => {
				if (cache?.dataDir === dataDir) {
					cache = { dataDir, revision, metadata: merged };
				}
			});
		},
	);
}

export function resetAttachmentsStoreForTests(dataDir?: string): void {
	cache = null;
	if (dataDir) {
		closeStateDb(dataDir);
	} else {
		closeAllStateDbs();
	}
}

/** Record the attachment metadata for one accepted chat turn. */
export function recordSessionAttachments(
	dataDir: string,
	sessionId: string,
	entry: SessionAttachmentEntry,
): void {
	if (!sessionId) return;
	const db = getOpenStateDb(dataDir) ?? getOrOpenStateDbSync(dataDir, { createIfMissing: true });
	if (db) {
		db.sessionExtras.appendAttachment(sessionId, toStateRow(entry));
		return;
	}
	mutateAttachmentsFallbackSync(dataDir, (current) => ({
		...current,
		[sessionId]: [...(current[sessionId] ?? []), entry],
	}));
}

/** Non-blocking variant of `recordSessionAttachments` for HTTP request paths. */
export async function recordSessionAttachmentsAsync(
	dataDir: string,
	sessionId: string,
	entry: SessionAttachmentEntry,
): Promise<void> {
	if (!sessionId) return;
	const db = getOpenStateDb(dataDir) ?? await openStateDb(dataDir);
	if (db) {
		db.sessionExtras.appendAttachment(sessionId, toStateRow(entry));
		return;
	}
	const path = attachmentsMetadataPath(dataDir);
	const saved = await updateJsonLockedAsync<SessionAttachmentsMetadata>(
		path,
		{},
		(disk) => ({
			...disk,
			[sessionId]: [...(disk[sessionId] ?? []), entry],
		}),
	);
	cache = { dataDir, revision: await getFileRevisionAsync(path), metadata: saved };
}

export function clearSessionAttachments(dataDir: string, sessionId: string): void {
	if (!sessionId) return;
	const db = getOpenStateDb(dataDir) ?? getOrOpenStateDbSync(dataDir, { createIfMissing: false });
	if (db) {
		db.sessionExtras.deleteAttachments(sessionId);
		return;
	}
	const meta = readAttachmentsMetadata(dataDir);
	if (!(sessionId in meta)) return;
	mutateAttachmentsFallbackSync(dataDir, (current) => {
		if (!(sessionId in current)) return current;
		const next = { ...current };
		delete next[sessionId];
		return next;
	});
}

export async function clearSessionAttachmentsAsync(dataDir: string, sessionId: string): Promise<void> {
	if (!sessionId) return;
	const db = getOpenStateDb(dataDir) ?? getOrOpenStateDbSync(dataDir, { createIfMissing: false });
	if (db) {
		db.sessionExtras.deleteAttachments(sessionId);
		return;
	}
	const path = attachmentsMetadataPath(dataDir);
	if ((await getFileRevisionAsync(path)) === "missing" && !(cache?.dataDir === dataDir && sessionId in cache.metadata)) {
		return;
	}
	const saved = await updateJsonLockedAsync<SessionAttachmentsMetadata>(
		path,
		{},
		(disk) => {
			if (!(sessionId in disk)) return disk;
			const next = { ...disk };
			delete next[sessionId];
			return next;
		},
	);
	cache = { dataDir, revision: await getFileRevisionAsync(path), metadata: saved };
}

function matchesRecordedPrompt(recordedPrompt: string, messageContent: string): boolean {
	if (recordedPrompt === messageContent) return true;
	const collapsed = collapseExpandedSkillMessage(messageContent);
	// PI SDK expands a leading `/skill:<name>` into `<skill …>…</skill>` before
	// persisting the user turn, while the sidecar recorded the original compact
	// prompt. Fold the envelope back so attachments survive session reloads.
	return collapsed !== null && collapsed === recordedPrompt.trim();
}

function applyAttachmentEntries(
	entries: SessionAttachmentEntry[] | undefined,
	messages: SessionMessageSummary[],
): SessionMessageSummary[] {
	if (!entries || entries.length === 0) return messages;
	const pending = [...entries];
	return messages.map((message) => {
		if (message.role !== "user" || pending.length === 0) return message;
		const index = pending.findIndex((entry) => matchesRecordedPrompt(entry.promptContent, message.content));
		if (index === -1) return message;
		const [entry] = pending.splice(index, 1);
		return { ...message, attachments: entry.attachments };
	});
}

/**
 * Merge recorded attachment metadata into a session's user messages. Each
 * pending entry attaches to the first not-yet-matched user message whose
 * content equals the recorded prompt. Messages without a match pass through
 * untouched, so sessions without attachments are zero-cost.
 */
export function mergeSessionAttachments(
	dataDir: string,
	sessionId: string,
	messages: SessionMessageSummary[],
): SessionMessageSummary[] {
	const db = getOpenStateDb(dataDir) ?? getOrOpenStateDbSync(dataDir, { createIfMissing: false });
	const entries = db
		? db.sessionExtras.listAttachments(sessionId).map(fromStateRow).filter((item): item is SessionAttachmentEntry => item !== null)
		: readAttachmentsMetadata(dataDir)[sessionId];
	return applyAttachmentEntries(entries, messages);
}

export async function readSessionAttachmentsAsync(
	dataDir: string,
	sessionId: string,
): Promise<SessionAttachmentEntry[]> {
	if (!sessionId) return [];
	const db = getOpenStateDb(dataDir) ?? await openStateDb(dataDir);
	if (db) {
		return db.sessionExtras.listAttachments(sessionId).map(fromStateRow).filter((item): item is SessionAttachmentEntry => item !== null);
	}
	return (await readAttachmentsMetadataFallbackAsync(dataDir))[sessionId] ?? [];
}

export async function mergeSessionAttachmentsAsync(
	dataDir: string,
	sessionId: string,
	messages: SessionMessageSummary[],
): Promise<SessionMessageSummary[]> {
	return applyAttachmentEntries(await readSessionAttachmentsAsync(dataDir, sessionId), messages);
}
