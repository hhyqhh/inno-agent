import { getFileRevision, getFileRevisionAsync, hasPendingJsonWrite, readJson, readJsonAsync, scheduleJsonUpdate } from "../storage/file-store.js";
import { collapseInnoSlashCommand } from "./inno-slash-commands.js";
import type { SessionMessageSummary } from "./session-model.js";

/**
 * The runtime expands Inno's Agent commands before the PI SDK persists a user
 * message. Keep the original command in a small session sidecar so the web UI
 * can render the sent message as an atomic command bubble while the model
 * still receives the expanded instruction.
 */
export interface SessionAgentCommandEntry {
	commandContent: string;
	expandedContent: string;
}

export type SessionAgentCommandsMetadata = Record<string, SessionAgentCommandEntry[]>;

interface AgentCommandCache {
	dataDir: string;
	revision: string;
	metadata: SessionAgentCommandsMetadata;
}

let cache: AgentCommandCache | null = null;

function read(dataDir: string): SessionAgentCommandsMetadata {
	const path = agentCommandsMetadataPath(dataDir);
	const diskRev = getFileRevision(path);
	if (!cache || cache.dataDir !== dataDir || (!hasPendingJsonWrite(path) && diskRev !== cache.revision)) {
		cache = { dataDir, revision: diskRev, metadata: readJson<SessionAgentCommandsMetadata>(path, {}) };
	}
	return cache.metadata;
}

function mutateAgentCommands(
	dataDir: string,
	updater: (current: SessionAgentCommandsMetadata) => SessionAgentCommandsMetadata,
): void {
	const path = agentCommandsMetadataPath(dataDir);
	const current = read(dataDir);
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

export function agentCommandsMetadataPath(dataDir: string): string {
	return `${dataDir}/sessions/agent-commands.json`.replaceAll("\\", "/");
}

export function resetAgentCommandStoreForTests(): void {
	cache = null;
}

export function recordSessionAgentCommand(
	dataDir: string,
	sessionId: string,
	entry: SessionAgentCommandEntry,
): void {
	if (!sessionId) return;
	mutateAgentCommands(dataDir, (current) => ({
		...current,
		[sessionId]: [...(current[sessionId] ?? []), entry],
	}));
}

export function clearSessionAgentCommands(dataDir: string, sessionId: string): void {
	const metadata = read(dataDir);
	if (!(sessionId in metadata)) return;
	mutateAgentCommands(dataDir, (current) => {
		if (!(sessionId in current)) return current;
		const next = { ...current };
		delete next[sessionId];
		return next;
	});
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
	return restoreCommands(messages, read(dataDir)[sessionId] ?? []);
}

export async function loadSessionAgentCommandsAsync(dataDir: string): Promise<void> {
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
