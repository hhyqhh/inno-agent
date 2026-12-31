/**
 * Operation Ledger queries and writes for `StateDb` (durable question/permission
 * decisions and channel outbox).
 *
 * Leaf-level `storage/` module: MUST NOT import outside `storage/` or `node:*`.
 */

import {
	hashOperationId,
	mapOperationLedgerRow,
	type OperationKind,
	type OperationLedgerCompleteInput,
	type OperationLedgerRow,
	type OperationLedgerUpsertInput,
} from "./state-db-schema.js";
import type { PrepareCachedStmt, RunInWriteTx } from "./state-db-sessions.js";

const SQL_GET_OPERATION = `
	SELECT kind, session_id, op_hash, operation_id, status, payload_json,
		result_json, created_at, updated_at, completed_at
	FROM operation_ledger
	WHERE kind = ? AND session_id = ? AND op_hash = ?
`;
const SQL_UPSERT_OPERATION_PENDING = `
	INSERT INTO operation_ledger (
		kind, session_id, op_hash, operation_id, status, payload_json,
		result_json, created_at, updated_at, completed_at
	) VALUES (?, ?, ?, ?, 'pending', ?, NULL, ?, ?, NULL)
	ON CONFLICT(kind, session_id, op_hash) DO UPDATE SET
		payload_json = excluded.payload_json,
		updated_at = excluded.updated_at
	WHERE operation_ledger.status = 'pending'
`;
const SQL_COMPLETE_OPERATION = `
	INSERT INTO operation_ledger (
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
		completed_at = excluded.completed_at
`;
const SQL_LIST_OPERATIONS_BY_SESSION_AND_KIND = `
	SELECT kind, session_id, op_hash, operation_id, status, payload_json,
		result_json, created_at, updated_at, completed_at
	FROM operation_ledger
	WHERE session_id = ? AND kind = ?
	ORDER BY created_at DESC
`;
const SQL_LIST_OPERATIONS_BY_SESSION = `
	SELECT kind, session_id, op_hash, operation_id, status, payload_json,
		result_json, created_at, updated_at, completed_at
	FROM operation_ledger
	WHERE session_id = ?
	ORDER BY created_at DESC
`;
const SQL_DELETE_OPERATIONS_FOR_SESSION = "DELETE FROM operation_ledger WHERE session_id = ?";
const SQL_PRUNE_COMPLETED_OPERATIONS = `
	DELETE FROM operation_ledger
	WHERE status != 'pending' AND completed_at IS NOT NULL AND completed_at <= ?
`;
const SQL_OPERATION_STATUS_COUNTS = "SELECT status, COUNT(*) AS cnt FROM operation_ledger GROUP BY status";

export function queryOperation(
	stmt: PrepareCachedStmt,
	kind: OperationKind,
	sessionId: string,
	operationId: string,
): OperationLedgerRow | null {
	const row = stmt(SQL_GET_OPERATION).get(kind, sessionId, hashOperationId(operationId));
	if (!row) return null;
	const mapped = mapOperationLedgerRow(row);
	return mapped.operationId === operationId ? mapped : null;
}

export function writeOperationPending(
	stmt: PrepareCachedStmt,
	runTx: RunInWriteTx,
	input: OperationLedgerUpsertInput,
): void {
	const now = input.createdAt ?? new Date().toISOString();
	const opHash = hashOperationId(input.operationId);
	runTx(() => {
		stmt(SQL_UPSERT_OPERATION_PENDING).run(
			input.kind,
			input.sessionId,
			opHash,
			input.operationId,
			input.payloadJson,
			now,
			now,
		);
	});
}

export function writeOperationCompleted(
	stmt: PrepareCachedStmt,
	runTx: RunInWriteTx,
	input: OperationLedgerCompleteInput,
): void {
	const completedAt = input.completedAt ?? new Date().toISOString();
	const opHash = hashOperationId(input.operationId);
	runTx(() => {
		stmt(SQL_COMPLETE_OPERATION).run(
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

export function queryOperationsBySession(
	stmt: PrepareCachedStmt,
	sessionId: string,
	kind?: OperationKind,
): OperationLedgerRow[] {
	const rows = kind
		? stmt(SQL_LIST_OPERATIONS_BY_SESSION_AND_KIND).all(sessionId, kind)
		: stmt(SQL_LIST_OPERATIONS_BY_SESSION).all(sessionId);
	return rows.map(mapOperationLedgerRow);
}

export function removeOperationsForSession(
	stmt: PrepareCachedStmt,
	runTx: RunInWriteTx,
	sessionId: string,
): number {
	return runTx(() => stmt(SQL_DELETE_OPERATIONS_FOR_SESSION).run(sessionId).changes);
}

export function removeCompletedOperationsBefore(
	stmt: PrepareCachedStmt,
	runTx: RunInWriteTx,
	completedBeforeIso: string,
): number {
	return runTx(() => stmt(SQL_PRUNE_COMPLETED_OPERATIONS).run(completedBeforeIso).changes);
}

export function queryOperationStatusCounts(stmt: PrepareCachedStmt): Record<string, number> {
	const rows = stmt(SQL_OPERATION_STATUS_COUNTS).all();
	const counts: Record<string, number> = {};
	for (const row of rows) {
		counts[String(row.status)] = Number(row.cnt ?? 0);
	}
	return counts;
}
