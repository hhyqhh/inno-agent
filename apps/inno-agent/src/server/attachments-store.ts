import {
	getFileRevision,
	getFileRevisionAsync,
	hasPendingJsonWrite,
	readJson,
	readJsonAsync,
	scheduleJsonUpdate,
} from "../storage/file-store.js";
import { collapseExpandedSkillMessage } from "../shared/inline-skills.js";
import type { ChatAttachments } from "./attachments.js";
import type { SessionMessageSummary } from "../shared/session-model.js";

/**
 * Sidecar persistence for chat attachment metadata.
 *
 * The PI SDK owns the session JSONL and only stores the user's raw prompt, so
 * bubble bindings / loose attachments are kept in a sidecar JSON keyed by
 * session file. Entries are recorded when a chat turn is accepted and merged
 * back into the message list served by GET /api/sessions/:id, matched FIFO by
 * prompt content (the SDK persists the prompt verbatim, so content equality is
 * a stable join key; repeated identical prompts consume entries in order).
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

// In-memory cache with mtime+size invalidation across processes.
let cache: AttachmentsCache | null = null;

export function readAttachmentsMetadata(dataDir: string): SessionAttachmentsMetadata {
	const path = attachmentsMetadataPath(dataDir);
	const diskRev = getFileRevision(path);
	if (!cache || cache.dataDir !== dataDir || (!hasPendingJsonWrite(path) && diskRev !== cache.revision)) {
		cache = { dataDir, revision: diskRev, metadata: readJson<SessionAttachmentsMetadata>(path, {}) };
	}
	return cache.metadata;
}

/** Non-blocking variant for HTTP routes so cache cold-starts do not block the event loop. */
export async function readAttachmentsMetadataAsync(dataDir: string): Promise<SessionAttachmentsMetadata> {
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

function mutateAttachmentsMetadata(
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

async function mutateAttachmentsMetadataAsync(
	dataDir: string,
	updater: (current: SessionAttachmentsMetadata) => SessionAttachmentsMetadata,
): Promise<void> {
	const path = attachmentsMetadataPath(dataDir);
	const current = await readAttachmentsMetadataAsync(dataDir);
	const next = updater(current);
	cache = { dataDir, revision: cache?.revision ?? await getFileRevisionAsync(path), metadata: next };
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

export function attachmentsMetadataPath(dataDir: string): string {
	return `${dataDir}/sessions/attachments.json`.replaceAll("\\", "/");
}

export function resetAttachmentsStoreForTests(): void {
	cache = null;
}

/** Record the attachment metadata for one accepted chat turn. */
export function recordSessionAttachments(
	dataDir: string,
	sessionId: string,
	entry: SessionAttachmentEntry,
): void {
	mutateAttachmentsMetadata(dataDir, (current) => ({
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
	await mutateAttachmentsMetadataAsync(dataDir, (current) => ({
		...current,
		[sessionId]: [...(current[sessionId] ?? []), entry],
	}));
}

export function clearSessionAttachments(dataDir: string, sessionId: string): void {
	const meta = readAttachmentsMetadata(dataDir);
	if (!(sessionId in meta)) return;
	mutateAttachmentsMetadata(dataDir, (current) => {
		if (!(sessionId in current)) return current;
		const next = { ...current };
		delete next[sessionId];
		return next;
	});
}

export async function clearSessionAttachmentsAsync(dataDir: string, sessionId: string): Promise<void> {
	const meta = await readAttachmentsMetadataAsync(dataDir);
	if (!(sessionId in meta)) return;
	await mutateAttachmentsMetadataAsync(dataDir, (current) => {
		if (!(sessionId in current)) return current;
		const next = { ...current };
		delete next[sessionId];
		return next;
	});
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
	return applyAttachmentEntries(readAttachmentsMetadata(dataDir)[sessionId], messages);
}

export async function mergeSessionAttachmentsAsync(
	dataDir: string,
	sessionId: string,
	messages: SessionMessageSummary[],
): Promise<SessionMessageSummary[]> {
	return applyAttachmentEntries((await readAttachmentsMetadataAsync(dataDir))[sessionId], messages);
}
