/**
 * Schema DDL, row/input types, and pure row mappers for `storage/state-db.ts`.
 *
 * Leaf-level `storage/` module: MUST NOT import outside `storage/` or `node:*`.
 */

import { createHash } from "node:crypto";

// Minimal local typing for `node:sqlite` (no stable public @types export across Node 22/23/24).
export interface SqliteStatement {
	run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
	get(...params: unknown[]): Record<string, unknown> | undefined;
	all(...params: unknown[]): Record<string, unknown>[];
}

export interface SqliteDatabase {
	exec(sql: string): void;
	prepare(sql: string): SqliteStatement;
	close(): void;
}

export type DatabaseSyncCtor = new (path: string) => SqliteDatabase;

export const STATE_DB_FILENAME = "state.db";
export const STATE_DB_SCHEMA_VERSION = 5;
export const DEFAULT_INTERRUPTED_REASON = "Server restarted before turn completed";

export type StateDbWarnHandler = (message: string, err?: unknown) => void;

type TurnLedgerStatus = "queued" | "running" | "completed" | "error" | "aborted" | "interrupted";

export interface TurnLedgerRow {
	turnId: string;
	sessionId: string;
	clientRequestId: string;
	workspaceId: string;
	status: TurnLedgerStatus;
	createdAt: string;
	startedAt?: string;
	finishedAt?: string;
	promptPreview: string;
	pendingQuestionId?: string;
	pendingQuestionJson?: string;
	terminalReason?: string;
	persisted: boolean;
	finalMessageCount?: number;
	finalSessionRevision?: string;
	updatedAt: string;
}

export interface TurnLedgerCreateInput {
	turnId: string;
	sessionId: string;
	clientRequestId: string;
	workspaceId: string;
	createdAt: string;
	promptPreview: string;
}

export interface TurnLedgerFinishInput {
	turnId: string;
	status: Exclude<TurnLedgerStatus, "queued" | "running">;
	finishedAt: string;
	terminalReason?: string;
	persisted: boolean;
	finalMessageCount?: number;
	finalSessionRevision?: string;
}

export interface SessionTopicRow {
	topic: string;
	generated: boolean;
	upgraded?: boolean;
	updatedAt: string;
}

export interface SessionChannelRow {
	origin?: string;
	channels: string[];
	updatedAt: string;
}

export interface SessionQuestionRow {
	pending?: unknown;
	/** Persisted in the existing `archived_json` column to avoid a schema migration. */
	cancelled?: unknown;
}

export interface SessionContextUsageRow {
	modelKey?: string;
	payloadJson: string;
	updatedAt: string;
}

export type WorkspaceFileAccessKind = "read" | "write" | "read_write";

export interface WorkspaceFileActivityRow {
	sessionId: string;
	workspaceId: string;
	path: string;
	access: WorkspaceFileAccessKind;
	firstSeenAt: string;
	lastSeenAt: string;
}

export interface WorkspaceActivitySessionRow {
	files: WorkspaceFileActivityRow[];
	trackingIncomplete?: boolean;
}

export interface WorkspaceStateRow {
	id: string;
	name: string;
	relPath: string;
	externalPath?: string;
	icon?: string;
	purpose?: string;
	skillNames?: string[];
	skillScope?: "all" | "selected";
	linkedWorkspaceIds?: string[];
	createdAt: string;
	updatedAt: string;
	isTemp: boolean;
}

export interface SessionAgentCommandRow {
	commandContent: string;
	expandedContent: string;
}

export interface SessionAttachmentStateRow {
	promptContent: string;
	attachmentsJson: string;
	timestamp: number;
	workspaceId?: string;
}

export type OperationKind = "question" | "permission" | "channel_outbox";
type OperationStatus = "pending" | "completed" | "cancelled" | "failed";

export interface OperationLedgerRow {
	kind: OperationKind;
	sessionId: string;
	opHash: string;
	operationId: string;
	status: OperationStatus;
	payloadJson: string;
	resultJson?: string;
	createdAt: string;
	updatedAt: string;
	completedAt?: string;
}

export interface OperationLedgerUpsertInput {
	kind: OperationKind;
	sessionId: string;
	operationId: string;
	payloadJson: string;
	createdAt?: string;
}

export interface OperationLedgerCompleteInput {
	kind: OperationKind;
	sessionId: string;
	operationId: string;
	status: Exclude<OperationStatus, "pending">;
	resultJson: string;
	payloadJson?: string;
	completedAt?: string;
}

export const SCHEMA_V1 = `
CREATE TABLE IF NOT EXISTS schema_migrations (
	version INTEGER PRIMARY KEY,
	applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS legacy_imports (
	source_key TEXT PRIMARY KEY,
	imported_at TEXT NOT NULL,
	row_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS turn_ledger (
	turn_id TEXT PRIMARY KEY,
	session_id TEXT NOT NULL,
	client_request_id TEXT NOT NULL,
	workspace_id TEXT NOT NULL,
	status TEXT NOT NULL,
	created_at TEXT NOT NULL,
	started_at TEXT,
	finished_at TEXT,
	prompt_preview TEXT NOT NULL DEFAULT '',
	pending_question_id TEXT,
	pending_question_json TEXT,
	terminal_reason TEXT,
	persisted INTEGER NOT NULL DEFAULT 0,
	final_message_count INTEGER,
	final_session_revision TEXT,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_turn_ledger_session_created
	ON turn_ledger(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_turn_ledger_status
	ON turn_ledger(status);

CREATE TABLE IF NOT EXISTS session_topics (
	session_id TEXT PRIMARY KEY,
	topic TEXT NOT NULL,
	generated INTEGER NOT NULL DEFAULT 0,
	upgraded INTEGER NOT NULL DEFAULT 0,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session_channels (
	session_id TEXT PRIMARY KEY,
	origin TEXT,
	channels_json TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session_questions (
	session_id TEXT PRIMARY KEY,
	pending_json TEXT,
	archived_json TEXT,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session_archives (
	session_id TEXT PRIMARY KEY,
	archived INTEGER NOT NULL DEFAULT 1,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspace_activity_sessions (
	session_id TEXT PRIMARY KEY,
	tracking_incomplete INTEGER NOT NULL DEFAULT 0,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspace_file_activities (
	session_id TEXT NOT NULL,
	workspace_id TEXT NOT NULL,
	path TEXT NOT NULL,
	access TEXT NOT NULL,
	first_seen_at TEXT NOT NULL,
	last_seen_at TEXT NOT NULL,
	PRIMARY KEY (session_id, workspace_id, path)
);
CREATE INDEX IF NOT EXISTS idx_ws_activity_workspace_last_seen
	ON workspace_file_activities(workspace_id, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_ws_activity_workspace_access_last_seen
	ON workspace_file_activities(workspace_id, access, last_seen_at DESC);
`;

export const SCHEMA_V2 = `
CREATE TABLE IF NOT EXISTS operation_ledger (
	kind TEXT NOT NULL,
	session_id TEXT NOT NULL,
	op_hash TEXT NOT NULL,
	operation_id TEXT NOT NULL,
	status TEXT NOT NULL,
	payload_json TEXT NOT NULL,
	result_json TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	completed_at TEXT,
	PRIMARY KEY (kind, session_id, op_hash)
);
CREATE INDEX IF NOT EXISTS idx_operation_ledger_session
	ON operation_ledger(session_id, kind);
CREATE INDEX IF NOT EXISTS idx_operation_ledger_completed
	ON operation_ledger(status, completed_at);
`;

export const SCHEMA_V3 = `
CREATE TABLE IF NOT EXISTS session_context_usage (
	session_id TEXT PRIMARY KEY,
	model_key TEXT,
	payload_json TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
`;

export const SCHEMA_V4 = `
CREATE TABLE IF NOT EXISTS workspaces (
	workspace_id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	rel_path TEXT NOT NULL DEFAULT '',
	external_path TEXT,
	icon TEXT,
	purpose TEXT,
	skill_names_json TEXT,
	skill_scope TEXT,
	linked_workspace_ids_json TEXT,
	is_temp INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session_workspaces (
	session_id TEXT PRIMARY KEY,
	workspace_id TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_workspaces_workspace
	ON session_workspaces(workspace_id);

CREATE TABLE IF NOT EXISTS workspace_flags (
	key TEXT PRIMARY KEY,
	value TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
`;

export const SCHEMA_V5 = `
CREATE TABLE IF NOT EXISTS session_agent_commands (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	session_id TEXT NOT NULL,
	command_content TEXT NOT NULL,
	expanded_content TEXT NOT NULL,
	created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_agent_commands_session
	ON session_agent_commands(session_id, id);

CREATE TABLE IF NOT EXISTS session_attachments (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	session_id TEXT NOT NULL,
	prompt_content TEXT NOT NULL,
	attachments_json TEXT NOT NULL,
	timestamp INTEGER NOT NULL,
	workspace_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_session_attachments_session
	ON session_attachments(session_id, id);

CREATE TABLE IF NOT EXISTS channel_chat_sessions (
	chat_key TEXT PRIMARY KEY,
	session_id TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_channel_chat_sessions_session
	ON channel_chat_sessions(session_id);
`;

export function hashOperationId(operationId: string): string {
	return createHash("sha256").update(operationId).digest("hex");
}

export function mapOperationLedgerRow(row: Record<string, unknown>): OperationLedgerRow {
	return {
		kind: String(row.kind) as OperationKind,
		sessionId: String(row.session_id),
		opHash: String(row.op_hash),
		operationId: String(row.operation_id),
		status: String(row.status) as OperationStatus,
		payloadJson: typeof row.payload_json === "string" ? row.payload_json : "{}",
		...(typeof row.result_json === "string" ? { resultJson: row.result_json } : {}),
		createdAt: String(row.created_at),
		updatedAt: String(row.updated_at),
		...(typeof row.completed_at === "string" ? { completedAt: row.completed_at } : {}),
	};
}

export function mapTurnLedgerRow(row: Record<string, unknown>): TurnLedgerRow {
	return {
		turnId: String(row.turn_id),
		sessionId: String(row.session_id),
		clientRequestId: String(row.client_request_id),
		workspaceId: String(row.workspace_id),
		status: String(row.status) as TurnLedgerStatus,
		createdAt: String(row.created_at),
		...(typeof row.started_at === "string" ? { startedAt: row.started_at } : {}),
		...(typeof row.finished_at === "string" ? { finishedAt: row.finished_at } : {}),
		promptPreview: typeof row.prompt_preview === "string" ? row.prompt_preview : "",
		...(typeof row.pending_question_id === "string" ? { pendingQuestionId: row.pending_question_id } : {}),
		...(typeof row.pending_question_json === "string" ? { pendingQuestionJson: row.pending_question_json } : {}),
		...(typeof row.terminal_reason === "string" ? { terminalReason: row.terminal_reason } : {}),
		persisted: Number(row.persisted ?? 0) === 1,
		...(typeof row.final_message_count === "number" ? { finalMessageCount: row.final_message_count } : {}),
		...(typeof row.final_session_revision === "string" ? { finalSessionRevision: row.final_session_revision } : {}),
		updatedAt: String(row.updated_at),
	};
}

export function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
	if (!raw) return fallback;
	try {
		return JSON.parse(raw) as T;
	} catch {
		return fallback;
	}
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function isValidRelativeActivityPath(path: string): boolean {
	return Boolean(path)
		&& !path.startsWith("/")
		&& !/^[A-Za-z]:/.test(path)
		&& !path.split(/[\\/]/).includes("..");
}
