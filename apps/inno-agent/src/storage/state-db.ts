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
import {
	clearAllOpenBackoffs,
	clearOpenBackoff,
	isInOpenBackoff,
	isSqliteCorruptionError,
	quarantineCorruptStateDbAsync,
	quarantineCorruptStateDbSync,
	recordOpenFailureBackoff,
} from "./state-db-recovery.js";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import {
	hasLegacyImport as hasLegacyImportRow,
	runLegacyJsonImportAsync,
	runLegacyJsonImportSync,
} from "./state-db-legacy-import.js";
import {
	queryOperation,
	queryOperationsBySession,
	queryOperationStatusCounts,
	removeCompletedOperationsBefore,
	removeOperationsForSession,
	writeOperationCompleted,
	writeOperationPending,
} from "./state-db-operations.js";
import {
	queryAllSessionArchives,
	queryAllSessionChannels,
	queryAllSessionQuestions,
	queryAllSessionTopics,
	querySessionChannel,
	querySessionContextUsage,
	queryWorkspaceActivityForSession,
	removeSessionChannel,
	removeSessionContextUsage,
	removeSessionTopic,
	removeWorkspaceActivity,
	updateSessionQuestionsTx,
	writeSessionArchived,
	writeSessionChannel,
	writeSessionContextUsage,
	writeSessionTopic,
	writeWorkspaceFileAccess,
	writeWorkspaceTrackingIncomplete,
} from "./state-db-sessions.js";
import {
	queryLatestInterruptedTurn,
	queryLatestUnfinishedTurnsBySession,
	queryRecentInterruptedTurns,
	queryWorkspaceWriteActivity,
	type UnfinishedTurnStatus,
} from "./state-db-turn-queries.js";
import {
	DEFAULT_INTERRUPTED_REASON,
	mapTurnLedgerRow,
	SCHEMA_V1,
	SCHEMA_V2,
	SCHEMA_V3,
	SCHEMA_V4,
	SCHEMA_V5,
	STATE_DB_FILENAME,
	STATE_DB_SCHEMA_VERSION,
	type DatabaseSyncCtor,
	type OperationKind,
	type OperationLedgerCompleteInput,
	type OperationLedgerRow,
	type OperationLedgerUpsertInput,
	type SessionAttachmentStateRow,
	type SessionChannelRow,
	type SessionContextUsageRow,
	type SessionQuestionRow,
	type SessionTopicRow,
	type SqliteDatabase,
	type StateDbWarnHandler,
	type TurnLedgerCreateInput,
	type TurnLedgerFinishInput,
	type TurnLedgerRow,
	type WorkspaceActivitySessionRow,
	type WorkspaceFileAccessKind,
	type WorkspaceStateRow,
} from "./state-db-schema.js";
import { createSessionExtrasStore } from "./state-db-session-extras.js";
import { createWorkspaceStateStore } from "./state-db-workspaces.js";

export {
	STATE_DB_SCHEMA_VERSION,
	type OperationKind,
	type OperationLedgerCompleteInput,
	type OperationLedgerRow,
	type OperationLedgerUpsertInput,
	type SessionAttachmentStateRow,
	type SessionChannelRow,
	type SessionContextUsageRow,
	type SessionQuestionRow,
	type SessionTopicRow,
	type SqliteDatabase,
	type StateDbWarnHandler,
	type TurnLedgerCreateInput,
	type TurnLedgerFinishInput,
	type TurnLedgerRow,
	type WorkspaceActivitySessionRow,
	type WorkspaceFileAccessKind,
	type WorkspaceStateRow,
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
	private readonly stmtCache = new Map<string, ReturnType<SqliteDatabase["prepare"]>>();
	private closed = false;
	private txDepth = 0;
	private finishedTurnsSincePrune = 0;

	constructor(dataDir: string, db: SqliteDatabase) {
		this.dataDir = normalizeDataDir(dataDir);
		this.dbPath = stateDbPath(this.dataDir);
		this.db = db;
		this.configureAndMigrate();
	}

	private stmt(sql: string): ReturnType<SqliteDatabase["prepare"]> {
		let cached = this.stmtCache.get(sql);
		if (!cached) {
			cached = this.db.prepare(sql);
			this.stmtCache.set(sql, cached);
		}
		return cached;
	}

	private configureAndMigrate(): void {
		this.db.exec(
			"PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA journal_size_limit = 67108864; PRAGMA foreign_keys = ON;",
		);
		this.db.exec(SCHEMA_V1);
		this.db.exec(SCHEMA_V2);
		this.db.exec(SCHEMA_V3);
		this.db.exec(SCHEMA_V4);
		this.db.exec(SCHEMA_V5);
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
		const row = this.stmt("SELECT MAX(version) AS v FROM schema_migrations").get() as { v?: number } | undefined;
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
		this.stmtCache.clear();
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
			this.stmt(`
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
			this.stmt(`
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
			this.stmt(`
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
			this.stmt(`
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
		if (++this.finishedTurnsSincePrune >= 100) {
			this.finishedTurnsSincePrune = 0;
			try {
				this.pruneOldTurns();
				this.db.exec("PRAGMA wal_checkpoint(PASSIVE);");
			} catch {
				// Maintenance is best-effort and must never fail turn completion.
			}
		}
	}

	/**
	 * Called on server boot to reconcile any in-flight turns left behind by an
	 * ungraceful crash or restart.
	 */
	recoverInterruptedTurns(reason = DEFAULT_INTERRUPTED_REASON): { count: number; turns: TurnLedgerRow[] } {
		const now = new Date().toISOString();
		return this.runInWriteTransaction(() => {
			const stale = this.stmt(`
					SELECT * FROM turn_ledger
					WHERE status IN ('queued', 'running')
					ORDER BY created_at DESC
				`)
				.all();
			if (stale.length === 0) return { count: 0, turns: [] };

			this.stmt(`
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
			const result = this.stmt(`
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
		const row = this.stmt("SELECT * FROM turn_ledger WHERE turn_id = ?").get(turnId);
		return row ? mapTurnLedgerRow(row) : null;
	}

	/**
	 * Return the most recent turn for `sessionId` ONLY if that latest turn ended
	 * as `interrupted`. Once a newer turn has run for the session, older
	 * interruptions are no longer surfaced as active recovery prompts.
	 */
	getLatestInterruptedTurn(sessionId: string): TurnLedgerRow | null {
		return queryLatestInterruptedTurn(this.cachedStmt, sessionId);
	}

	listRecentInterruptedTurns(limit = 10): TurnLedgerRow[] {
		return queryRecentInterruptedTurns(this.cachedStmt, limit);
	}

	getLatestUnfinishedTurnsBySession(): Record<string, { turnId: string; status: UnfinishedTurnStatus }> {
		return queryLatestUnfinishedTurnsBySession(this.cachedStmt);
	}

	getTurnStatusCounts(): Record<string, number> {
		const rows = this.stmt("SELECT status, COUNT(*) AS cnt FROM turn_ledger GROUP BY status").all();
		const counts: Record<string, number> = {};
		for (const row of rows) {
			counts[String(row.status)] = Number(row.cnt ?? 0);
		}
		return counts;
	}

	// =========================================================================
	// Session Metadata (topics, channels, questions, archives) & Workspace Activity
	// =========================================================================

	private readonly cachedStmt = (sql: string) => this.stmt(sql);
	private readonly runTx = <T>(fn: () => T): T => this.runInWriteTransaction(fn);

	getAllSessionTopics(): Record<string, SessionTopicRow> {
		return queryAllSessionTopics(this.cachedStmt);
	}

	upsertSessionTopic(sessionId: string, entry: SessionTopicRow): void {
		writeSessionTopic(this.cachedStmt, this.runTx, sessionId, entry);
	}

	deleteSessionTopic(sessionId: string): void {
		removeSessionTopic(this.cachedStmt, this.runTx, sessionId);
	}

	getAllSessionChannels(): Record<string, SessionChannelRow> {
		return queryAllSessionChannels(this.cachedStmt);
	}

	getSessionChannel(sessionId: string): SessionChannelRow | null {
		return querySessionChannel(this.cachedStmt, sessionId);
	}

	upsertSessionChannel(sessionId: string, entry: SessionChannelRow): void {
		writeSessionChannel(this.cachedStmt, this.runTx, sessionId, entry);
	}

	deleteSessionChannel(sessionId: string): void {
		removeSessionChannel(this.cachedStmt, this.runTx, sessionId);
	}

	getAllSessionQuestions(): Record<string, SessionQuestionRow> {
		return queryAllSessionQuestions(this.cachedStmt);
	}

	/**
	 * Atomically read, transform, and persist session question metadata inside a
	 * single `BEGIN IMMEDIATE` transaction (cross-process safe without lockfiles).
	 */
	updateSessionQuestionsInTransaction<T extends Record<string, SessionQuestionRow>>(
		updater: (current: T) => T,
	): T {
		return updateSessionQuestionsTx(this.cachedStmt, this.runTx, updater);
	}

	getAllSessionArchives(): Record<string, boolean> {
		return queryAllSessionArchives(this.cachedStmt);
	}

	setSessionArchived(sessionId: string, archived: boolean): void {
		writeSessionArchived(this.cachedStmt, this.runTx, sessionId, archived);
	}

	getSessionContextUsage(sessionId: string): SessionContextUsageRow | null {
		return querySessionContextUsage(this.cachedStmt, sessionId);
	}

	upsertSessionContextUsage(
		sessionId: string,
		payloadJson: string,
		modelKey?: string | null,
		updatedAt = new Date().toISOString(),
	): void {
		writeSessionContextUsage(this.cachedStmt, this.runTx, sessionId, payloadJson, modelKey, updatedAt);
	}

	deleteSessionContextUsage(sessionId: string): void {
		removeSessionContextUsage(this.cachedStmt, this.runTx, sessionId);
	}

	upsertWorkspaceFileAccess(input: {
		sessionId: string;
		workspaceId: string;
		paths: string[];
		access: WorkspaceFileAccessKind;
		seenAt: string;
	}): void {
		writeWorkspaceFileAccess(this.cachedStmt, this.runTx, input);
	}

	markWorkspaceTrackingIncomplete(sessionId: string): void {
		writeWorkspaceTrackingIncomplete(this.cachedStmt, this.runTx, sessionId);
	}

	clearWorkspaceActivity(sessionId: string): void {
		removeWorkspaceActivity(this.cachedStmt, this.runTx, sessionId);
	}

	getWorkspaceActivityForSession(sessionId: string): WorkspaceActivitySessionRow | null {
		return queryWorkspaceActivityForSession(this.cachedStmt, sessionId);
	}

	listWorkspaceWriteActivity(
		workspaceId: string,
		limit = 40,
	): { files: Array<{ path: string; lastSeenAt: string; sessionId?: string }>; trackingIncomplete: boolean } {
		return queryWorkspaceWriteActivity(this.cachedStmt, workspaceId, limit);
	}
	// =========================================================================
	// Operation Ledger (durable question/permission decisions & channel outbox)
	// =========================================================================

	getOperation(kind: OperationKind, sessionId: string, operationId: string): OperationLedgerRow | null {
		return queryOperation(this.cachedStmt, kind, sessionId, operationId);
	}

	upsertOperationPending(input: OperationLedgerUpsertInput): void {
		writeOperationPending(this.cachedStmt, this.runTx, input);
	}

	completeOperation(input: OperationLedgerCompleteInput): void {
		writeOperationCompleted(this.cachedStmt, this.runTx, input);
	}

	listOperationsBySession(sessionId: string, kind?: OperationKind): OperationLedgerRow[] {
		return queryOperationsBySession(this.cachedStmt, sessionId, kind);
	}

	deleteOperationsForSession(sessionId: string): number {
		return removeOperationsForSession(this.cachedStmt, this.runTx, sessionId);
	}

	/**
	 * Prune terminal operation records completed before `completedBeforeIso`.
	 * Pending rows are never age-pruned because they may still belong to active
	 * or interrupted work.
	 */
	pruneCompletedOperations(completedBeforeIso: string): number {
		return removeCompletedOperationsBefore(this.cachedStmt, this.runTx, completedBeforeIso);
	}

	getOperationStatusCounts(): Record<string, number> {
		return queryOperationStatusCounts(this.cachedStmt);
	}

	/** Transactional workspace registry and session binding store (`SCHEMA_V4`). */
	readonly workspaces = createWorkspaceStateStore(this.cachedStmt, this.runTx);

	/** Transactional session command/attachment and IM channel binding store (`SCHEMA_V5`). */
	readonly sessionExtras = createSessionExtrasStore(this.cachedStmt, this.runTx);

	/** Atomically remove all session-scoped rows in `state.db` within a single transaction. */
	deleteSessionStateAtomic(sessionId: string): void {
		this.sessionExtras.deleteAllForSession(sessionId);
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
	if (isInOpenBackoff(key)) return null;

	const startGen = currentGeneration(key);
	let pending!: Promise<StateDb | null>;
	pending = (async (): Promise<StateDb | null> => {
		const DatabaseSync = await loadSqliteCtorAsync(options?.onWarn);
		if (!DatabaseSync) return null;
		const dbFile = stateDbPath(key);
		let instance: StateDb | null = null;
		let rawDb: SqliteDatabase | null = null;
		try {
			await mkdir(key, { recursive: true });
			if (currentGeneration(key) !== startGen) return null;
			rawDb = new DatabaseSync(dbFile);
			instance = new StateDb(key, rawDb);
			await instance.importLegacyJsonAsync(options?.onWarn);
			// If closeStateDb/closeAllStateDbs ran while opening was in flight,
			// close the newly opened handle instead of leaking it into the pool.
			if (currentGeneration(key) !== startGen) {
				instance.close();
				return null;
			}
			// Guard against concurrent sync open (`getOrOpenStateDbSync`) winning first.
			const alreadyOpen = getOpenStateDb(key);
			if (alreadyOpen) {
				instance.close();
				return alreadyOpen;
			}
			clearOpenBackoff(key);
			openStateDbs.set(key, instance);
			return instance;
		} catch (err) {
			try {
				if (instance) instance.close();
				else rawDb?.close();
			} catch {
				// Avoid masking the open failure when closing a corrupt handle.
			}
			if (isSqliteCorruptionError(err)) {
				await quarantineCorruptStateDbAsync(dbFile, options?.onWarn);
			}
			recordOpenFailureBackoff(key);
			options?.onWarn?.(`[state-db] failed to open ${dbFile}`, err);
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
	if (isInOpenBackoff(key)) return null;

	const DatabaseSync = loadSqliteCtorSync(options?.onWarn);
	if (!DatabaseSync) return null;
	let instance: StateDb | null = null;
	let rawDb: SqliteDatabase | null = null;
	try {
		mkdirSync(key, { recursive: true });
		rawDb = new DatabaseSync(dbFile);
		instance = new StateDb(key, rawDb);
		instance.importLegacyJsonSync(options?.onWarn);
		clearOpenBackoff(key);
		openStateDbs.set(key, instance);
		return instance;
	} catch (err) {
		try {
			if (instance) instance.close();
			else rawDb?.close();
		} catch {
			// Avoid masking the open failure when closing a corrupt handle.
		}
		if (isSqliteCorruptionError(err)) {
			quarantineCorruptStateDbSync(dbFile, options?.onWarn);
		}
		recordOpenFailureBackoff(key);
		options?.onWarn?.(`[state-db] failed to open ${dbFile}`, err);
		return null;
	}
}

export function closeStateDb(dataDir: string): void {
	const key = normalizeDataDir(dataDir);
	dirCloseGeneration.set(key, (dirCloseGeneration.get(key) ?? 0) + 1);
	openingStateDbs.delete(key);
	clearOpenBackoff(key);
	const existing = openStateDbs.get(key);
	if (!existing) return;
	openStateDbs.delete(key);
	existing.close();
}

export function closeAllStateDbs(): void {
	globalCloseGeneration++;
	openingStateDbs.clear();
	clearAllOpenBackoffs();
	for (const [key, db] of [...openStateDbs.entries()]) {
		openStateDbs.delete(key);
		db.close();
	}
}
