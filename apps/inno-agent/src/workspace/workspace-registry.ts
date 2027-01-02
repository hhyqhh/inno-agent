import { mkdir as mkdirAsync, realpath as realpathAsync, rm as rmAsync, stat as statAsync } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { logger } from "../logger.js";
import { getOpenStateDb, openStateDb, type StateDb } from "../storage/state-db.js";
import { resolveContainedPathAsync } from "../utils/path-safety.js";
import {
	WorkspaceRegistryJsonFallback,
	enrichWorkspaces,
	toWorkspaceMeta,
	validateWorkspaceConfiguration,
} from "./workspace-registry-helpers.js";
import {
	CHANNEL_WORKSPACE_NAMES,
	DEFAULT_WORKSPACE_ID,
	DEFAULT_WORKSPACE_REL_PATH,
	shortHash,
	slugify,
	TEMP_WORKSPACE_ID,
	TEMP_WORKSPACE_REL_PATH,
	type LinkedWorkspaceContext,
	type SessionWorkspaceContext,
	type SessionWorkspaceMap,
	type WorkspaceConfiguration,
	type WorkspaceMeta,
	type WorkspaceSkillScope,
	type WorkspaceWithSessions,
} from "./workspace-registry-types.js";

export {
	DEFAULT_WORKSPACE_ID,
	TEMP_WORKSPACE_ID,
	type LinkedWorkspaceContext,
	type SessionWorkspaceContext,
	type WorkspaceConfiguration,
	type WorkspaceMeta,
	type WorkspaceSkillScope,
	type WorkspaceWithSessions,
};

// ---------------------------------------------------------------------------
// Registry (StateDb primary + locked async JSON fallback; zero sync FS)
// ---------------------------------------------------------------------------

export class WorkspaceRegistry {
	private readonly jsonFallback: WorkspaceRegistryJsonFallback;

	constructor(
		private readonly workspaceDir: string,
		private readonly dataDir: string,
	) {
		this.jsonFallback = new WorkspaceRegistryJsonFallback(dataDir);
	}

	private async resolveDb(): Promise<StateDb | null> {
		const open = getOpenStateDb(this.dataDir);
		if (open) return open;
		return openStateDb(this.dataDir, {
			onWarn: (message, err) => logger.warn({ err }, message),
		});
	}

	/** Ensure the shared tmp workspace exists; preserve a legacy default if present. */
	async ensureBootstrappedAsync(): Promise<void> {
		await mkdirAsync(this.workspaceDir, { recursive: true });
		await mkdirAsync(join(this.workspaceDir, TEMP_WORKSPACE_REL_PATH), { recursive: true });
		const now = new Date().toISOString();
		const db = await this.resolveDb();
		if (db) {
			const { defaultRelPath } = db.workspaces.bootstrap({
				defaultId: DEFAULT_WORKSPACE_ID,
				defaultRelPath: DEFAULT_WORKSPACE_REL_PATH,
				tempId: TEMP_WORKSPACE_ID,
				tempRelPath: TEMP_WORKSPACE_REL_PATH,
				now,
			});
			if (defaultRelPath) {
				await mkdirAsync(join(this.workspaceDir, defaultRelPath), { recursive: true });
			}
			return;
		}

		let defaultDirNeeded = false;
		await this.jsonFallback.updateRegistry((disk) => {
			const workspaces = [...disk.workspaces];
			const defaultIdx = workspaces.findIndex((w) => w.id === DEFAULT_WORKSPACE_ID);
			if (defaultIdx >= 0) {
				defaultDirNeeded = true;
				const def = { ...workspaces[defaultIdx] };
				if (def.name === "公共空间") def.name = "默认工作区";
				if (def.relPath !== DEFAULT_WORKSPACE_REL_PATH) def.relPath = DEFAULT_WORKSPACE_REL_PATH;
				workspaces[defaultIdx] = def;
			}
			if (!workspaces.some((w) => w.id === TEMP_WORKSPACE_ID)) {
				workspaces.push({
					id: TEMP_WORKSPACE_ID,
					name: "临时工作区",
					relPath: TEMP_WORKSPACE_REL_PATH,
					createdAt: now,
					updatedAt: now,
					isTemp: true,
				});
			}
			return { ...disk, workspaces };
		});
		if (defaultDirNeeded) {
			await mkdirAsync(join(this.workspaceDir, DEFAULT_WORKSPACE_REL_PATH), { recursive: true });
		}
	}

	/**
	 * List workspaces with their bound session ids (most recently updated first).
	 * If `allSessionIds` is provided, any session id NOT in the session map is
	 * treated as bound to the shared temp workspace (the unbound fallback).
	 */
	async listWorkspacesAsync(allSessionIds?: string[]): Promise<WorkspaceWithSessions[]> {
		const db = await this.resolveDb();
		if (db) {
			const workspaces = db.workspaces.list().map(toWorkspaceMeta);
			const sessionMap = db.workspaces.listSessionMappings();
			return enrichWorkspaces(workspaces, sessionMap, TEMP_WORKSPACE_ID, allSessionIds);
		}
		const [registry, sessionMap] = await Promise.all([
			this.jsonFallback.loadRegistry(),
			this.jsonFallback.loadSessionMap(),
		]);
		return enrichWorkspaces(registry.workspaces, sessionMap, TEMP_WORKSPACE_ID, allSessionIds);
	}

	async getWorkspaceAsync(id: string): Promise<WorkspaceMeta | null> {
		const db = await this.resolveDb();
		if (db) {
			const row = db.workspaces.get(id);
			return row ? toWorkspaceMeta(row) : null;
		}
		const reg = await this.jsonFallback.loadRegistry();
		return reg.workspaces.find((w) => w.id === id) ?? null;
	}

	/** Resolve a workspace metadata record to its verified directory path. */
	async resolveWorkspaceDirAsync(workspace: WorkspaceMeta): Promise<string | null> {
		if (workspace.externalPath) {
			if (!isAbsolute(workspace.externalPath)) return null;
			try {
				const realDir = await realpathAsync(workspace.externalPath);
				const info = await statAsync(realDir);
				return info.isDirectory() ? realDir : null;
			} catch {
				return null;
			}
		}
		return resolveContainedPathAsync(this.workspaceDir, workspace.relPath);
	}

	/** Resolve a workspace id to its verified directory path. */
	async resolveWorkspaceDirByIdAsync(id: string | null | undefined): Promise<string | null> {
		const wsId = id || TEMP_WORKSPACE_ID;
		const ws = await this.getWorkspaceAsync(wsId);
		if (!ws) return null;
		return this.resolveWorkspaceDirAsync(ws);
	}

	/**
	 * Create a new workspace atomically and await disk persistence.
	 * - isTemp=true → returns the shared `tmp` workspace.
	 * - isTemp=false → creates `<slug>-<hash>/` (or binds `externalPath`).
	 */
	async createWorkspaceAsync(
		input: WorkspaceConfiguration & { name?: string; isTemp?: boolean; externalPath?: string },
	): Promise<WorkspaceMeta> {
		const now = new Date().toISOString();
		const db = await this.resolveDb();

		if (input.isTemp) {
			await mkdirAsync(join(this.workspaceDir, TEMP_WORKSPACE_REL_PATH), { recursive: true });
			if (db) {
				const { workspace } = db.workspaces.ensureStable(TEMP_WORKSPACE_ID, {
					touchIfExists: true,
					now,
					buildNew: () => ({
						id: TEMP_WORKSPACE_ID,
						name: "临时工作区",
						relPath: TEMP_WORKSPACE_REL_PATH,
						createdAt: now,
						updatedAt: now,
						isTemp: true,
					}),
				});
				return toWorkspaceMeta(workspace);
			}
			let result!: WorkspaceMeta;
			await this.jsonFallback.updateRegistry((disk) => {
				const existing = disk.workspaces.find((w) => w.id === TEMP_WORKSPACE_ID);
				if (existing) {
					result = { ...existing, updatedAt: now };
					return {
						...disk,
						workspaces: disk.workspaces.map((w) => (w.id === TEMP_WORKSPACE_ID ? result : w)),
					};
				}
				result = {
					id: TEMP_WORKSPACE_ID,
					name: "临时工作区",
					relPath: TEMP_WORKSPACE_REL_PATH,
					createdAt: now,
					updatedAt: now,
					isTemp: true,
				};
				return { ...disk, workspaces: [...disk.workspaces, result] };
			});
			return result;
		}

		const externalPath = input.externalPath?.trim();
		if (externalPath && !isAbsolute(externalPath)) {
			throw new Error("External workspace path must be absolute");
		}
		// Validate non-relational fields before allocating a directory on disk.
		validateWorkspaceConfiguration([], { ...input, linkedWorkspaceIds: undefined });

		const rawName = input.name?.trim() || "工作区";
		const slugBase = slugify(rawName) || "workspace";
		const id = `${slugBase}-${shortHash()}`;
		const relPath = externalPath ? "" : id;
		const absDir = relPath ? join(this.workspaceDir, relPath) : null;

		let createdNewDir = false;
		if (absDir) {
			try {
				const info = await statAsync(absDir);
				if (!info.isDirectory()) {
					throw new Error(`Path conflicts with non-directory: ${relPath}`);
				}
			} catch (err) {
				const code = (err as NodeJS.ErrnoException | undefined)?.code;
				if (code !== "ENOENT") throw err;
				await mkdirAsync(absDir, { recursive: true });
				createdNewDir = true;
			}
		}

		try {
			if (db) {
				const created = db.workspaces.createAtomic((existing) => {
					const existingMetas = existing.map(toWorkspaceMeta);
					const configuration = validateWorkspaceConfiguration(existingMetas, input);
					return {
						...configuration,
						id,
						name: rawName,
						relPath,
						...(externalPath ? { externalPath: resolve(externalPath) } : {}),
						createdAt: now,
						updatedAt: now,
						isTemp: false,
					};
				});
				return toWorkspaceMeta(created);
			}

			let created!: WorkspaceMeta;
			await this.jsonFallback.updateRegistry((disk) => {
				const existing = disk.workspaces.find((w) => w.id === id);
				if (existing) {
					created = existing;
					return disk;
				}
				const configuration = validateWorkspaceConfiguration(disk.workspaces, input);
				created = {
					...configuration,
					id,
					name: rawName,
					relPath,
					...(externalPath ? { externalPath: resolve(externalPath) } : {}),
					createdAt: now,
					updatedAt: now,
					isTemp: false,
				};
				return { ...disk, workspaces: [...disk.workspaces, created] };
			});
			return created;
		} catch (err) {
			if (createdNewDir && absDir) {
				await rmAsync(absDir, { recursive: true, force: true }).catch(() => {});
			}
			throw err;
		}
	}

	/** Return (creating if needed) a stable workspace dedicated to a chat channel. */
	async ensureChannelWorkspaceAsync(channel: string): Promise<WorkspaceMeta> {
		const id = `channel-${channel}`;
		const relPath = join(".channels", channel);
		const now = new Date().toISOString();
		const db = await this.resolveDb();
		if (db) {
			const { workspace } = db.workspaces.ensureStable(id, {
				touchIfExists: false,
				now,
				buildNew: () => ({
					id,
					name: CHANNEL_WORKSPACE_NAMES[channel] ?? channel,
					relPath,
					createdAt: now,
					updatedAt: now,
					isTemp: false,
				}),
			});
			const meta = toWorkspaceMeta(workspace);
			await mkdirAsync(join(this.workspaceDir, meta.relPath), { recursive: true });
			return meta;
		}

		let result!: WorkspaceMeta;
		await this.jsonFallback.updateRegistry((disk) => {
			const existing = disk.workspaces.find((w) => w.id === id);
			if (existing) {
				result = existing;
				return disk;
			}
			result = {
				id,
				name: CHANNEL_WORKSPACE_NAMES[channel] ?? channel,
				relPath,
				createdAt: now,
				updatedAt: now,
				isTemp: false,
			};
			return { ...disk, workspaces: [...disk.workspaces, result] };
		});
		await mkdirAsync(join(this.workspaceDir, result.relPath), { recursive: true });
		return result;
	}

	/** Return (creating if needed) a stable workspace dedicated to a bundled preset. */
	async ensurePresetWorkspaceAsync(presetId: string, name: string): Promise<{ ws: WorkspaceMeta; created: boolean }> {
		const id = `preset-${presetId}`;
		const relPath = join(".presets", presetId);
		const now = new Date().toISOString();
		const db = await this.resolveDb();
		if (db) {
			const { workspace, created } = db.workspaces.ensureStable(id, {
				touchIfExists: true,
				now,
				buildNew: () => ({
					id,
					name,
					relPath,
					createdAt: now,
					updatedAt: now,
					isTemp: false,
				}),
			});
			const meta = toWorkspaceMeta(workspace);
			await mkdirAsync(join(this.workspaceDir, meta.relPath), { recursive: true });
			return { ws: meta, created };
		}

		let ws!: WorkspaceMeta;
		let created = false;
		await this.jsonFallback.updateRegistry((disk) => {
			const existing = disk.workspaces.find((w) => w.id === id);
			if (existing) {
				ws = { ...existing, updatedAt: now };
				created = false;
				return {
					...disk,
					workspaces: disk.workspaces.map((w) => (w.id === id ? ws : w)),
				};
			}
			ws = {
				id,
				name,
				relPath,
				createdAt: now,
				updatedAt: now,
				isTemp: false,
			};
			created = true;
			return { ...disk, workspaces: [...disk.workspaces, ws] };
		});
		await mkdirAsync(join(this.workspaceDir, ws.relPath), { recursive: true });
		return { ws, created };
	}

	/** One-time migration binding any previously unbound sessions to `targetWorkspaceId`. */
	async migrateUnboundSessionsAsync(sessionIds: string[], targetWorkspaceId: string): Promise<void> {
		const now = new Date().toISOString();
		const db = await this.resolveDb();
		if (db) {
			db.workspaces.migrateUnboundSessions(sessionIds, targetWorkspaceId, now);
			return;
		}
		const reg = await this.jsonFallback.loadRegistry();
		if (reg.migratedUnboundToDefault) return;
		if (!reg.workspaces.some((w) => w.id === targetWorkspaceId)) {
			await this.jsonFallback.updateRegistry((disk) => ({ ...disk, migratedUnboundToDefault: true }));
			return;
		}
		await this.jsonFallback.updateSessionMap((disk) => {
			const next = { ...disk };
			for (const sid of sessionIds) {
				if (sid && !(sid in next)) next[sid] = targetWorkspaceId;
			}
			return next;
		});
		await this.jsonFallback.updateRegistry((disk) => ({ ...disk, migratedUnboundToDefault: true }));
	}

	async updateWorkspaceAsync(
		id: string,
		input: WorkspaceConfiguration & { name?: string },
	): Promise<WorkspaceMeta | null> {
		const trimmedName = input.name?.trim();
		const updatedAt = new Date().toISOString();
		const db = await this.resolveDb();
		if (db) {
			const updated = db.workspaces.updateAtomic(id, (current, existing) => {
				const currentMeta = toWorkspaceMeta(current);
				const validated = validateWorkspaceConfiguration(existing.map(toWorkspaceMeta), input, currentMeta);
				return {
					...currentMeta,
					...validated,
					name: trimmedName || currentMeta.name,
					updatedAt,
				};
			});
			return updated ? toWorkspaceMeta(updated) : null;
		}

		let updated: WorkspaceMeta | null = null;
		await this.jsonFallback.updateRegistry((disk) => {
			const existing = disk.workspaces.find((w) => w.id === id);
			if (!existing) {
				updated = null;
				return disk;
			}
			const validated = validateWorkspaceConfiguration(disk.workspaces, input, existing);
			updated = { ...existing, ...validated, name: trimmedName || existing.name, updatedAt };
			return {
				...disk,
				workspaces: disk.workspaces.map((w) => (w.id === id ? updated! : w)),
			};
		});
		return updated;
	}

	async getSessionWorkspaceIdAsync(sessionId: string): Promise<string> {
		const db = await this.resolveDb();
		if (db) {
			const wsId = db.workspaces.getSessionWorkspaceId(sessionId);
			if (wsId && db.workspaces.get(wsId)) return wsId;
			return TEMP_WORKSPACE_ID;
		}
		const [reg, map] = await Promise.all([
			this.jsonFallback.loadRegistry(),
			this.jsonFallback.loadSessionMap(),
		]);
		const wsId = map[sessionId];
		if (wsId && reg.workspaces.some((w) => w.id === wsId)) return wsId;
		return TEMP_WORKSPACE_ID;
	}

	/**
	 * Rebind a workspace's backing directory to a user-authorized external folder
	 * (or pass `null` to switch back to a managed directory under `workspaceDir`).
	 */
	async updateWorkspaceLocationAsync(id: string, externalPath: string | null): Promise<WorkspaceMeta | null> {
		if (id === TEMP_WORKSPACE_ID || id.startsWith("channel-")) {
			throw new Error("Cannot change location of a temporary or channel workspace");
		}
		if (externalPath !== null && !isAbsolute(externalPath)) {
			throw new Error("External workspace path must be absolute");
		}
		const existing = await this.getWorkspaceAsync(id);
		if (!existing) return null;
		if (existing.isTemp) throw new Error("Cannot change location of a temporary workspace");

		const updatedAt = new Date().toISOString();
		const normalizedExternal = externalPath === null ? null : resolve(externalPath);
		const nextRelPath = normalizedExternal === null ? (existing.relPath || existing.id) : existing.relPath;
		if (normalizedExternal === null) {
			await mkdirAsync(join(this.workspaceDir, nextRelPath), { recursive: true });
		}

		const db = await this.resolveDb();
		if (db) {
			const updated = db.workspaces.updateAtomic(id, (current) => {
				if (current.isTemp) throw new Error("Cannot change location of a temporary workspace");
				const meta = toWorkspaceMeta(current);
				if (normalizedExternal === null) {
					const { externalPath: _removed, ...rest } = meta;
					return { ...rest, relPath: meta.relPath || meta.id, updatedAt };
				}
				return { ...meta, externalPath: normalizedExternal, updatedAt };
			});
			return updated ? toWorkspaceMeta(updated) : null;
		}

		let updated: WorkspaceMeta | null = null;
		await this.jsonFallback.updateRegistry((disk) => {
			const current = disk.workspaces.find((w) => w.id === id);
			if (!current) {
				updated = null;
				return disk;
			}
			if (current.isTemp) throw new Error("Cannot change location of a temporary workspace");
			if (normalizedExternal === null) {
				const { externalPath: _removed, ...rest } = current;
				updated = { ...rest, relPath: current.relPath || current.id, updatedAt };
			} else {
				updated = { ...current, externalPath: normalizedExternal, updatedAt };
			}
			return {
				...disk,
				workspaces: disk.workspaces.map((w) => (w.id === id ? updated! : w)),
			};
		});
		return updated;
	}

	async getWorkspaceConfigurationForSession(sessionId: string): Promise<WorkspaceConfiguration | undefined> {
		const db = await this.resolveDb();
		if (db) {
			const wsId = db.workspaces.getSessionWorkspaceId(sessionId);
			if (!wsId) return undefined;
			const ws = db.workspaces.get(wsId);
			return ws ? toWorkspaceMeta(ws) : undefined;
		}
		const [reg, map] = await Promise.all([
			this.jsonFallback.loadRegistry(),
			this.jsonFallback.loadSessionMap(),
		]);
		return reg.workspaces.find((workspace) => workspace.id === map[sessionId]);
	}

	/** Resolve the active workspace, valid linked workspaces, and related session IDs for a session. */
	async getSessionWorkspaceContext(sessionId: string): Promise<SessionWorkspaceContext | undefined> {
		let allWorkspaces: WorkspaceMeta[];
		let map: SessionWorkspaceMap;
		const db = await this.resolveDb();
		if (db) {
			allWorkspaces = db.workspaces.list().map(toWorkspaceMeta);
			map = db.workspaces.listSessionMappings();
		} else {
			const [reg, loadedMap] = await Promise.all([
				this.jsonFallback.loadRegistry(),
				this.jsonFallback.loadSessionMap(),
			]);
			allWorkspaces = reg.workspaces;
			map = loadedMap;
		}

		const workspace = allWorkspaces.find((item) => item.id === map[sessionId]);
		if (!workspace) return undefined;

		const byId = new Map(allWorkspaces.map((item) => [item.id, item]));
		const linkedWorkspaces: LinkedWorkspaceContext[] = [];
		const seenLinked = new Set<string>([workspace.id]);

		for (const linkedId of workspace.linkedWorkspaceIds ?? []) {
			if (seenLinked.has(linkedId)) continue;
			seenLinked.add(linkedId);
			const target = byId.get(linkedId);
			if (!target || target.isTemp || target.id.startsWith("channel-")) continue;
			const absDir = await this.resolveWorkspaceDirAsync(target);
			if (!absDir) continue;
			linkedWorkspaces.push({
				id: target.id,
				name: target.name,
				...(target.purpose ? { purpose: target.purpose } : {}),
				absDir,
			});
		}

		const relatedWorkspaceIds = new Set<string>([workspace.id, ...linkedWorkspaces.map((item) => item.id)]);
		const relatedSessionIds: string[] = [];
		for (const [sid, wsId] of Object.entries(map)) {
			if (sid !== sessionId && relatedWorkspaceIds.has(wsId)) {
				relatedSessionIds.push(sid);
			}
		}

		return { workspace, linkedWorkspaces, relatedSessionIds };
	}

	/** Atomically delete workspace metadata/bindings and optionally remove managed directory. */
	async deleteWorkspaceAsync(id: string, options: { removeFiles?: boolean } = {}): Promise<boolean> {
		if (id === TEMP_WORKSPACE_ID) return false;
		const db = await this.resolveDb();
		let deleted: WorkspaceMeta | null = null;

		if (db) {
			const row = db.workspaces.deleteAtomic(id);
			deleted = row ? toWorkspaceMeta(row) : null;
		} else {
			await this.jsonFallback.updateRegistry((disk) => {
				const target = disk.workspaces.find((w) => w.id === id);
				if (!target) {
					deleted = null;
					return disk;
				}
				deleted = target;
				return {
					...disk,
					workspaces: disk.workspaces
						.filter((w) => w.id !== id)
						.map((other) => (
							other.linkedWorkspaceIds?.includes(id)
								? { ...other, linkedWorkspaceIds: other.linkedWorkspaceIds.filter((linkedId) => linkedId !== id) }
								: other
						)),
				};
			});
			if (deleted) {
				await this.jsonFallback.updateSessionMap((disk) => {
					let changed = false;
					const next = { ...disk };
					for (const sessionId of Object.keys(next)) {
						if (next[sessionId] === id) {
							delete next[sessionId];
							changed = true;
						}
					}
					return changed ? next : disk;
				});
			}
		}

		if (!deleted) return false;
		// Never delete user-owned external directories when removing an external-bound workspace.
		if (options.removeFiles && !deleted.externalPath && deleted.relPath) {
			const absDir = await resolveContainedPathAsync(this.workspaceDir, deleted.relPath);
			if (absDir) {
				await rmAsync(absDir, { recursive: true, force: true });
			}
		}
		return true;
	}

	/** Touch updatedAt for ordering. */
	async touchWorkspaceAsync(id: string): Promise<void> {
		const updatedAt = new Date().toISOString();
		const db = await this.resolveDb();
		if (db) {
			db.workspaces.touch(id, updatedAt);
			return;
		}
		await this.jsonFallback.updateRegistry((disk) => {
			if (!disk.workspaces.some((w) => w.id === id)) return disk;
			return {
				...disk,
				workspaces: disk.workspaces.map((w) => (w.id === id ? { ...w, updatedAt } : w)),
			};
		});
	}

	// ---- Session ↔ Workspace mapping ----

	/** Snapshot the session -> workspace map once asynchronously for batch HTTP list routes. */
	async getSessionMapSnapshotAsync(): Promise<Record<string, string>> {
		const db = await this.resolveDb();
		if (db) return db.workspaces.listSessionMappings();
		return this.jsonFallback.loadSessionMap();
	}

	/** Whether this session has an explicit workspace binding (vs the tmp fallback). */
	async isSessionBoundAsync(sessionId: string): Promise<boolean> {
		const db = await this.resolveDb();
		if (db) return db.workspaces.hasSessionMapping(sessionId);
		const map = await this.jsonFallback.loadSessionMap();
		return sessionId in map;
	}

	async bindSessionAsync(sessionId: string, workspaceId: string): Promise<boolean> {
		const now = new Date().toISOString();
		const db = await this.resolveDb();
		if (db) {
			return db.workspaces.bindSession(sessionId, workspaceId, now);
		}
		const reg = await this.jsonFallback.loadRegistry();
		if (!reg.workspaces.some((w) => w.id === workspaceId)) return false;
		await this.jsonFallback.updateSessionMap((disk) => ({ ...disk, [sessionId]: workspaceId }));
		await this.touchWorkspaceAsync(workspaceId);
		return true;
	}

	async unbindSessionAsync(sessionId: string): Promise<void> {
		const db = await this.resolveDb();
		if (db) {
			db.workspaces.unbindSession(sessionId);
			return;
		}
		await this.jsonFallback.updateSessionMap((disk) => {
			if (!(sessionId in disk)) return disk;
			const next = { ...disk };
			delete next[sessionId];
			return next;
		});
	}

	/**
	 * Whether this session is the sole owner of the given workspace AND that
	 * workspace was a per-session temp directory.
	 * Now that temp sessions share a single `tmp` workspace, this always returns
	 * false — temp directories are no longer auto-cleaned on session delete.
	 */
	isOnlyTempSessionOwner(_sessionId: string, _workspaceId: string): boolean {
		return false;
	}
}
