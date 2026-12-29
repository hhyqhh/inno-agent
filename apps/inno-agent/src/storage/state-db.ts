/**
 * Unified local SQLite state store (`<dataDir>/state.db`), backed by Node's
 * built-in `node:sqlite` (`DatabaseSync`).
 *
 * Leaf-level `storage/` module: MUST NOT import sibling or parent app modules
 * (`architecture.test.ts`). Operational warnings are surfaced via optional
 * callbacks or handled by callers.
 *
 * Manages high-frequency machine-owned runtime state:
 * - `turn_ledger`: durable turn lifecycle & restart interruption recovery
 * - `session_topics`, `session_channels`, `session_questions`, `session_archives`
 * - `workspace_activity_sessions`, `workspace_file_activities`
 *
 * Human-editable files (`config.json`, L1/L2 Markdown, PI session `.jsonl`)
 * remain plain files on disk.
 */

import { existsSync, mkdirSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import {
	hasLegacyImport as hasLegacyImportRow,
	runLegacyJsonImportAsync,
	runLegacyJsonImportSync,
} from "./state-db-legacy-import.js";
import {
	queryLatestInterruptedTurn,
	queryLatestUnfinishedTurnsBySession,
	queryRecentInterruptedTurns,
	type UnfinishedTurnStatus,
} from "./state-db-turn-queries.js";
import {
	DEFAULT_INTERRUPTED_REASON,
	hashOperationId,
	isValidRelativeActivityPath,
	mapOperationLedgerRow,
	mapTurnLedgerRow,
	parseJsonSafe,
	SCHEMA_V1,
	SCHEMA_V2,
	SCHEMA_V3,
	STATE_DB_FILENAME,
	STATE_DB_SCHEMA_VERSION,
	type DatabaseSyncCtor,
	type OperationKind,
	type OperationLedgerCompleteInput,
	type OperationLedgerRow,
	type OperationLedgerUpsertInput,
	type OperationStatus,
	type SessionChannelRow,
	type SessionContextUsageRow,
	type SessionQuestionRow,
	type SessionTopicRow,
	type SqliteDatabase,
	type SqliteStatement,
	type StateDbDiagnostics,
	type StateDbWarnHandler,
	type TurnLedgerCreateInput,
	type TurnLedgerFinishInput,
	type TurnLedgerRow,
	type TurnLedgerStatus,
	type WorkspaceActivitySessionRow,
	type WorkspaceFileAccessKind,
	type WorkspaceFileActivityRow,
} from "./state-db-schema.js";

export {
	STATE_DB_FILENAME,
	STATE_DB_SCHEMA_VERSION,
	type OperationKind,
	type OperationLedgerCompleteInput,
	type OperationLedgerRow,
	type OperationLedgerUpsertInput,
	type OperationStatus,
	type SessionChannelRow,
	type SessionContextUsageRow,
	type SessionQuestionRow,
	type SessionTopicRow,
	type SqliteDatabase,
	type SqliteStatement,
	type StateDbDiagnostics,
	type StateDbWarnHandler,
	type TurnLedgerCreateInput,
	type TurnLedgerFinishInput,
	type TurnLedgerRow,
	type TurnLedgerStatus,
	type WorkspaceActivitySessionRow,
	type WorkspaceFileAccessKind,
	type WorkspaceFileActivityRow,
};

let cachedSqliteCtor: DatabaseSyncCtor | null | undefined;

async function loadSqliteCtorAsync(onWarn?: StateDbWarnHandler): Promise<DatabaseSyncCtor | null> {
	if (cachedSqliteCtor !== undefined) return cachedSqliteCtor;
	try {
		const mod = (await import("node:sqlite")) as unknown as { DatabaseSync?: DatabaseSyncCtor };
		cachedSqliteCtor = mod.DatabaseSync ?? null;
	} catch (err) {
		cachedSqliteCtor = null;
		onWarn?.("[state-db] node:sqlite unavailable; falling back to JSON sidecars", err);
	}
	return cachedSqliteCtor;
}

function loadSqliteCtorSync(onWarn?: StateDbWarnHandler): DatabaseSyncCtor | null {
	if (cachedSqliteCtor !== undefined) return cachedSqliteCtor;
	try {
		const req = createRequire(import.meta.url);
		const mod = req("node:sqlite") as { DatabaseSync?: DatabaseSyncCtor };
		cachedSqliteCtor = mod.DatabaseSync ?? null;
	} catch (err) {
		cachedSqliteCtor = null;
		onWarn?.("[state-db] node:sqlite unavailable; falling back to JSON sidecars", err);
	}
	return cachedSqliteCtor;
}

function normalizeDataDir(dataDir: string): string {
	return resolve(dataDir);
}

export function stateDbPath(dataDir: string): string {
	return join(normalizeDataDir(dataDir), STATE_DB_FILENAME);
}

export class StateDb {
	readonly dataDir: string;
	readonly dbPath: string;
	private readonly db: SqliteDatabase;
	private closed = false;
	private txDepth = 0;

	constructor(dataDir: string, db: SqliteDatabase) {
		this.dataDir = normalizeDataDir(dataDir);
		this.dbPath = stateDbPath(this.dataDir);
		this.db = db;
		this.configureAndMigrate();
	}

	private configureAndMigrate(): void {
		this.db.exec(
			"PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;",
		);
		this.db.exec(SCHEMA_V1);
		this.db.exec(SCHEMA_V2);
		this.db.exec(SCHEMA_V3);
		const applied = this.db
			.prepare("SELECT version FROM schema_migrations WHERE version = ?")
			.get(STATE_DB_SCHEMA_VERSION);
		if (!applied) {
			this.runInWriteTransaction(() => {
				const now = new Date().toISOString();
				for (let v = 1; v <= STATE_DB_SCHEMA_VERSION; v++) {
					this.db
						.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)")
						.run(v, now);
				}
			});
		}
	}

	isClosed(): boolean {
		return this.closed;
	}

	getSchemaVersion(): number {
		const row = this.db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v?: number } | undefined;
		return typeof row?.v === "number" ? row.v : STATE_DB_SCHEMA_VERSION;
	}

	/**
	 * Execute a write callback inside an immediate SQLite transaction.
	 * Nested calls reuse the enclosing transaction safely.
	 */
	runInWriteTransaction<T>(fn: () => T): T {
		if (this.txDepth > 0) {
			this.txDepth++;
			try {
				return fn();
			} finally {
				this.txDepth--;
			}
		}
		this.db.exec("BEGIN IMMEDIATE");
		this.txDepth = 1;
		try {
			const result = fn();
			this.db.exec("COMMIT");
			return result;
		} catch (err) {
			try {
				this.db.exec("ROLLBACK");
			} catch {
				// Best effort rollback when connection is already aborted.
			}
			throw err;
		} finally {
			this.txDepth = 0;
		}
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		try {
			this.db.close();
		} catch {
			// Best-effort close.
		}
	}

	// =========================================================================
	// Legacy JSON One-Time Import (delegated to state-db-legacy-import.ts)
	// =========================================================================

	hasLegacyImport(sourceKey: string): boolean {
		return hasLegacyImportRow(this.db, sourceKey);
	}

	/**
	 * Asynchronously import legacy JSON sidecars once (used during `openStateDb()`).
	 * Legacy files are kept on disk untouched as read-only backup for rollback safety.
	 */
	importLegacyJsonAsync(onWarn?: StateDbWarnHandler): Promise<void> {
		return runLegacyJsonImportAsync(
			this.db,
			this.dataDir,
			(fn) => this.runInWriteTransaction(fn),
			onWarn,
		);
	}

	/**
	 * Synchronously import legacy JSON sidecars once (used only by synchronous
	 * store helpers invoked outside server bootstrap, e.g. unit tests / CLI helpers).
	 */
	importLegacyJsonSync(onWarn?: StateDbWarnHandler): void {
		runLegacyJsonImportSync(
			this.db,
			this.dataDir,
			(fn) => this.runInWriteTransaction(fn),
			onWarn,
		);
	}

	// =========================================================================
	// Turn Ledger
	// =========================================================================

	upsertTurnCreated(input: TurnLedgerCreateInput): void {
		const now = input.createdAt || new Date().toISOString();
		const preview = input.promptPreview.slice(0, 200);
		this.runInWriteTransaction(() => {
			this.db
				.prepare(`
					INSERT INTO turn_ledger(
						turn_id, session_id, client_request_id, workspace_id, status,
						created_at, prompt_preview, persisted, updated_at
					) VALUES (?, ?, ?, ?, 'queued', ?, ?, 0, ?)
					ON CONFLICT(turn_id) DO UPDATE SET
						status = excluded.status,
						prompt_preview = excluded.prompt_preview,
						updated_at = excluded.updated_at
				`)
				.run(
					input.turnId,
					input.sessionId,
					input.clientRequestId,
					input.workspaceId,
					now,
					preview,
					now,
				);
		});
	}

	markTurnRunning(turnId: string, startedAt = new Date().toISOString()): void {
		this.runInWriteTransaction(() => {
			this.db
				.prepare(`
					UPDATE turn_ledger
					SET status = 'running', started_at = COALESCE(started_at, ?), updated_at = ?
					WHERE turn_id = ? AND status = 'queued'
				`)
				.run(startedAt, startedAt, turnId);
		});
	}

	updateTurnPendingQuestion(
		turnId: string,
		pendingQuestionId: string | null,
		pendingQuestionJson: string | null,
	): void {
		const now = new Date().toISOString();
		this.runInWriteTransaction(() => {
			this.db
				.prepare(`
					UPDATE turn_ledger
					SET pending_question_id = ?, pending_question_json = ?, updated_at = ?
					WHERE turn_id = ? AND status IN ('queued', 'running')
				`)
				.run(pendingQuestionId, pendingQuestionJson, now, turnId);
		});
	}

	markTurnFinished(input: TurnLedgerFinishInput): void {
		const now = input.finishedAt || new Date().toISOString();
		this.runInWriteTransaction(() => {
			this.db
				.prepare(`
					UPDATE turn_ledger
					SET
						status = ?,
						finished_at = ?,
						pending_question_id = NULL,
						pending_question_json = NULL,
						terminal_reason = ?,
						persisted = ?,
						final_message_count = ?,
						final_session_revision = ?,
						updated_at = ?
					WHERE turn_id = ?
				`)
				.run(
					input.status,
					now,
					input.terminalReason ?? null,
					input.persisted ? 1 : 0,
					input.finalMessageCount ?? null,
					input.finalSessionRevision ?? null,
					now,
					input.turnId,
				);
		});
	}

	/**
	 * Called on server boot to reconcile any in-flight turns left behind by an
	 * ungraceful crash or restart.
	 */
	recoverInterruptedTurns(reason = DEFAULT_INTERRUPTED_REASON): { count: number; turns: TurnLedgerRow[] } {
		const now = new Date().toISOString();
		return this.runInWriteTransaction(() => {
			const stale = this.db
				.prepare(`
					SELECT * FROM turn_ledger
					WHERE status IN ('queued', 'running')
					ORDER BY created_at DESC
				`)
				.all();
			if (stale.length === 0) return { count: 0, turns: [] };

			this.db
				.prepare(`
					UPDATE turn_ledger
					SET
						status = 'interrupted',
						finished_at = COALESCE(finished_at, ?),
						terminal_reason = COALESCE(terminal_reason, ?),
						updated_at = ?
					WHERE status IN ('queued', 'running')
				`)
				.run(now, reason, now);

			// Construct reconciled rows directly from the locked snapshot instead
			// of re-querying with `IN (...)`, avoiding SQLite's bind-parameter cap.
			const updated = stale.map((row) => {
				const mapped = mapTurnLedgerRow(row);
				return {
					...mapped,
					status: "interrupted" as const,
					finishedAt: mapped.finishedAt ?? now,
					terminalReason: mapped.terminalReason ?? reason,
					updatedAt: now,
				};
			});
			return { count: updated.length, turns: updated };
		});
	}

	/** Keep terminal ledger history bounded so state.db stays compact over long uptimes. */
	pruneOldTurns(keepLimit = 1_000): number {
		const safeLimit = Math.max(1, Math.floor(keepLimit));
		return this.runInWriteTransaction(() => {
			const result = this.db
				.prepare(`
					DELETE FROM turn_ledger
					WHERE status NOT IN ('queued', 'running')
					  AND turn_id NOT IN (
						SELECT turn_id FROM turn_ledger
						ORDER BY created_at DESC, rowid DESC
						LIMIT ?
					  )
				`)
				.run(safeLimit);
			return result.changes;
		});
	}

	getTurn(turnId: string): TurnLedgerRow | null {
		const row = this.db.prepare("SELECT * FROM turn_ledger WHERE turn_id = ?").get(turnId);
		return row ? mapTurnLedgerRow(row) : null;
	}

	/**
	 * Return the most recent turn for `sessionId` ONLY if that latest turn ended
	 * as `interrupted`. Once a newer turn has run for the session, older
	 * interruptions are no longer surfaced as active recovery prompts.
	 */
	getLatestInterruptedTurn(sessionId: string): TurnLedgerRow | null {
		return queryLatestInterruptedTurn(this.db, sessionId);
	}

	listRecentInterruptedTurns(limit = 10): TurnLedgerRow[] {
		return queryRecentInterruptedTurns(this.db, limit);
	}

	getLatestUnfinishedTurnsBySession(): Record<string, { turnId: string; status: UnfinishedTurnStatus }> {
		return queryLatestUnfinishedTurnsBySession(this.db);
	}

	getTurnStatusCounts(): Record<string, number> {
		const rows = this.db
			.prepare("SELECT status, COUNT(*) AS cnt FROM turn_ledger GROUP BY status")
			.all();
		const counts: Record<string, number> = {};
		for (const row of rows) {
			counts[String(row.status)] = Number(row.cnt ?? 0);
		}
		return counts;
	}

	// =========================================================================
	// Session Metadata (topics, channels, questions, archives)
	// =========================================================================

	getAllSessionTopics(): Record<string, SessionTopicRow> {
		const rows = this.db
			.prepare("SELECT session_id, topic, generated, upgraded, updated_at FROM session_topics")
			.all();
		const out: Record<string, SessionTopicRow> = {};
		for (const row of rows) {
			const upgraded = Number(row.upgraded ?? 0) === 1;
			out[String(row.session_id)] = {
				topic: String(row.topic),
				generated: Number(row.generated ?? 0) === 1,
				updatedAt: String(row.updated_at),
				...(upgraded ? { upgraded: true } : {}),
			};
		}
		return out;
	}

	upsertSessionTopic(sessionId: string, entry: SessionTopicRow): void {
		this.runInWriteTransaction(() => {
			this.db
				.prepare(`
					INSERT INTO session_topics(session_id, topic, generated, upgraded, updated_at)
					VALUES (?, ?, ?, ?, ?)
					ON CONFLICT(session_id) DO UPDATE SET
						topic = excluded.topic,
						generated = excluded.generated,
						upgraded = excluded.upgraded,
						updated_at = excluded.updated_at
				`)
				.run(
					sessionId,
					entry.topic,
					entry.generated ? 1 : 0,
					entry.upgraded ? 1 : 0,
					entry.updatedAt,
				);
		});
	}

	deleteSessionTopic(sessionId: string): void {
		this.runInWriteTransaction(() => {
			this.db.prepare("DELETE FROM session_topics WHERE session_id = ?").run(sessionId);
		});
	}

	getAllSessionChannels(): Record<string, SessionChannelRow> {
		const rows = this.db
			.prepare("SELECT session_id, origin, channels_json, updated_at FROM session_channels")
			.all();
		const out: Record<string, SessionChannelRow> = {};
		for (const row of rows) {
			const parsedChannels = parseJsonSafe<unknown[]>(typeof row.channels_json === "string" ? row.channels_json : "[]", []);
			const channels = parsedChannels.filter((c): c is string => typeof c === "string");
			out[String(row.session_id)] = {
				channels,
				...(typeof row.origin === "string" && row.origin ? { origin: row.origin } : {}),
				updatedAt: String(row.updated_at),
			};
		}
		return out;
	}

	getSessionChannel(sessionId: string): SessionChannelRow | null {
		const row = this.db
			.prepare("SELECT origin, channels_json, updated_at FROM session_channels WHERE session_id = ?")
			.get(sessionId);
		if (!row) return null;
		const parsedChannels = parseJsonSafe<unknown[]>(typeof row.channels_json === "string" ? row.channels_json : "[]", []);
		return {
			channels: parsedChannels.filter((c): c is string => typeof c === "string"),
			...(typeof row.origin === "string" && row.origin ? { origin: row.origin } : {}),
			updatedAt: String(row.updated_at),
		};
	}

	upsertSessionChannel(sessionId: string, entry: SessionChannelRow): void {
		this.runInWriteTransaction(() => {
			this.db
				.prepare(`
					INSERT INTO session_channels(session_id, origin, channels_json, updated_at)
					VALUES (?, ?, ?, ?)
					ON CONFLICT(session_id) DO UPDATE SET
						origin = excluded.origin,
						channels_json = excluded.channels_json,
						updated_at = excluded.updated_at
				`)
				.run(
					sessionId,
					entry.origin ?? null,
					JSON.stringify(entry.channels),
					entry.updatedAt,
				);
		});
	}

	deleteSessionChannel(sessionId: string): void {
		this.runInWriteTransaction(() => {
			this.db.prepare("DELETE FROM session_channels WHERE session_id = ?").run(sessionId);
		});
	}

	getAllSessionQuestions(): Record<string, SessionQuestionRow> {
		const rows = this.db
			.prepare("SELECT session_id, pending_json, archived_json FROM session_questions")
			.all();
		const out: Record<string, SessionQuestionRow> = {};
		for (const row of rows) {
			const entry: SessionQuestionRow = {};
			if (typeof row.pending_json === "string" && row.pending_json) {
				entry.pending = parseJsonSafe<unknown>(row.pending_json, undefined);
			}
			// Reuse `archived_json` to persist `SessionQuestions.cancelled` without a schema migration.
			if (typeof row.archived_json === "string" && row.archived_json) {
				entry.cancelled = parseJsonSafe<unknown>(row.archived_json, undefined);
			}
			if (entry.pending !== undefined || entry.cancelled !== undefined) {
				out[String(row.session_id)] = entry;
			}
		}
		return out;
	}

	/**
	 * Atomically read, transform, and persist session question metadata inside a
	 * single `BEGIN IMMEDIATE` transaction (cross-process safe without lockfiles).
	 */
	updateSessionQuestionsInTransaction<T extends Record<string, SessionQuestionRow>>(
		updater: (current: T) => T,
	): T {
		return this.runInWriteTransaction(() => {
			const current = this.getAllSessionQuestions() as T;
			const next = updater(current);
			const now = new Date().toISOString();
			const deleteStmt = this.db.prepare("DELETE FROM session_questions WHERE session_id = ?");
			const upsertStmt = this.db.prepare(`
				INSERT INTO session_questions(session_id, pending_json, archived_json, updated_at)
				VALUES (?, ?, ?, ?)
				ON CONFLICT(session_id) DO UPDATE SET
					pending_json = excluded.pending_json,
					archived_json = excluded.archived_json,
					updated_at = excluded.updated_at
			`);

			for (const sessionId of Object.keys(current)) {
				const nextEntry = next[sessionId];
				if (!nextEntry || (nextEntry.pending === undefined && nextEntry.cancelled === undefined)) {
					deleteStmt.run(sessionId);
				}
			}
			for (const [sessionId, entry] of Object.entries(next)) {
				if (!entry || (entry.pending === undefined && entry.cancelled === undefined)) continue;
				const prev = current[sessionId];
				const nextPendingJson = entry.pending !== undefined ? JSON.stringify(entry.pending) : null;
				const nextArchivedJson = entry.cancelled !== undefined ? JSON.stringify(entry.cancelled) : null;
				const prevPendingJson = prev?.pending !== undefined ? JSON.stringify(prev.pending) : null;
				const prevArchivedJson = prev?.cancelled !== undefined ? JSON.stringify(prev.cancelled) : null;
				if (prevPendingJson === nextPendingJson && prevArchivedJson === nextArchivedJson) continue;
				upsertStmt.run(sessionId, nextPendingJson, nextArchivedJson, now);
			}
			return next;
		});
	}

	getAllSessionArchives(): Record<string, boolean> {
		const rows = this.db
			.prepare("SELECT session_id FROM session_archives WHERE archived = 1")
			.all();
		const out: Record<string, boolean> = {};
		for (const row of rows) {
			out[String(row.session_id)] = true;
		}
		return out;
	}

	setSessionArchived(sessionId: string, archived: boolean): void {
		const now = new Date().toISOString();
		this.runInWriteTransaction(() => {
			if (archived) {
				this.db
					.prepare(`
						INSERT INTO session_archives(session_id, archived, updated_at)
						VALUES (?, 1, ?)
						ON CONFLICT(session_id) DO UPDATE SET
							archived = 1,
							updated_at = excluded.updated_at
					`)
					.run(sessionId, now);
			} else {
				this.db.prepare("DELETE FROM session_archives WHERE session_id = ?").run(sessionId);
			}
		});
	}

	getSessionContextUsage(sessionId: string): SessionContextUsageRow | null {
		const row = this.db
			.prepare("SELECT model_key, payload_json, updated_at FROM session_context_usage WHERE session_id = ?")
			.get(sessionId);
		if (!row || typeof row.payload_json !== "string") return null;
		return {
			...(typeof row.model_key === "string" && row.model_key ? { modelKey: row.model_key } : {}),
			payloadJson: row.payload_json,
			updatedAt: String(row.updated_at),
		};
	}

	upsertSessionContextUsage(
		sessionId: string,
		payloadJson: string,
		modelKey?: string | null,
		updatedAt = new Date().toISOString(),
	): void {
		this.runInWriteTransaction(() => {
			this.db
				.prepare(`
					INSERT INTO session_context_usage(session_id, model_key, payload_json, updated_at)
					VALUES (?, ?, ?, ?)
					ON CONFLICT(session_id) DO UPDATE SET
						model_key = excluded.model_key,
						payload_json = excluded.payload_json,
						updated_at = excluded.updated_at
				`)
				.run(sessionId, modelKey ?? null, payloadJson, updatedAt);
		});
	}

	deleteSessionContextUsage(sessionId: string): void {
		this.runInWriteTransaction(() => {
			this.db.prepare("DELETE FROM session_context_usage WHERE session_id = ?").run(sessionId);
		});
	}

	// =========================================================================
	// Workspace Activity
	// =========================================================================

	upsertWorkspaceFileAccess(input: {
		sessionId: string;
		workspaceId: string;
		paths: string[];
		access: WorkspaceFileAccessKind;
		seenAt: string;
	}): void {
		if (!input.sessionId || !input.workspaceId || input.paths.length === 0) return;
		this.runInWriteTransaction(() => {
			this.db
				.prepare(`
					INSERT INTO workspace_activity_sessions(session_id, tracking_incomplete, updated_at)
					VALUES (?, 0, ?)
					ON CONFLICT(session_id) DO UPDATE SET updated_at = excluded.updated_at
				`)
				.run(input.sessionId, input.seenAt);

			const fileStmt = this.db.prepare(`
				INSERT INTO workspace_file_activities(
					session_id, workspace_id, path, access, first_seen_at, last_seen_at
				) VALUES (?, ?, ?, ?, ?, ?)
				ON CONFLICT(session_id, workspace_id, path) DO UPDATE SET
					access = CASE
						WHEN workspace_file_activities.access = excluded.access THEN workspace_file_activities.access
						ELSE 'read_write'
					END,
					last_seen_at = excluded.last_seen_at
			`);
			for (const path of input.paths) {
				fileStmt.run(
					input.sessionId,
					input.workspaceId,
					path,
					input.access,
					input.seenAt,
					input.seenAt,
				);
			}
		});
	}

	markWorkspaceTrackingIncomplete(sessionId: string): void {
		if (!sessionId) return;
		const now = new Date().toISOString();
		this.runInWriteTransaction(() => {
			this.db
				.prepare(`
					INSERT INTO workspace_activity_sessions(session_id, tracking_incomplete, updated_at)
					VALUES (?, 1, ?)
					ON CONFLICT(session_id) DO UPDATE SET
						tracking_incomplete = 1,
						updated_at = excluded.updated_at
				`)
				.run(sessionId, now);
		});
	}

	clearWorkspaceActivity(sessionId: string): void {
		if (!sessionId) return;
		this.runInWriteTransaction(() => {
			this.db.prepare("DELETE FROM workspace_file_activities WHERE session_id = ?").run(sessionId);
			this.db.prepare("DELETE FROM workspace_activity_sessions WHERE session_id = ?").run(sessionId);
		});
	}

	getWorkspaceActivityForSession(sessionId: string): WorkspaceActivitySessionRow | null {
		const sessionRow = this.db
			.prepare("SELECT tracking_incomplete FROM workspace_activity_sessions WHERE session_id = ?")
			.get(sessionId);
		const fileRows = this.db
			.prepare(`
				SELECT session_id, workspace_id, path, access, first_seen_at, last_seen_at
				FROM workspace_file_activities
				WHERE session_id = ?
				ORDER BY last_seen_at DESC
			`)
			.all(sessionId);
		if (!sessionRow && fileRows.length === 0) return null;
		const files: WorkspaceFileActivityRow[] = fileRows.map((row) => ({
			sessionId: String(row.session_id),
			workspaceId: String(row.workspace_id),
			path: String(row.path),
			access: String(row.access) as WorkspaceFileAccessKind,
			firstSeenAt: String(row.first_seen_at),
			lastSeenAt: String(row.last_seen_at),
		}));
		return {
			files,
			...(Number(sessionRow?.tracking_incomplete ?? 0) === 1 ? { trackingIncomplete: true } : {}),
		};
	}

	listWorkspaceWriteActivity(
		workspaceId: string,
		limit = 40,
	): { files: Array<{ path: string; lastSeenAt: string; sessionId?: string }>; trackingIncomplete: boolean } {
		const incompleteRow = this.db
			.prepare(`
				SELECT 1 AS flag
				FROM workspace_file_activities f
				JOIN workspace_activity_sessions s ON s.session_id = f.session_id
				WHERE f.workspace_id = ? AND s.tracking_incomplete = 1
				LIMIT 1
			`)
			.get(workspaceId);
		const trackingIncomplete = Boolean(incompleteRow);

		const rows = this.db
			.prepare(`
				SELECT path, last_seen_at, session_id
				FROM workspace_file_activities
				WHERE workspace_id = ? AND access IN ('write', 'read_write')
				ORDER BY last_seen_at DESC
			`)
			.all(workspaceId);

		const files = new Map<string, { path: string; lastSeenAt: string; sessionId?: string }>();
		for (const row of rows) {
			const path = String(row.path ?? "");
			const lastSeenAt = String(row.last_seen_at ?? "");
			if (!isValidRelativeActivityPath(path) || !Number.isFinite(Date.parse(lastSeenAt))) continue;
			const sessionId = typeof row.session_id === "string" && row.session_id ? row.session_id : undefined;
			const prev = files.get(path);
			if (!prev || Date.parse(lastSeenAt) > Date.parse(prev.lastSeenAt)) {
				files.set(path, { path, lastSeenAt, ...(sessionId ? { sessionId } : {}) });
			}
		}

		const sorted = [...files.values()]
			.sort((a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt))
			.slice(0, Math.max(1, limit));
		return { files: sorted, trackingIncomplete };
	}
	// =========================================================================
	// Operation Ledger (durable question/permission decisions & channel outbox)
	// =========================================================================

	getOperation(kind: OperationKind, sessionId: string, operationId: string): OperationLedgerRow | null {
		const row = this.db
			.prepare(
				`SELECT kind, session_id, op_hash, operation_id, status, payload_json,
					result_json, created_at, updated_at, completed_at
				FROM operation_ledger
				WHERE kind = ? AND session_id = ? AND op_hash = ?`,
			)
			.get(kind, sessionId, hashOperationId(operationId));
		if (!row) return null;
		const mapped = mapOperationLedgerRow(row);
		return mapped.operationId === operationId ? mapped : null;
	}

	upsertOperationPending(input: OperationLedgerUpsertInput): void {
		const now = input.createdAt ?? new Date().toISOString();
		const opHash = hashOperationId(input.operationId);
		this.runInWriteTransaction(() => {
			this.db
				.prepare(
					`INSERT INTO operation_ledger (
						kind, session_id, op_hash, operation_id, status, payload_json,
						result_json, created_at, updated_at, completed_at
					) VALUES (?, ?, ?, ?, 'pending', ?, NULL, ?, ?, NULL)
					ON CONFLICT(kind, session_id, op_hash) DO UPDATE SET
						payload_json = excluded.payload_json,
						updated_at = excluded.updated_at
					WHERE operation_ledger.status = 'pending'`,
				)
				.run(input.kind, input.sessionId, opHash, input.operationId, input.payloadJson, now, now);
		});
	}

	completeOperation(input: OperationLedgerCompleteInput): void {
		const completedAt = input.completedAt ?? new Date().toISOString();
		const opHash = hashOperationId(input.operationId);
		this.runInWriteTransaction(() => {
			this.db
				.prepare(
					`INSERT INTO operation_ledger (
						kind, session_id, op_hash, operation_id, status, payload_json,
						result_json, created_at, updated_at, completed_at
					) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
					ON CONFLICT(kind, session_id, op_hash) DO UPDATE SET
						status = excluded.status,
						payload_json = CASE
							WHEN ? IS NOT NULL THEN excluded.payload_json
							ELSE operation_ledger.payload_json
						END,
						result_json = excluded.result_json,
						updated_at = excluded.updated_at,
						completed_at = excluded.completed_at`,
				)
				.run(
					input.kind,
					input.sessionId,
					opHash,
					input.operationId,
					input.status,
					input.payloadJson ?? "{}",
					input.resultJson,
					completedAt,
					completedAt,
					completedAt,
					input.payloadJson ?? null,
				);
		});
	}

	listOperationsBySession(sessionId: string, kind?: OperationKind): OperationLedgerRow[] {
		const rows = kind
			? this.db
				.prepare(
					`SELECT kind, session_id, op_hash, operation_id, status, payload_json,
						result_json, created_at, updated_at, completed_at
					FROM operation_ledger
					WHERE session_id = ? AND kind = ?
					ORDER BY created_at DESC`,
				)
				.all(sessionId, kind)
			: this.db
				.prepare(
					`SELECT kind, session_id, op_hash, operation_id, status, payload_json,
						result_json, created_at, updated_at, completed_at
					FROM operation_ledger
					WHERE session_id = ?
					ORDER BY created_at DESC`,
				)
				.all(sessionId);
		return rows.map(mapOperationLedgerRow);
	}

	deleteOperationsForSession(sessionId: string): number {
		return this.runInWriteTransaction(() => {
			const res = this.db
				.prepare("DELETE FROM operation_ledger WHERE session_id = ?")
				.run(sessionId);
			return res.changes;
		});
	}

	/**
	 * Prune terminal operation records completed before `completedBeforeIso`.
	 * Pending rows are never age-pruned because they may still belong to active
	 * or interrupted work.
	 */
	pruneCompletedOperations(completedBeforeIso: string): number {
		return this.runInWriteTransaction(() => {
			const res = this.db
				.prepare(
					`DELETE FROM operation_ledger
					WHERE status != 'pending' AND completed_at IS NOT NULL AND completed_at <= ?`,
				)
				.run(completedBeforeIso);
			return res.changes;
		});
	}

	getOperationStatusCounts(): Record<string, number> {
		const rows = this.db
			.prepare("SELECT status, COUNT(*) AS cnt FROM operation_ledger GROUP BY status")
			.all();
		const counts: Record<string, number> = {};
		for (const row of rows) {
			counts[String(row.status)] = Number(row.cnt ?? 0);
		}
		return counts;
	}
}

// =============================================================================
// Process-Level Handle Pool (keyed by normalized dataDir)
// =============================================================================

const openStateDbs = new Map<string, StateDb>();
const openingStateDbs = new Map<string, Promise<StateDb | null>>();
const dirCloseGeneration = new Map<string, number>();
let globalCloseGeneration = 0;

function currentGeneration(key: string): string {
	return `${globalCloseGeneration}:${dirCloseGeneration.get(key) ?? 0}`;
}

export function getOpenStateDb(dataDir: string): StateDb | null {
	const key = normalizeDataDir(dataDir);
	const existing = openStateDbs.get(key);
	if (existing && !existing.isClosed()) return existing;
	if (existing?.isClosed()) openStateDbs.delete(key);
	return null;
}

/**
 * Asynchronously open (or reuse) `<dataDir>/state.db` and run one-time legacy
 * JSON sidecar auto-import. Returns `null` when `node:sqlite` is unavailable.
 */
export async function openStateDb(
	dataDir: string,
	options?: { onWarn?: StateDbWarnHandler },
): Promise<StateDb | null> {
	const key = normalizeDataDir(dataDir);
	const existing = getOpenStateDb(key);
	if (existing) return existing;

	const inflight = openingStateDbs.get(key);
	if (inflight) return inflight;

	const startGen = currentGeneration(key);
	let pending!: Promise<StateDb | null>;
	pending = (async (): Promise<StateDb | null> => {
		const DatabaseSync = await loadSqliteCtorAsync(options?.onWarn);
		if (!DatabaseSync) return null;
		let instance: StateDb | null = null;
		try {
			await mkdir(key, { recursive: true });
			if (currentGeneration(key) !== startGen) return null;
			const db = new DatabaseSync(stateDbPath(key));
			instance = new StateDb(key, db);
			await instance.importLegacyJsonAsync(options?.onWarn);
			// If closeStateDb/closeAllStateDbs ran while opening was in flight,
			// close the newly opened handle instead of leaking it into the pool.
			if (currentGeneration(key) !== startGen) {
				instance.close();
				return null;
			}
			openStateDbs.set(key, instance);
			return instance;
		} catch (err) {
			instance?.close();
			options?.onWarn?.(`[state-db] failed to open ${stateDbPath(key)}`, err);
			return null;
		} finally {
			if (openingStateDbs.get(key) === pending) {
				openingStateDbs.delete(key);
			}
		}
	})();

	openingStateDbs.set(key, pending);
	return pending;
}

/**
 * Synchronously return an open `StateDb` for `dataDir`, opening it on demand
 * when `createIfMissing` is true (default) or when `<dataDir>/state.db` already
 * exists on disk. Returns `null` if `node:sqlite` is unavailable or if
 * `createIfMissing === false` and no database file exists yet.
 */
export function getOrOpenStateDbSync(
	dataDir: string,
	options?: { createIfMissing?: boolean; onWarn?: StateDbWarnHandler },
): StateDb | null {
	const key = normalizeDataDir(dataDir);
	const existing = getOpenStateDb(key);
	if (existing) return existing;

	const createIfMissing = options?.createIfMissing !== false;
	const dbFile = stateDbPath(key);
	if (!createIfMissing && !existsSync(dbFile)) return null;

	const DatabaseSync = loadSqliteCtorSync(options?.onWarn);
	if (!DatabaseSync) return null;
	try {
		mkdirSync(key, { recursive: true });
		const db = new DatabaseSync(dbFile);
		const instance = new StateDb(key, db);
		instance.importLegacyJsonSync(options?.onWarn);
		openStateDbs.set(key, instance);
		return instance;
	} catch (err) {
		options?.onWarn?.(`[state-db] failed to open ${dbFile}`, err);
		return null;
	}
}

export function closeStateDb(dataDir: string): void {
	const key = normalizeDataDir(dataDir);
	dirCloseGeneration.set(key, (dirCloseGeneration.get(key) ?? 0) + 1);
	openingStateDbs.delete(key);
	const existing = openStateDbs.get(key);
	if (!existing) return;
	openStateDbs.delete(key);
	existing.close();
}

export function closeAllStateDbs(): void {
	globalCloseGeneration++;
	openingStateDbs.clear();
	for (const [key, db] of [...openStateDbs.entries()]) {
		openStateDbs.delete(key);
		db.close();
	}
}
