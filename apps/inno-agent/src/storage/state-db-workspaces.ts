import {
	parseJsonSafe,
	type SqliteDatabase,
	type WorkspaceStateRow,
} from "./state-db-schema.js";

type PrepareWorkspaceStmt = (sql: string) => ReturnType<SqliteDatabase["prepare"]>;
type RunWorkspaceTx = <T>(fn: () => T) => T;

const FLAG_MIGRATED_UNBOUND = "migrated_unbound_to_default";

const SQL_ALL_WORKSPACES = `
	SELECT
		workspace_id, name, rel_path, external_path, icon, purpose,
		skill_names_json, skill_scope, linked_workspace_ids_json,
		is_temp, created_at, updated_at
	FROM workspaces
`;
const SQL_GET_WORKSPACE = `
	SELECT
		workspace_id, name, rel_path, external_path, icon, purpose,
		skill_names_json, skill_scope, linked_workspace_ids_json,
		is_temp, created_at, updated_at
	FROM workspaces
	WHERE workspace_id = ?
`;
const SQL_UPSERT_WORKSPACE = `
	INSERT INTO workspaces (
		workspace_id, name, rel_path, external_path, icon, purpose,
		skill_names_json, skill_scope, linked_workspace_ids_json,
		is_temp, created_at, updated_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	ON CONFLICT(workspace_id) DO UPDATE SET
		name = excluded.name,
		rel_path = excluded.rel_path,
		external_path = excluded.external_path,
		icon = excluded.icon,
		purpose = excluded.purpose,
		skill_names_json = excluded.skill_names_json,
		skill_scope = excluded.skill_scope,
		linked_workspace_ids_json = excluded.linked_workspace_ids_json,
		is_temp = excluded.is_temp,
		created_at = excluded.created_at,
		updated_at = excluded.updated_at
`;
const SQL_UPDATE_WORKSPACE_LINKS = "UPDATE workspaces SET linked_workspace_ids_json = ? WHERE workspace_id = ?";
const SQL_DELETE_WORKSPACE = "DELETE FROM workspaces WHERE workspace_id = ?";
const SQL_TOUCH_WORKSPACE = "UPDATE workspaces SET updated_at = ? WHERE workspace_id = ?";
const SQL_WORKSPACE_EXISTS = "SELECT 1 AS ok FROM workspaces WHERE workspace_id = ?";

const SQL_ALL_SESSION_WORKSPACES = "SELECT session_id, workspace_id FROM session_workspaces";
const SQL_GET_SESSION_WORKSPACE = "SELECT workspace_id FROM session_workspaces WHERE session_id = ?";
const SQL_HAS_SESSION_WORKSPACE = "SELECT 1 AS ok FROM session_workspaces WHERE session_id = ?";
const SQL_UPSERT_SESSION_WORKSPACE = `
	INSERT INTO session_workspaces(session_id, workspace_id, updated_at)
	VALUES (?, ?, ?)
	ON CONFLICT(session_id) DO UPDATE SET
		workspace_id = excluded.workspace_id,
		updated_at = excluded.updated_at
`;
const SQL_INSERT_SESSION_WORKSPACE_IGNORE = `
	INSERT OR IGNORE INTO session_workspaces(session_id, workspace_id, updated_at)
	VALUES (?, ?, ?)
`;
const SQL_DELETE_SESSION_WORKSPACE = "DELETE FROM session_workspaces WHERE session_id = ?";
const SQL_DELETE_SESSION_WORKSPACES_FOR_WS = "DELETE FROM session_workspaces WHERE workspace_id = ?";

const SQL_GET_FLAG = "SELECT value FROM workspace_flags WHERE key = ?";
const SQL_UPSERT_FLAG = `
	INSERT INTO workspace_flags(key, value, updated_at)
	VALUES (?, ?, ?)
	ON CONFLICT(key) DO UPDATE SET
		value = excluded.value,
		updated_at = excluded.updated_at
`;

function parseStringArrayJson(raw: unknown): string[] | undefined {
	if (typeof raw !== "string" || !raw) return undefined;
	const parsed = parseJsonSafe<unknown>(raw, null);
	if (!Array.isArray(parsed)) return undefined;
	return parsed.filter((item): item is string => typeof item === "string");
}

function mapWorkspaceRow(row: Record<string, unknown>): WorkspaceStateRow {
	const skillNames = parseStringArrayJson(row.skill_names_json);
	const linkedWorkspaceIds = parseStringArrayJson(row.linked_workspace_ids_json);
	const skillScope = row.skill_scope === "all" || row.skill_scope === "selected"
		? row.skill_scope
		: undefined;
	return {
		id: String(row.workspace_id),
		name: String(row.name),
		relPath: typeof row.rel_path === "string" ? row.rel_path : "",
		...(typeof row.external_path === "string" && row.external_path ? { externalPath: row.external_path } : {}),
		...(typeof row.icon === "string" && row.icon ? { icon: row.icon } : {}),
		...(typeof row.purpose === "string" ? { purpose: row.purpose } : {}),
		...(skillNames !== undefined ? { skillNames } : {}),
		...(skillScope !== undefined ? { skillScope } : {}),
		...(linkedWorkspaceIds !== undefined ? { linkedWorkspaceIds } : {}),
		isTemp: Number(row.is_temp ?? 0) === 1,
		createdAt: String(row.created_at),
		updatedAt: String(row.updated_at),
	};
}

function upsertWorkspaceRow(stmt: PrepareWorkspaceStmt, ws: WorkspaceStateRow): void {
	stmt(SQL_UPSERT_WORKSPACE).run(
		ws.id,
		ws.name,
		ws.relPath,
		ws.externalPath ?? null,
		ws.icon ?? null,
		ws.purpose ?? null,
		ws.skillNames !== undefined ? JSON.stringify(ws.skillNames) : null,
		ws.skillScope ?? null,
		ws.linkedWorkspaceIds !== undefined ? JSON.stringify(ws.linkedWorkspaceIds) : null,
		ws.isTemp ? 1 : 0,
		ws.createdAt,
		ws.updatedAt,
	);
}

function queryAllWorkspaces(stmt: PrepareWorkspaceStmt): WorkspaceStateRow[] {
	return stmt(SQL_ALL_WORKSPACES).all().map(mapWorkspaceRow);
}

function queryWorkspaceById(stmt: PrepareWorkspaceStmt, id: string): WorkspaceStateRow | null {
	const row = stmt(SQL_GET_WORKSPACE).get(id);
	return row ? mapWorkspaceRow(row) : null;
}

function writeWorkspaceTx(
	stmt: PrepareWorkspaceStmt,
	runTx: RunWorkspaceTx,
	ws: WorkspaceStateRow,
): void {
	runTx(() => {
		upsertWorkspaceRow(stmt, ws);
	});
}

function bootstrapWorkspacesTx(
	stmt: PrepareWorkspaceStmt,
	runTx: RunWorkspaceTx,
	params: {
		defaultId: string;
		defaultRelPath: string;
		tempId: string;
		tempRelPath: string;
		now: string;
	},
): { defaultRelPath: string | null } {
	return runTx(() => {
		const def = queryWorkspaceById(stmt, params.defaultId);
		let defaultRelPath: string | null = null;
		if (def) {
			defaultRelPath = params.defaultRelPath;
			const nextName = def.name === "公共空间" ? "默认工作区" : def.name;
			if (nextName !== def.name || def.relPath !== params.defaultRelPath) {
				upsertWorkspaceRow(stmt, {
					...def,
					name: nextName,
					relPath: params.defaultRelPath,
				});
			}
		}
		if (!queryWorkspaceById(stmt, params.tempId)) {
			upsertWorkspaceRow(stmt, {
				id: params.tempId,
				name: "临时工作区",
				relPath: params.tempRelPath,
				createdAt: params.now,
				updatedAt: params.now,
				isTemp: true,
			});
		}
		return { defaultRelPath };
	});
}

function createWorkspaceAtomicTx(
	stmt: PrepareWorkspaceStmt,
	runTx: RunWorkspaceTx,
	build: (existing: WorkspaceStateRow[]) => WorkspaceStateRow,
): WorkspaceStateRow {
	return runTx(() => {
		const existing = queryAllWorkspaces(stmt);
		const created = build(existing);
		const already = queryWorkspaceById(stmt, created.id);
		if (already) return already;
		upsertWorkspaceRow(stmt, created);
		return created;
	});
}

function ensureStableWorkspaceTx(
	stmt: PrepareWorkspaceStmt,
	runTx: RunWorkspaceTx,
	id: string,
	params: { touchIfExists: boolean; now: string; buildNew: () => WorkspaceStateRow },
): { workspace: WorkspaceStateRow; created: boolean } {
	return runTx(() => {
		const existing = queryWorkspaceById(stmt, id);
		if (existing) {
			if (!params.touchIfExists) return { workspace: existing, created: false };
			const updated = { ...existing, updatedAt: params.now };
			stmt(SQL_TOUCH_WORKSPACE).run(params.now, id);
			return { workspace: updated, created: false };
		}
		const created = params.buildNew();
		upsertWorkspaceRow(stmt, created);
		return { workspace: created, created: true };
	});
}

function updateWorkspaceAtomicTx(
	stmt: PrepareWorkspaceStmt,
	runTx: RunWorkspaceTx,
	id: string,
	buildUpdate: (current: WorkspaceStateRow, existing: WorkspaceStateRow[]) => WorkspaceStateRow,
): WorkspaceStateRow | null {
	return runTx(() => {
		const existing = queryAllWorkspaces(stmt);
		const current = existing.find((ws) => ws.id === id);
		if (!current) return null;
		const next = buildUpdate(current, existing);
		upsertWorkspaceRow(stmt, next);
		return next;
	});
}

function removeWorkspaceAtomicTx(
	stmt: PrepareWorkspaceStmt,
	runTx: RunWorkspaceTx,
	id: string,
): WorkspaceStateRow | null {
	return runTx(() => {
		const existing = queryWorkspaceById(stmt, id);
		if (!existing) return null;
		for (const other of queryAllWorkspaces(stmt)) {
			if (other.id !== id && other.linkedWorkspaceIds?.includes(id)) {
				const filtered = other.linkedWorkspaceIds.filter((linkedId) => linkedId !== id);
				stmt(SQL_UPDATE_WORKSPACE_LINKS).run(JSON.stringify(filtered), other.id);
			}
		}
		stmt(SQL_DELETE_SESSION_WORKSPACES_FOR_WS).run(id);
		stmt(SQL_DELETE_WORKSPACE).run(id);
		return existing;
	});
}

function touchWorkspaceTx(
	stmt: PrepareWorkspaceStmt,
	runTx: RunWorkspaceTx,
	id: string,
	updatedAt: string,
): void {
	runTx(() => {
		stmt(SQL_TOUCH_WORKSPACE).run(updatedAt, id);
	});
}

function queryAllSessionWorkspaces(stmt: PrepareWorkspaceStmt): Record<string, string> {
	const out: Record<string, string> = {};
	for (const row of stmt(SQL_ALL_SESSION_WORKSPACES).all()) {
		if (typeof row.session_id === "string" && typeof row.workspace_id === "string") {
			out[row.session_id] = row.workspace_id;
		}
	}
	return out;
}

function querySessionWorkspaceId(stmt: PrepareWorkspaceStmt, sessionId: string): string | null {
	const row = stmt(SQL_GET_SESSION_WORKSPACE).get(sessionId);
	return typeof row?.workspace_id === "string" ? row.workspace_id : null;
}

function queryHasSessionWorkspace(stmt: PrepareWorkspaceStmt, sessionId: string): boolean {
	return Boolean(stmt(SQL_HAS_SESSION_WORKSPACE).get(sessionId));
}

function upsertSessionWorkspaceTx(
	stmt: PrepareWorkspaceStmt,
	runTx: RunWorkspaceTx,
	sessionId: string,
	workspaceId: string,
	updatedAt: string,
): boolean {
	return runTx(() => {
		if (!stmt(SQL_WORKSPACE_EXISTS).get(workspaceId)) return false;
		stmt(SQL_UPSERT_SESSION_WORKSPACE).run(sessionId, workspaceId, updatedAt);
		stmt(SQL_TOUCH_WORKSPACE).run(updatedAt, workspaceId);
		return true;
	});
}

function removeSessionWorkspaceTx(
	stmt: PrepareWorkspaceStmt,
	runTx: RunWorkspaceTx,
	sessionId: string,
): void {
	runTx(() => {
		stmt(SQL_DELETE_SESSION_WORKSPACE).run(sessionId);
	});
}

function migrateUnboundSessionsAtomicTx(
	stmt: PrepareWorkspaceStmt,
	runTx: RunWorkspaceTx,
	sessionIds: string[],
	targetWorkspaceId: string,
	now: string,
): void {
	runTx(() => {
		const flag = stmt(SQL_GET_FLAG).get(FLAG_MIGRATED_UNBOUND) as { value?: string } | undefined;
		if (flag?.value === "1") return;
		if (!stmt(SQL_WORKSPACE_EXISTS).get(targetWorkspaceId)) {
			stmt(SQL_UPSERT_FLAG).run(FLAG_MIGRATED_UNBOUND, "1", now);
			return;
		}
		for (const sid of sessionIds) {
			if (sid) stmt(SQL_INSERT_SESSION_WORKSPACE_IGNORE).run(sid, targetWorkspaceId, now);
		}
		stmt(SQL_UPSERT_FLAG).run(FLAG_MIGRATED_UNBOUND, "1", now);
	});
}

export function createWorkspaceStateStore(stmt: PrepareWorkspaceStmt, runTx: RunWorkspaceTx) {
	return {
		list: (): WorkspaceStateRow[] => queryAllWorkspaces(stmt),
		get: (id: string): WorkspaceStateRow | null => queryWorkspaceById(stmt, id),
		upsert: (ws: WorkspaceStateRow): void => writeWorkspaceTx(stmt, runTx, ws),
		bootstrap: (params: {
			defaultId: string;
			defaultRelPath: string;
			tempId: string;
			tempRelPath: string;
			now: string;
		}): { defaultRelPath: string | null } => bootstrapWorkspacesTx(stmt, runTx, params),
		createAtomic: (build: (existing: WorkspaceStateRow[]) => WorkspaceStateRow): WorkspaceStateRow =>
			createWorkspaceAtomicTx(stmt, runTx, build),
		ensureStable: (
			id: string,
			params: { touchIfExists: boolean; now: string; buildNew: () => WorkspaceStateRow },
		): { workspace: WorkspaceStateRow; created: boolean } => ensureStableWorkspaceTx(stmt, runTx, id, params),
		updateAtomic: (
			id: string,
			buildUpdate: (current: WorkspaceStateRow, existing: WorkspaceStateRow[]) => WorkspaceStateRow,
		): WorkspaceStateRow | null => updateWorkspaceAtomicTx(stmt, runTx, id, buildUpdate),
		deleteAtomic: (id: string): WorkspaceStateRow | null => removeWorkspaceAtomicTx(stmt, runTx, id),
		touch: (id: string, updatedAt: string): void => touchWorkspaceTx(stmt, runTx, id, updatedAt),
		listSessionMappings: (): Record<string, string> => queryAllSessionWorkspaces(stmt),
		getSessionWorkspaceId: (sessionId: string): string | null => querySessionWorkspaceId(stmt, sessionId),
		hasSessionMapping: (sessionId: string): boolean => queryHasSessionWorkspace(stmt, sessionId),
		bindSession: (sessionId: string, workspaceId: string, updatedAt = new Date().toISOString()): boolean =>
			upsertSessionWorkspaceTx(stmt, runTx, sessionId, workspaceId, updatedAt),
		unbindSession: (sessionId: string): void => removeSessionWorkspaceTx(stmt, runTx, sessionId),
		migrateUnboundSessions: (sessionIds: string[], targetWorkspaceId: string, now: string): void =>
			migrateUnboundSessionsAtomicTx(stmt, runTx, sessionIds, targetWorkspaceId, now),
	};
}
