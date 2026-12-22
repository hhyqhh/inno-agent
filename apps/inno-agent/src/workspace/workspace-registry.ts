import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { mkdir as mkdirAsync, realpath as realpathAsync, rm as rmAsync, stat as statAsync } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { resolveContainedPathAsync } from "../utils/path-safety.js";
import { randomUUID } from "node:crypto";
import { ensureDir, getFileRevision, getFileRevisionAsync, hasPendingJsonWrite, readJson, readJsonAsync, scheduleJsonUpdate } from "../storage/file-store.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type WorkspaceSkillScope = "all" | "selected";

export interface WorkspaceConfiguration {
	purpose?: string;
	skillNames?: string[];
	/**
	 * Controls whether global skills are inherited in full ("all") or strictly
	 * filtered to `skillNames` ("selected"). When omitted, legacy workspaces
	 * infer "selected" if `skillNames` is non-empty or the workspace has private
	 * `.skills/`, and "all" otherwise.
	 */
	skillScope?: WorkspaceSkillScope;
	linkedWorkspaceIds?: string[];
}

export interface WorkspaceMeta extends WorkspaceConfiguration {
	id: string;
	name: string;
	relPath: string;       // relative to workspaceDir; "" for default or external-bound workspaces
	/** Optional user-authorized absolute local directory bound directly as the workspace root. */
	externalPath?: string;
	createdAt: string;
	updatedAt: string;
	isTemp: boolean;
}

interface RegistryFile {
	workspaces: WorkspaceMeta[];
	/** One-time flag: legacy unbound sessions have been bound to the default workspace. */
	migratedUnboundToDefault?: boolean;
}

type SessionWorkspaceMap = Record<string, string>;

export interface WorkspaceWithSessions extends WorkspaceMeta {
	sessionIds: string[];
}

export interface LinkedWorkspaceContext {
	id: string;
	name: string;
	purpose?: string;
	absDir: string;
}

export interface SessionWorkspaceContext {
	workspace: WorkspaceMeta;
	linkedWorkspaces: LinkedWorkspaceContext[];
	/** Session IDs belonging to the active workspace or its linked workspaces (excluding the queried session). */
	relatedSessionIds: string[];
}

export const DEFAULT_WORKSPACE_ID = "default";
export const TEMP_WORKSPACE_ID = "tmp";
const DEFAULT_WORKSPACE_REL_PATH = ".pub";
const TEMP_WORKSPACE_REL_PATH = ".tmp";

/** Human-readable names for channel-backed workspaces. */
const CHANNEL_WORKSPACE_NAMES: Record<string, string> = {
	feishu: "飞书",
	wechat: "微信",
	qq: "QQ",
	cli: "CLI",
};

// ---------------------------------------------------------------------------
// Slug helpers
// ---------------------------------------------------------------------------

function slugify(value: string): string {
	const slug = value
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 32);
	return slug;
}

function shortHash(): string {
	return randomUUID().replace(/-/g, "").slice(0, 8);
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

export class WorkspaceRegistry {
	constructor(
		private readonly workspaceDir: string,
		private readonly dataDir: string,
	) {}

	private registryCache: RegistryFile | null = null;
	private registryRevision = "";
	private sessionMapCache: SessionWorkspaceMap | null = null;
	private sessionMapRevision = "";

	private registryPath(): string {
		return join(this.dataDir, "workspaces", "registry.json");
	}

	private sessionMapPath(): string {
		return join(this.dataDir, "sessions", "workspaces.json");
	}

	private loadRegistry(): RegistryFile {
		const path = this.registryPath();
		const diskRev = getFileRevision(path);
		if (!this.registryCache || (!hasPendingJsonWrite(path) && diskRev !== this.registryRevision)) {
			this.registryCache = readJson<RegistryFile>(path, { workspaces: [] });
			this.registryRevision = diskRev;
		}
		return this.registryCache;
	}

	private mutateRegistry(updater: (reg: RegistryFile) => RegistryFile): void {
		const path = this.registryPath();
		const current = this.loadRegistry();
		const next = updater({
			...current,
			workspaces: current.workspaces.map((w) => ({ ...w })),
		});
		this.registryCache = next;
		void scheduleJsonUpdate<RegistryFile>(
			path,
			{ workspaces: [] },
			(disk) => updater({
				...disk,
				workspaces: (disk.workspaces ?? []).map((w) => ({ ...w })),
			}),
			(merged) => {
				this.registryCache = merged;
				this.registryRevision = getFileRevision(path);
			},
		);
	}

	private loadSessionMap(): SessionWorkspaceMap {
		const path = this.sessionMapPath();
		const diskRev = getFileRevision(path);
		if (!this.sessionMapCache || (!hasPendingJsonWrite(path) && diskRev !== this.sessionMapRevision)) {
			this.sessionMapCache = readJson<SessionWorkspaceMap>(path, {});
			this.sessionMapRevision = diskRev;
		}
		return this.sessionMapCache;
	}

	private mutateSessionMap(updater: (map: SessionWorkspaceMap) => SessionWorkspaceMap): void {
		const path = this.sessionMapPath();
		const current = this.loadSessionMap();
		const next = updater({ ...current });
		this.sessionMapCache = next;
		void scheduleJsonUpdate<SessionWorkspaceMap>(
			path,
			{},
			(disk) => updater({ ...disk }),
			(merged) => {
				this.sessionMapCache = merged;
				this.sessionMapRevision = getFileRevision(path);
			},
		);
	}

	private async loadRegistryAsync(): Promise<RegistryFile> {
		const path = this.registryPath();
		const diskRev = await getFileRevisionAsync(path);
		if (this.registryCache && (hasPendingJsonWrite(path) || this.registryRevision === diskRev)) {
			return this.registryCache;
		}
		const loaded = await readJsonAsync<RegistryFile>(path, { workspaces: [] });
		if (!hasPendingJsonWrite(path)) {
			this.registryCache = loaded;
			this.registryRevision = diskRev;
		}
		return this.registryCache ?? loaded;
	}

	private async loadSessionMapAsync(): Promise<SessionWorkspaceMap> {
		const path = this.sessionMapPath();
		const diskRev = await getFileRevisionAsync(path);
		if (this.sessionMapCache && (hasPendingJsonWrite(path) || this.sessionMapRevision === diskRev)) {
			return this.sessionMapCache;
		}
		const loaded = await readJsonAsync<SessionWorkspaceMap>(path, {});
		if (!hasPendingJsonWrite(path)) {
			this.sessionMapCache = loaded;
			this.sessionMapRevision = diskRev;
		}
		return this.sessionMapCache ?? loaded;
	}

	/** Ensure the shared tmp workspace exists; preserve a legacy default if present. */
	ensureBootstrapped(): void {
		ensureDir(this.workspaceDir);
		ensureDir(join(this.workspaceDir, TEMP_WORKSPACE_REL_PATH));
		const reg = this.loadRegistry();
		const now = new Date().toISOString();
		let changed = false;

		// The default workspace is no longer auto-created (web sessions fall back
		// to tmp). We only preserve/normalize it when a legacy install still has
		// one bound to existing sessions; never recreate it once removed.
		const defaultIdx = reg.workspaces.findIndex((w) => w.id === DEFAULT_WORKSPACE_ID);
		if (defaultIdx >= 0) {
			const def = reg.workspaces[defaultIdx];
			ensureDir(join(this.workspaceDir, DEFAULT_WORKSPACE_REL_PATH));
			// Legacy installs labelled this the shared "公共空间"; it is now an
			// ordinary, deletable workspace with no special fallback role.
			if (def.name === "公共空间") { def.name = "默认工作区"; changed = true; }
			if (def.relPath !== DEFAULT_WORKSPACE_REL_PATH) {
				def.relPath = DEFAULT_WORKSPACE_REL_PATH;
				changed = true;
			}
		}

		if (!reg.workspaces.some((w) => w.id === TEMP_WORKSPACE_ID)) {
			reg.workspaces.push({
				id: TEMP_WORKSPACE_ID,
				name: "临时工作区",
				relPath: TEMP_WORKSPACE_REL_PATH,
				createdAt: now,
				updatedAt: now,
				isTemp: true,
			});
			changed = true;
		}

		if (changed) {
			const hasDefault = defaultIdx >= 0;
			const tmpMeta = reg.workspaces.find((w) => w.id === TEMP_WORKSPACE_ID)!;
			this.mutateRegistry((disk) => {
				const workspaces = [...disk.workspaces];
				if (hasDefault) {
					const idx = workspaces.findIndex((w) => w.id === DEFAULT_WORKSPACE_ID);
					if (idx >= 0) {
						const d = { ...workspaces[idx] };
						if (d.name === "公共空间") d.name = "默认工作区";
						if (d.relPath !== DEFAULT_WORKSPACE_REL_PATH) d.relPath = DEFAULT_WORKSPACE_REL_PATH;
						workspaces[idx] = d;
					}
				}
				if (!workspaces.some((w) => w.id === TEMP_WORKSPACE_ID)) {
					workspaces.push({ ...tmpMeta });
				}
				return { ...disk, workspaces };
			});
		}
	}

	/**
	 * List workspaces with their bound session ids (most recently updated first).
	 * If `allSessionIds` is provided, any session id NOT in the registry's session
	 * map is treated as bound to the shared temp workspace (the unbound fallback).
	 */
	listWorkspaces(allSessionIds?: string[]): WorkspaceWithSessions[] {
		return this.enrichWorkspaces(this.loadRegistry(), this.loadSessionMap(), allSessionIds);
	}

	/** Search reads the existing registry asynchronously; persistence keeps its single owner. */
	async listWorkspacesAsync(): Promise<WorkspaceWithSessions[]> {
		const [registry, sessionMap] = await Promise.all([
			this.loadRegistryAsync(),
			this.loadSessionMapAsync(),
		]);
		return this.enrichWorkspaces(registry, sessionMap);
	}

	private enrichWorkspaces(reg: RegistryFile, map: SessionWorkspaceMap, allSessionIds?: string[]): WorkspaceWithSessions[] {
		const sessionsByWs = new Map<string, string[]>();
		for (const [sessionId, workspaceId] of Object.entries(map)) {
			const arr = sessionsByWs.get(workspaceId) ?? [];
			arr.push(sessionId);
			sessionsByWs.set(workspaceId, arr);
		}
		if (allSessionIds && allSessionIds.length > 0) {
			const mapped = new Set(Object.keys(map));
			const orphans: string[] = [];
			for (const sid of allSessionIds) {
				if (!mapped.has(sid)) orphans.push(sid);
			}
			if (orphans.length > 0) {
				const existing = sessionsByWs.get(TEMP_WORKSPACE_ID) ?? [];
				sessionsByWs.set(TEMP_WORKSPACE_ID, [...existing, ...orphans]);
			}
		}
		const enriched = reg.workspaces.map((w) => ({
			...w,
			sessionIds: sessionsByWs.get(w.id) ?? [],
		}));
		enriched.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
		return enriched;
	}

	getWorkspace(id: string): WorkspaceMeta | null {
		const reg = this.loadRegistry();
		return reg.workspaces.find((w) => w.id === id) ?? null;
	}

	async getWorkspaceAsync(id: string): Promise<WorkspaceMeta | null> {
		const reg = await this.loadRegistryAsync();
		return reg.workspaces.find((w) => w.id === id) ?? null;
	}

	/** Resolve a workspace id to its absolute directory. Returns null if invalid or escapes workspaceDir. */
	resolveWorkspaceDir(id: string | null | undefined): string | null {
		const wsId = id || TEMP_WORKSPACE_ID;
		const ws = this.getWorkspace(wsId);
		if (!ws) return null;
		if (ws.externalPath) {
			if (!isAbsolute(ws.externalPath)) return null;
			return resolve(ws.externalPath);
		}
		const resolved = resolve(this.workspaceDir, ws.relPath);
		const rel = relative(resolve(this.workspaceDir), resolved);
		if (rel.startsWith("..")) return null;
		return resolved;
	}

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

	async resolveWorkspaceDirByIdAsync(id: string | null | undefined): Promise<string | null> {
		const wsId = id || TEMP_WORKSPACE_ID;
		const ws = await this.getWorkspaceAsync(wsId);
		if (!ws) return null;
		return this.resolveWorkspaceDirAsync(ws);
	}

	/**
	 * Create a new workspace.
	 * - isTemp=true → returns the shared `tmp` workspace (does not allocate a new directory).
	 * - isTemp=false → places it at `<slug>-<hash>/`, where slug comes from the name and hash is 8 random hex chars.
	 */
	createWorkspace(input: WorkspaceConfiguration & { name?: string; isTemp?: boolean; externalPath?: string }): WorkspaceMeta {
		const reg = this.loadRegistry();
		const now = new Date().toISOString();

		if (input.isTemp) {
			const existing = reg.workspaces.find((w) => w.id === TEMP_WORKSPACE_ID);
			if (existing) {
				this.mutateRegistry((disk) => ({
					...disk,
					workspaces: disk.workspaces.map((w) => (w.id === TEMP_WORKSPACE_ID ? { ...w, updatedAt: now } : w)),
				}));
				ensureDir(join(this.workspaceDir, existing.relPath));
				return this.getWorkspace(TEMP_WORKSPACE_ID) ?? { ...existing, updatedAt: now };
			}
			// Fallback: bootstrap was skipped. Create the shared tmp entry now.
			const tmp: WorkspaceMeta = {
				id: TEMP_WORKSPACE_ID,
				name: "临时工作区",
				relPath: TEMP_WORKSPACE_REL_PATH,
				createdAt: now,
				updatedAt: now,
				isTemp: true,
			};
			this.mutateRegistry((disk) => ({
				...disk,
				workspaces: disk.workspaces.some((w) => w.id === TEMP_WORKSPACE_ID)
					? disk.workspaces
					: [...disk.workspaces, tmp],
			}));
			ensureDir(join(this.workspaceDir, tmp.relPath));
			return tmp;
		}

		const configuration = this.validateConfiguration(reg, input);
		const rawName = input.name?.trim() || "工作区";
		const slugBase = slugify(rawName) || "workspace";
		// Always append a hash so we never collide and never need -2/-3 suffixes.
		const id = `${slugBase}-${shortHash()}`;
		const externalPath = input.externalPath?.trim();
		let relPath = id;
		if (externalPath) {
			if (!isAbsolute(externalPath)) {
				throw new Error("External workspace path must be absolute");
			}
			relPath = "";
		} else {
			const absDir = join(this.workspaceDir, relPath);
			if (!existsSync(absDir)) {
				mkdirSync(absDir, { recursive: true });
			} else if (!statSync(absDir).isDirectory()) {
				throw new Error(`Path conflicts with non-directory: ${relPath}`);
			}
		}

		const ws: WorkspaceMeta = {
			...configuration,
			id,
			name: rawName,
			relPath,
			...(externalPath ? { externalPath: resolve(externalPath) } : {}),
			createdAt: now,
			updatedAt: now,
			isTemp: false,
		};
		this.mutateRegistry((disk) => ({
			...disk,
			workspaces: disk.workspaces.some((w) => w.id === ws.id) ? disk.workspaces : [...disk.workspaces, ws],
		}));
		return ws;
	}

	/**
	 * Return (creating if needed) a stable workspace dedicated to a chat channel
	 * (e.g. feishu/wechat/qq). Channel-originated sessions bind here because they
	 * cannot prompt the user for a workspace choice.
	 */
	ensureChannelWorkspace(channel: string): WorkspaceMeta {
		const id = `channel-${channel}`;
		const reg = this.loadRegistry();
		const now = new Date().toISOString();
		let ws = reg.workspaces.find((w) => w.id === id);
		if (!ws) {
			ws = {
				id,
				name: CHANNEL_WORKSPACE_NAMES[channel] ?? channel,
				relPath: join(".channels", channel),
				createdAt: now,
				updatedAt: now,
				isTemp: false,
			};
			const createdWs = ws;
			this.mutateRegistry((disk) => ({
				...disk,
				workspaces: disk.workspaces.some((w) => w.id === id) ? disk.workspaces : [...disk.workspaces, createdWs],
			}));
		}
		ensureDir(join(this.workspaceDir, ws.relPath));
		return ws;
	}

	/**
	 * Return (creating if needed) a stable workspace dedicated to a bundled
	 * preset. Unlike a one-off `createWorkspace`, the id is derived from the
	 * preset id (`preset-<presetId>`) so that repeatedly opening the same preset
	 * task reuses one workspace — every conversation for that task is archived
	 * together. `created` is true only on the first call (so the caller knows
	 * when to seed the preset's files).
	 */
	ensurePresetWorkspace(presetId: string, name: string): { ws: WorkspaceMeta; created: boolean } {
		const id = `preset-${presetId}`;
		const reg = this.loadRegistry();
		const now = new Date().toISOString();
		let ws = reg.workspaces.find((w) => w.id === id);
		if (ws) {
			this.mutateRegistry((disk) => ({
				...disk,
				workspaces: disk.workspaces.map((w) => (w.id === id ? { ...w, updatedAt: now } : w)),
			}));
			ensureDir(join(this.workspaceDir, ws.relPath));
			return { ws: this.getWorkspace(id) ?? { ...ws, updatedAt: now }, created: false };
		}
		ws = {
			id,
			name,
			relPath: join(".presets", presetId),
			createdAt: now,
			updatedAt: now,
			isTemp: false,
		};
		const createdWs = ws;
		this.mutateRegistry((disk) => ({
			...disk,
			workspaces: disk.workspaces.some((w) => w.id === id) ? disk.workspaces : [...disk.workspaces, createdWs],
		}));
		ensureDir(join(this.workspaceDir, ws.relPath));
		return { ws, created: true };
	}

	/**
	 * One-time migration: bind any session not present in the session→workspace
	 * map to `targetWorkspaceId`. This preserves the working directory of legacy
	 * sessions that used to fall back to the shared public workspace.
	 */
	migrateUnboundSessions(sessionIds: string[], targetWorkspaceId: string): void {
		const reg = this.loadRegistry();
		if (reg.migratedUnboundToDefault) return;
		if (!reg.workspaces.some((w) => w.id === targetWorkspaceId)) {
			this.mutateRegistry((disk) => ({ ...disk, migratedUnboundToDefault: true }));
			return;
		}
		const map = this.loadSessionMap();
		const toBind = sessionIds.filter((sid) => !(sid in map));
		if (toBind.length > 0) {
			this.mutateSessionMap((disk) => {
				const next = { ...disk };
				for (const sid of toBind) {
					if (!(sid in next)) next[sid] = targetWorkspaceId;
				}
				return next;
			});
		}
		this.mutateRegistry((disk) => ({ ...disk, migratedUnboundToDefault: true }));
	}

	updateWorkspace(id: string, input: WorkspaceConfiguration & { name?: string }): WorkspaceMeta | null {
		const reg = this.loadRegistry();
		const ws = reg.workspaces.find((w) => w.id === id);
		if (!ws) return null;
		const validated = this.validateConfiguration(reg, input, ws);
		const trimmedName = input.name?.trim();
		const updatedAt = new Date().toISOString();
		this.mutateRegistry((disk) => ({
			...disk,
			workspaces: disk.workspaces.map((w) =>
				w.id === id
					? { ...w, ...validated, name: trimmedName || w.name, updatedAt }
					: w,
			),
		}));
		return this.getWorkspace(id);
	}

	/**
	 * Non-blocking variant of `getSessionWorkspaceId` for request paths.
	 */
	async getSessionWorkspaceIdAsync(sessionId: string): Promise<string> {
		const [reg, map] = await Promise.all([
			this.loadRegistryAsync(),
			this.loadSessionMapAsync(),
		]);
		const wsId = map[sessionId];
		if (wsId && reg.workspaces.some((w) => w.id === wsId)) return wsId;
		return TEMP_WORKSPACE_ID;
	}

	/**
	 * Non-blocking variant of `updateWorkspaceLocation` for request paths.
	 */
	async updateWorkspaceLocationAsync(id: string, externalPath: string | null): Promise<WorkspaceMeta | null> {
		if (id === TEMP_WORKSPACE_ID || id.startsWith("channel-")) {
			throw new Error("Cannot change location of a temporary or channel workspace");
		}
		const reg = await this.loadRegistryAsync();
		const ws = reg.workspaces.find((w) => w.id === id);
		if (!ws) return null;
		if (ws.isTemp) throw new Error("Cannot change location of a temporary workspace");

		const updatedAt = new Date().toISOString();
		if (externalPath === null) {
			const nextRelPath = ws.relPath || ws.id;
			await mkdirAsync(join(this.workspaceDir, nextRelPath), { recursive: true });
			let updated: WorkspaceMeta | null = null;
			this.mutateRegistry((disk) => ({
				...disk,
				workspaces: disk.workspaces.map((w) => {
					if (w.id !== id) return w;
					const { externalPath: _removed, ...rest } = w;
					updated = { ...rest, relPath: nextRelPath, updatedAt };
					return updated;
				}),
			}));
			return updated;
		}

		if (!isAbsolute(externalPath)) {
			throw new Error("External workspace path must be absolute");
		}
		const normalizedExternal = resolve(externalPath);
		let updated: WorkspaceMeta | null = null;
		this.mutateRegistry((disk) => ({
			...disk,
			workspaces: disk.workspaces.map((w) => {
				if (w.id !== id) return w;
				updated = { ...w, externalPath: normalizedExternal, updatedAt };
				return updated;
			}),
		}));
		return updated;
	}

	/**
	 * Rebind a workspace's backing directory to a user-authorized external folder
	 * (or pass `null` to switch back to a managed directory under `workspaceDir`).
	 */
	updateWorkspaceLocation(id: string, externalPath: string | null): WorkspaceMeta | null {
		if (id === TEMP_WORKSPACE_ID || id.startsWith("channel-")) {
			throw new Error("Cannot change location of a temporary or channel workspace");
		}
		const reg = this.loadRegistry();
		const ws = reg.workspaces.find((w) => w.id === id);
		if (!ws) return null;
		if (ws.isTemp) throw new Error("Cannot change location of a temporary workspace");

		const updatedAt = new Date().toISOString();
		if (externalPath === null) {
			const nextRelPath = ws.relPath || ws.id;
			ensureDir(join(this.workspaceDir, nextRelPath));
			this.mutateRegistry((disk) => ({
				...disk,
				workspaces: disk.workspaces.map((w) => {
					if (w.id !== id) return w;
					const { externalPath: _removed, ...rest } = w;
					return { ...rest, relPath: nextRelPath, updatedAt };
				}),
			}));
			return this.getWorkspace(id);
		}

		if (!isAbsolute(externalPath)) {
			throw new Error("External workspace path must be absolute");
		}
		const normalizedExternal = resolve(externalPath);
		this.mutateRegistry((disk) => ({
			...disk,
			workspaces: disk.workspaces.map((w) =>
				w.id === id ? { ...w, externalPath: normalizedExternal, updatedAt } : w,
			),
		}));
		return this.getWorkspace(id);
	}

	private validateConfiguration(reg: RegistryFile, input: WorkspaceConfiguration, current?: WorkspaceMeta): WorkspaceConfiguration {
		const settings: WorkspaceConfiguration = {};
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
			const valid = new Set(reg.workspaces
				.filter((workspace) => !workspace.isTemp && !workspace.id.startsWith("channel-") && workspace.id !== current?.id)
				.map((workspace) => workspace.id));
			if (settings.linkedWorkspaceIds.some((id) => !valid.has(id))) throw new Error("Invalid linked workspace");
		}
		return settings;
	}

	async getWorkspaceConfigurationForSession(sessionId: string): Promise<WorkspaceConfiguration | undefined> {
		const [reg, map] = await Promise.all([
			this.loadRegistryAsync(),
			this.loadSessionMapAsync(),
		]);
		return reg.workspaces.find((workspace) => workspace.id === map[sessionId]);
	}

	/**
	 * Resolve the active workspace, its valid linked workspaces (with contained
	 * absolute directories), and related session IDs for a given session.
	 */
	async getSessionWorkspaceContext(sessionId: string): Promise<SessionWorkspaceContext | undefined> {
		const [reg, map] = await Promise.all([
			this.loadRegistryAsync(),
			this.loadSessionMapAsync(),
		]);
		const workspace = reg.workspaces.find((item) => item.id === map[sessionId]);
		if (!workspace) return undefined;

		const byId = new Map(reg.workspaces.map((item) => [item.id, item]));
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

	/** Delete a workspace. Refuses only the shared tmp (the unbound fallback). */
	deleteWorkspace(id: string, options: { removeFiles?: boolean } = {}): boolean {
		if (id === TEMP_WORKSPACE_ID) return false;
		const reg = this.loadRegistry();
		const index = reg.workspaces.findIndex((w) => w.id === id);
		if (index < 0) return false;
		const ws = reg.workspaces[index];
		this.mutateRegistry((disk) => ({
			...disk,
			workspaces: disk.workspaces
				.filter((w) => w.id !== id)
				.map((other) => (
					other.linkedWorkspaceIds?.includes(id)
						? { ...other, linkedWorkspaceIds: other.linkedWorkspaceIds.filter((linkedId) => linkedId !== id) }
						: other
				)),
		}));

		// Unbind all sessions pointing to this workspace.
		const map = this.loadSessionMap();
		if (Object.values(map).includes(id)) {
			this.mutateSessionMap((disk) => {
				const next = { ...disk };
				for (const sessionId of Object.keys(next)) {
					if (next[sessionId] === id) delete next[sessionId];
				}
				return next;
			});
		}

		// Never delete user-owned external directories when removing an external-bound workspace.
		if (options.removeFiles && !ws.externalPath) {
			const absDir = join(this.workspaceDir, ws.relPath);
			if (ws.relPath && existsSync(absDir)) {
				rmSync(absDir, { recursive: true, force: true });
			}
		}
		return true;
	}

	/** Non-blocking workspace deletion for HTTP routes (avoids blocking the event loop with rmSync). */
	async deleteWorkspaceAsync(id: string, options: { removeFiles?: boolean } = {}): Promise<boolean> {
		if (id === TEMP_WORKSPACE_ID) return false;
		const reg = await this.loadRegistryAsync();
		const index = reg.workspaces.findIndex((w) => w.id === id);
		if (index < 0) return false;
		const ws = reg.workspaces[index];
		this.mutateRegistry((disk) => ({
			...disk,
			workspaces: disk.workspaces
				.filter((w) => w.id !== id)
				.map((other) => (
					other.linkedWorkspaceIds?.includes(id)
						? { ...other, linkedWorkspaceIds: other.linkedWorkspaceIds.filter((linkedId) => linkedId !== id) }
						: other
				)),
		}));

		const map = await this.loadSessionMapAsync();
		if (Object.values(map).includes(id)) {
			this.mutateSessionMap((disk) => {
				const next = { ...disk };
				for (const sessionId of Object.keys(next)) {
					if (next[sessionId] === id) delete next[sessionId];
				}
				return next;
			});
		}

		// Never delete user-owned external directories when removing an external-bound workspace.
		if (options.removeFiles && !ws.externalPath && ws.relPath) {
			const absDir = await resolveContainedPathAsync(this.workspaceDir, ws.relPath);
			if (absDir) {
				await rmAsync(absDir, { recursive: true, force: true });
			}
		}
		return true;
	}

	/** Touch updatedAt for ordering. */
	touchWorkspace(id: string): void {
		const reg = this.loadRegistry();
		if (!reg.workspaces.some((w) => w.id === id)) return;
		const updatedAt = new Date().toISOString();
		this.mutateRegistry((disk) => ({
			...disk,
			workspaces: disk.workspaces.map((w) => (w.id === id ? { ...w, updatedAt } : w)),
		}));
	}

	// ---- Session ↔ Workspace mapping ----

	/** Snapshot the session -> workspace map once asynchronously for batch HTTP list routes. */
	async getSessionMapSnapshotAsync(): Promise<Record<string, string>> {
		return this.loadSessionMapAsync();
	}

	getSessionWorkspaceId(sessionId: string): string {
		const map = this.loadSessionMap();
		return map[sessionId] ?? TEMP_WORKSPACE_ID;
	}

	/** Whether this session has an explicit workspace binding (vs the tmp fallback). */
	isSessionBound(sessionId: string): boolean {
		const map = this.loadSessionMap();
		return sessionId in map;
	}

	bindSession(sessionId: string, workspaceId: string): boolean {
		if (!this.getWorkspace(workspaceId)) return false;
		this.mutateSessionMap((disk) => ({ ...disk, [sessionId]: workspaceId }));
		this.touchWorkspace(workspaceId);
		return true;
	}

	unbindSession(sessionId: string): void {
		const map = this.loadSessionMap();
		if (sessionId in map) {
			this.mutateSessionMap((disk) => {
				if (!(sessionId in disk)) return disk;
				const next = { ...disk };
				delete next[sessionId];
				return next;
			});
		}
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
