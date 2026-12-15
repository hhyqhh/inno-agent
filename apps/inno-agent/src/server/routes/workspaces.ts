import { createHash, randomUUID } from "node:crypto";
import { createReadStream, constants as fsConstants, type Stats } from "node:fs";
import { access, copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import { basename, dirname, extname, join, resolve } from "node:path";
import { applyWorkspaceCwd, completePromptOnce, getCurrentSessionId, getLoadedSkills } from "../../agent/pi-runner.js";
import { streamRegistry } from "../../chat/stream-registry.js";
import type { SkillLibraryItem } from "../../content-source/types.js";
import { logger } from "../../logger.js";
import { convertPptxToSvg, MAX_PPTX_BYTES } from "../../office/pptx-svg.js";
import { getWordPdfPreview, WordPreviewError } from "../../office/word-preview.js";
import { getFileExcerptAsync } from "../../utils/file-excerpt.js";
import type { RuntimePaths } from "../../runtime.js";
import { readWorkspaceConfiguration, proposeWorkspaceDraft } from "../../workspace/workspace-draft.js";
import {
	readPrivateSkillNames,
	readWorkspaceTree,
	serializeFileSave,
	WORKSPACE_PRIVATE_SKILLS_DIR,
	workspaceRelativePath,
	workspaceSkillNode,
	zipDirectory,
} from "../../workspace/workspace-fs.js";
import {
	ContainedFileEscapeError,
	openContainedFileAsync,
	readContainedFileAsync,
	resolveContainedPathAsync,
} from "../../utils/path-safety.js";
import { TEMP_WORKSPACE_ID, type WorkspaceMeta, type WorkspaceRegistry } from "../../workspace/workspace-registry.js";
import {
	contentDispositionAttachment,
	contentTypeForWorkspaceFile,
	officeFormat,
	rawFileHeaders,
	workspaceFileKind,
	normalizeWorkspaceRelativePath,
} from "../../utils/file-helpers.js";
import {
	buildWorkspaceSwitchPreview,
	isSwitchableWorkspace,
	transferWorkspaceFiles,
	workspaceSwitchStatistics,
	type WorkspaceSwitchFileAction,
} from "../workspace-switch.js";
import { servePdf } from "../pdf-response.js";
import { listWorkspaceWriteActivity } from "../workspace-activity-store.js";
import {
	isBinaryUploadRequest,
	json,
	matchRoute,
	parseValidatedBody,
	readBody,
	rejectBinaryUpload,
	streamBodyToTempFile,
	UPLOAD_MAX_BINARY_BYTES,
	UPLOAD_MAX_BODY_BYTES,
	type StreamedTempFile,
} from "../http-helpers.js";
import {
	CreateWorkspaceRequestSchema,
	WorkspaceCreateItemSchema,
	WorkspaceDeleteItemSchema,
	WorkspaceDraftRequestSchema,
	WorkspaceMoveItemSchema,
	WorkspaceRenameItemSchema,
} from "../route-schemas.js";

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
	} catch (err) {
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

	// --- Workspace API ---
	if (method === "GET" && url.split("?")[0] === "/api/workspace/tree") {
		const wsId = workspaceIdFromQuery(url);
		const root = workspaceRegistry.resolveWorkspaceDir(wsId);
		if (!root) { json(res, 404, { error: "Workspace not found" }); return true; }
		await mkdir(root, { recursive: true });
		const rootStat = await stat(root);
		json(res, 200, {
			root,
			workspaceId: wsId,
			name: basename(root),
			path: "",
			type: "directory",
			size: rootStat.size,
			updatedAt: rootStat.mtime.toISOString(),
			children: await readWorkspaceTree(root, root),
		});
		return true;
	}

	if (method === "GET" && url.startsWith("/api/workspace/file?")) {
		const params = new URL(url, "http://localhost").searchParams;
		const requestedPath = params.get("path") ?? "";
		const wsId = workspaceIdFromQuery(url);
		const root = workspaceRegistry.resolveWorkspaceDir(wsId);
		if (!root) { json(res, 404, { error: "Workspace not found" }); return true; }
		const filePath = await safeWorkspacePath(wsId, requestedPath);
		const fileStat = filePath ? await statOrNullAsync(filePath) : null;
		if (!filePath || !fileStat || !fileStat.isFile()) {
			json(res, 404, { error: "Workspace file not found" });
			return true;
		}
		const kind = workspaceFileKind(filePath);
		const contentType = contentTypeForWorkspaceFile(filePath);
		const forceText = params.get("forceText") === "1";
		if (!forceText && (kind === "binary" || kind === "pdf" || kind === "image" || kind === "office")) {
			const relPath = workspaceRelativePath(root, filePath);
			const rawUrl = `/api/workspace/raw?workspaceId=${encodeURIComponent(wsId)}&path=${encodeURIComponent(relPath)}`;
			const format = kind === "office" ? officeFormat(filePath) : undefined;
			// Word uses fixed-page PDF previews; HTML reflow changed its print layout.
			let previewUrl: string | undefined;
			let pdfPreviewUrl: string | undefined;
			if (format === "pptx") {
				previewUrl = `/api/workspace/pptx-preview?workspaceId=${encodeURIComponent(wsId)}&path=${encodeURIComponent(relPath)}`;
				pdfPreviewUrl = `/api/workspace/word-preview?workspaceId=${encodeURIComponent(wsId)}&path=${encodeURIComponent(relPath)}`;
			} else if (format === "doc" || format === "docx") {
				previewUrl = `/api/workspace/word-preview?workspaceId=${encodeURIComponent(wsId)}&path=${encodeURIComponent(relPath)}`;
			}
			json(res, 200, {
				path: relPath,
				name: basename(filePath),
				kind,
				format,
				mimeType: contentType,
				size: fileStat.size,
				updatedAt: fileStat.mtime.toISOString(),
				url: rawUrl,
				previewUrl,
				pdfPreviewUrl,
			});
			return true;
		}
		if (fileStat.size > 1024 * 1024) {
			json(res, 413, { error: "File is too large to preview as text" });
			return true;
		}
		const normalized = normalizeWorkspaceRelativePath(requestedPath);
		const textContent = await readContainedFileAsync(root, normalized, { encoding: "utf-8" });
		json(res, 200, {
			path: workspaceRelativePath(root, filePath),
			name: basename(filePath),
			kind: forceText ? "text" : kind,
			mimeType: forceText ? "text/plain; charset=utf-8" : contentType,
			size: fileStat.size,
			updatedAt: fileStat.mtime.toISOString(),
			content: textContent,
		});
		return true;
	}

	if ((method === "GET" || method === "HEAD") && url.startsWith("/api/workspace/raw?")) {
		const params = new URL(url, "http://localhost").searchParams;
		const requestedPath = params.get("path") ?? "";
		const wantsDownload = params.get("download") === "1";
		const wsId = workspaceIdFromQuery(url);
		const root = workspaceRegistry.resolveWorkspaceDir(wsId);
		const filePath = await safeWorkspacePath(wsId, requestedPath);
		const fileStat = filePath ? await statOrNullAsync(filePath) : null;
		if (!root || !filePath || !fileStat || !fileStat.isFile()) {
			json(res, 404, { error: "Workspace file not found" });
			return true;
		}
		const content = method === "GET"
			? await readContainedFileAsync(root, normalizeWorkspaceRelativePath(requestedPath))
			: undefined;
		const headers = rawFileHeaders(
			filePath,
			contentTypeForWorkspaceFile(filePath),
			content ? content.length : fileStat.size,
			{ wantsDownload, cacheControl: "no-store" },
		);
		res.writeHead(200, headers);
		res.end(content);
		return true;
	}

	// Download a directory as a zip archive.
	if ((method === "GET" || method === "HEAD") && url.startsWith("/api/workspace/download-folder?")) {
		const params = new URL(url, "http://localhost").searchParams;
		const requestedPath = params.get("path") ?? "";
		const wsId = workspaceIdFromQuery(url);
		const root = workspaceRegistry.resolveWorkspaceDir(wsId);
		if (!root) { json(res, 404, { error: "Workspace not found" }); return true; }
		// Empty path → zip the whole workspace root.
		const dirPath = requestedPath ? await safeWorkspacePath(wsId, requestedPath) : root;
		const dirStat = dirPath ? await statOrNullAsync(dirPath) : null;
		if (!dirPath || !dirStat || !dirStat.isDirectory()) {
			json(res, 404, { error: "Workspace folder not found" });
			return true;
		}
		const archiveName = `${basename(dirPath) || basename(root) || "workspace"}.zip`;
		if (method === "HEAD") {
			res.writeHead(200, {
				"Content-Type": "application/zip",
				"Content-Disposition": contentDispositionAttachment(archiveName),
				"Cache-Control": "no-store",
			});
			res.end();
			return true;
		}
		try {
			const zipData = await zipDirectory(dirPath);
			res.writeHead(200, {
				"Content-Type": "application/zip",
				"Content-Length": zipData.length,
				"Content-Disposition": contentDispositionAttachment(archiveName),
				"Cache-Control": "no-store",
			});
			res.end(zipData);
		} catch (err) {
			logger.error({ err }, "failed to create zip archive");
			json(res, 500, { error: err instanceof Error ? err.message : "Failed to create zip archive" });
		}
		return true;
	}

	if ((method === "GET" || method === "HEAD") && url.startsWith("/api/workspace/word-preview?")) {
		const params = new URL(url, "http://localhost").searchParams;
		const root = workspaceRegistry.resolveWorkspaceDir(workspaceIdFromQuery(url));
		if (!root) { json(res, 404, { error: "Workspace not found" }); return true; }
		try {
			const pdf = await getWordPdfPreview(ctx.dataDir, root, params.get("path") ?? "");
			if (!res.destroyed) {
				if (params.get("metadata") === "1") {
					params.delete("metadata");
					params.set("v", pdf.etag.replaceAll('"', ""));
					json(res, 200, { url: `/api/workspace/word-preview?${params}`, size: pdf.size });
				} else await servePdf(req, res, pdf, method === "HEAD");
			}
		} catch (error) {
			if (!res.destroyed && !res.headersSent) {
				const failure = error instanceof WordPreviewError ? error : new WordPreviewError("WORD_PREVIEW_FAILED", 422, "Unable to preview this Word document.");
				json(res, failure.status, { error: failure.message, code: failure.code });
			}
		}
		return true;
	}

	// Lightweight opening excerpt for start-page inspector (text/code + docx/pptx/xlsx;
	// pure Node async partial reads, no LibreOffice or whole-file loads).
	if (method === "GET" && url.startsWith("/api/workspace/file-excerpt?")) {
		const params = new URL(url, "http://localhost").searchParams;
		const requestedPath = params.get("path") ?? "";
		const wsId = workspaceIdFromQuery(url);
		const filePath = await safeWorkspacePath(wsId, requestedPath);
		if (!filePath) {
			json(res, 404, { error: "Workspace file not found" });
			return true;
		}
		try {
			const info = await stat(filePath);
			if (!info.isFile()) {
				json(res, 404, { error: "Workspace file not found" });
				return true;
			}
			const excerpt = await getFileExcerptAsync(filePath);
			json(res, 200, excerpt);
		} catch (err) {
			if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
				json(res, 404, { error: "Workspace file not found" });
			} else {
				logger.warn({ err }, "failed to extract file excerpt");
				json(res, 200, { supported: false, excerpt: "" });
			}
		}
		return true;
	}

	// Extract text from office documents (docx/xlsx/pptx) for in-browser preview.
	if (method === "GET" && url.startsWith("/api/workspace/office-preview?")) {
		const params = new URL(url, "http://localhost").searchParams;
		const requestedPath = params.get("path") ?? "";
		const wsId = workspaceIdFromQuery(url);
		const filePath = await safeWorkspacePath(wsId, requestedPath);
		const fileStat = filePath ? await statOrNullAsync(filePath) : null;
		if (!filePath || !fileStat || !fileStat.isFile()) {
			json(res, 404, { error: "Workspace file not found" });
			return true;
		}
		try {
			const { parseDocument } = await import("../../utils/document-parser.js");
			const parsed = await parseDocument(filePath);
			json(res, 200, {
				name: basename(filePath),
				pageCount: parsed.pageCount,
				text: parsed.text,
				pages: parsed.pages,
			});
		} catch (err) {
			logger.warn({ err }, "failed to parse office document");
			json(res, 422, { error: err instanceof Error ? err.message : "Failed to parse document" });
		}
		return true;
	}

	// Render a .pptx as per-slide SVG via the vendored Python converter.
	if (method === "GET" && url.startsWith("/api/workspace/pptx-preview?")) {
		const params = new URL(url, "http://localhost").searchParams;
		const requestedPath = params.get("path") ?? "";
		const wsId = workspaceIdFromQuery(url);
		const filePath = await safeWorkspacePath(wsId, requestedPath);
		const fileStat = filePath ? await statOrNullAsync(filePath) : null;
		if (!filePath || !fileStat || !fileStat.isFile()) {
			json(res, 404, { error: "Workspace file not found" });
			return true;
		}
		if (fileStat.size > MAX_PPTX_BYTES) {
			json(res, 413, { error: "Presentation is too large to preview" });
			return true;
		}
		try {
			const result = await convertPptxToSvg(paths.codeDir, filePath);
			json(res, 200, {
				name: basename(filePath),
				slideCount: result.slides.length,
				slides: result.slides,
				canvasPx: result.canvasPx,
			});
		} catch (err) {
			logger.warn({ err }, "failed to convert pptx to svg");
			json(res, 422, {
				error: err instanceof Error ? err.message : "Failed to render presentation",
				code: "PPTX_CONVERT_FAILED",
			});
		}
		return true;
	}

	// --- Workspace Mutations API ---

	if (method === "PUT" && url.split("?")[0] === "/api/workspace/file") {
		const binaryUpload = isBinaryUploadRequest(req);
		let wsId: string;
		let filePath: string;
		let contentBase64: string | null = null;
		let content = "";
		let createOnly = false;
		let expectedContentHash: unknown;
		let expectedUpdatedAt: unknown;
		let confirmOverwrite = false;
		let backupOriginal = true;

		if (binaryUpload) {
			const params = new URL(url, "http://localhost").searchParams;
			const rawWsId = params.get("workspaceId")?.trim();
			wsId = rawWsId || TEMP_WORKSPACE_ID;
			filePath = (params.get("path") ?? "").trim();
			createOnly = params.get("createOnly") === "1" || params.get("createOnly") === "true";
			expectedContentHash = params.get("expectedContentHash") ?? undefined;
			expectedUpdatedAt = params.get("expectedUpdatedAt") ?? undefined;
			confirmOverwrite = params.get("confirmOverwrite") === "1" || params.get("confirmOverwrite") === "true";
			backupOriginal = params.get("backupOriginal") !== "0" && params.get("backupOriginal") !== "false";
		} else {
			// contentBase64 writes carry office-editor exports; base64 inflates by
			// 4/3, so this endpoint shares the upload cap (192 MB wire ≈ 144 MB
			// binary) instead of the chat/CRUD default.
			const body = (await readBody(req, { maxBytes: UPLOAD_MAX_BODY_BYTES })) as Record<string, unknown>;
			wsId = workspaceIdFromBody(body);
			filePath = typeof body.path === "string" ? body.path.trim() : "";
			// Binary writes (WYSIWYG office editors) send base64; text edits send content.
			contentBase64 = typeof body.contentBase64 === "string" ? body.contentBase64 : null;
			content = typeof body.content === "string" ? body.content : "";
			createOnly = body.createOnly === true;
			expectedContentHash = body.expectedContentHash;
			expectedUpdatedAt = body.expectedUpdatedAt;
			confirmOverwrite = body.confirmOverwrite === true;
			backupOriginal = body.backupOriginal !== false;
		}
		const failEarly = (status: number, payload: unknown) => {
			if (binaryUpload) rejectBinaryUpload(req, res, status, payload);
			else json(res, status, payload);
		};
		if (!filePath) { failEarly(400, { error: "Missing path" }); return true; }
		// Large Office saves must not block streaming requests. Resolve the same
		// contained path as reads, validate base64 before opening without truncation.
		const meta = (await workspaceRegistry.listWorkspacesAsync()).find((workspace) => workspace.id === wsId);
		const root = meta ? await workspaceRegistry.resolveWorkspaceDirAsync(meta) : null;
		const normalized = normalizeWorkspaceRelativePath(filePath);
		const fullPath = root && !normalized.startsWith("/") && !/^[A-Za-z]:/.test(normalized)
			? await resolveContainedPathAsync(root, normalized) : null;
		if (!fullPath) { failEarly(403, { error: "Path outside workspace" }); return true; }
		if (contentBase64 !== null) {
			// Repeating a four-character regex group exhausted V8's stack on
			// valid 8 MB Office exports (HTTP 500). Scan characters without
			// grouped repetition, and check padding positions separately.
			const paddingStart = contentBase64.indexOf("=");
			const validPadding = paddingStart === -1 || paddingStart === contentBase64.length - 1
				|| (paddingStart === contentBase64.length - 2 && contentBase64.endsWith("=="));
			if (contentBase64.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(contentBase64) || !validPadding) {
				json(res, 400, { error: "Invalid base64 content" }); return true;
			}
		}
		if (expectedContentHash !== undefined && (typeof expectedContentHash !== "string" || !/^[a-f0-9]{64}$/.test(expectedContentHash))) {
			failEarly(400, { error: "Invalid source content hash" }); return true;
		}
		const isBinaryWrite = binaryUpload || contentBase64 !== null;
		const needsOfficeBackup = !createOnly && isBinaryWrite && [".xlsx", ".pptx"].includes(extname(fullPath).toLowerCase());
		if (needsOfficeBackup && !confirmOverwrite) {
			failEarly(409, { error: "Confirm before overwriting the original file", code: "OFFICE_OVERWRITE_CONFIRMATION_REQUIRED" }); return true;
		}
		let streamed: StreamedTempFile | null = null;
		if (binaryUpload) {
			streamed = await streamBodyToTempFile(req, {
				maxBytes: UPLOAD_MAX_BINARY_BYTES,
				computeSha256: true,
				prefix: "inno-save-",
			});
		}
		try {
			await serializeFileSave(fullPath, async () => {
				let output;
				try {
					const opened = await openContainedFileAsync(root!, normalized, createOnly ? "create" : "readwrite");
					output = opened.handle;
				} catch (error) {
					if (error instanceof ContainedFileEscapeError) { json(res, 403, { error: "Path outside workspace" }); return; }
					// Exclusive creation makes Save copy incapable of replacing an existing file,
					// including concurrent saves choosing the same destination.
					if (createOnly && (error as NodeJS.ErrnoException).code === "EEXIST") { json(res, 409, { error: "File already exists", code: "FILE_EXISTS" }); return; }
					if (["ENOENT", "EISDIR", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) { json(res, 404, { error: "File not found" }); return; }
					throw error;
				}
				try {
					const originalInfo = await output.stat();
					if (!originalInfo.isFile()) { json(res, 404, { error: "File not found" }); return; }
					// The preserving export is based on the imported source. A newer
					// external edit must be reloaded, not replaced by that old package.
					// Preview metadata can predate the bytes imported by an editor (also
					// after our own previous save). Compare those actual bytes, not mtime:
					// touching an unchanged file must not strand a valid Office draft.
					let contentChanged = false;
					if (!createOnly && typeof expectedContentHash === "string") {
						const hash = createHash("sha256");
						// An explicit position leaves the write handle's offset at zero.
						for await (const chunk of output.createReadStream({ start: 0, autoClose: false })) hash.update(chunk);
						contentChanged = hash.digest("hex") !== expectedContentHash;
					} else if (!createOnly && typeof expectedUpdatedAt === "string") {
						contentChanged = expectedUpdatedAt !== originalInfo.mtime.toISOString();
					}
					if (contentChanged) {
						json(res, 409, { error: "原文件已被其他操作修改，请保存副本或重新打开。 / Original changed; save a copy or reopen.", code: "FILE_CHANGED" }); return;
					}
					let backupPath: string | undefined;
					if (needsOfficeBackup && backupOriginal) {
						const extension = extname(normalized);
						// Keep recovery files out of document/recent-file listings. The
						// save route remains the only owner of backups and source writes.
						backupPath = `.office-backups/${normalized.slice(0, -extension.length)}.backup-${Date.now()}-${randomUUID()}${extension}`;
						const backupFile = await resolveContainedPathAsync(root!, backupPath);
						// An overwrite still needs a recovery point. A unique,
						// exclusive byte-for-byte backup must succeed before any write.
						try {
							if (!backupFile) throw new Error("Invalid backup path");
							await mkdir(dirname(backupFile), { recursive: true });
							await copyFile(fullPath, backupFile, fsConstants.COPYFILE_EXCL);
						} catch {
							logger.warn("Office backup failed; overwrite cancelled");
							json(res, 500, { error: "Backup failed. The original file was not overwritten.", code: "OFFICE_BACKUP_FAILED" }); return;
						}
					}
					let savedHash: string | undefined;
					if (streamed) {
						let offset = 0;
						for await (const chunk of createReadStream(streamed.tempPath)) {
							const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
							let written = 0;
							while (written < buf.length) {
								const resWrite = await output.write(buf, written, buf.length - written, offset);
								written += resWrite.bytesWritten;
								offset += resWrite.bytesWritten;
							}
						}
						await output.truncate(offset);
						savedHash = streamed.sha256;
					} else {
						const bytes = contentBase64 !== null ? Buffer.from(contentBase64, "base64") : Buffer.from(content, "utf-8");
						await output.writeFile(bytes);
						await output.truncate(bytes.length);
						if (contentBase64 !== null) {
							savedHash = createHash("sha256").update(bytes).digest("hex");
						}
					}
					const info = await output.stat();
					json(res, 200, { path: filePath, saved: true, size: info.size, updatedAt: info.mtime.toISOString(), ...(savedHash ? { contentHash: savedHash } : {}), ...(backupPath ? { backupPath } : {}) });
				} finally { await output.close(); }
			});
		} finally {
			await streamed?.cleanup();
		}
		return true;
	}

	if (method === "POST" && url === "/api/workspace/create") {
		const body = await parseValidatedBody(req, res, WorkspaceCreateItemSchema);
		if (!body) return true;
		const wsId = workspaceIdFromBody(body);
		const root = workspaceRegistry.resolveWorkspaceDir(wsId);
		if (!root) { json(res, 404, { error: "Workspace not found" }); return true; }
		const itemPath = (body.path ?? "").trim();
		const itemType = body.type === "directory" ? "directory" : "file";
		if (!itemPath) { json(res, 400, { error: "Missing path" }); return true; }
		const fullPath = await safeWorkspacePath(wsId, itemPath);
		if (!fullPath) { json(res, 400, { error: "Invalid path" }); return true; }
		if (await pathExistsAsync(fullPath)) { json(res, 409, { error: "Already exists" }); return true; }
		if (itemType === "directory") {
			await mkdir(fullPath, { recursive: true });
		} else {
			try {
				const opened = await openContainedFileAsync(root, normalizeWorkspaceRelativePath(itemPath), "create", { createParents: true });
				await opened.handle.close();
			} catch (err) {
				if (err instanceof ContainedFileEscapeError) { json(res, 400, { error: "Invalid path" }); return true; }
				if ((err as NodeJS.ErrnoException).code === "EEXIST") { json(res, 409, { error: "Already exists" }); return true; }
				throw err;
			}
		}
		const itemStat = await stat(fullPath);
		json(res, 201, {
			name: basename(fullPath),
			path: workspaceRelativePath(root, fullPath),
			type: itemType,
			size: itemStat.size,
			updatedAt: itemStat.mtime.toISOString(),
		});
		return true;
	}

	if (method === "POST" && url === "/api/workspace/rename") {
		const body = await parseValidatedBody(req, res, WorkspaceRenameItemSchema);
		if (!body) return true;
		const wsId = workspaceIdFromBody(body);
		const root = workspaceRegistry.resolveWorkspaceDir(wsId);
		if (!root) { json(res, 404, { error: "Workspace not found" }); return true; }
		const oldPath = (body.oldPath ?? "").trim();
		const newPath = (body.newPath ?? "").trim();
		if (!oldPath || !newPath) { json(res, 400, { error: "Missing oldPath or newPath" }); return true; }
		if (oldPath === newPath) { json(res, 400, { error: "Paths are identical" }); return true; }
		const fullOld = await safeWorkspacePath(wsId, oldPath);
		const fullNew = await safeWorkspacePath(wsId, newPath);
		if (!fullOld || !fullNew) { json(res, 400, { error: "Invalid path" }); return true; }
		if (!(await pathExistsAsync(fullOld))) { json(res, 404, { error: "Source not found" }); return true; }
		if (await pathExistsAsync(fullNew)) { json(res, 409, { error: "Target already exists" }); return true; }
		await mkdir(dirname(fullNew), { recursive: true });
		await rename(fullOld, fullNew);
		const newStat = await stat(fullNew);
		json(res, 200, {
			name: basename(fullNew),
			path: workspaceRelativePath(root, fullNew),
			type: newStat.isDirectory() ? "directory" : "file",
			size: newStat.size,
			updatedAt: newStat.mtime.toISOString(),
		});
		return true;
	}

	if (method === "POST" && url === "/api/workspace/delete") {
		const body = await parseValidatedBody(req, res, WorkspaceDeleteItemSchema);
		if (!body) return true;
		const wsId = workspaceIdFromBody(body);
		const root = workspaceRegistry.resolveWorkspaceDir(wsId);
		const rawPath = (body.path ?? "").trim();
		const itemPath = normalizeWorkspaceRelativePath(rawPath);
		if (!root) { json(res, 404, { error: "Workspace not found" }); return true; }
		if (!itemPath || itemPath === ".") { json(res, 400, { error: "Cannot delete workspace root" }); return true; }
		const fullPath = await safeWorkspacePath(wsId, rawPath);
		if (!fullPath) { json(res, 400, { error: "Invalid path" }); return true; }
		// Reject `.` / `./` / redundant segments that still resolve to the workspace root itself.
		if (fullPath === resolve(root)) { json(res, 400, { error: "Cannot delete workspace root" }); return true; }
		if (!(await pathExistsAsync(fullPath))) { json(res, 404, { error: "Not found" }); return true; }
		await rm(fullPath, { recursive: true, force: true });
		json(res, 200, { deleted: true, path: itemPath });
		return true;
	}

	if (method === "POST" && url === "/api/workspace/move") {
		const body = await parseValidatedBody(req, res, WorkspaceMoveItemSchema);
		if (!body) return true;
		const wsId = workspaceIdFromBody(body);
		const root = workspaceRegistry.resolveWorkspaceDir(wsId);
		if (!root) { json(res, 404, { error: "Workspace not found" }); return true; }
		const sourcePath = (body.sourcePath ?? "").trim();
		const targetDir = (body.targetDir ?? "").trim();
		const normalizedSource = normalizeWorkspaceRelativePath(sourcePath);
		if (!normalizedSource || normalizedSource === ".") { json(res, 400, { error: "Missing sourcePath" }); return true; }
		const fullSource = await safeWorkspacePath(wsId, sourcePath);
		const fullTargetDir = targetDir ? await safeWorkspacePath(wsId, targetDir) : root;
		if (!fullSource || !fullTargetDir || fullSource === resolve(root)) { json(res, 400, { error: "Invalid path" }); return true; }
		if (!(await pathExistsAsync(fullSource))) { json(res, 404, { error: "Source not found" }); return true; }
		const newFullPath = join(fullTargetDir, basename(fullSource));
		if (await pathExistsAsync(newFullPath)) { json(res, 409, { error: "Target already exists" }); return true; }
		await mkdir(fullTargetDir, { recursive: true });
		await rename(fullSource, newFullPath);
		const movedStat = await stat(newFullPath);
		json(res, 200, {
			name: basename(newFullPath),
			path: workspaceRelativePath(root, newFullPath),
			type: movedStat.isDirectory() ? "directory" : "file",
			size: movedStat.size,
			updatedAt: movedStat.mtime.toISOString(),
		});
		return true;
	}

	if (method === "POST" && url.split("?")[0] === "/api/workspace/upload") {
		if (isBinaryUploadRequest(req)) {
			const params = new URL(url, "http://localhost").searchParams;
			const rawWsId = params.get("workspaceId")?.trim();
			const wsId = rawWsId || TEMP_WORKSPACE_ID;
			const root = workspaceRegistry.resolveWorkspaceDir(wsId);
			if (!root) { rejectBinaryUpload(req, res, 404, { error: "Workspace not found" }); return true; }
			const filePath = (params.get("path") ?? "").trim();
			if (!filePath) { rejectBinaryUpload(req, res, 400, { error: "Missing path" }); return true; }
			const fullPath = await safeWorkspacePath(wsId, filePath);
			if (!fullPath) { rejectBinaryUpload(req, res, 403, { error: "Path outside workspace" }); return true; }
			const ext = extname(filePath).toLowerCase();
			if (filePath.split("/").includes(WORKSPACE_PRIVATE_SKILLS_DIR) && (ext === ".zip" || ext === ".md")) {
				const skillsRoot = await safeWorkspacePath(wsId, WORKSPACE_PRIVATE_SKILLS_DIR);
				if (!skillsRoot) { rejectBinaryUpload(req, res, 400, { error: "Invalid skills directory" }); return true; }
				const streamed = await streamBodyToTempFile(req, {
					maxBytes: UPLOAD_MAX_BINARY_BYTES,
					prefix: "inno-ws-skill-",
				});
				try {
					const data = await readFile(streamed.tempPath);
					const skill = ext === ".zip"
						? await installSkillZip(basename(filePath), data, skillsRoot)
						: await installSkillMarkdown(basename(filePath), data, skillsRoot);
					scheduleSkillsReload();
					json(res, 201, { uploaded: [await workspaceSkillNode(root, skill.name)] });
				} catch (err) {
					logger.error({ err }, "failed to install skill package during upload");
					json(res, 400, { error: err instanceof Error ? err.message : "Failed to install skill package" });
				} finally {
					await streamed.cleanup();
				}
				return true;
			}
			const targetDir = dirname(fullPath);
			await mkdir(targetDir, { recursive: true });
			const streamed = await streamBodyToTempFile(req, {
				maxBytes: UPLOAD_MAX_BINARY_BYTES,
				dir: targetDir,
				prefix: ".upload-",
			});
			try {
				await rename(streamed.tempPath, fullPath);
			} catch (err) {
				await streamed.cleanup();
				throw err;
			}
			const fileStat = await stat(fullPath);
			json(res, 201, {
				uploaded: [{
					name: basename(fullPath),
					path: workspaceRelativePath(root, fullPath),
					type: "file",
					size: fileStat.size,
					updatedAt: fileStat.mtime.toISOString(),
				}],
			});
			return true;
		}

		const body = (await readBody(req)) as Record<string, unknown>;
		const wsId = workspaceIdFromBody(body);
		const root = workspaceRegistry.resolveWorkspaceDir(wsId);
		if (!root) { json(res, 404, { error: "Workspace not found" }); return true; }
		const files = Array.isArray(body.files) ? body.files : [];
		if (!files.length) { json(res, 400, { error: "No files provided" }); return true; }
		const uploaded: Array<{ name: string; path: string; type: string; size: number; updatedAt: string }> = [];
		let installedSkill = false;
		for (const entry of files) {
			const filePath = typeof entry.path === "string" ? entry.path.trim() : "";
			const dataBase64 = typeof entry.dataBase64 === "string" ? entry.dataBase64 : "";
			if (!filePath || !dataBase64) continue;
			const fullPath = await safeWorkspacePath(wsId, filePath);
			if (!fullPath) continue;
			const data = Buffer.from(dataBase64, "base64");
			const ext = extname(filePath).toLowerCase();

			// A .zip or .md dropped into the workspace's private skills dir is
			// installed as a skill (zip is extracted) rather than written raw.
			if (filePath.split("/").includes(WORKSPACE_PRIVATE_SKILLS_DIR) && (ext === ".zip" || ext === ".md")) {
				// The install target must really be `<root>/.skills` — a symlink
				// planted at `.skills` would make the installer delete/overwrite
				// a directory outside the workspace.
				const skillsRoot = await safeWorkspacePath(wsId, WORKSPACE_PRIVATE_SKILLS_DIR);
				if (!skillsRoot) { json(res, 400, { error: "Invalid skills directory" }); return true; }
				try {
					const skill = ext === ".zip"
						? await installSkillZip(basename(filePath), data, skillsRoot)
						: await installSkillMarkdown(basename(filePath), data, skillsRoot);
					uploaded.push(await workspaceSkillNode(root, skill.name));
					installedSkill = true;
					continue;
				} catch (err) {
					logger.error({ err }, "failed to install skill package during upload");
					json(res, 400, { error: err instanceof Error ? err.message : "Failed to install skill package" });
					return true;
				}
			}

			await mkdir(dirname(fullPath), { recursive: true });
			await writeFile(fullPath, data);
			const fileStat = await stat(fullPath);
			uploaded.push({
				name: basename(fullPath),
				path: workspaceRelativePath(root, fullPath),
				type: "file",
				size: fileStat.size,
				updatedAt: fileStat.mtime.toISOString(),
			});
		}
		if (installedSkill) scheduleSkillsReload();
		json(res, 201, { uploaded });
		return true;
	}

	// Install a skill package (.zip / .md) into the workspace's private .skills dir.
	if (method === "POST" && url.split("?")[0] === "/api/workspace/skills/upload") {
		let wsId: string;
		let fileName: string;
		let data: Buffer;
		if (isBinaryUploadRequest(req)) {
			const params = new URL(url, "http://localhost").searchParams;
			wsId = params.get("workspaceId")?.trim() || TEMP_WORKSPACE_ID;
			const root = workspaceRegistry.resolveWorkspaceDir(wsId);
			if (!root) { rejectBinaryUpload(req, res, 404, { error: "Workspace not found" }); return true; }
			fileName = (params.get("fileName") ?? "").trim();
			if (!fileName) { rejectBinaryUpload(req, res, 400, { error: "Missing fileName" }); return true; }
			const ext = extname(fileName).toLowerCase();
			if (ext !== ".zip" && ext !== ".md") { rejectBinaryUpload(req, res, 400, { error: "Only .zip or .md skill packages are supported" }); return true; }
			const skillsRoot = await safeWorkspacePath(wsId, WORKSPACE_PRIVATE_SKILLS_DIR);
			if (!skillsRoot) { rejectBinaryUpload(req, res, 400, { error: "Invalid skills directory" }); return true; }
			const streamed = await streamBodyToTempFile(req, {
				maxBytes: UPLOAD_MAX_BINARY_BYTES,
				prefix: "inno-ws-skill-",
			});
			try {
				if (streamed.size === 0) { json(res, 400, { error: "Empty skill upload" }); return true; }
				data = await readFile(streamed.tempPath);
				const skill = ext === ".zip"
					? await installSkillZip(fileName, data, skillsRoot)
					: await installSkillMarkdown(fileName, data, skillsRoot);
				scheduleSkillsReload();
				json(res, 201, await workspaceSkillNode(root, skill.name));
			} catch (err) {
				logger.error({ err }, "failed to install workspace skill package");
				json(res, 400, { error: err instanceof Error ? err.message : "Failed to install skill package" });
			} finally {
				await streamed.cleanup();
			}
			return true;
		}
		const body = (await readBody(req)) as Record<string, unknown>;
		wsId = workspaceIdFromBody(body);
		const root = workspaceRegistry.resolveWorkspaceDir(wsId);
		if (!root) { json(res, 404, { error: "Workspace not found" }); return true; }
		fileName = typeof body.fileName === "string" ? body.fileName : "";
		const dataBase64 = typeof body.dataBase64 === "string" ? body.dataBase64 : "";
		if (!fileName || !dataBase64) { json(res, 400, { error: "Missing fileName or dataBase64" }); return true; }
		const ext = extname(fileName).toLowerCase();
		if (ext !== ".zip" && ext !== ".md") { json(res, 400, { error: "Only .zip or .md skill packages are supported" }); return true; }
		data = Buffer.from(dataBase64, "base64");
		// Guard the install target: a symlink planted at `.skills` would make the
		// installer delete/overwrite a directory outside the workspace.
		const skillsRoot = await safeWorkspacePath(wsId, WORKSPACE_PRIVATE_SKILLS_DIR);
		if (!skillsRoot) { json(res, 400, { error: "Invalid skills directory" }); return true; }
		try {
			const skill = ext === ".zip"
				? await installSkillZip(fileName, data, skillsRoot)
				: await installSkillMarkdown(fileName, data, skillsRoot);
			scheduleSkillsReload();
			json(res, 201, await workspaceSkillNode(root, skill.name));
		} catch (err) {
			logger.error({ err }, "failed to install workspace skill package");
			json(res, 400, { error: err instanceof Error ? err.message : "Failed to install skill package" });
		}
		return true;
	}

	// --- Workspaces registry API ---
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
			const ws = workspaceRegistry.createWorkspace({ ...settings, name, isTemp });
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
		const params = new URL(url, "http://localhost").searchParams;
		const removeFiles = params.get("removeFiles") === "1" || params.get("removeFiles") === "true";
		const ok = workspaceRegistry.deleteWorkspace(id, { removeFiles });
		if (!ok) { json(res, 404, { error: "Workspace not found" }); return true; }
		json(res, 200, { id, deleted: true, removedFiles: removeFiles });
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
