import {
	parseJsonSafe,
	type SessionChannelRow,
	type SessionContextUsageRow,
	type SessionQuestionRow,
	type SessionTopicRow,
	type SqliteDatabase,
	type WorkspaceActivitySessionRow,
	type WorkspaceFileAccessKind,
	type WorkspaceFileActivityRow,
} from "./state-db-schema.js";

export type PrepareCachedStmt = (sql: string) => ReturnType<SqliteDatabase["prepare"]>;
export type RunInWriteTx = <T>(fn: () => T) => T;

const SQL_ALL_TOPICS = "SELECT session_id, topic, generated, upgraded, updated_at FROM session_topics";
const SQL_UPSERT_TOPIC = `
	INSERT INTO session_topics(session_id, topic, generated, upgraded, updated_at)
	VALUES (?, ?, ?, ?, ?)
	ON CONFLICT(session_id) DO UPDATE SET
		topic = excluded.topic,
		generated = excluded.generated,
		upgraded = excluded.upgraded,
		updated_at = excluded.updated_at
`;
const SQL_DELETE_TOPIC = "DELETE FROM session_topics WHERE session_id = ?";

const SQL_ALL_CHANNELS = "SELECT session_id, origin, channels_json, updated_at FROM session_channels";
const SQL_GET_CHANNEL = "SELECT origin, channels_json, updated_at FROM session_channels WHERE session_id = ?";
const SQL_UPSERT_CHANNEL = `
	INSERT INTO session_channels(session_id, origin, channels_json, updated_at)
	VALUES (?, ?, ?, ?)
	ON CONFLICT(session_id) DO UPDATE SET
		origin = excluded.origin,
		channels_json = excluded.channels_json,
		updated_at = excluded.updated_at
`;
const SQL_DELETE_CHANNEL = "DELETE FROM session_channels WHERE session_id = ?";

const SQL_ALL_QUESTIONS = "SELECT session_id, pending_json, archived_json FROM session_questions";
const SQL_DELETE_QUESTION = "DELETE FROM session_questions WHERE session_id = ?";
const SQL_UPSERT_QUESTION = `
	INSERT INTO session_questions(session_id, pending_json, archived_json, updated_at)
	VALUES (?, ?, ?, ?)
	ON CONFLICT(session_id) DO UPDATE SET
		pending_json = excluded.pending_json,
		archived_json = excluded.archived_json,
		updated_at = excluded.updated_at
`;

const SQL_ALL_ARCHIVES = "SELECT session_id FROM session_archives WHERE archived = 1";
const SQL_UPSERT_ARCHIVE = `
	INSERT INTO session_archives(session_id, archived, updated_at)
	VALUES (?, 1, ?)
	ON CONFLICT(session_id) DO UPDATE SET
		archived = 1,
		updated_at = excluded.updated_at
`;
const SQL_DELETE_ARCHIVE = "DELETE FROM session_archives WHERE session_id = ?";

const SQL_GET_CONTEXT_USAGE = "SELECT model_key, payload_json, updated_at FROM session_context_usage WHERE session_id = ?";
const SQL_UPSERT_CONTEXT_USAGE = `
	INSERT INTO session_context_usage(session_id, model_key, payload_json, updated_at)
	VALUES (?, ?, ?, ?)
	ON CONFLICT(session_id) DO UPDATE SET
		model_key = excluded.model_key,
		payload_json = excluded.payload_json,
		updated_at = excluded.updated_at
`;
const SQL_DELETE_CONTEXT_USAGE = "DELETE FROM session_context_usage WHERE session_id = ?";

const SQL_UPSERT_ACTIVITY_SESSION = `
	INSERT INTO workspace_activity_sessions(session_id, tracking_incomplete, updated_at)
	VALUES (?, 0, ?)
	ON CONFLICT(session_id) DO UPDATE SET updated_at = excluded.updated_at
`;
const SQL_UPSERT_FILE_ACTIVITY = `
	INSERT INTO workspace_file_activities(
		session_id, workspace_id, path, access, first_seen_at, last_seen_at
	) VALUES (?, ?, ?, ?, ?, ?)
	ON CONFLICT(session_id, workspace_id, path) DO UPDATE SET
		access = CASE
			WHEN workspace_file_activities.access = excluded.access THEN workspace_file_activities.access
			ELSE 'read_write'
		END,
		last_seen_at = excluded.last_seen_at
`;
const SQL_MARK_ACTIVITY_INCOMPLETE = `
	INSERT INTO workspace_activity_sessions(session_id, tracking_incomplete, updated_at)
	VALUES (?, 1, ?)
	ON CONFLICT(session_id) DO UPDATE SET
		tracking_incomplete = 1,
		updated_at = excluded.updated_at
`;
const SQL_DELETE_FILE_ACTIVITIES = "DELETE FROM workspace_file_activities WHERE session_id = ?";
const SQL_DELETE_ACTIVITY_SESSION = "DELETE FROM workspace_activity_sessions WHERE session_id = ?";
const SQL_GET_ACTIVITY_SESSION = "SELECT tracking_incomplete FROM workspace_activity_sessions WHERE session_id = ?";
const SQL_GET_FILE_ACTIVITIES = `
	SELECT session_id, workspace_id, path, access, first_seen_at, last_seen_at
	FROM workspace_file_activities
	WHERE session_id = ?
	ORDER BY last_seen_at DESC
`;

export function queryAllSessionTopics(stmt: PrepareCachedStmt): Record<string, SessionTopicRow> {
	const rows = stmt(SQL_ALL_TOPICS).all();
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

export function writeSessionTopic(
	stmt: PrepareCachedStmt,
	runTx: RunInWriteTx,
	sessionId: string,
	entry: SessionTopicRow,
): void {
	runTx(() => {
		stmt(SQL_UPSERT_TOPIC).run(
			sessionId,
			entry.topic,
			entry.generated ? 1 : 0,
			entry.upgraded ? 1 : 0,
			entry.updatedAt,
		);
	});
}

export function removeSessionTopic(stmt: PrepareCachedStmt, runTx: RunInWriteTx, sessionId: string): void {
	runTx(() => {
		stmt(SQL_DELETE_TOPIC).run(sessionId);
	});
}

export function queryAllSessionChannels(stmt: PrepareCachedStmt): Record<string, SessionChannelRow> {
	const rows = stmt(SQL_ALL_CHANNELS).all();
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

export function querySessionChannel(stmt: PrepareCachedStmt, sessionId: string): SessionChannelRow | null {
	const row = stmt(SQL_GET_CHANNEL).get(sessionId);
	if (!row) return null;
	const parsedChannels = parseJsonSafe<unknown[]>(typeof row.channels_json === "string" ? row.channels_json : "[]", []);
	return {
		channels: parsedChannels.filter((c): c is string => typeof c === "string"),
		...(typeof row.origin === "string" && row.origin ? { origin: row.origin } : {}),
		updatedAt: String(row.updated_at),
	};
}

export function writeSessionChannel(
	stmt: PrepareCachedStmt,
	runTx: RunInWriteTx,
	sessionId: string,
	entry: SessionChannelRow,
): void {
	runTx(() => {
		stmt(SQL_UPSERT_CHANNEL).run(sessionId, entry.origin ?? null, JSON.stringify(entry.channels), entry.updatedAt);
	});
}

export function removeSessionChannel(stmt: PrepareCachedStmt, runTx: RunInWriteTx, sessionId: string): void {
	runTx(() => {
		stmt(SQL_DELETE_CHANNEL).run(sessionId);
	});
}

function readQuestionsWithRaw(stmt: PrepareCachedStmt): {
	parsed: Record<string, SessionQuestionRow>;
	rawBySession: Map<string, { pendingJson: string | null; archivedJson: string | null }>;
} {
	const rows = stmt(SQL_ALL_QUESTIONS).all();
	const parsed: Record<string, SessionQuestionRow> = {};
	const rawBySession = new Map<string, { pendingJson: string | null; archivedJson: string | null }>();
	for (const row of rows) {
		const sessionId = String(row.session_id);
		const pendingJson = typeof row.pending_json === "string" && row.pending_json ? row.pending_json : null;
		const archivedJson = typeof row.archived_json === "string" && row.archived_json ? row.archived_json : null;
		const entry: SessionQuestionRow = {};
		if (pendingJson) entry.pending = parseJsonSafe<unknown>(pendingJson, undefined);
		// Reuse `archived_json` to persist `SessionQuestions.cancelled` without a schema migration.
		if (archivedJson) entry.cancelled = parseJsonSafe<unknown>(archivedJson, undefined);
		if (entry.pending !== undefined || entry.cancelled !== undefined) {
			parsed[sessionId] = entry;
			rawBySession.set(sessionId, { pendingJson, archivedJson });
		}
	}
	return { parsed, rawBySession };
}

export function queryAllSessionQuestions(stmt: PrepareCachedStmt): Record<string, SessionQuestionRow> {
	return readQuestionsWithRaw(stmt).parsed;
}

export function updateSessionQuestionsTx<T extends Record<string, SessionQuestionRow>>(
	stmt: PrepareCachedStmt,
	runTx: RunInWriteTx,
	updater: (current: T) => T,
): T {
	return runTx(() => {
		const { parsed, rawBySession } = readQuestionsWithRaw(stmt);
		const current = parsed as T;
		const prevEntries = new Map<string, SessionQuestionRow>(Object.entries(current));
		const next = updater(current);
		const now = new Date().toISOString();
		const deleteStmt = stmt(SQL_DELETE_QUESTION);
		const upsertStmt = stmt(SQL_UPSERT_QUESTION);

		for (const sessionId of prevEntries.keys()) {
			const nextEntry = next[sessionId];
			if (!nextEntry || (nextEntry.pending === undefined && nextEntry.cancelled === undefined)) {
				deleteStmt.run(sessionId);
			}
		}
		for (const [sessionId, entry] of Object.entries(next)) {
			if (!entry || (entry.pending === undefined && entry.cancelled === undefined)) continue;
			const prevEntry = prevEntries.get(sessionId);
			// Fast path: untouched object reference from unchanged sessions needs no JSON serialization.
			if (prevEntry && prevEntry === entry) {
				const raw = rawBySession.get(sessionId);
				if (raw) {
					const nextPendingJson = entry.pending !== undefined ? JSON.stringify(entry.pending) : null;
					const nextArchivedJson = entry.cancelled !== undefined ? JSON.stringify(entry.cancelled) : null;
					if (raw.pendingJson === nextPendingJson && raw.archivedJson === nextArchivedJson) continue;
					upsertStmt.run(sessionId, nextPendingJson, nextArchivedJson, now);
					continue;
				}
			}
			const raw = rawBySession.get(sessionId);
			const nextPendingJson = entry.pending !== undefined ? JSON.stringify(entry.pending) : null;
			const nextArchivedJson = entry.cancelled !== undefined ? JSON.stringify(entry.cancelled) : null;
			if (raw && raw.pendingJson === nextPendingJson && raw.archivedJson === nextArchivedJson) continue;
			upsertStmt.run(sessionId, nextPendingJson, nextArchivedJson, now);
		}
		return next;
	});
}

export function queryAllSessionArchives(stmt: PrepareCachedStmt): Record<string, boolean> {
	const rows = stmt(SQL_ALL_ARCHIVES).all();
	const out: Record<string, boolean> = {};
	for (const row of rows) {
		out[String(row.session_id)] = true;
	}
	return out;
}

export function writeSessionArchived(
	stmt: PrepareCachedStmt,
	runTx: RunInWriteTx,
	sessionId: string,
	archived: boolean,
): void {
	const now = new Date().toISOString();
	runTx(() => {
		if (archived) {
			stmt(SQL_UPSERT_ARCHIVE).run(sessionId, now);
		} else {
			stmt(SQL_DELETE_ARCHIVE).run(sessionId);
		}
	});
}

export function querySessionContextUsage(stmt: PrepareCachedStmt, sessionId: string): SessionContextUsageRow | null {
	const row = stmt(SQL_GET_CONTEXT_USAGE).get(sessionId);
	if (!row || typeof row.payload_json !== "string") return null;
	return {
		...(typeof row.model_key === "string" && row.model_key ? { modelKey: row.model_key } : {}),
		payloadJson: row.payload_json,
		updatedAt: String(row.updated_at),
	};
}

export function writeSessionContextUsage(
	stmt: PrepareCachedStmt,
	runTx: RunInWriteTx,
	sessionId: string,
	payloadJson: string,
	modelKey?: string | null,
	updatedAt = new Date().toISOString(),
): void {
	runTx(() => {
		stmt(SQL_UPSERT_CONTEXT_USAGE).run(sessionId, modelKey ?? null, payloadJson, updatedAt);
	});
}

export function removeSessionContextUsage(stmt: PrepareCachedStmt, runTx: RunInWriteTx, sessionId: string): void {
	runTx(() => {
		stmt(SQL_DELETE_CONTEXT_USAGE).run(sessionId);
	});
}

export function writeWorkspaceFileAccess(
	stmt: PrepareCachedStmt,
	runTx: RunInWriteTx,
	input: {
		sessionId: string;
		workspaceId: string;
		paths: string[];
		access: WorkspaceFileAccessKind;
		seenAt: string;
	},
): void {
	if (!input.sessionId || !input.workspaceId || input.paths.length === 0) return;
	runTx(() => {
		stmt(SQL_UPSERT_ACTIVITY_SESSION).run(input.sessionId, input.seenAt);
		const fileStmt = stmt(SQL_UPSERT_FILE_ACTIVITY);
		for (const path of input.paths) {
			fileStmt.run(input.sessionId, input.workspaceId, path, input.access, input.seenAt, input.seenAt);
		}
	});
}

export function writeWorkspaceTrackingIncomplete(stmt: PrepareCachedStmt, runTx: RunInWriteTx, sessionId: string): void {
	if (!sessionId) return;
	const now = new Date().toISOString();
	runTx(() => {
		stmt(SQL_MARK_ACTIVITY_INCOMPLETE).run(sessionId, now);
	});
}

export function removeWorkspaceActivity(stmt: PrepareCachedStmt, runTx: RunInWriteTx, sessionId: string): void {
	if (!sessionId) return;
	runTx(() => {
		stmt(SQL_DELETE_FILE_ACTIVITIES).run(sessionId);
		stmt(SQL_DELETE_ACTIVITY_SESSION).run(sessionId);
	});
}

export function queryWorkspaceActivityForSession(
	stmt: PrepareCachedStmt,
	sessionId: string,
): WorkspaceActivitySessionRow | null {
	const sessionRow = stmt(SQL_GET_ACTIVITY_SESSION).get(sessionId);
	const fileRows = stmt(SQL_GET_FILE_ACTIVITIES).all(sessionId);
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
