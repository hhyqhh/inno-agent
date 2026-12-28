import type { Stats } from "node:fs";
import { access, readdir, readFile, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import { queueBusyResponse, type runQueueOpWithTimeout } from "../queue-guard.js";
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
	HttpError,
	isValidBase64,
	streamBodyToTempFile,
	UPLOAD_MAX_BINARY_BYTES,
	UPLOAD_MAX_BODY_BYTES,
} from "../http-helpers.js";
import {
	AuthorizeDirectoryRequestSchema,
	CreateWorkspaceRequestSchema,
	JsonObjectSchema,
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
import {
	requestBodyStream,
	honoJson,
	isBinaryUpload,
	parseHonoValidatedBody,
	rejectEarlyUpload,
	requireAgent,
	type HttpApp,
} from "../hono-helpers.js";
import { registerWorkspaceFileRoutes } from "./workspace-files.js";
import { registerWorkspacePreviewRoutes } from "./workspace-preview.js";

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
	sessionFileFromId: (sessionDir: string, id: string) => string | null | Promise<string | null>;
	releaseQueueFromQuestionBlockedTurn: (sessionId: string) => void;
	runQueueOpWithTimeout: typeof runQueueOpWithTimeout;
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

function workspaceIdFromQuery(id: string | undefined): string {
	return id && id.trim() ? id.trim() : TEMP_WORKSPACE_ID;
}

function workspaceIdFromBody(body: Record<string, unknown>): string {
	const id = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
	return id || TEMP_WORKSPACE_ID;
}

async function resolveWorkspacePath(root: string, userPath: string): Promise<string | null> {
	const normalizedPath = normalizeWorkspaceRelativePath(userPath);
	// A workspace path may have a harmless `./` prefix, but a leading `/`
	// (or a Windows drive prefix) is an absolute path and must not be turned
	// into a relative path by the API boundary.
	if (normalizedPath.startsWith("/") || /^[A-Za-z]:\//.test(normalizedPath)) return null;
	return resolveContainedPathAsync(root, normalizedPath);
}

export function registerWorkspacesRoutes(app: HttpApp, ctx: WorkspacesRouteContext) {
	const {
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
	const resolveWorkspaceRoot = (id: string) => ctx.workspaceRegistry.resolveWorkspaceDirByIdAsync(id);
	const safeWorkspacePath = async (workspaceId: string | null | undefined, userPath: string) => {
		const id = workspaceId ?? TEMP_WORKSPACE_ID;
		const root = await resolveWorkspaceRoot(id);
		return root ? resolveWorkspacePath(root, userPath) : null;
	};
	registerWorkspacePreviewRoutes(app, {
		dataDir,
		paths,
		resolveWorkspaceRoot,
		workspaceIdFromQuery,
		safeWorkspacePath,
		statOrNullAsync,
	});
	registerWorkspaceFileRoutes(app, {
		get workspaceRegistry() { return ctx.workspaceRegistry; },
		installSkillZip,
		installSkillMarkdown,
		scheduleSkillsReload,
		workspaceIdFromBody,
		safeWorkspacePath,
		resolveWorkspaceRoot,
		resolveWorkspacePath,
		pathExistsAsync,
	});

	app.post("/api/workspaces/import", async (c) => {
		if (isBinaryUpload(c)) {
			const fileName = (c.req.query("fileName") ?? "").trim();
			const name = c.req.query("name")?.trim() || undefined;
			if (!fileName) return rejectEarlyUpload(c, 400, { error: "Missing fileName" });
			if (extname(fileName).toLowerCase() !== ".zip") {
				return rejectEarlyUpload(c, 400, { error: "Only .zip workspace archives are supported" });
			}
			const streamed = await streamBodyToTempFile(requestBodyStream(c), {
				maxBytes: UPLOAD_MAX_BINARY_BYTES,
				prefix: "inno-ws-import-",
			});
			try {
				if (streamed.size === 0) return honoJson(c, 400, { error: "Empty archive upload" });
				const ws = await importWorkspaceZip(fileName, await readFile(streamed.tempPath), name);
				return honoJson(c, 201, ws);
			} catch (err) {
				logger.error({ err }, "failed to import workspace archive");
				return honoJson(c, 400, { error: err instanceof Error ? err.message : "Failed to import workspace archive" });
			} finally {
				await streamed.cleanup();
			}
		}
		const body = await parseHonoValidatedBody(c, JsonObjectSchema, { maxBytes: UPLOAD_MAX_BODY_BYTES });
		const fileName = typeof body.fileName === "string" ? body.fileName : "";
		const dataBase64 = typeof body.dataBase64 === "string" ? body.dataBase64 : "";
		const name = typeof body.name === "string" ? body.name : undefined;
		if (!fileName || !dataBase64) return honoJson(c, 400, { error: "Missing fileName or dataBase64" });
		if (!isValidBase64(dataBase64)) return honoJson(c, 400, { error: "Invalid base64 content" });
		if (extname(fileName).toLowerCase() !== ".zip") {
			return honoJson(c, 400, { error: "Only .zip workspace archives are supported" });
		}
		try {
			const ws = await importWorkspaceZip(fileName, Buffer.from(dataBase64, "base64"), name);
			return honoJson(c, 201, ws);
		} catch (err) {
			logger.error({ err }, "failed to import workspace archive");
			return honoJson(c, 400, { error: err instanceof Error ? err.message : "Failed to import workspace archive" });
		}
	});

	const sessionPathForSwitch = async (sessionId: string): Promise<string> => {
		const sessionPath = await sessionFileFromId(join(dataDir, "sessions"), sessionId);
		if (!sessionPath || !(await pathExistsAsync(sessionPath))) {
			throw new HttpError(404, "Session not found");
		}
		if (streamRegistry.hasActiveSessionWork(sessionId)) {
			throw new HttpError(409, "Cannot rebind a session with an active chat turn");
		}
		return sessionPath;
	};
	const assertAvailableSwitchTarget = async (workspaceId: string): Promise<void> => {
		if (isSwitchableWorkspace(await ctx.workspaceRegistry.getWorkspaceAsync(workspaceId))) return;
		throw new HttpError(404, "Target workspace not found or unavailable");
	};

	const collectForbiddenRootsAsync = async () => {
		const managedWorkspaceDirs: string[] = [];
		const workspaces = await ctx.workspaceRegistry.listWorkspacesAsync();
		for (const ws of workspaces) {
			if (!ws.externalPath && ws.relPath) {
				const dir = await ctx.workspaceRegistry.resolveWorkspaceDirAsync(ws);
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

	const refreshActiveSessionCwdIfBound = async (workspaceId: string, clientSignal: AbortSignal): Promise<boolean> => {
		const activeSessionId = getCurrentSessionId();
		if (!activeSessionId) return true;
		const boundWorkspaceId = await ctx.workspaceRegistry.getSessionWorkspaceIdAsync(activeSessionId);
		if (boundWorkspaceId !== workspaceId) return true;
		// applyWorkspaceCwd expects the session JSONL file path (not a workspace directory).
		const sessionPath = await sessionFileFromId(join(dataDir, "sessions"), activeSessionId);
		if (!sessionPath) return true;
		releaseQueueFromQuestionBlockedTurn(activeSessionId);
		const applied = await runQueueOpWithTimeout(clientSignal, (signal) => applyWorkspaceCwd(sessionPath, { signal }));
		return applied !== null;
	};

	app.get("/api/workspace/activity", async (c) => {
		const workspaceId = c.req.query("workspaceId")?.trim() || TEMP_WORKSPACE_ID;
		const workspaces = await ctx.workspaceRegistry.listWorkspacesAsync();
		if (!workspaces.some((workspace) => workspace.id === workspaceId)) return honoJson(c, 404, { error: "Workspace not found" });
		return honoJson(c, 200, await listWorkspaceWriteActivity(dataDir, workspaceId));
	});

	app.get("/api/workspace/file-location", async (c) => {
		const workspaceId = c.req.query("workspaceId")?.trim() || TEMP_WORKSPACE_ID;
		const requestedPath = c.req.query("path") ?? "";
		if (!requestedPath) return honoJson(c, 400, { error: "Missing path" });
		const workspace = (await ctx.workspaceRegistry.listWorkspacesAsync()).find((entry) => entry.id === workspaceId);
		if (!workspace) return honoJson(c, 404, { error: "Workspace not found" });
		const root = await ctx.workspaceRegistry.resolveWorkspaceDirAsync(workspace);
		const normalized = normalizeWorkspaceRelativePath(requestedPath);
		const fullPath = root && !normalized.startsWith("/") && !/^[A-Za-z]:/.test(normalized)
			? await resolveContainedPathAsync(root, normalized) : null;
		if (!fullPath) return honoJson(c, 403, { error: "Path outside workspace" });
		try {
			if (!(await stat(fullPath)).isFile()) return honoJson(c, 404, { error: "File not found" });
		} catch (error) {
			if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) {
				return honoJson(c, 404, { error: "File not found" });
			}
			throw error;
		}
		return honoJson(c, 200, { absolutePath: fullPath });
	});

	app.post("/api/workspaces/authorize-directory", async (c) => {
		if (!verifyDesktopGrantSecret(c.req.header("x-inno-desktop-grant-secret"), process.env.INNO_DESKTOP_GRANT_SECRET)) {
			return honoJson(c, 403, { error: "Directory authorization requires the desktop app" });
		}
		const body = await parseHonoValidatedBody(c, AuthorizeDirectoryRequestSchema);
		const validation = await validateExternalWorkspaceDirAsync(body.path, await collectForbiddenRootsAsync());
		if (!validation.ok) {
			return honoJson(c, 400, { error: validation.reason });
		}
		const grantToken = desktopDirectoryGrantStore.issueGrant(validation.realPath);
		return honoJson(c, 200, { path: validation.realPath, grantToken });
	});

	app.get("/api/workspaces/:id/location", async (c) => {
		const id = c.req.param("id");
		const ws = await ctx.workspaceRegistry.getWorkspaceAsync(id);
		if (!ws) return honoJson(c, 404, { error: "Workspace not found" });
		const absolutePath = await ctx.workspaceRegistry.resolveWorkspaceDirAsync(ws);
		if (!absolutePath) return honoJson(c, 404, { error: "Workspace directory is unavailable" });
		const hasFiles = await hasUserVisibleFilesAsync(absolutePath);
		return honoJson(c, 200, {
			id: ws.id,
			absolutePath,
			isExternal: Boolean(ws.externalPath),
			hasFiles,
		});
	});

	app.patch("/api/workspaces/:id/location", async (c) => {
		const id = c.req.param("id");
		if (streamRegistry.getActiveForWorkspace(id)) {
			return honoJson(c, 409, { error: "Cannot change workspace location while a chat turn is active" });
		}
		const body = await parseHonoValidatedBody(c, UpdateWorkspaceLocationRequestSchema);
		const existing = await ctx.workspaceRegistry.getWorkspaceAsync(id);
		if (!existing) return honoJson(c, 404, { error: "Workspace not found" });
		if (existing.isTemp || existing.id.startsWith("channel-")) {
			return honoJson(c, 400, { error: "Cannot change location of a temporary or channel workspace" });
		}
		try {
			if (body.externalPath === null) {
				const updated = await ctx.workspaceRegistry.updateWorkspaceLocationAsync(id, null);
				if (!updated) return honoJson(c, 404, { error: "Workspace not found" });
				const refreshed = await refreshActiveSessionCwdIfBound(id, c.req.raw.signal);
				if (!refreshed) return queueBusyResponse(c);
				return honoJson(c, 200, { workspace: updated });
			}
			const validation = await validateExternalWorkspaceDirAsync(body.externalPath, await collectForbiddenRootsAsync());
			if (!validation.ok) {
				return honoJson(c, 400, { error: validation.reason });
			}
			if (!desktopDirectoryGrantStore.consumeGrant(body.grantToken, validation.realPath)) {
				return honoJson(c, 403, { error: "Directory selection expired or unauthorized; please re-select the folder" });
			}
			let migration;
			// Optional file copy only applies when transitioning from a managed directory to an external folder.
			if (body.migrateFiles && !existing.externalPath) {
				const sourceDir = await ctx.workspaceRegistry.resolveWorkspaceDirAsync(existing);
				if (sourceDir) {
					migration = await copyManagedWorkspaceFilesAsync(sourceDir, validation.realPath);
				}
			}
			const updated = await ctx.workspaceRegistry.updateWorkspaceLocationAsync(id, validation.realPath);
			if (!updated) return honoJson(c, 404, { error: "Workspace not found" });
			const refreshed = await refreshActiveSessionCwdIfBound(id, c.req.raw.signal);
			if (!refreshed) return queueBusyResponse(c);
			return honoJson(c, 200, { workspace: updated, ...(migration ? { migration } : {}) });
		} catch (err) {
			logger.error({ err, workspaceId: id }, "failed to update workspace location");
			return honoJson(c, 400, { error: err instanceof Error ? err.message : "Failed to update workspace location" });
		}
	});

	app.post("/api/workspaces/draft", requireAgent, async (c) => {
		const body = await parseHonoValidatedBody(c, WorkspaceDraftRequestSchema);
		if (!body.description || !body.description.trim() || body.description.length > 4000) {
			return honoJson(c, 400, { error: "A description of 1–4000 characters is required" });
		}
		try {
			// Degrade gracefully when the remote skill library is temporarily unreachable
			// so draft generation still succeeds with locally installed skills.
			const [allWorkspaces, library] = await Promise.all([
				ctx.workspaceRegistry.listWorkspacesAsync(),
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
			return honoJson(c, 200, {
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
			return honoJson(c, 503, { error: "Workspace draft generation is unavailable", reason });
		}
	});

	app.get("/api/workspaces", async (c) => {
		const sessionDir = join(dataDir, "sessions");
		let allSessionIds: string[] = [];
		try {
			allSessionIds = (await readdir(sessionDir)).filter((f) => f.endsWith(".jsonl"));
		} catch { /* sessions directory may not exist yet */ }
		const workspaces = await ctx.workspaceRegistry.listWorkspacesAsync(allSessionIds);
		const enriched = await Promise.all(workspaces.map(async (ws) => {
			if (ws.isTemp || ws.id.startsWith("channel-")) return ws;
			const root = await ctx.workspaceRegistry.resolveWorkspaceDirAsync(ws);
			const skillsRoot = root ? await resolveWorkspacePath(root, WORKSPACE_PRIVATE_SKILLS_DIR) : null;
			const privateSkillNames = skillsRoot ? await readPrivateSkillNames(skillsRoot) : [];
			return privateSkillNames.length ? { ...ws, privateSkillNames } : ws;
		}));
		return honoJson(c, 200, enriched);
	});

	app.post("/api/workspaces", async (c) => {
		const body = await parseHonoValidatedBody(c, CreateWorkspaceRequestSchema);
		const name = body.name;
		const isTemp = Boolean(body.isTemp);
		try {
			const settings = readWorkspaceConfiguration(body);
			let validatedExternalPath: string | undefined;
			if (body.externalPath !== undefined) {
				if (isTemp) {
					return honoJson(c, 400, { error: "Temporary workspace cannot bind an external directory" });
				}
				const validation = await validateExternalWorkspaceDirAsync(body.externalPath, await collectForbiddenRootsAsync());
				if (!validation.ok) {
					return honoJson(c, 400, { error: validation.reason });
				}
				if (!desktopDirectoryGrantStore.hasValidGrant(body.grantToken, validation.realPath)) {
					return honoJson(c, 403, { error: "Directory selection expired or unauthorized; please re-select the folder" });
				}
				validatedExternalPath = validation.realPath;
			}
			const ws = ctx.workspaceRegistry.createWorkspace({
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
			return honoJson(c, 201, ws);
		} catch (err) {
			logger.error({ err }, "failed to create workspace");
			return honoJson(c, 400, { error: err instanceof Error ? err.message : "Failed to create workspace" });
		}
	});

	// Import a workspace from a zip archive (e.g. an exported preset workspace
	// bundle): extracts the archive and seeds a fresh workspace with its files.
	app.patch("/api/workspaces/:id", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		try {
			const settings = readWorkspaceConfiguration(body);
			const name = body.name;
			if (name !== undefined && (typeof name !== "string" || !name.trim())) throw new Error("Missing name");
			if (name === undefined && Object.keys(settings).length === 0) throw new Error("Missing workspace changes");
			const updated = ctx.workspaceRegistry.updateWorkspace(c.req.param("id"), { ...settings, name });
			if (!updated) return honoJson(c, 404, { error: "Workspace not found" });
			return honoJson(c, 200, updated);
		} catch (error) {
			return honoJson(c, 400, { error: error instanceof Error ? error.message : "Invalid workspace configuration" });
		}
	});

	app.delete("/api/workspaces/:id", async (c) => {
		const id = c.req.param("id");
		if (streamRegistry.getActiveForWorkspace(id)) {
			return honoJson(c, 409, { error: "Cannot delete a workspace with an active chat turn" });
		}
		if (id === TEMP_WORKSPACE_ID) {
			return honoJson(c, 400, { error: "Cannot delete the shared tmp workspace" });
		}
		const existing = await ctx.workspaceRegistry.getWorkspaceAsync(id);
		if (!existing) return honoJson(c, 404, { error: "Workspace not found" });
		const isExternal = Boolean(existing.externalPath);
		const requested = c.req.query("removeFiles");
		const removeFiles = !isExternal && (requested === "1" || requested === "true");
		const ok = await ctx.workspaceRegistry.deleteWorkspaceAsync(id, { removeFiles });
		if (!ok) return honoJson(c, 404, { error: "Workspace not found" });
		return honoJson(c, 200, { id, deleted: true, removedFiles: removeFiles, ...(isExternal ? { unboundExternal: true } : {}) });
	});

	// --- Session ↔ workspace binding ---
	app.get("/api/sessions/:id/workspace/switch-preview", async (c) => {
		const sessionId = c.req.param("id");
		const sessionPath = await sessionPathForSwitch(sessionId);
		const targetWorkspaceId = c.req.query("targetWorkspaceId")?.trim() ?? "";
		if (!targetWorkspaceId) {
			return honoJson(c, 400, { error: "Missing targetWorkspaceId" });
		}
		await assertAvailableSwitchTarget(targetWorkspaceId);
		try {
			const preview = await buildWorkspaceSwitchPreview({
				dataDir,
				sessionId,
				sessionPath,
				workspaceRegistry: ctx.workspaceRegistry,
				targetWorkspaceId,
			});
			return honoJson(c, 200, preview);
		} catch (err) {
			return honoJson(c, 400, { error: err instanceof Error ? err.message : "Unable to preview workspace switch" });
		}
	});

	app.post("/api/sessions/:id/workspace/switch", async (c) => {
		const sessionId = c.req.param("id");
		const sessionPath = await sessionPathForSwitch(sessionId);
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const targetWorkspaceId = typeof body.targetWorkspaceId === "string" ? body.targetWorkspaceId.trim() : "";
		if (!targetWorkspaceId) {
			return honoJson(c, 400, { error: "targetWorkspaceId is required" });
		}
		if (!body.fileActions || typeof body.fileActions !== "object" || Array.isArray(body.fileActions)) {
			return honoJson(c, 400, { error: "fileActions must be an object mapping relative paths to move|copy|none" });
		}
		const entries = Object.entries(body.fileActions as Record<string, unknown>);
		if (entries.some(([path, action]) => !path.trim() || (action !== "move" && action !== "copy" && action !== "none"))) {
			return honoJson(c, 400, { error: "fileActions must contain only relative paths and move|copy|none actions" });
		}
		const fileActions = Object.fromEntries(entries) as Record<string, WorkspaceSwitchFileAction>;
		const sourceWorkspaceId = await ctx.workspaceRegistry.getSessionWorkspaceIdAsync(sessionId);
		if (sourceWorkspaceId === targetWorkspaceId) {
			return honoJson(c, 409, { error: "Session is already bound to this workspace" });
		}
		await assertAvailableSwitchTarget(targetWorkspaceId);
		const [sourceRoot, targetRoot] = await Promise.all([resolveWorkspaceRoot(sourceWorkspaceId), resolveWorkspaceRoot(targetWorkspaceId)]);
		if (!sourceRoot || !targetRoot) {
			return honoJson(c, 404, { error: "Workspace path is not available" });
		}
		let preview;
		try {
			preview = await buildWorkspaceSwitchPreview({
				dataDir,
				sessionId,
				sessionPath,
				workspaceRegistry: ctx.workspaceRegistry,
				targetWorkspaceId,
			});
		} catch (err) {
			return honoJson(c, 400, { error: err instanceof Error ? err.message : "Unable to validate workspace switch" });
		}

		// Bind before touching any file. If the live agent cannot adopt the new
		// cwd, restore the old binding and leave both workspaces untouched.
		if (!ctx.workspaceRegistry.bindSession(sessionId, targetWorkspaceId)) {
			return honoJson(c, 404, { error: "Target workspace not found" });
		}
		if (getCurrentSessionId() === sessionId) {
			releaseQueueFromQuestionBlockedTurn(sessionId);
			try {
				const applied = await runQueueOpWithTimeout(c.req.raw.signal, async (signal) => {
					const currentPath = await sessionFileFromId(join(dataDir, "sessions"), sessionId);
					if (!currentPath) throw new Error("Session not found");
					return applyWorkspaceCwd(currentPath, { signal });
				});
				if (applied === null) {
					ctx.workspaceRegistry.bindSession(sessionId, sourceWorkspaceId);
					return queueBusyResponse(c);
				}
			} catch (err) {
				ctx.workspaceRegistry.bindSession(sessionId, sourceWorkspaceId);
				return honoJson(c, 500, { error: err instanceof Error ? err.message : "Failed to bind target workspace" });
			}
		}

		const files = await transferWorkspaceFiles({ preview, sourceRoot, targetRoot, fileActions });
		return honoJson(c, 200, {
			switched: true,
			sessionId,
			sourceWorkspace: preview.sourceWorkspace,
			targetWorkspace: preview.targetWorkspace,
			files,
			statistics: workspaceSwitchStatistics(files),
			trackingIncomplete: preview.trackingIncomplete,
		});
	});

	app.get("/api/sessions/:id/workspace", async (c) => {
		const sessionId = c.req.param("id");
		const workspaceId = await ctx.workspaceRegistry.getSessionWorkspaceIdAsync(sessionId);
		const ws = await ctx.workspaceRegistry.getWorkspaceAsync(workspaceId);
		return honoJson(c, 200, { sessionId, workspaceId, workspace: ws });
	});

	app.put("/api/sessions/:id/workspace", async (c) => {
		const sessionId = c.req.param("id");
		if (streamRegistry.hasActiveSessionWork(sessionId)) {
			return honoJson(c, 409, { error: "Cannot rebind a session with an active chat turn" });
		}
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
		if (!workspaceId) return honoJson(c, 400, { error: "Missing workspaceId" });
		const ok = ctx.workspaceRegistry.bindSession(sessionId, workspaceId);
		if (!ok) return honoJson(c, 404, { error: "Workspace not found" });
		// If the rebinding affects the currently active session, refresh agent cwd.
		if (getCurrentSessionId() === sessionId) {
			const sessionPath = await sessionFileFromId(join(dataDir, "sessions"), sessionId);
			if (sessionPath) {
				releaseQueueFromQuestionBlockedTurn(sessionId);
				const applied = await runQueueOpWithTimeout(c.req.raw.signal, (signal) => applyWorkspaceCwd(sessionPath, { signal }));
				if (applied === null) return queueBusyResponse(c);
			}
		}
		return honoJson(c, 200, { sessionId, workspaceId });
	});
}
