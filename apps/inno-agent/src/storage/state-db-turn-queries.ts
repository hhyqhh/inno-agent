/**
 * Read-only turn-ledger lookup helpers shared by `StateDb`.
 *
 * Leaf-level `storage/` module: MUST NOT import outside `storage/` or `node:*`.
 */

import { mapTurnLedgerRow, type SqliteDatabase, type TurnLedgerRow } from "./state-db-schema.js";

export type UnfinishedTurnStatus = "interrupted" | "error" | "aborted";

export function queryLatestInterruptedTurn(db: SqliteDatabase, sessionId: string): TurnLedgerRow | null {
	const row = db
		.prepare(`
			SELECT * FROM turn_ledger
			WHERE session_id = ?
			ORDER BY created_at DESC, rowid DESC
			LIMIT 1
		`)
		.get(sessionId);
	if (!row || String(row.status) !== "interrupted") return null;
	return mapTurnLedgerRow(row);
}

export function queryRecentInterruptedTurns(db: SqliteDatabase, limit = 10): TurnLedgerRow[] {
	const safeLimit = Math.max(1, Math.floor(limit));
	return db
		.prepare(`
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
	db: SqliteDatabase,
): Record<string, { turnId: string; status: UnfinishedTurnStatus }> {
	const rows = db
		.prepare(`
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
		`)
		.all();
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
