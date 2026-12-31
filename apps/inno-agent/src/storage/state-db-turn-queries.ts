/**
 * Read-only turn-ledger lookup helpers shared by `StateDb`.
 *
 * Leaf-level `storage/` module: MUST NOT import outside `storage/` or `node:*`.
 */

import {
	isValidRelativeActivityPath,
	mapTurnLedgerRow,
	type SqliteStatement,
	type TurnLedgerRow,
} from "./state-db-schema.js";

export type UnfinishedTurnStatus = "interrupted" | "error" | "aborted";

export function queryLatestInterruptedTurn(
	stmt: (sql: string) => SqliteStatement,
	sessionId: string,
): TurnLedgerRow | null {
	const row = stmt(`
			SELECT * FROM turn_ledger
			WHERE session_id = ?
			ORDER BY created_at DESC, rowid DESC
			LIMIT 1
		`).get(sessionId);
	if (!row || String(row.status) !== "interrupted") return null;
	return mapTurnLedgerRow(row);
}

export function queryRecentInterruptedTurns(
	stmt: (sql: string) => SqliteStatement,
	limit = 10,
): TurnLedgerRow[] {
	const safeLimit = Math.max(1, Math.floor(limit));
	return stmt(`
			SELECT * FROM turn_ledger
			WHERE status = 'interrupted'
			ORDER BY updated_at DESC, rowid DESC
			LIMIT ?
		`)
		.all(safeLimit)
		.map(mapTurnLedgerRow);
}

/**
 * Return sessions whose latest recorded turn ended abnormally (`interrupted`,
 * `error`, or non-user-cancelled `aborted`). User-stopped turns are excluded
 * so manually stopping a reply never lights up an unread marker.
 */
export function queryLatestUnfinishedTurnsBySession(
	stmt: (sql: string) => SqliteStatement,
): Record<string, { turnId: string; status: UnfinishedTurnStatus }> {
	const rows = stmt(`
			SELECT session_id, turn_id, status, terminal_reason
			FROM (
				SELECT
					session_id,
					turn_id,
					status,
					terminal_reason,
					ROW_NUMBER() OVER (
						PARTITION BY session_id
						ORDER BY created_at DESC, rowid DESC
					) AS rn
				FROM turn_ledger
			)
			WHERE rn = 1 AND status IN ('interrupted', 'error', 'aborted')
		`).all();
	const result: Record<string, { turnId: string; status: UnfinishedTurnStatus }> = {};
	for (const row of rows) {
		const status = String(row.status);
		if (status !== "interrupted" && status !== "error" && status !== "aborted") continue;
		// Match turn-orchestrator's user-stop reason ("Stopped by user").
		if (status === "aborted" && String(row.terminal_reason ?? "") === "Stopped by user") continue;
		result[String(row.session_id)] = { turnId: String(row.turn_id), status };
	}
	return result;
}

export function queryWorkspaceWriteActivity(
	stmt: (sql: string) => SqliteStatement,
	workspaceId: string,
	limit = 40,
): { files: Array<{ path: string; lastSeenAt: string; sessionId?: string }>; trackingIncomplete: boolean } {
	const safeLimit = Math.max(1, Math.floor(limit));
	const trackingIncomplete = Boolean(
		stmt(`
			SELECT 1 AS flag
			FROM workspace_file_activities f
			JOIN workspace_activity_sessions s ON s.session_id = f.session_id
			WHERE f.workspace_id = ? AND s.tracking_incomplete = 1
			LIMIT 1
		`).get(workspaceId),
	);
	const rows = stmt(`
		SELECT path, last_seen_at, session_id
		FROM (
			SELECT path, last_seen_at, session_id,
				ROW_NUMBER() OVER (PARTITION BY path ORDER BY last_seen_at DESC) AS rn
			FROM workspace_file_activities
			WHERE workspace_id = ? AND access IN ('write', 'read_write')
		)
		WHERE rn = 1
		ORDER BY last_seen_at DESC
		LIMIT ?
	`).all(workspaceId, safeLimit * 2);

	const files: Array<{ path: string; lastSeenAt: string; sessionId?: string }> = [];
	for (const row of rows) {
		const path = String(row.path ?? "");
		const lastSeenAt = String(row.last_seen_at ?? "");
		if (!isValidRelativeActivityPath(path) || !Number.isFinite(Date.parse(lastSeenAt))) continue;
		const sessionId = typeof row.session_id === "string" && row.session_id ? row.session_id : undefined;
		files.push({ path, lastSeenAt, ...(sessionId ? { sessionId } : {}) });
		if (files.length >= safeLimit) break;
	}
	return { files, trackingIncomplete };
}
