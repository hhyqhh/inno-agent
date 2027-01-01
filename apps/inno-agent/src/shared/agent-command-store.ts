import {
	getFileRevision,
	getFileRevisionAsync,
	hasPendingJsonWrite,
	readJson,
	readJsonAsync,
	scheduleJsonUpdate,
	updateJsonLockedAsync,
} from "../storage/file-store.js";
import { closeAllStateDbs, closeStateDb, getOpenStateDb, getOrOpenStateDbSync, openStateDb } from "../storage/state-db.js";
import { collapseInnoSlashCommand } from "./inno-slash-commands.js";
import type { SessionMessageSummary } from "./session-model.js";

/**
 * The runtime expands Inno's Agent commands before the PI SDK persists a user
 * message. Keep the original command in durable session state so the web UI can
 * render the sent message as an atomic command bubble while the model still
 * receives the expanded instruction.
 */
export interface SessionAgentCommandEntry {
	commandContent: string;
	expandedContent: string;
}

type SessionAgentCommandsMetadata = Record<string, SessionAgentCommandEntry[]>;

interface AgentCommandCache {
	dataDir: string;
	revision: string;
	metadata: SessionAgentCommandsMetadata;
}

let cache: AgentCommandCache | null = null;

function readFallback(dataDir: string): SessionAgentCommandsMetadata {
	const path = agentCommandsMetadataPath(dataDir);
	const diskRev = getFileRevision(path);
	if (!cache || cache.dataDir !== dataDir || (!hasPendingJsonWrite(path) && diskRev !== cache.revision)) {
		cache = { dataDir, revision: diskRev, metadata: readJson<SessionAgentCommandsMetadata>(path, {}) };
	}
	return cache.metadata;
}

function mutateAgentCommandsFallbackSync(
	dataDir: string,
	updater: (current: SessionAgentCommandsMetadata) => SessionAgentCommandsMetadata,
): void {
	const path = agentCommandsMetadataPath(dataDir);
	const current = readFallback(dataDir);
	const next = updater(current);
	cache = { dataDir, revision: cache?.revision ?? getFileRevision(path), metadata: next };
	void scheduleJsonUpdate<SessionAgentCommandsMetadata>(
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

function agentCommandsMetadataPath(dataDir: string): string {
	return `${dataDir}/sessions/agent-commands.json`.replaceAll("\\", "/");
}

export function resetAgentCommandStoreForTests(dataDir?: string): void {
	cache = null;
	if (dataDir) {
		closeStateDb(dataDir);
	} else {
		closeAllStateDbs();
	}
}

export function recordSessionAgentCommand(
	dataDir: string,
	sessionId: string,
	entry: SessionAgentCommandEntry,
): void {
	if (!sessionId) return;
	const db = getOpenStateDb(dataDir) ?? getOrOpenStateDbSync(dataDir, { createIfMissing: true });
	if (db) {
		db.sessionExtras.appendAgentCommand(sessionId, entry);
		return;
	}
	mutateAgentCommandsFallbackSync(dataDir, (current) => ({
		...current,
		[sessionId]: [...(current[sessionId] ?? []), entry],
	}));
}

export async function recordSessionAgentCommandAsync(
	dataDir: string,
	sessionId: string,
	entry: SessionAgentCommandEntry,
): Promise<void> {
	if (!sessionId) return;
	const db = getOpenStateDb(dataDir) ?? await openStateDb(dataDir);
	if (db) {
		db.sessionExtras.appendAgentCommand(sessionId, entry);
		return;
	}
	const path = agentCommandsMetadataPath(dataDir);
	const saved = await updateJsonLockedAsync<SessionAgentCommandsMetadata>(
		path,
		{},
		(disk) => ({
			...disk,
			[sessionId]: [...(disk[sessionId] ?? []), entry],
		}),
	);
	cache = { dataDir, revision: await getFileRevisionAsync(path), metadata: saved };
}

export function clearSessionAgentCommands(dataDir: string, sessionId: string): void {
	if (!sessionId) return;
	const db = getOpenStateDb(dataDir) ?? getOrOpenStateDbSync(dataDir, { createIfMissing: false });
	if (db) {
		db.sessionExtras.deleteAgentCommands(sessionId);
		return;
	}
	const metadata = readFallback(dataDir);
	if (!(sessionId in metadata)) return;
	mutateAgentCommandsFallbackSync(dataDir, (current) => {
		if (!(sessionId in current)) return current;
		const next = { ...current };
		delete next[sessionId];
		return next;
	});
}

export async function clearSessionAgentCommandsAsync(dataDir: string, sessionId: string): Promise<void> {
	if (!sessionId) return;
	const db = getOpenStateDb(dataDir) ?? getOrOpenStateDbSync(dataDir, { createIfMissing: false });
	if (db) {
		db.sessionExtras.deleteAgentCommands(sessionId);
		return;
	}
	const path = agentCommandsMetadataPath(dataDir);
	if ((await getFileRevisionAsync(path)) === "missing" && !(cache?.dataDir === dataDir && sessionId in cache.metadata)) {
		return;
	}
	const saved = await updateJsonLockedAsync<SessionAgentCommandsMetadata>(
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

/**
 * Restore original Agent command text in presentation-facing session
 * messages. Entries are matched FIFO, which keeps repeated identical
 * commands associated with the correct turn and mirrors attachment metadata.
 */
export function mergeSessionAgentCommands(
	dataDir: string,
	sessionId: string,
	messages: SessionMessageSummary[],
): SessionMessageSummary[] {
	const db = getOpenStateDb(dataDir) ?? getOrOpenStateDbSync(dataDir, { createIfMissing: false });
	const entries = db
		? db.sessionExtras.listAgentCommands(sessionId)
		: (readFallback(dataDir)[sessionId] ?? []);
	return restoreCommands(messages, entries);
}

export async function loadSessionAgentCommandsAsync(dataDir: string): Promise<void> {
	const db = getOpenStateDb(dataDir) ?? await openStateDb(dataDir);
	if (db) return;
	const path = agentCommandsMetadataPath(dataDir);
	const diskRev = await getFileRevisionAsync(path);
	// Share the existing owner/cache; a concurrent synchronous write wins over this read.
	if (cache && cache.dataDir === dataDir && (hasPendingJsonWrite(path) || cache.revision === diskRev)) return;
	const metadata = await readJsonAsync<SessionAgentCommandsMetadata>(path, {});
	if (!hasPendingJsonWrite(path)) {
		cache = { dataDir, revision: diskRev, metadata };
	}
}

function restoreCommands(messages: SessionMessageSummary[], entries: SessionAgentCommandEntry[]): SessionMessageSummary[] {
	const pending = [...entries];
	return messages.map((message) => {
		if (message.role !== "user") return message;
		const index = pending.findIndex((entry) =>
			entry.expandedContent === message.content || entry.commandContent === message.content,
		);
		if (index !== -1) {
			const [entry] = pending.splice(index, 1);
			return { ...message, content: entry.commandContent };
		}
		const legacyCommand = collapseInnoSlashCommand(message.content);
		return legacyCommand ? { ...message, content: legacyCommand } : message;
	});
}
