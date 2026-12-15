import { createHash, randomUUID } from "node:crypto";
import { createReadStream, constants as fsConstants } from "node:fs";
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import { basename, dirname, extname, join, resolve } from "node:path";
import { logger } from "../../logger.js";
import { normalizeWorkspaceRelativePath } from "../../utils/file-helpers.js";
import {
	ContainedFileEscapeError,
	openContainedFileAsync,
	resolveContainedPathAsync,
} from "../../utils/path-safety.js";
import {
	serializeFileSave,
	WORKSPACE_PRIVATE_SKILLS_DIR,
	workspaceRelativePath,
	workspaceSkillNode,
} from "../../workspace/workspace-fs.js";
import { TEMP_WORKSPACE_ID, type WorkspaceRegistry } from "../../workspace/workspace-registry.js";
import {
	isBinaryUploadRequest,
	json,
	parseValidatedBody,
	readBody,
	rejectBinaryUpload,
	streamBodyToTempFile,
	UPLOAD_MAX_BINARY_BYTES,
	UPLOAD_MAX_BODY_BYTES,
	type StreamedTempFile,
} from "../http-helpers.js";
import {
	WorkspaceCreateItemSchema,
	WorkspaceDeleteItemSchema,
	WorkspaceMoveItemSchema,
	WorkspaceRenameItemSchema,
} from "../route-schemas.js";

export interface WorkspaceFilesRouteContext {
	workspaceRegistry: WorkspaceRegistry;
	installSkillZip: (fileName: string, data: Buffer, targetRoot?: string) => Promise<{ name: string; filePath: string }> | { name: string; filePath: string };
	installSkillMarkdown: (fileName: string, data: Buffer, targetRoot?: string) => Promise<{ name: string; filePath: string }> | { name: string; filePath: string };
	scheduleSkillsReload: () => void;
	workspaceIdFromBody: (body: Record<string, unknown>) => string;
	safeWorkspacePath: (workspaceId: string | null | undefined, userPath: string) => Promise<string | null>;
	pathExistsAsync: (filePath: string) => Promise<boolean>;
}

/**
 * Workspace file mutation and upload endpoints:
 * `PUT /api/workspace/file`, `/create`, `/rename`, `/delete`, `/move`,
 * `/upload`, and `/skills/upload`.
 */
export async function handleWorkspaceFileRoutes(
	req: HttpReq,
	res: ServerResponse,
	method: string,
	url: string,
	ctx: WorkspaceFilesRouteContext,
): Promise<boolean> {
	const {
		workspaceRegistry,
		installSkillZip,
		installSkillMarkdown,
		scheduleSkillsReload,
		workspaceIdFromBody,
		safeWorkspacePath,
		pathExistsAsync,
	} = ctx;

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

	return false;
}
