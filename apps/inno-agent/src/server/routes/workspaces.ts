import type { Stats } from "node:fs";
import { access, readdir, readFile, stat } from "node:fs/promises";
import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { applyWorkspaceCwd, completePromptOnce, getCurrentSessionId, getLoadedSkills } from "../../agent/pi-runner.js";
import { streamRegistry } from "../../chat/stream-registry.js";
import type { SkillLibraryItem } from "../../content-source/types.js";
import { logger } from "../../logger.js";
import type { RuntimePaths } from "../../runtime.js";
import { normalizeWorkspaceRelativePath } from "../../utils/file-helpers.js";
import { resolveContainedPathAsync } from "../../utils/path-safety.js";
import { proposeWorkspaceDraft, readWorkspaceConfiguration } from "../../workspace/workspace-draft.js";
import {
	copyManagedWorkspaceFilesAsync,
	desktopDirectoryGrantStore,
	hasUserVisibleFilesAsync,
	validateExternalWorkspaceDirAsync,
	verifyDesktopGrantSecret,
} from "../../workspace/external-directory.js";
import { readPrivateSkillNames, WORKSPACE_PRIVATE_SKILLS_DIR } from "../../workspace/workspace-fs.js";
import { TEMP_WORKSPACE_ID, type WorkspaceMeta, type WorkspaceRegistry } from "../../workspace/workspace-registry.js";
import {
	isBinaryUploadRequest,
	json,
	matchRoute,
	parseValidatedBody,
	readBody,
	rejectBinaryUpload,
	streamBodyToTempFile,
	UPLOAD_MAX_BINARY_BYTES,
} from "../http-helpers.js";
import {
	AuthorizeDirectoryRequestSchema,
	CreateWorkspaceRequestSchema,
	UpdateWorkspaceLocationRequestSchema,
	WorkspaceDraftRequestSchema,
} from "../route-schemas.js";
import { listWorkspaceWriteActivity } from "../workspace-activity-store.js";
import {
	buildWorkspaceSwitchPreview,
	isSwitchableWorkspace,
	transferWorkspaceFiles,
	workspaceSwitchStatistics,
	type WorkspaceSwitchFileAction,
} from "../workspace-switch.js";
import { handleWorkspaceFileRoutes } from "./workspace-files.js";
import { handleWorkspacePreviewRoutes } from "./workspace-preview.js";

/**
 * Server-owned dependencies the workspace routes touch. `workspaceRegistry`
 * is the live singleton; the skill installers close over server module state
 * (skillsDir default), so they are injected rather than imported.
 */
export interface WorkspacesRouteContext {
	workspaceRegistry: WorkspaceRegistry;
	dataDir: string;
	paths: RuntimePaths;
	installSkillZip: (fileName: string, data: Buffer, targetRoot?: string) => Promise<{ name: string; filePath: string }> | { name: string; filePath: string };
	installSkillMarkdown: (fileName: string, data: Buffer, targetRoot?: string) => Promise<{ name: string; filePath: string }> | { name: string; filePath: string };
	importWorkspaceZip: (fileName: string, data: Buffer, name?: string) => Promise<WorkspaceMeta> | WorkspaceMeta;
	listSkillLibrary: () => Promise<SkillLibraryItem[]>;
	scheduleSkillsReload: () => void;
	sessionFileFromId: (sessionDir: string, id: string) => string | null;
	releaseQueueFromQuestionBlockedTurn: (sessionId: string) => void;
	runQueueOpWithTimeout: <T>(
		req: HttpReq,
		res: ServerResponse,
		op: (signal: AbortSignal) => Promise<T>,
		timeoutMs?: number,
	) => Promise<T | null>;
}

// ---------------------------------------------------------------------------
// Helpers moved verbatim from server.ts (P2 route split)
// ---------------------------------------------------------------------------

async function pathExistsAsync(filePath: string): Promise<boolean> {
	try {
		await access(filePath);
		return true;
	} catch {
		return false;
	}
}

async function statOrNullAsync(filePath: string): Promise<Stats | null> {
	try {
		return await stat(filePath);
	} catch {
		return null;
	}
}

function workspaceIdFromQuery(url: string): string {
	try {
		const params = new URL(url, "http://localhost").searchParams;
		const id = params.get("workspaceId");
		return id && id.trim() ? id.trim() : TEMP_WORKSPACE_ID;
	} catch {
		return TEMP_WORKSPACE_ID;
	}
}

function workspaceIdFromBody(body: Record<string, unknown>): string {
	const id = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
	return id || TEMP_WORKSPACE_ID;
}

/**
 * /api/workspace/*, /api/workspaces* and /api/sessions/:id/workspace route
 * domain. Returns true when the request was handled. Extracted verbatim from
 * server.ts during the P2 route split — behavior unchanged. (The workspaces
 * registry and session-binding routes previously lived ~400 lines below the
 * file routes; exact-path matching makes the reordering inert.)
 */
export async function handleWorkspacesRoutes(
	req: HttpReq,
	res: ServerResponse,
	method: string,
	url: string,
	ctx: WorkspacesRouteContext,
): Promise<boolean> {
	const {
		workspaceRegistry,
		dataDir,
		paths,
		installSkillZip,
		installSkillMarkdown,
		importWorkspaceZip,
		scheduleSkillsReload,
		sessionFileFromId,
		releaseQueueFromQuestionBlockedTurn,
		runQueueOpWithTimeout,
	} = ctx;

	if (method === "GET" && url.split("?")[0] === "/api/workspace/activity") {
		const workspaceId = workspaceIdFromQuery(url);
		const workspaces = await workspaceRegistry.listWorkspacesAsync();
		if (!workspaces.some((workspace) => workspace.id === workspaceId)) { json(res, 404, { error: "Workspace not found" }); return true; }
		json(res, 200, await listWorkspaceWriteActivity(dataDir, workspaceId));
		return true;
	}

	if (method === "GET" && url.split("?")[0] === "/api/workspace/file-location") {
		const workspaceId = workspaceIdFromQuery(url);
		const requestedPath = new URL(url, "http://localhost").searchParams.get("path") ?? "";
		if (!requestedPath) { json(res, 400, { error: "Missing path" }); return true; }
		const workspace = (await workspaceRegistry.listWorkspacesAsync()).find((entry) => entry.id === workspaceId);
		if (!workspace) { json(res, 404, { error: "Workspace not found" }); return true; }
		const root = await workspaceRegistry.resolveWorkspaceDirAsync(workspace);
		const normalized = normalizeWorkspaceRelativePath(requestedPath);
		const fullPath = root && !normalized.startsWith("/") && !/^[A-Za-z]:/.test(normalized)
			? await resolveContainedPathAsync(root, normalized) : null;
		if (!fullPath) { json(res, 403, { error: "Path outside workspace" }); return true; }
		try {
			if (!(await stat(fullPath)).isFile()) { json(res, 404, { error: "File not found" }); return true; }
		} catch (error) {
			if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) {
				json(res, 404, { error: "File not found" }); return true;
			}
			throw error;
		}
		json(res, 200, { absolutePath: fullPath });
		return true;
	}

	// safeWorkspacePath closed over server.ts's module-level workspaceRegistry;
	// rebind it to the injected registry here so the route bodies stay verbatim.
	// safeJoinReal (not plain safeJoin): a symlink planted inside the workspace
	// must not let these endpoints read/write files outside it.
	const resolveWorkspaceRoot = async (workspaceId: string | null | undefined): Promise<string | null> => {
		const wsKey = workspaceId ?? TEMP_WORKSPACE_ID;
		return typeof workspaceRegistry.resolveWorkspaceDirByIdAsync === "function"
			? workspaceRegistry.resolveWorkspaceDirByIdAsync(wsKey)
			: workspaceRegistry.resolveWorkspaceDir(wsKey);
	};

	const safeWorkspacePath = async (workspaceId: string | null | undefined, userPath: string): Promise<string | null> => {
		const root = await resolveWorkspaceRoot(workspaceId);
		if (!root) return null;
		const normalizedPath = normalizeWorkspaceRelativePath(userPath);
		// A workspace path may have a harmless `./` prefix, but a leading `/`
		// (or a Windows drive prefix) is an absolute path and must not be turned
		// into a relative path by the API boundary.
		if (normalizedPath.startsWith("/") || /^[A-Za-z]:\//.test(normalizedPath)) return null;
		return resolveContainedPathAsync(root, normalizedPath);
	};
	const sessionPathForSwitch = async (sessionId: string): Promise<string | null> => {
		const sessionPath = sessionFileFromId(join(dataDir, "sessions"), sessionId);
		if (!sessionPath || !(await pathExistsAsync(sessionPath))) {
			json(res, 404, { error: "Session not found" });
			return null;
		}
		if (streamRegistry.hasActiveSessionWork(sessionId)) {
			json(res, 409, { error: "Cannot rebind a session with an active chat turn" });
			return null;
		}
		return sessionPath;
	};
	const isAvailableSwitchTarget = (workspaceId: string): boolean => {
		if (isSwitchableWorkspace(workspaceRegistry.getWorkspace(workspaceId))) return true;
		json(res, 404, { error: "Target workspace not found or unavailable" });
		return false;
	};

	// --- Workspace read-only preview & file-mutation sub-routers ---
	if (await handleWorkspacePreviewRoutes(req, res, method, url, {
		workspaceRegistry,
		dataDir,
		paths,
		workspaceIdFromQuery,
		safeWorkspacePath,
		statOrNullAsync,
	})) {
		return true;
	}

	if (await handleWorkspaceFileRoutes(req, res, method, url, {
		workspaceRegistry,
		installSkillZip,
		installSkillMarkdown,
		scheduleSkillsReload,
		workspaceIdFromBody,
		safeWorkspacePath,
		pathExistsAsync,
	})) {
		return true;
	}

	// --- Workspaces registry API ---
	const collectForbiddenRootsAsync = async () => {
		const managedWorkspaceDirs: string[] = [];
		const workspaces = await workspaceRegistry.listWorkspacesAsync();
		for (const ws of workspaces) {
			if (!ws.externalPath && ws.relPath) {
				const dir = await workspaceRegistry.resolveWorkspaceDirAsync(ws);
				if (dir) managedWorkspaceDirs.push(dir);
			}
		}
		return {
			dataDir,
			workspaceDir: paths.workspaceDir,
			configDir: paths.configDir,
			managedWorkspaceDirs,
		};
	};

	const refreshActiveSessionCwdIfBound = async (workspaceId: string): Promise<boolean> => {
		const activeSessionId = getCurrentSessionId();
		if (!activeSessionId) return true;
		const boundWorkspaceId = await workspaceRegistry.getSessionWorkspaceIdAsync(activeSessionId);
		if (boundWorkspaceId !== workspaceId) return true;
		// applyWorkspaceCwd expects the session JSONL file path (not a workspace directory).
		const sessionPath = sessionFileFromId(join(dataDir, "sessions"), activeSessionId);
		if (!sessionPath) return true;
		releaseQueueFromQuestionBlockedTurn(activeSessionId);
		const applied = await runQueueOpWithTimeout(req, res, (signal) => applyWorkspaceCwd(sessionPath, { signal }));
		return applied !== null;
	};

	if (method === "POST" && url === "/api/workspaces/authorize-directory") {
		if (!verifyDesktopGrantSecret(req.headers["x-inno-desktop-grant-secret"], process.env.INNO_DESKTOP_GRANT_SECRET)) {
			json(res, 403, { error: "Directory authorization requires the desktop app" });
			return true;
		}
		const body = await parseValidatedBody(req, res, AuthorizeDirectoryRequestSchema);
		if (!body) return true;
		const validation = await validateExternalWorkspaceDirAsync(body.path, await collectForbiddenRootsAsync());
		if (!validation.ok) {
			json(res, 400, { error: validation.reason });
			return true;
		}
		const grantToken = desktopDirectoryGrantStore.issueGrant(validation.realPath);
		json(res, 200, { path: validation.realPath, grantToken });
		return true;
	}

	const workspaceLocationGetMatch = matchRoute("GET", method, url.split("?")[0], "/api/workspaces/:id/location");
	if (workspaceLocationGetMatch) {
		const id = decodeURIComponent(workspaceLocationGetMatch.id);
		const ws = await workspaceRegistry.getWorkspaceAsync(id);
		if (!ws) { json(res, 404, { error: "Workspace not found" }); return true; }
		const absolutePath = await workspaceRegistry.resolveWorkspaceDirAsync(ws);
		if (!absolutePath) { json(res, 404, { error: "Workspace directory is unavailable" }); return true; }
		const hasFiles = await hasUserVisibleFilesAsync(absolutePath);
		json(res, 200, {
			id: ws.id,
			absolutePath,
			isExternal: Boolean(ws.externalPath),
			hasFiles,
		});
		return true;
	}

	const workspaceLocationPatchMatch = matchRoute("PATCH", method, url.split("?")[0], "/api/workspaces/:id/location");
	if (workspaceLocationPatchMatch) {
		const id = decodeURIComponent(workspaceLocationPatchMatch.id);
		if (streamRegistry.getActiveForWorkspace(id)) {
			json(res, 409, { error: "Cannot change workspace location while a chat turn is active" });
			return true;
		}
		const body = await parseValidatedBody(req, res, UpdateWorkspaceLocationRequestSchema);
		if (!body) return true;
		const existing = await workspaceRegistry.getWorkspaceAsync(id);
		if (!existing) { json(res, 404, { error: "Workspace not found" }); return true; }
		if (existing.isTemp || existing.id.startsWith("channel-")) {
			json(res, 400, { error: "Cannot change location of a temporary or channel workspace" });
			return true;
		}
		try {
			if (body.externalPath === null) {
				const updated = await workspaceRegistry.updateWorkspaceLocationAsync(id, null);
				if (!updated) { json(res, 404, { error: "Workspace not found" }); return true; }
				const refreshed = await refreshActiveSessionCwdIfBound(id);
				if (!refreshed) return true; // 409 session_busy already sent (or client gone)
				json(res, 200, { workspace: updated });
				return true;
			}
			const validation = await validateExternalWorkspaceDirAsync(body.externalPath, await collectForbiddenRootsAsync());
			if (!validation.ok) {
				json(res, 400, { error: validation.reason });
				return true;
			}
			if (!desktopDirectoryGrantStore.consumeGrant(body.grantToken, validation.realPath)) {
				json(res, 403, { error: "Directory selection expired or unauthorized; please re-select the folder" });
				return true;
			}
			let migration;
			// Optional file copy only applies when transitioning from a managed directory to an external folder.
			if (body.migrateFiles && !existing.externalPath) {
				const sourceDir = await workspaceRegistry.resolveWorkspaceDirAsync(existing);
				if (sourceDir) {
					migration = await copyManagedWorkspaceFilesAsync(sourceDir, validation.realPath);
				}
			}
			const updated = await workspaceRegistry.updateWorkspaceLocationAsync(id, validation.realPath);
			if (!updated) { json(res, 404, { error: "Workspace not found" }); return true; }
			const refreshed = await refreshActiveSessionCwdIfBound(id);
			if (!refreshed) return true; // 409 session_busy already sent (or client gone)
			json(res, 200, { workspace: updated, ...(migration ? { migration } : {}) });
		} catch (err) {
			logger.error({ err, workspaceId: id }, "failed to update workspace location");
			json(res, 400, { error: err instanceof Error ? err.message : "Failed to update workspace location" });
		}
		return true;
	}

	if (method === "POST" && url === "/api/workspaces/draft") {
		const body = await parseValidatedBody(req, res, WorkspaceDraftRequestSchema);
		if (!body) return true;
		if (!body.description || !body.description.trim() || body.description.length > 4000) {
			json(res, 400, { error: "A description of 1–4000 characters is required" });
			return true;
		}
		try {
			// Degrade gracefully when the remote skill library is temporarily unreachable
			// so draft generation still succeeds with locally installed skills.
			const [allWorkspaces, library] = await Promise.all([
				workspaceRegistry.listWorkspacesAsync(),
				ctx.listSkillLibrary().catch((err) => {
					logger.warn({ err }, "skill library unavailable during workspace draft generation; continuing with local skills");
					return [] as SkillLibraryItem[];
				}),
			]);
			const workspaces = allWorkspaces
				.filter((workspace) => !workspace.isTemp && !workspace.id.startsWith("channel-") && workspace.id !== body.workspaceId);
			const localSkills = getLoadedSkills().skills;
			const localNames = new Set(localSkills.map(({ name }) => name));
			const libraryByName = new Map(library.filter(({ installed, name }) => !installed && !localNames.has(name))
				.map((skill) => [skill.name, skill]));
			const draft = await proposeWorkspaceDraft(body.description, [...localSkills, ...libraryByName.values()], workspaces, completePromptOnce);
			json(res, 200, {
				...draft,
				// Only loaded skills can be preselected. Library suggestions still need the user to import them.
				skillNames: draft.skillNames.filter((name) => localNames.has(name)),
				librarySkills: draft.skillNames.flatMap((name) => libraryByName.get(name) ?? []),
				alternativeSkills: draft.alternativeSkills.map(({ name, description, category }) => ({
					name, description, category, installed: localNames.has(name),
				})),
			});
		} catch (err) {
			const reason = err instanceof Error ? err.message.slice(0, 120) : "unknown";
			logger.warn({ err, reason }, "workspace draft generation failed");
			json(res, 503, { error: "Workspace draft generation is unavailable", reason });
		}
		return true;
	}

	if (method === "GET" && url === "/api/workspaces") {
		const sessionDir = join(dataDir, "sessions");
		let allSessionIds: string[] = [];
		try {
			allSessionIds = (await readdir(sessionDir)).filter((f) => f.endsWith(".jsonl"));
		} catch { /* sessions directory may not exist yet */ }
		const workspaces = workspaceRegistry.listWorkspaces(allSessionIds);
		const enriched = await Promise.all(workspaces.map(async (ws) => {
			if (ws.isTemp || ws.id.startsWith("channel-")) return ws;
			const skillsRoot = await safeWorkspacePath(ws.id, WORKSPACE_PRIVATE_SKILLS_DIR);
			const privateSkillNames = skillsRoot ? await readPrivateSkillNames(skillsRoot) : [];
			return privateSkillNames.length ? { ...ws, privateSkillNames } : ws;
		}));
		json(res, 200, enriched);
		return true;
	}

	if (method === "POST" && url === "/api/workspaces") {
		const body = await parseValidatedBody(req, res, CreateWorkspaceRequestSchema);
		if (!body) return true;
		const name = body.name;
		const isTemp = Boolean(body.isTemp);
		try {
			const settings = readWorkspaceConfiguration(body);
			let validatedExternalPath: string | undefined;
			if (body.externalPath !== undefined) {
				if (isTemp) {
					json(res, 400, { error: "Temporary workspace cannot bind an external directory" });
					return true;
				}
				const validation = await validateExternalWorkspaceDirAsync(body.externalPath, await collectForbiddenRootsAsync());
				if (!validation.ok) {
					json(res, 400, { error: validation.reason });
					return true;
				}
				if (!desktopDirectoryGrantStore.hasValidGrant(body.grantToken, validation.realPath)) {
					json(res, 403, { error: "Directory selection expired or unauthorized; please re-select the folder" });
					return true;
				}
				validatedExternalPath = validation.realPath;
			}
			const ws = workspaceRegistry.createWorkspace({
				...settings,
				name,
				isTemp,
				...(validatedExternalPath ? { externalPath: validatedExternalPath } : {}),
			});
			// Consume grant only after createWorkspace succeeds so validation errors
			// (e.g. invalid linkedWorkspaceIds) do not force re-picking the folder.
			if (validatedExternalPath) {
				desktopDirectoryGrantStore.consumeGrant(body.grantToken, validatedExternalPath);
			}
			json(res, 201, ws);
		} catch (err) {
			logger.error({ err }, "failed to create workspace");
			json(res, 400, { error: err instanceof Error ? err.message : "Failed to create workspace" });
		}
		return true;
	}

	// Import a workspace from a zip archive (e.g. an exported preset workspace
	// bundle): extracts the archive and seeds a fresh workspace with its files.
	if (method === "POST" && url.split("?")[0] === "/api/workspaces/import") {
		if (isBinaryUploadRequest(req)) {
			const params = new URL(url, "http://localhost").searchParams;
			const fileName = (params.get("fileName") ?? "").trim();
			const name = params.get("name")?.trim() || undefined;
			if (!fileName) { rejectBinaryUpload(req, res, 400, { error: "Missing fileName" }); return true; }
			if (extname(fileName).toLowerCase() !== ".zip") {
				rejectBinaryUpload(req, res, 400, { error: "Only .zip workspace archives are supported" });
				return true;
			}
			const streamed = await streamBodyToTempFile(req, {
				maxBytes: UPLOAD_MAX_BINARY_BYTES,
				prefix: "inno-ws-import-",
			});
			try {
				if (streamed.size === 0) { json(res, 400, { error: "Empty archive upload" }); return true; }
				const ws = await importWorkspaceZip(fileName, await readFile(streamed.tempPath), name);
				json(res, 201, ws);
			} catch (err) {
				logger.error({ err }, "failed to import workspace archive");
				json(res, 400, { error: err instanceof Error ? err.message : "Failed to import workspace archive" });
			} finally {
				await streamed.cleanup();
			}
			return true;
		}
		const body = (await readBody(req)) as Record<string, unknown>;
		const fileName = typeof body.fileName === "string" ? body.fileName : "";
		const dataBase64 = typeof body.dataBase64 === "string" ? body.dataBase64 : "";
		const name = typeof body.name === "string" ? body.name : undefined;
		if (!fileName || !dataBase64) { json(res, 400, { error: "Missing fileName or dataBase64" }); return true; }
		if (extname(fileName).toLowerCase() !== ".zip") {
			json(res, 400, { error: "Only .zip workspace archives are supported" });
			return true;
		}
		try {
			const ws = await importWorkspaceZip(fileName, Buffer.from(dataBase64, "base64"), name);
			json(res, 201, ws);
		} catch (err) {
			logger.error({ err }, "failed to import workspace archive");
			json(res, 400, { error: err instanceof Error ? err.message : "Failed to import workspace archive" });
		}
		return true;
	}

	const workspacePatchMatch = matchRoute("PATCH", method, url, "/api/workspaces/:id");
	if (workspacePatchMatch) {
		const body = (await readBody(req)) as Record<string, unknown>;
		try {
			const settings = readWorkspaceConfiguration(body);
			const name = body.name;
			if (name !== undefined && (typeof name !== "string" || !name.trim())) throw new Error("Missing name");
			if (name === undefined && Object.keys(settings).length === 0) throw new Error("Missing workspace changes");
			const updated = workspaceRegistry.updateWorkspace(decodeURIComponent(workspacePatchMatch.id), { ...settings, name });
			if (!updated) { json(res, 404, { error: "Workspace not found" }); return true; }
			json(res, 200, updated);
		} catch (error) {
			json(res, 400, { error: error instanceof Error ? error.message : "Invalid workspace configuration" });
		}
		return true;
	}

	const workspaceDeleteMatch = matchRoute("DELETE", method, url.split("?")[0], "/api/workspaces/:id");
	if (workspaceDeleteMatch) {
		const id = decodeURIComponent(workspaceDeleteMatch.id);
		if (streamRegistry.getActiveForWorkspace(id)) {
			json(res, 409, { error: "Cannot delete a workspace with an active chat turn" });
			return true;
		}
		if (id === TEMP_WORKSPACE_ID) {
			json(res, 400, { error: "Cannot delete the shared tmp workspace" });
			return true;
		}
		const existing = await workspaceRegistry.getWorkspaceAsync(id);
		if (!existing) { json(res, 404, { error: "Workspace not found" }); return true; }
		const isExternal = Boolean(existing.externalPath);
		const params = new URL(url, "http://localhost").searchParams;
		const removeFiles = !isExternal && (params.get("removeFiles") === "1" || params.get("removeFiles") === "true");
		const ok = await workspaceRegistry.deleteWorkspaceAsync(id, { removeFiles });
		if (!ok) { json(res, 404, { error: "Workspace not found" }); return true; }
		json(res, 200, { id, deleted: true, removedFiles: removeFiles, ...(isExternal ? { unboundExternal: true } : {}) });
		return true;
	}

	// --- Session ↔ workspace binding ---
	const sessionWorkspaceSwitchPreviewMatch = matchRoute("GET", method, url, "/api/sessions/:id/workspace/switch-preview");
	if (sessionWorkspaceSwitchPreviewMatch) {
		const sessionId = decodeURIComponent(sessionWorkspaceSwitchPreviewMatch.id);
		const sessionPath = await sessionPathForSwitch(sessionId);
		if (!sessionPath) return true;
		const targetWorkspaceId = new URL(url, "http://localhost").searchParams.get("targetWorkspaceId")?.trim() ?? "";
		if (!targetWorkspaceId) {
			json(res, 400, { error: "Missing targetWorkspaceId" });
			return true;
		}
		if (!isAvailableSwitchTarget(targetWorkspaceId)) return true;
		try {
			const preview = await buildWorkspaceSwitchPreview({
				dataDir,
				sessionId,
				sessionPath,
				workspaceRegistry,
				targetWorkspaceId,
			});
			json(res, 200, preview);
		} catch (err) {
			json(res, 400, { error: err instanceof Error ? err.message : "Unable to preview workspace switch" });
		}
		return true;
	}

	const sessionWorkspaceSwitchMatch = matchRoute("POST", method, url, "/api/sessions/:id/workspace/switch");
	if (sessionWorkspaceSwitchMatch) {
		const sessionId = decodeURIComponent(sessionWorkspaceSwitchMatch.id);
		const sessionPath = await sessionPathForSwitch(sessionId);
		if (!sessionPath) return true;
		const body = (await readBody(req)) as Record<string, unknown>;
		const targetWorkspaceId = typeof body.targetWorkspaceId === "string" ? body.targetWorkspaceId.trim() : "";
		if (!targetWorkspaceId) {
			json(res, 400, { error: "targetWorkspaceId is required" });
			return true;
		}
		if (!body.fileActions || typeof body.fileActions !== "object" || Array.isArray(body.fileActions)) {
			json(res, 400, { error: "fileActions must be an object mapping relative paths to move|copy|none" });
			return true;
		}
		const entries = Object.entries(body.fileActions as Record<string, unknown>);
		if (entries.some(([path, action]) => !path.trim() || (action !== "move" && action !== "copy" && action !== "none"))) {
			json(res, 400, { error: "fileActions must contain only relative paths and move|copy|none actions" });
			return true;
		}
		const fileActions = Object.fromEntries(entries) as Record<string, WorkspaceSwitchFileAction>;
		const sourceWorkspaceId = workspaceRegistry.getSessionWorkspaceId(sessionId);
		if (sourceWorkspaceId === targetWorkspaceId) {
			json(res, 409, { error: "Session is already bound to this workspace" });
			return true;
		}
		if (!isAvailableSwitchTarget(targetWorkspaceId)) return true;
		const sourceRoot = workspaceRegistry.resolveWorkspaceDir(sourceWorkspaceId);
		const targetRoot = workspaceRegistry.resolveWorkspaceDir(targetWorkspaceId);
		if (!sourceRoot || !targetRoot) {
			json(res, 404, { error: "Workspace path is not available" });
			return true;
		}
		let preview;
		try {
			preview = await buildWorkspaceSwitchPreview({
				dataDir,
				sessionId,
				sessionPath,
				workspaceRegistry,
				targetWorkspaceId,
			});
		} catch (err) {
			json(res, 400, { error: err instanceof Error ? err.message : "Unable to validate workspace switch" });
			return true;
		}

		// Bind before touching any file. If the live agent cannot adopt the new
		// cwd, restore the old binding and leave both workspaces untouched.
		if (!workspaceRegistry.bindSession(sessionId, targetWorkspaceId)) {
			json(res, 404, { error: "Target workspace not found" });
			return true;
		}
		if (getCurrentSessionId() === sessionId) {
			releaseQueueFromQuestionBlockedTurn(sessionId);
			try {
				const applied = await runQueueOpWithTimeout(req, res, (signal) => {
					const currentPath = sessionFileFromId(join(dataDir, "sessions"), sessionId);
					if (!currentPath) throw new Error("Session not found");
					return applyWorkspaceCwd(currentPath, { signal });
				});
				if (applied === null) {
					workspaceRegistry.bindSession(sessionId, sourceWorkspaceId);
					return true;
				}
			} catch (err) {
				workspaceRegistry.bindSession(sessionId, sourceWorkspaceId);
				json(res, 500, { error: err instanceof Error ? err.message : "Failed to bind target workspace" });
				return true;
			}
		}

		const files = await transferWorkspaceFiles({ preview, sourceRoot, targetRoot, fileActions });
		json(res, 200, {
			switched: true,
			sessionId,
			sourceWorkspace: preview.sourceWorkspace,
			targetWorkspace: preview.targetWorkspace,
			files,
			statistics: workspaceSwitchStatistics(files),
			trackingIncomplete: preview.trackingIncomplete,
		});
		return true;
	}

	const sessionWorkspaceGetMatch = matchRoute("GET", method, url, "/api/sessions/:id/workspace");
	if (sessionWorkspaceGetMatch) {
		const sessionId = decodeURIComponent(sessionWorkspaceGetMatch.id);
		const workspaceId = workspaceRegistry.getSessionWorkspaceId(sessionId);
		const ws = workspaceRegistry.getWorkspace(workspaceId);
		json(res, 200, { sessionId, workspaceId, workspace: ws });
		return true;
	}

	const sessionWorkspacePutMatch = matchRoute("PUT", method, url, "/api/sessions/:id/workspace");
	if (sessionWorkspacePutMatch) {
		const sessionId = decodeURIComponent(sessionWorkspacePutMatch.id);
		if (streamRegistry.hasActiveSessionWork(sessionId)) {
			json(res, 409, { error: "Cannot rebind a session with an active chat turn" });
			return true;
		}
		const body = (await readBody(req)) as Record<string, unknown>;
		const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
		if (!workspaceId) { json(res, 400, { error: "Missing workspaceId" }); return true; }
		const ok = workspaceRegistry.bindSession(sessionId, workspaceId);
		if (!ok) { json(res, 404, { error: "Workspace not found" }); return true; }
		// If the rebinding affects the currently active session, refresh agent cwd.
		if (getCurrentSessionId() === sessionId) {
			const sessionPath = sessionFileFromId(join(dataDir, "sessions"), sessionId);
			if (sessionPath) {
				releaseQueueFromQuestionBlockedTurn(sessionId);
				const applied = await runQueueOpWithTimeout(req, res, (signal) => applyWorkspaceCwd(sessionPath, { signal }));
				if (applied === null) return true; // 409 session_busy already sent (or client gone)
			}
		}
		json(res, 200, { sessionId, workspaceId });
		return true;
	}

	return false;
}
