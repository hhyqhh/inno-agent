import { join } from "node:path";
import type { WorkspaceStateRow } from "../storage/state-db.js";
import { readJsonAsync, updateJsonLockedAsync } from "../storage/file-store.js";
import {
	WORKSPACE_ICONS,
	type RegistryFile,
	type SessionWorkspaceMap,
	type WorkspaceConfiguration,
	type WorkspaceIconId,
	type WorkspaceMeta,
	type WorkspaceWithSessions,
} from "./workspace-registry-types.js";

const WORKSPACE_ICON_SET = new Set<string>(WORKSPACE_ICONS);

/** Narrow a persisted SQLite workspace row into a strongly typed `WorkspaceMeta`. */
export function toWorkspaceMeta(row: WorkspaceStateRow): WorkspaceMeta {
	const icon = row.icon && WORKSPACE_ICON_SET.has(row.icon) ? (row.icon as WorkspaceIconId) : undefined;
	return {
		id: row.id,
		name: row.name,
		relPath: row.relPath,
		...(row.externalPath ? { externalPath: row.externalPath } : {}),
		...(icon ? { icon } : {}),
		...(row.purpose !== undefined ? { purpose: row.purpose } : {}),
		...(row.skillNames !== undefined ? { skillNames: [...row.skillNames] } : {}),
		...(row.skillScope !== undefined ? { skillScope: row.skillScope } : {}),
		...(row.linkedWorkspaceIds !== undefined ? { linkedWorkspaceIds: [...row.linkedWorkspaceIds] } : {}),
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
		isTemp: row.isTemp,
	};
}

/** Validate configuration mutations against the current workspace set. */
export function validateWorkspaceConfiguration(
	workspaces: readonly WorkspaceMeta[],
	input: WorkspaceConfiguration,
	current?: WorkspaceMeta,
): WorkspaceConfiguration {
	const settings: WorkspaceConfiguration = {};
	if (input.icon !== undefined) {
		if (!WORKSPACE_ICON_SET.has(input.icon)) {
			throw new Error("Invalid workspace icon");
		}
		settings.icon = input.icon;
	}
	if (input.purpose !== undefined) settings.purpose = input.purpose.trim();
	if (input.skillNames !== undefined) settings.skillNames = [...new Set(input.skillNames)];
	if (input.skillScope !== undefined) {
		if (input.skillScope !== "all" && input.skillScope !== "selected") {
			throw new Error("Invalid skillScope");
		}
		settings.skillScope = input.skillScope;
	}
	if (input.linkedWorkspaceIds !== undefined) {
		settings.linkedWorkspaceIds = [...new Set(input.linkedWorkspaceIds)];
		const valid = new Set(
			workspaces
				.filter((ws) => !ws.isTemp && !ws.id.startsWith("channel-") && ws.id !== current?.id)
				.map((ws) => ws.id),
		);
		if (settings.linkedWorkspaceIds.some((id) => !valid.has(id))) {
			throw new Error("Invalid linked workspace");
		}
	}
	return settings;
}

/** Combine workspace metadata and session mappings into UI listing rows sorted by recency. */
export function enrichWorkspaces(
	workspaces: readonly WorkspaceMeta[],
	map: SessionWorkspaceMap,
	tempWorkspaceId: string,
	allSessionIds?: string[],
): WorkspaceWithSessions[] {
	const validWorkspaceIds = new Set(workspaces.map((w) => w.id));
	const sessionsByWs = new Map<string, string[]>();
	for (const [sessionId, workspaceId] of Object.entries(map)) {
		// Fall back dangling bindings (e.g. crash between registry and session map writes) to tmp.
		const targetId = validWorkspaceIds.has(workspaceId) ? workspaceId : tempWorkspaceId;
		const arr = sessionsByWs.get(targetId) ?? [];
		arr.push(sessionId);
		sessionsByWs.set(targetId, arr);
	}
	if (allSessionIds && allSessionIds.length > 0) {
		const mapped = new Set(Object.keys(map));
		const orphans: string[] = [];
		for (const sid of allSessionIds) {
			if (!mapped.has(sid)) orphans.push(sid);
		}
		if (orphans.length > 0) {
			const existing = sessionsByWs.get(tempWorkspaceId) ?? [];
			sessionsByWs.set(tempWorkspaceId, [...existing, ...orphans]);
		}
	}
	const enriched = workspaces.map((w) => ({
		...w,
		sessionIds: sessionsByWs.get(w.id) ?? [],
	}));
	enriched.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
	return enriched;
}

/**
 * Pure async JSON fallback used only when `node:sqlite` (`StateDb`) is
 * unavailable. Every mutation awaits `updateJsonLockedAsync` so I/O failures
 * propagate instead of silently succeeding in memory.
 */
export class WorkspaceRegistryJsonFallback {
	constructor(private readonly dataDir: string) {}

	private get registryPath(): string {
		return join(this.dataDir, "workspaces", "registry.json");
	}

	private get sessionMapPath(): string {
		return join(this.dataDir, "sessions", "workspaces.json");
	}

	loadRegistry(): Promise<RegistryFile> {
		return readJsonAsync<RegistryFile>(this.registryPath, { workspaces: [] });
	}

	updateRegistry(updater: (disk: RegistryFile) => RegistryFile): Promise<RegistryFile> {
		return updateJsonLockedAsync<RegistryFile>(
			this.registryPath,
			{ workspaces: [] },
			(disk) => updater({
				...disk,
				workspaces: (disk.workspaces ?? []).map((w) => ({ ...w })),
			}),
		);
	}

	loadSessionMap(): Promise<SessionWorkspaceMap> {
		return readJsonAsync<SessionWorkspaceMap>(this.sessionMapPath, {});
	}

	updateSessionMap(updater: (disk: SessionWorkspaceMap) => SessionWorkspaceMap): Promise<SessionWorkspaceMap> {
		return updateJsonLockedAsync<SessionWorkspaceMap>(
			this.sessionMapPath,
			{},
			(disk) => updater({ ...disk }),
		);
	}
}
