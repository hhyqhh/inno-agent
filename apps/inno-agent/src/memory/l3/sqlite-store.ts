/**
 * L3 cross-conversation memory store, backed by node:sqlite.
 *
 * Stores chunks extracted from PI session JSONL files and exposes lexical
 * (FTS5/BM25) retrieval. The schema reserves an `embeddings` table and a
 * cosine-similarity path so a future embedding provider can be plugged in
 * without a migration.
 *
 * Design notes:
 * - node:sqlite ships with Node >= 22.5 (the package engines field requires
 *   >= 22.19). On runtimes where node:sqlite or FTS5 is unavailable, the
 *   import/init fails safely; callers must treat a null store as "L3 retrieval
 *   disabled" and degrade silently.
 * - FTS5's default unicode61 tokenizer treats a run of CJK characters as a
 *   single token, so we segment CJK to single characters before indexing and
 *   before querying. ASCII words are kept whole and lowercased.
 */

import { logger } from "../../logger.js";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";

/** A single retrievable unit of past conversation. */
export interface L3Chunk {
	/** Stable id: `${sessionId}:${ordinal}` so re-indexing is idempotent. */
	id: string;
	sessionId: string;
	role: "user" | "assistant";
	text: string;
	/** Epoch millis of the source message. */
	ts: number;
	/** PI session-tree entry backing the visible message. */
	entryId?: string;
}

/** A lexical search hit. `bm25` is the raw FTS5 score (lower = more relevant). */
export interface L3SearchHit {
	id: string;
	sessionId: string;
	role: "user" | "assistant";
	text: string;
	ts: number;
	entryId?: string;
	/** Raw bm25() value from FTS5; more negative = stronger lexical match. */
	bm25: number;
}

// node:sqlite has no stable public type export across Node versions; we keep
// the surface we use minimal and locally typed.
interface SqliteStatement {
	run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
	get(...params: unknown[]): Record<string, unknown> | undefined;
	all(...params: unknown[]): Record<string, unknown>[];
}
interface SqliteDatabase {
	exec(sql: string): void;
	prepare(sql: string): SqliteStatement;
	close(): void;
}

/**
 * Segment text for FTS indexing/search.
 *
 * CJK runs are split into overlapping **bigrams** (e.g. 学习计划 → 学习 习计
 * 计划); ASCII/Latin/digit runs are kept whole and lowercased. Bigrams are far
 * more discriminative than single CJK characters — unigram tokens like 的/我/学
 * occur in nearly every chunk and make coverage scoring match everything —
 * while needing no external word-segmentation dictionary.
 *
 * The same function is used at index and query time so tokens line up.
 */
export function segmentForFts(input: string): string {
	if (!input) return "";
	const tokens: string[] = [];
	const re = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+|[a-zA-Z0-9]+/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(input)) !== null) {
		const run = m[0];
		if (/[a-zA-Z0-9]/.test(run[0])) {
			tokens.push(run.toLowerCase());
		} else if (run.length === 1) {
			tokens.push(run);
		} else {
			for (let i = 0; i < run.length - 1; i++) tokens.push(run.slice(i, i + 2));
		}
	}
	return tokens.join(" ");
}

/**
 * Turn a user query into an FTS5 MATCH expression. Tokens are OR-combined so
 * partial overlaps still recall; each token is quoted to avoid FTS operator
 * injection from raw user text.
 */
function buildMatchExpression(query: string): string {
	const tokens = segmentForFts(query)
		.split(" ")
		.filter((t) => t.length > 0)
		// Escape embedded double quotes, then wrap as an FTS string token.
		.map((t) => `"${t.replace(/"/g, '""')}"`);
	return tokens.join(" OR ");
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS chunks (
	id TEXT PRIMARY KEY,
	session_id TEXT NOT NULL,
	role TEXT NOT NULL,
	text TEXT NOT NULL,
	ts INTEGER NOT NULL,
	entry_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_chunks_session ON chunks(session_id);

-- Regular (non-contentless) FTS5 table: stores its own copy of the segmented
-- tokens so plain DELETE works. The rowid mirrors chunks.rowid for joins.
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
	tokens,
	tokenize='unicode61'
);

-- Reserved for a future embedding provider. dim records the vector size so
-- mismatched models can be detected and re-embedded.
CREATE TABLE IF NOT EXISTS embeddings (
	chunk_id TEXT PRIMARY KEY,
	dim INTEGER NOT NULL,
	vec BLOB NOT NULL,
	FOREIGN KEY(chunk_id) REFERENCES chunks(id) ON DELETE CASCADE
);

-- Tracks how far each session file has been indexed (incremental re-index).
CREATE TABLE IF NOT EXISTS index_state (
	session_id TEXT PRIMARY KEY,
	last_offset INTEGER NOT NULL,
	last_mtime_ms INTEGER NOT NULL,
	chunk_count INTEGER NOT NULL,
	index_version INTEGER NOT NULL DEFAULT 0,
	last_entry_id TEXT,
	updated_at INTEGER NOT NULL
);
`;

/** Cached once when the runtime genuinely lacks `node:sqlite`; transient open failures remain retryable. */
let sqliteModuleUnavailable = false;

/**
 * The L3 store. Construct via {@link openL3Store}, which returns null when
 * node:sqlite is unavailable so callers can degrade gracefully.
 */
export class L3Store {
	private db: SqliteDatabase;
	private stmtSelectRowid: ReturnType<SqliteDatabase["prepare"]>;
	private stmtUpdateChunk: ReturnType<SqliteDatabase["prepare"]>;
	private stmtInsertChunk: ReturnType<SqliteDatabase["prepare"]>;
	private stmtDeleteFts: ReturnType<SqliteDatabase["prepare"]>;
	private stmtInsertFts: ReturnType<SqliteDatabase["prepare"]>;
	private stmtSelectSessionRowids: ReturnType<SqliteDatabase["prepare"]>;
	private stmtDeleteSessionChunks: ReturnType<SqliteDatabase["prepare"]>;
	private stmtDeleteIndexState: ReturnType<SqliteDatabase["prepare"]>;
	private stmtGetIndexState: ReturnType<SqliteDatabase["prepare"]>;
	private stmtSetIndexState: ReturnType<SqliteDatabase["prepare"]>;
	private stmtListIndexedSessionIds: ReturnType<SqliteDatabase["prepare"]>;
	private stmtSearchLexical: ReturnType<SqliteDatabase["prepare"]>;
	private stmtCountChunks: ReturnType<SqliteDatabase["prepare"]>;

	// Maps FTS rowid <-> chunk id. FTS5 with content='' needs an explicit
	// rowid; we keep an integer mapping table-free by reusing chunks.rowid.
	private constructor(db: SqliteDatabase) {
		this.db = db;
		this.db.exec(SCHEMA);
		this.ensureSearchIndexColumns();
		this.stmtSelectRowid = this.db.prepare("SELECT rowid FROM chunks WHERE id = ?");
		this.stmtUpdateChunk = this.db.prepare("UPDATE chunks SET session_id = ?, role = ?, text = ?, ts = ?, entry_id = ? WHERE id = ?");
		this.stmtInsertChunk = this.db.prepare("INSERT INTO chunks(id, session_id, role, text, ts, entry_id) VALUES (?, ?, ?, ?, ?, ?)");
		this.stmtDeleteFts = this.db.prepare("DELETE FROM chunks_fts WHERE rowid = ?");
		this.stmtInsertFts = this.db.prepare("INSERT INTO chunks_fts(rowid, tokens) VALUES (?, ?)");
		this.stmtSelectSessionRowids = this.db.prepare("SELECT rowid FROM chunks WHERE session_id = ?");
		this.stmtDeleteSessionChunks = this.db.prepare("DELETE FROM chunks WHERE session_id = ?");
		this.stmtDeleteIndexState = this.db.prepare("DELETE FROM index_state WHERE session_id = ?");
		this.stmtGetIndexState = this.db.prepare("SELECT last_offset, last_mtime_ms, chunk_count, index_version, last_entry_id FROM index_state WHERE session_id = ?");
		this.stmtSetIndexState = this.db.prepare(
			`INSERT INTO index_state(session_id, last_offset, last_mtime_ms, chunk_count, index_version, last_entry_id, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(session_id) DO UPDATE SET
			   last_offset = excluded.last_offset,
			   last_mtime_ms = excluded.last_mtime_ms,
			   chunk_count = excluded.chunk_count,
			   index_version = excluded.index_version,
			   last_entry_id = excluded.last_entry_id,
			   updated_at = excluded.updated_at`,
		);
		this.stmtListIndexedSessionIds = this.db.prepare(
			"SELECT session_id FROM index_state UNION SELECT DISTINCT session_id FROM chunks",
		);
		this.stmtSearchLexical = this.db.prepare(
			`SELECT c.id AS id, c.session_id AS session_id, c.role AS role,
			        c.text AS text, c.ts AS ts, c.entry_id AS entry_id, bm25(chunks_fts) AS bm25
			 FROM chunks_fts
			 JOIN chunks c ON c.rowid = chunks_fts.rowid
			 WHERE chunks_fts MATCH ? AND length(c.text) >= ?
			 ORDER BY bm25
			 LIMIT ?`,
		);
		this.stmtCountChunks = this.db.prepare("SELECT COUNT(*) AS n FROM chunks");
	}

	private ensureSearchIndexColumns(): void {
		const chunkColumns = this.db.prepare("PRAGMA table_info(chunks)").all();
		if (!chunkColumns.some((column) => column.name === "entry_id")) {
			this.db.exec("ALTER TABLE chunks ADD COLUMN entry_id TEXT");
		}
		const stateColumns = this.db.prepare("PRAGMA table_info(index_state)").all();
		if (!stateColumns.some((column) => column.name === "index_version")) {
			this.db.exec("ALTER TABLE index_state ADD COLUMN index_version INTEGER NOT NULL DEFAULT 0");
		}
		if (!stateColumns.some((column) => column.name === "last_entry_id")) {
			this.db.exec("ALTER TABLE index_state ADD COLUMN last_entry_id TEXT");
		}
	}

	static async open(l3DataDir: string): Promise<L3Store | null> {
		if (sqliteModuleUnavailable) return null;
		let DatabaseSync: (new (path: string) => SqliteDatabase) | undefined;
		try {
			const mod = (await import("node:sqlite")) as unknown as {
				DatabaseSync: new (path: string) => SqliteDatabase;
			};
			DatabaseSync = mod.DatabaseSync;
		} catch (err) {
			sqliteModuleUnavailable = true;
			logger.warn({ err }, "[L3] node:sqlite not available on this runtime");
			// node:sqlite not available on this runtime → L3 disabled.
			return null;
		}
		if (!DatabaseSync) {
			sqliteModuleUnavailable = true;
			return null;
		}
		let db: SqliteDatabase | null = null;
		try {
			await mkdir(l3DataDir, { recursive: true });
			db = new DatabaseSync(join(l3DataDir, "memory.db"));
			// Set busy_timeout BEFORE journal_mode=WAL so concurrent openers wait
			// instead of failing immediately with SQLITE_BUSY during WAL handshake.
			db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16000; PRAGMA foreign_keys = ON;");
			return new L3Store(db);
		} catch (err) {
			try {
				db?.close();
			} catch {
				// Avoid masking the open failure when closing a corrupt handle.
			}
			logger.warn({ err }, `[L3] failed to open sqlite store: ${err instanceof Error ? err.message : String(err)}`);
			return null;
		}
	}

	/** Insert or replace a chunk and its FTS row. */
	upsertChunk(chunk: L3Chunk): void {
		// chunks.rowid is the implicit integer key; we derive a stable integer
		// from insertion order by letting sqlite assign it, then mirror to FTS.
		const existing = this.stmtSelectRowid.get(chunk.id) as { rowid?: number } | undefined;

		const segmented = segmentForFts(chunk.text);
		if (existing && typeof existing.rowid === "number") {
			this.stmtUpdateChunk.run(chunk.sessionId, chunk.role, chunk.text, chunk.ts, chunk.entryId ?? null, chunk.id);
			this.stmtDeleteFts.run(existing.rowid);
			this.stmtInsertFts.run(existing.rowid, segmented);
			return;
		}

		const info = this.stmtInsertChunk.run(chunk.id, chunk.sessionId, chunk.role, chunk.text, chunk.ts, chunk.entryId ?? null);
		const rowid = Number(info.lastInsertRowid);
		this.stmtInsertFts.run(rowid, segmented);
	}

	private runInTransaction(fn: () => void): void {
		// BEGIN IMMEDIATE acquires the write lock up front so busy_timeout waits
		// cleanly instead of failing immediately on a DEFERRED read->write upgrade.
		this.db.exec("BEGIN IMMEDIATE");
		try {
			fn();
			this.db.exec("COMMIT");
		} catch (err) {
			try {
				this.db.exec("ROLLBACK");
			} catch {
				// Avoid masking the original error if SQLite already auto-rolled back.
			}
			throw err;
		}
	}

	/** Insert many chunks inside a single transaction. */
	upsertChunks(chunks: L3Chunk[]): void {
		if (chunks.length === 0) return;
		this.runInTransaction(() => {
			for (const c of chunks) this.upsertChunk(c);
		});
	}

	/** Remove all chunks (and FTS rows) for a session. */
	deleteSession(sessionId: string): void {
		this.runInTransaction(() => {
			const rows = this.stmtSelectSessionRowids.all(sessionId) as { rowid: number }[];
			for (const r of rows) {
				this.stmtDeleteFts.run(r.rowid);
			}
			this.stmtDeleteSessionChunks.run(sessionId);
			this.stmtDeleteIndexState.run(sessionId);
		});
	}

	/**
	 * Atomically replace all chunks and update index_state for a session in a
	 * single transaction (1 commit instead of 3 separate transactions).
	 */
	replaceSessionAtomic(
		sessionId: string,
		chunks: L3Chunk[],
		lastOffset: number,
		lastMtimeMs: number,
		indexVersion: number,
		lastEntryId?: string,
	): void {
		this.runInTransaction(() => {
			const rows = this.stmtSelectSessionRowids.all(sessionId) as { rowid: number }[];
			for (const r of rows) {
				this.stmtDeleteFts.run(r.rowid);
			}
			this.stmtDeleteSessionChunks.run(sessionId);
			for (const c of chunks) this.upsertChunk(c);
			this.stmtSetIndexState.run(sessionId, lastOffset, lastMtimeMs, chunks.length, indexVersion, lastEntryId ?? null, Date.now());
		});
	}

	/**
	 * Atomically append newly added chunks and advance index_state in a single
	 * transaction for incremental tail indexing.
	 */
	appendSessionChunksAtomic(
		sessionId: string,
		chunks: L3Chunk[],
		lastOffset: number,
		lastMtimeMs: number,
		totalChunkCount: number,
		indexVersion: number,
		lastEntryId?: string,
	): void {
		this.runInTransaction(() => {
			for (const c of chunks) this.upsertChunk(c);
			this.stmtSetIndexState.run(sessionId, lastOffset, lastMtimeMs, totalChunkCount, indexVersion, lastEntryId ?? null, Date.now());
		});
	}

	/**
	 * Lexical search over indexed chunks. Returns candidate hits ordered by
	 * raw bm25 relevance (most relevant first). Score thresholding is the
	 * caller's responsibility (see recall.ts), so we expose the raw bm25 value
	 * rather than a within-result-set normalization.
	 */
	searchLexical(query: string, limit = 8, minTextLength = 8): L3SearchHit[] {
		const match = buildMatchExpression(query);
		if (!match) return [];
		let rows: Record<string, unknown>[];
		try {
			rows = this.stmtSearchLexical.all(match, minTextLength, limit);
		} catch (err) {
			logger.warn({ err }, `[L3] search failed: ${err instanceof Error ? err.message : String(err)}`);
			return [];
		}
		return rows.map((r) => ({
			id: String(r.id),
			sessionId: String(r.session_id),
			role: r.role === "assistant" ? "assistant" : "user",
			text: String(r.text),
			ts: Number(r.ts),
			entryId: typeof r.entry_id === "string" ? r.entry_id : undefined,
			bm25: Number(r.bm25),
		}));
	}

	/** Read incremental-index bookkeeping for a session file. */
	getIndexState(sessionId: string): { lastOffset: number; lastMtimeMs: number; chunkCount: number; indexVersion: number; lastEntryId?: string } | null {
		const row = this.stmtGetIndexState.get(sessionId) as { last_offset?: number; last_mtime_ms?: number; chunk_count?: number; index_version?: number; last_entry_id?: string | null } | undefined;
		if (!row) return null;
		return {
			lastOffset: Number(row.last_offset ?? 0),
			lastMtimeMs: Number(row.last_mtime_ms ?? 0),
			chunkCount: Number(row.chunk_count ?? 0),
			indexVersion: Number(row.index_version ?? 0),
			...(typeof row.last_entry_id === "string" ? { lastEntryId: row.last_entry_id } : {}),
		};
	}

	/** Persist incremental-index bookkeeping for a session file. */
	setIndexState(sessionId: string, lastOffset: number, lastMtimeMs: number, chunkCount: number, indexVersion = 0, lastEntryId?: string): void {
		this.stmtSetIndexState.run(sessionId, lastOffset, lastMtimeMs, chunkCount, indexVersion, lastEntryId ?? null, Date.now());
	}

	/** List every sessionId currently present in chunks or index_state (for orphan pruning). */
	listIndexedSessionIds(): string[] {
		const rows = this.stmtListIndexedSessionIds.all() as Array<{ session_id?: string }>;
		return rows
			.map((row) => (typeof row.session_id === "string" ? row.session_id : ""))
			.filter((id) => id.length > 0);
	}

	/** Total indexed chunk count (for diagnostics). */
	chunkCount(): number {
		const row = this.stmtCountChunks.get() as { n?: number } | undefined;
		return Number(row?.n ?? 0);
	}

	close(): void {
		try {
			this.db.close();
		} catch (err) {
			logger.warn({ err }, "failed to close sqlite store (may already be closed)");
			// already closed
		}
	}
}

/**
 * Open the L3 store, returning null when node:sqlite is unavailable so callers
 * can disable cross-conversation recall without failing the agent.
 */
export function openL3Store(l3DataDir: string): Promise<L3Store | null> {
	return L3Store.open(l3DataDir);
}
