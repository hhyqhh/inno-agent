/**
 * One-time lossless importer that migrates legacy JSON sidecars into `state.db`
 * while keeping the original JSON files untouched on disk as read-only backup.
 *
 * Leaf-level `storage/` module: MUST NOT import outside `storage/` or `node:*`.
 */

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { readJson } from "./file-store.js";
import { isPlainRecord, type SqliteDatabase, type StateDbWarnHandler } from "./state-db-schema.js";

const LEGACY_IMPORT_SOURCES = [
	"sessions/meta.json",
	"sessions/channels.json",
	"sessions/questions.json",
	"sessions/archives.json",
	"sessions/workspace-activity.json",
	"workspaces/registry.json",
	"sessions/workspaces.json",
	"sessions/agent-commands.json",
	"sessions/attachments.json",
	"channels/chat-sessions.json",
] as const;

export type WriteTransactionRunner = <T>(fn: () => T) => T;

export function hasLegacyImport(db: SqliteDatabase, sourceKey: string): boolean {
	const row = db
		.prepare("SELECT 1 AS ok FROM legacy_imports WHERE source_key = ?")
		.get(sourceKey);
	return Boolean(row);
}

function recordLegacyImport(db: SqliteDatabase, sourceKey: string, rowCount: number): void {
	db
		.prepare("INSERT OR IGNORE INTO legacy_imports(source_key, imported_at, row_count) VALUES (?, ?, ?)")
		.run(sourceKey, new Date().toISOString(), rowCount);
}

function importLegacyTopicsObject(db: SqliteDatabase, data: unknown): number {
	if (!isPlainRecord(data)) return 0;
	let count = 0;
	const stmt = db.prepare(`
		INSERT OR IGNORE INTO session_topics(session_id, topic, generated, upgraded, updated_at)
		VALUES (?, ?, ?, ?, ?)
	`);
	const now = new Date().toISOString();
	for (const [sessionId, raw] of Object.entries(data)) {
		if (!sessionId || !isPlainRecord(raw) || typeof raw.topic !== "string") continue;
		const updatedAt = typeof raw.updatedAt === "string" ? raw.updatedAt : now;
		const res = stmt.run(
			sessionId,
			raw.topic,
			raw.generated === true ? 1 : 0,
			raw.upgraded === true ? 1 : 0,
			updatedAt,
		);
		count += res.changes;
	}
	return count;
}

function importLegacyChannelsObject(db: SqliteDatabase, data: unknown): number {
	if (!isPlainRecord(data)) return 0;
	let count = 0;
	const stmt = db.prepare(`
		INSERT OR IGNORE INTO session_channels(session_id, origin, channels_json, updated_at)
		VALUES (?, ?, ?, ?)
	`);
	const now = new Date().toISOString();
	for (const [sessionId, raw] of Object.entries(data)) {
		if (!sessionId || !isPlainRecord(raw)) continue;
		const channels = Array.isArray(raw.channels)
			? raw.channels.filter((item): item is string => typeof item === "string")
			: [];
		const origin = typeof raw.origin === "string" ? raw.origin : null;
		const updatedAt = typeof raw.updatedAt === "string" ? raw.updatedAt : now;
		const res = stmt.run(sessionId, origin, JSON.stringify(channels), updatedAt);
		count += res.changes;
	}
	return count;
}

function importLegacyQuestionsObject(db: SqliteDatabase, data: unknown): number {
	if (!isPlainRecord(data)) return 0;
	let count = 0;
	const stmt = db.prepare(`
		INSERT OR IGNORE INTO session_questions(session_id, pending_json, archived_json, updated_at)
		VALUES (?, ?, ?, ?)
	`);
	const now = new Date().toISOString();
	for (const [sessionId, raw] of Object.entries(data)) {
		if (!sessionId || !isPlainRecord(raw)) continue;
		// Normalize legacy flat PersistedQuestion shape (`{ questionId, ... }`) and
		// accept both current `cancelled` and legacy `archived` keys into `archived_json`.
		const normalized = "questionId" in raw
			? { pending: raw, cancelled: undefined }
			: { pending: raw.pending, cancelled: raw.cancelled ?? raw.archived };
		if (normalized.pending === undefined && normalized.cancelled === undefined) continue;
		const res = stmt.run(
			sessionId,
			normalized.pending !== undefined ? JSON.stringify(normalized.pending) : null,
			normalized.cancelled !== undefined ? JSON.stringify(normalized.cancelled) : null,
			now,
		);
		count += res.changes;
	}
	return count;
}

function importLegacyArchivesObject(db: SqliteDatabase, data: unknown): number {
	if (!isPlainRecord(data)) return 0;
	let count = 0;
	const stmt = db.prepare(`
		INSERT OR IGNORE INTO session_archives(session_id, archived, updated_at)
		VALUES (?, ?, ?)
	`);
	const now = new Date().toISOString();
	for (const [sessionId, archived] of Object.entries(data)) {
		if (!sessionId || archived !== true) continue;
		const res = stmt.run(sessionId, 1, now);
		count += res.changes;
	}
	return count;
}

function importLegacyWorkspaceActivityObject(db: SqliteDatabase, data: unknown): number {
	if (!isPlainRecord(data)) return 0;
	let count = 0;
	const sessionStmt = db.prepare(`
		INSERT OR IGNORE INTO workspace_activity_sessions(session_id, tracking_incomplete, updated_at)
		VALUES (?, ?, ?)
	`);
	const fileStmt = db.prepare(`
		INSERT OR IGNORE INTO workspace_file_activities(session_id, workspace_id, path, access, first_seen_at, last_seen_at)
		VALUES (?, ?, ?, ?, ?, ?)
	`);
	const now = new Date().toISOString();
	for (const [sessionId, rawSession] of Object.entries(data)) {
		if (!sessionId || !isPlainRecord(rawSession)) continue;
		sessionStmt.run(sessionId, rawSession.trackingIncomplete === true ? 1 : 0, now);
		const files = Array.isArray(rawSession.files) ? rawSession.files : [];
		for (const rawFile of files) {
			if (!isPlainRecord(rawFile)) continue;
			const workspaceId = typeof rawFile.workspaceId === "string" ? rawFile.workspaceId : "";
			const path = typeof rawFile.path === "string" ? rawFile.path : "";
			const access = rawFile.access === "read" || rawFile.access === "write" || rawFile.access === "read_write"
				? rawFile.access
				: null;
			if (!workspaceId || !path || !access) continue;
			const firstSeenAt = typeof rawFile.firstSeenAt === "string" ? rawFile.firstSeenAt : now;
			const lastSeenAt = typeof rawFile.lastSeenAt === "string" ? rawFile.lastSeenAt : firstSeenAt;
			const res = fileStmt.run(
				typeof rawFile.sessionId === "string" && rawFile.sessionId ? rawFile.sessionId : sessionId,
				workspaceId,
				path,
				access,
				firstSeenAt,
				lastSeenAt,
			);
			count += res.changes;
		}
	}
	return count;
}

function importLegacyWorkspacesRegistryObject(db: SqliteDatabase, data: unknown): number {
	if (!isPlainRecord(data)) return 0;
	let count = 0;
	const now = new Date().toISOString();
	const wsStmt = db.prepare(`
		INSERT OR IGNORE INTO workspaces (
			workspace_id, name, rel_path, external_path, icon, purpose,
			skill_names_json, skill_scope, linked_workspace_ids_json,
			is_temp, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`);
	const items = Array.isArray(data.workspaces) ? data.workspaces : [];
	for (const raw of items) {
		if (!isPlainRecord(raw) || typeof raw.id !== "string" || !raw.id || typeof raw.name !== "string") continue;
		const skillNames = Array.isArray(raw.skillNames)
			? raw.skillNames.filter((s): s is string => typeof s === "string")
			: null;
		const linkedIds = Array.isArray(raw.linkedWorkspaceIds)
			? raw.linkedWorkspaceIds.filter((s): s is string => typeof s === "string")
			: null;
		const skillScope = raw.skillScope === "all" || raw.skillScope === "selected" ? raw.skillScope : null;
		const createdAt = typeof raw.createdAt === "string" && raw.createdAt ? raw.createdAt : now;
		const updatedAt = typeof raw.updatedAt === "string" && raw.updatedAt ? raw.updatedAt : createdAt;
		const res = wsStmt.run(
			raw.id,
			raw.name,
			typeof raw.relPath === "string" ? raw.relPath : "",
			typeof raw.externalPath === "string" && raw.externalPath ? raw.externalPath : null,
			typeof raw.icon === "string" && raw.icon ? raw.icon : null,
			typeof raw.purpose === "string" ? raw.purpose : null,
			skillNames !== null ? JSON.stringify(skillNames) : null,
			skillScope,
			linkedIds !== null ? JSON.stringify(linkedIds) : null,
			raw.isTemp === true ? 1 : 0,
			createdAt,
			updatedAt,
		);
		count += res.changes;
	}
	if (data.migratedUnboundToDefault === true) {
		db.prepare("INSERT OR IGNORE INTO workspace_flags(key, value, updated_at) VALUES (?, ?, ?)")
			.run("migrated_unbound_to_default", "1", now);
	}
	return count;
}

function importLegacySessionWorkspacesObject(db: SqliteDatabase, data: unknown): number {
	if (!isPlainRecord(data)) return 0;
	let count = 0;
	const now = new Date().toISOString();
	const stmt = db.prepare(`
		INSERT OR IGNORE INTO session_workspaces(session_id, workspace_id, updated_at)
		VALUES (?, ?, ?)
	`);
	for (const [sessionId, workspaceId] of Object.entries(data)) {
		if (!sessionId || typeof workspaceId !== "string" || !workspaceId) continue;
		const res = stmt.run(sessionId, workspaceId, now);
		count += res.changes;
	}
	return count;
}

function importLegacyAgentCommandsObject(db: SqliteDatabase, data: unknown): number {
	if (!isPlainRecord(data)) return 0;
	let count = 0;
	const now = new Date().toISOString();
	const existsStmt = db.prepare("SELECT 1 AS ok FROM session_agent_commands WHERE session_id = ? LIMIT 1");
	const insertStmt = db.prepare(`
		INSERT INTO session_agent_commands(session_id, command_content, expanded_content, created_at)
		VALUES (?, ?, ?, ?)
	`);
	for (const [sessionId, entries] of Object.entries(data)) {
		if (!sessionId || !Array.isArray(entries) || existsStmt.get(sessionId)) continue;
		for (const raw of entries) {
			if (!isPlainRecord(raw)) continue;
			if (typeof raw.commandContent !== "string" || typeof raw.expandedContent !== "string") continue;
			insertStmt.run(sessionId, raw.commandContent, raw.expandedContent, now);
			count += 1;
		}
	}
	return count;
}

function importLegacyAttachmentsObject(db: SqliteDatabase, data: unknown): number {
	if (!isPlainRecord(data)) return 0;
	let count = 0;
	const existsStmt = db.prepare("SELECT 1 AS ok FROM session_attachments WHERE session_id = ? LIMIT 1");
	const insertStmt = db.prepare(`
		INSERT INTO session_attachments(session_id, prompt_content, attachments_json, timestamp, workspace_id)
		VALUES (?, ?, ?, ?, ?)
	`);
	for (const [sessionId, entries] of Object.entries(data)) {
		if (!sessionId || !Array.isArray(entries) || existsStmt.get(sessionId)) continue;
		for (const raw of entries) {
			if (!isPlainRecord(raw) || typeof raw.promptContent !== "string" || !isPlainRecord(raw.attachments)) continue;
			const ts = typeof raw.timestamp === "number" && Number.isFinite(raw.timestamp) ? raw.timestamp : 0;
			const wsId = typeof raw.workspaceId === "string" && raw.workspaceId ? raw.workspaceId : null;
			insertStmt.run(sessionId, raw.promptContent, JSON.stringify(raw.attachments), ts, wsId);
			count += 1;
		}
	}
	return count;
}

function importLegacyChannelChatSessionsObject(db: SqliteDatabase, data: unknown): number {
	if (!isPlainRecord(data)) return 0;
	let count = 0;
	const now = new Date().toISOString();
	const stmt = db.prepare(`
		INSERT OR IGNORE INTO channel_chat_sessions(chat_key, session_id, updated_at)
		VALUES (?, ?, ?)
	`);
	for (const [chatKey, sessionId] of Object.entries(data)) {
		if (!chatKey || typeof sessionId !== "string" || !sessionId) continue;
		const res = stmt.run(chatKey, sessionId, now);
		count += res.changes;
	}
	return count;
}

function applyLegacyImport(
	db: SqliteDatabase,
	runInWriteTransaction: WriteTransactionRunner,
	sourceKey: string,
	parsed: unknown,
): number {
	if (hasLegacyImport(db, sourceKey)) return 0;
	return runInWriteTransaction(() => {
		if (hasLegacyImport(db, sourceKey)) return 0;
		let count = 0;
		switch (sourceKey) {
			case "sessions/meta.json":
				count = importLegacyTopicsObject(db, parsed);
				break;
			case "sessions/channels.json":
				count = importLegacyChannelsObject(db, parsed);
				break;
			case "sessions/questions.json":
				count = importLegacyQuestionsObject(db, parsed);
				break;
			case "sessions/archives.json":
				count = importLegacyArchivesObject(db, parsed);
				break;
			case "sessions/workspace-activity.json":
				count = importLegacyWorkspaceActivityObject(db, parsed);
				break;
			case "workspaces/registry.json":
				count = importLegacyWorkspacesRegistryObject(db, parsed);
				break;
			case "sessions/workspaces.json":
				count = importLegacySessionWorkspacesObject(db, parsed);
				break;
			case "sessions/agent-commands.json":
				count = importLegacyAgentCommandsObject(db, parsed);
				break;
			case "sessions/attachments.json":
				count = importLegacyAttachmentsObject(db, parsed);
				break;
			case "channels/chat-sessions.json":
				count = importLegacyChannelChatSessionsObject(db, parsed);
				break;
		}
		recordLegacyImport(db, sourceKey, count);
		return count;
	});
}

export async function runLegacyJsonImportAsync(
	db: SqliteDatabase,
	dataDir: string,
	runInWriteTransaction: WriteTransactionRunner,
	onWarn?: StateDbWarnHandler,
): Promise<void> {
	for (const sourceKey of LEGACY_IMPORT_SOURCES) {
		if (hasLegacyImport(db, sourceKey)) continue;
		const fullPath = join(dataDir, sourceKey);
		let raw: string;
		try {
			raw = await readFile(fullPath, "utf-8");
		} catch (err) {
			const code = (err as NodeJS.ErrnoException | undefined)?.code;
			if (code !== "ENOENT") {
				onWarn?.(`[state-db] failed to read legacy sidecar ${sourceKey}`, err);
			}
			continue;
		}
		try {
			const parsed = JSON.parse(raw) as unknown;
			applyLegacyImport(db, runInWriteTransaction, sourceKey, parsed);
		} catch (err) {
			onWarn?.(`[state-db] failed to parse legacy sidecar ${sourceKey}`, err);
		}
	}
}

export function runLegacyJsonImportSync(
	db: SqliteDatabase,
	dataDir: string,
	runInWriteTransaction: WriteTransactionRunner,
	onWarn?: StateDbWarnHandler,
): void {
	for (const sourceKey of LEGACY_IMPORT_SOURCES) {
		if (hasLegacyImport(db, sourceKey)) continue;
		const fullPath = join(dataDir, sourceKey);
		if (!existsSync(fullPath)) continue;
		try {
			const parsed = readJson<unknown>(fullPath, null);
			if (parsed !== null) {
				applyLegacyImport(db, runInWriteTransaction, sourceKey, parsed);
			}
		} catch (err) {
			onWarn?.(`[state-db] failed to import legacy sidecar ${sourceKey}`, err);
		}
	}
}
