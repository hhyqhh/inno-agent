import { createHash, randomUUID } from "node:crypto";
import { createReadStream, constants as fsConstants } from "node:fs";
import { copyFile, mkdir, readFile, rename, rm, stat, type FileHandle } from "node:fs/promises";
import { basename, dirname, extname, resolve } from "node:path";
import {
	requestBodyStream,
	honoJson,
	isBinaryUpload,
	parseHonoValidatedBody,
	rejectEarlyUpload,
	type HttpApp,
} from "../hono-helpers.js";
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
	isValidBase64,
	MAX_SKILL_ZIP_BODY_BYTES,
	skillUploadMaxBytes,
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
	WorkspaceUploadRequestSchema,
	JsonObjectSchema,
} from "../route-schemas.js";
import { registerWorkspacePrivateSkillRoutes } from "./workspace-private-skills.js";

async function writeBufferToFileHandle(handle: FileHandle, data: Uint8Array): Promise<number> {
	let offset = 0;
	while (offset < data.length) {
		const res = await handle.write(data, offset, data.length - offset, offset);
		offset += res.bytesWritten;
	}
	return offset;
}

async function writeStreamToFileHandle(handle: FileHandle, sourcePath: string): Promise<number> {
	let offset = 0;
	for await (const chunk of createReadStream(sourcePath)) {
		const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		let written = 0;
		while (written < buf.length) {
			const res = await handle.write(buf, written, buf.length - written, offset);
			written += res.bytesWritten;
			offset += res.bytesWritten;
		}
	}
	return offset;
}

async function writeUploadedContainedFile(
	root: string,
	fullPath: string,
	normalizedPath: string,
	writeToHandle: (handle: FileHandle) => Promise<number>,
): Promise<{ size: number; updatedAt: string }> {
	let result!: { size: number; updatedAt: string };
	await serializeFileSave(fullPath, async () => {
		const opened = await openContainedFileAsync(root, normalizedPath, "write", { createParents: true });
		try {
			const totalBytes = await writeToHandle(opened.handle);
			await opened.handle.truncate(totalBytes);
			const fileStat = await opened.handle.stat();
			result = { size: fileStat.size, updatedAt: fileStat.mtime.toISOString() };
		} finally {
			await opened.handle.close();
		}
	});
	return result;
}

export interface WorkspaceFilesRouteContext {
	workspaceRegistry: WorkspaceRegistry;
	installSkillZip: (fileName: string, data: Buffer, targetRoot?: string) => Promise<{ name: string; filePath: string }> | { name: string; filePath: string };
	installSkillMarkdown: (fileName: string, data: Buffer, targetRoot?: string) => Promise<{ name: string; filePath: string }> | { name: string; filePath: string };
	scheduleSkillsReload: () => void;
	workspaceIdFromBody: (body: Record<string, unknown>) => string;
	safeWorkspacePath: (workspaceId: string | null | undefined, userPath: string) => Promise<string | null>;
	resolveWorkspaceRoot: (id: string) => Promise<string | null>;
	pathExistsAsync: (filePath: string) => Promise<boolean>;
	resolveWorkspacePath: (root: string, userPath: string) => Promise<string | null>;
}

export function registerWorkspaceFileRoutes(app: HttpApp, ctx: WorkspaceFilesRouteContext) {
	// Keep `ctx.workspaceRegistry` lazy because `createServerApp()` creates it
	// during bootstrap after route registration.
	const {
		installSkillZip,
		installSkillMarkdown,
		scheduleSkillsReload,
		workspaceIdFromBody,
		safeWorkspacePath,
		resolveWorkspaceRoot,
		resolveWorkspacePath,
		pathExistsAsync,
	} = ctx;

	registerWorkspacePrivateSkillRoutes(app, {
		scheduleSkillsReload,
		workspaceIdFromBody,
		safeWorkspacePath,
		resolveWorkspaceRoot,
		pathExistsAsync,
	});

	app.put("/api/workspace/file", async (c) => {
		const binaryUpload = isBinaryUpload(c);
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
			const rawWsId = c.req.query("workspaceId")?.trim();
			wsId = rawWsId || TEMP_WORKSPACE_ID;
			filePath = (c.req.query("path") ?? "").trim();
			createOnly = c.req.query("createOnly") === "1" || c.req.query("createOnly") === "true";
			expectedContentHash = c.req.query("expectedContentHash") ?? undefined;
			expectedUpdatedAt = c.req.query("expectedUpdatedAt") ?? undefined;
			confirmOverwrite = c.req.query("confirmOverwrite") === "1" || c.req.query("confirmOverwrite") === "true";
			backupOriginal = c.req.query("backupOriginal") !== "0" && c.req.query("backupOriginal") !== "false";
		} else {
			// contentBase64 writes carry office-editor exports; base64 inflates by
			// 4/3, so this endpoint shares the upload cap (192 MB wire ≈ 144 MB
			// binary) instead of the chat/CRUD default.
			const body = await parseHonoValidatedBody(c, JsonObjectSchema, { maxBytes: UPLOAD_MAX_BODY_BYTES });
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
		const failEarly = (status: number, payload: unknown) =>
			binaryUpload ? rejectEarlyUpload(c, status, payload) : honoJson(c, status, payload);
		if (!filePath) return failEarly(400, { error: "Missing path" });
		// Large Office saves must not block streaming requests. Resolve the same
		// contained path as reads, validate base64 before opening without truncation.
		const meta = (await ctx.workspaceRegistry.listWorkspacesAsync()).find((workspace) => workspace.id === wsId);
		const root = meta ? await ctx.workspaceRegistry.resolveWorkspaceDirAsync(meta) : null;
		const normalized = normalizeWorkspaceRelativePath(filePath);
		const fullPath = root && !normalized.startsWith("/") && !/^[A-Za-z]:/.test(normalized)
			? await resolveContainedPathAsync(root, normalized) : null;
		if (!fullPath) return failEarly(403, { error: "Path outside workspace" });
		if (contentBase64 !== null && !isValidBase64(contentBase64)) {
			return honoJson(c, 400, { error: "Invalid base64 content" });
		}
		if (expectedContentHash !== undefined && (typeof expectedContentHash !== "string" || !/^[a-f0-9]{64}$/.test(expectedContentHash))) {
			return failEarly(400, { error: "Invalid source content hash" });
		}
		const isBinaryWrite = binaryUpload || contentBase64 !== null;
		const needsOfficeBackup = !createOnly && isBinaryWrite && [".xlsx", ".pptx"].includes(extname(fullPath).toLowerCase());
		if (needsOfficeBackup && !confirmOverwrite) {
			return failEarly(409, { error: "Confirm before overwriting the original file", code: "OFFICE_OVERWRITE_CONFIRMATION_REQUIRED" });
		}
		let streamed: StreamedTempFile | null = null;
		if (binaryUpload) {
			streamed = await streamBodyToTempFile(requestBodyStream(c), {
				maxBytes: UPLOAD_MAX_BINARY_BYTES,
				computeSha256: true,
				prefix: "inno-save-",
			});
		}
		try {
			let outcome: { status: number; payload: unknown } = { status: 500, payload: { error: "Internal server error" } };
			await serializeFileSave(fullPath, async () => {
				let output;
				try {
					const opened = await openContainedFileAsync(root!, normalized, createOnly ? "create" : "readwrite");
					output = opened.handle;
				} catch (error) {
					if (error instanceof ContainedFileEscapeError) { outcome = { status: 403, payload: { error: "Path outside workspace" } }; return; }
					// Exclusive creation makes Save copy incapable of replacing an existing file,
					// including concurrent saves choosing the same destination.
					if (createOnly && (error as NodeJS.ErrnoException).code === "EEXIST") { outcome = { status: 409, payload: { error: "File already exists", code: "FILE_EXISTS" } }; return; }
					if (["ENOENT", "EISDIR", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) { outcome = { status: 404, payload: { error: "File not found" } }; return; }
					throw error;
				}
				try {
					const originalInfo = await output.stat();
					if (!originalInfo.isFile()) { outcome = { status: 404, payload: { error: "File not found" } }; return; }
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
						outcome = { status: 409, payload: { error: "原文件已被其他操作修改，请保存副本或重新打开。 / Original changed; save a copy or reopen.", code: "FILE_CHANGED" } };
						return;
					}
					let backupPath: string | undefined;
					if (needsOfficeBackup && backupOriginal) {
						const extension = extname(normalized);
						// Keep recovery files out of document/recent-file listings. The
						// save route remains the only owner of backups and source writes.
						backupPath = `.office-backups/${normalized.slice(0, -extension.length)}.backup-${Date.now()}-${randomUUID()}${extension}`;
						const backupFile = await resolveContainedPathAsync(root!, backupPath);
						try {
							if (!backupFile) throw new Error("Invalid backup path");
							await mkdir(dirname(backupFile), { recursive: true });
							await copyFile(fullPath, backupFile, fsConstants.COPYFILE_EXCL);
						} catch {
							logger.warn("Office backup failed; overwrite cancelled");
							outcome = { status: 500, payload: { error: "Backup failed. The original file was not overwritten.", code: "OFFICE_BACKUP_FAILED" } };
							return;
						}
					}
					let savedHash: string | undefined;
					if (streamed) {
						const totalWritten = await writeStreamToFileHandle(output, streamed.tempPath);
						await output.truncate(totalWritten);
						savedHash = streamed.sha256;
					} else {
						const bytes = contentBase64 !== null ? Buffer.from(contentBase64, "base64") : Buffer.from(content, "utf-8");
						const totalWritten = await writeBufferToFileHandle(output, bytes);
						await output.truncate(totalWritten);
						if (contentBase64 !== null) {
							savedHash = createHash("sha256").update(bytes).digest("hex");
						}
					}
					const info = await output.stat();
					outcome = {
						status: 200,
						payload: {
							path: filePath,
							saved: true,
							size: info.size,
							updatedAt: info.mtime.toISOString(),
							...(savedHash ? { contentHash: savedHash } : {}),
							...(backupPath ? { backupPath } : {}),
						},
					};
				} finally { await output.close(); }
			});
			return honoJson(c, outcome.status, outcome.payload);
		} finally {
			await streamed?.cleanup();
		}
	});

	app.post("/api/workspace/upload", async (c) => {
		if (isBinaryUpload(c)) {
			const rawWsId = c.req.query("workspaceId")?.trim();
			const wsId = rawWsId || TEMP_WORKSPACE_ID;
			const root = await resolveWorkspaceRoot(wsId);
			if (!root) return rejectEarlyUpload(c, 404, { error: "Workspace not found" });
			const filePath = (c.req.query("path") ?? "").trim();
			if (!filePath) return rejectEarlyUpload(c, 400, { error: "Missing path" });
			const normalizedPath = normalizeWorkspaceRelativePath(filePath);
			if (!normalizedPath || normalizedPath === ".") return rejectEarlyUpload(c, 400, { error: "Invalid path" });
			const fullPath = await safeWorkspacePath(wsId, filePath);
			if (!fullPath) return rejectEarlyUpload(c, 403, { error: "Path outside workspace" });
			const ext = extname(normalizedPath).toLowerCase();
			if (normalizedPath.split("/").includes(WORKSPACE_PRIVATE_SKILLS_DIR) && (ext === ".zip" || ext === ".md")) {
				const skillsRoot = await safeWorkspacePath(wsId, WORKSPACE_PRIVATE_SKILLS_DIR);
				if (!skillsRoot) return rejectEarlyUpload(c, 400, { error: "Invalid skills directory" });
				const streamed = await streamBodyToTempFile(requestBodyStream(c), {
					maxBytes: skillUploadMaxBytes(filePath),
					prefix: "inno-ws-skill-",
				});
				try {
					const data = await readFile(streamed.tempPath);
					const skill = ext === ".zip"
						? await installSkillZip(basename(filePath), data, skillsRoot)
						: await installSkillMarkdown(basename(filePath), data, skillsRoot);
					scheduleSkillsReload();
					return honoJson(c, 201, { uploaded: [await workspaceSkillNode(root, skill.name)] });
				} catch (err) {
					logger.error({ err }, "failed to install skill package during upload");
					return honoJson(c, 400, { error: err instanceof Error ? err.message : "Failed to install skill package" });
				} finally {
					await streamed.cleanup();
				}
			}
			const streamed = await streamBodyToTempFile(requestBodyStream(c), {
				maxBytes: UPLOAD_MAX_BINARY_BYTES,
				prefix: "inno-upload-",
			});
			try {
				const written = await writeUploadedContainedFile(
					root,
					fullPath,
					normalizedPath,
					(handle) => writeStreamToFileHandle(handle, streamed.tempPath),
				);
				return honoJson(c, 201, {
					uploaded: [{
						name: basename(fullPath),
						path: workspaceRelativePath(root, fullPath),
						type: "file",
						size: written.size,
						updatedAt: written.updatedAt,
					}],
				});
			} catch (err) {
				if (err instanceof ContainedFileEscapeError) {
					return honoJson(c, 403, { error: "Path outside workspace" });
				}
				const code = (err as NodeJS.ErrnoException).code;
				if (code === "EISDIR" || code === "ENOTDIR") {
					return honoJson(c, 400, { error: "Target path is not a regular file" });
				}
				throw err;
			} finally {
				await streamed.cleanup();
			}
		}

		const body = await parseHonoValidatedBody(c, WorkspaceUploadRequestSchema);
		const wsId = workspaceIdFromBody(body);
		const root = await resolveWorkspaceRoot(wsId);
		if (!root) return honoJson(c, 404, { error: "Workspace not found" });
		const files = body.files ?? [];
		if (!files.length) return honoJson(c, 400, { error: "No files provided" });
		const uploaded: Array<{ name: string; path: string; type: string; size: number; updatedAt: string }> = [];
		let installedSkill = false;
		for (const entry of files) {
			const filePath = typeof entry.path === "string" ? entry.path.trim() : "";
			const dataBase64 = typeof entry.dataBase64 === "string" ? entry.dataBase64 : "";
			const normalizedPath = normalizeWorkspaceRelativePath(filePath);
			if (!normalizedPath || normalizedPath === "." || !dataBase64) continue;
			const fullPath = await safeWorkspacePath(wsId, filePath);
			if (!fullPath) continue;
			if (!isValidBase64(dataBase64)) return honoJson(c, 400, { error: "Invalid base64 content" });
			const data = Buffer.from(dataBase64, "base64");
			const ext = extname(normalizedPath).toLowerCase();

			// A .zip or .md dropped into the workspace's private skills dir is
			// installed as a skill (zip is extracted) rather than written raw.
			if (normalizedPath.split("/").includes(WORKSPACE_PRIVATE_SKILLS_DIR) && (ext === ".zip" || ext === ".md")) {
				const maxSkillBytes = skillUploadMaxBytes(filePath);
				if (data.length > maxSkillBytes) {
					return honoJson(c, 413, { error: `Skill package too large (limit ${maxSkillBytes} bytes)` });
				}
				// The install target must really be `<root>/.skills` — a symlink
				// planted at `.skills` would make the installer delete/overwrite
				// a directory outside the workspace.
				const skillsRoot = await safeWorkspacePath(wsId, WORKSPACE_PRIVATE_SKILLS_DIR);
				if (!skillsRoot) return honoJson(c, 400, { error: "Invalid skills directory" });
				try {
					const skill = ext === ".zip"
						? await installSkillZip(basename(filePath), data, skillsRoot)
						: await installSkillMarkdown(basename(filePath), data, skillsRoot);
					uploaded.push(await workspaceSkillNode(root, skill.name));
					installedSkill = true;
					continue;
				} catch (err) {
					logger.error({ err }, "failed to install skill package during upload");
					return honoJson(c, 400, { error: err instanceof Error ? err.message : "Failed to install skill package" });
				}
			}

			try {
				const written = await writeUploadedContainedFile(
					root,
					fullPath,
					normalizedPath,
					(handle) => writeBufferToFileHandle(handle, data),
				);
				uploaded.push({
					name: basename(fullPath),
					path: workspaceRelativePath(root, fullPath),
					type: "file",
					size: written.size,
					updatedAt: written.updatedAt,
				});
			} catch (err) {
				if (err instanceof ContainedFileEscapeError) {
					// Symlink target disappeared/swapped between safeWorkspacePath and open:
					// fail closed for this entry without leaking or creating outside targets.
					continue;
				}
				const code = (err as NodeJS.ErrnoException).code;
				if (code === "EISDIR" || code === "ENOTDIR") {
					return honoJson(c, 400, { error: "Target path is not a regular file" });
				}
				throw err;
			}
		}
		if (installedSkill) scheduleSkillsReload();
		return honoJson(c, 201, { uploaded });
	});

	// Install a skill package (.zip / .md) into the workspace's private .skills dir.
	app.post("/api/workspace/skills/upload", async (c) => {
		let wsId: string;
		let fileName: string;
		let data: Buffer;
		if (isBinaryUpload(c)) {
			wsId = c.req.query("workspaceId")?.trim() || TEMP_WORKSPACE_ID;
			const root = await resolveWorkspaceRoot(wsId);
			if (!root) return rejectEarlyUpload(c, 404, { error: "Workspace not found" });
			fileName = (c.req.query("fileName") ?? "").trim();
			if (!fileName) return rejectEarlyUpload(c, 400, { error: "Missing fileName" });
			const ext = extname(fileName).toLowerCase();
			if (ext !== ".zip" && ext !== ".md") return rejectEarlyUpload(c, 400, { error: "Only .zip or .md skill packages are supported" });
			const skillsRoot = await safeWorkspacePath(wsId, WORKSPACE_PRIVATE_SKILLS_DIR);
			if (!skillsRoot) return rejectEarlyUpload(c, 400, { error: "Invalid skills directory" });
			const streamed = await streamBodyToTempFile(requestBodyStream(c), {
				maxBytes: skillUploadMaxBytes(fileName),
				prefix: "inno-ws-skill-",
			});
			try {
				if (streamed.size === 0) return honoJson(c, 400, { error: "Empty skill upload" });
				data = await readFile(streamed.tempPath);
				const skill = ext === ".zip"
					? await installSkillZip(fileName, data, skillsRoot)
					: await installSkillMarkdown(fileName, data, skillsRoot);
				scheduleSkillsReload();
				return honoJson(c, 201, await workspaceSkillNode(root, skill.name));
			} catch (err) {
				logger.error({ err }, "failed to install workspace skill package");
				return honoJson(c, 400, { error: err instanceof Error ? err.message : "Failed to install skill package" });
			} finally {
				await streamed.cleanup();
			}
		}
		const body = await parseHonoValidatedBody(c, JsonObjectSchema, { maxBytes: MAX_SKILL_ZIP_BODY_BYTES });
		wsId = workspaceIdFromBody(body);
		const root = await resolveWorkspaceRoot(wsId);
		if (!root) return honoJson(c, 404, { error: "Workspace not found" });
		fileName = typeof body.fileName === "string" ? body.fileName : "";
		const dataBase64 = typeof body.dataBase64 === "string" ? body.dataBase64 : "";
		if (!fileName || !dataBase64) return honoJson(c, 400, { error: "Missing fileName or dataBase64" });
		if (!isValidBase64(dataBase64)) return honoJson(c, 400, { error: "Invalid base64 content" });
		const ext = extname(fileName).toLowerCase();
		if (ext !== ".zip" && ext !== ".md") return honoJson(c, 400, { error: "Only .zip or .md skill packages are supported" });
		data = Buffer.from(dataBase64, "base64");
		const maxSkillBytes = skillUploadMaxBytes(fileName);
		if (data.length > maxSkillBytes) {
			return honoJson(c, 413, { error: `Skill package too large (limit ${maxSkillBytes} bytes)` });
		}
		// Guard the install target: a symlink planted at `.skills` would make the
		// installer delete/overwrite a directory outside the workspace.
		const skillsRoot = await safeWorkspacePath(wsId, WORKSPACE_PRIVATE_SKILLS_DIR);
		if (!skillsRoot) return honoJson(c, 400, { error: "Invalid skills directory" });
		try {
			const skill = ext === ".zip"
				? await installSkillZip(fileName, data, skillsRoot)
				: await installSkillMarkdown(fileName, data, skillsRoot);
			scheduleSkillsReload();
			return honoJson(c, 201, await workspaceSkillNode(root, skill.name));
		} catch (err) {
			logger.error({ err }, "failed to install workspace skill package");
			return honoJson(c, 400, { error: err instanceof Error ? err.message : "Failed to install skill package" });
		}
	});

	app.post("/api/workspace/create", async (c) => {
		const body = await parseHonoValidatedBody(c, WorkspaceCreateItemSchema);
		const wsId = workspaceIdFromBody(body);
		const root = await resolveWorkspaceRoot(wsId);
		if (!root) return honoJson(c, 404, { error: "Workspace not found" });
		const itemPath = (body.path ?? "").trim();
		const itemType = body.type === "directory" ? "directory" : "file";
		if (!itemPath) return honoJson(c, 400, { error: "Missing path" });
		const fullPath = await resolveWorkspacePath(root, itemPath);
		if (!fullPath) return honoJson(c, 400, { error: "Invalid path" });
		if (await pathExistsAsync(fullPath)) return honoJson(c, 409, { error: "Already exists" });
		if (itemType === "directory") {
			await mkdir(fullPath, { recursive: true });
		} else {
			try {
				const opened = await openContainedFileAsync(root, normalizeWorkspaceRelativePath(itemPath), "create", { createParents: true });
				await opened.handle.close();
			} catch (err) {
				if (err instanceof ContainedFileEscapeError) return honoJson(c, 400, { error: "Invalid path" });
				if ((err as NodeJS.ErrnoException).code === "EEXIST") return honoJson(c, 409, { error: "Already exists" });
				throw err;
			}
		}
		const itemStat = await stat(fullPath);
		return honoJson(c, 201, {
			name: basename(fullPath),
			path: workspaceRelativePath(root, fullPath),
			type: itemType,
			size: itemStat.size,
			updatedAt: itemStat.mtime.toISOString(),
		});
	});

	app.post("/api/workspace/rename", async (c) => {
		const body = await parseHonoValidatedBody(c, WorkspaceRenameItemSchema);
		const wsId = workspaceIdFromBody(body);
		const root = await resolveWorkspaceRoot(wsId);
		if (!root) return honoJson(c, 404, { error: "Workspace not found" });
		const oldPath = (body.oldPath ?? "").trim();
		const newPath = (body.newPath ?? "").trim();
		if (!oldPath || !newPath) return honoJson(c, 400, { error: "Missing oldPath or newPath" });
		if (oldPath === newPath) return honoJson(c, 400, { error: "Paths are identical" });
		const fullOld = await resolveWorkspacePath(root, oldPath);
		const fullNew = await resolveWorkspacePath(root, newPath);
		if (!fullOld || !fullNew) return honoJson(c, 400, { error: "Invalid path" });
		if (!(await pathExistsAsync(fullOld))) return honoJson(c, 404, { error: "Source not found" });
		if (await pathExistsAsync(fullNew)) return honoJson(c, 409, { error: "Target already exists" });
		await mkdir(dirname(fullNew), { recursive: true });
		await rename(fullOld, fullNew);
		const newStat = await stat(fullNew);
		return honoJson(c, 200, {
			name: basename(fullNew),
			path: workspaceRelativePath(root, fullNew),
			type: newStat.isDirectory() ? "directory" : "file",
			size: newStat.size,
			updatedAt: newStat.mtime.toISOString(),
		});
	});

	app.post("/api/workspace/delete", async (c) => {
		const body = await parseHonoValidatedBody(c, WorkspaceDeleteItemSchema);
		const wsId = workspaceIdFromBody(body);
		const root = await resolveWorkspaceRoot(wsId);
		const rawPath = (body.path ?? "").trim();
		const itemPath = normalizeWorkspaceRelativePath(rawPath);
		if (!root) return honoJson(c, 404, { error: "Workspace not found" });
		if (!itemPath || itemPath === ".") return honoJson(c, 400, { error: "Cannot delete workspace root" });
		const fullPath = await resolveWorkspacePath(root, rawPath);
		if (!fullPath) return honoJson(c, 400, { error: "Invalid path" });
		// Reject `.` / `./` / redundant segments that still resolve to the workspace root itself.
		if (fullPath === resolve(root)) return honoJson(c, 400, { error: "Cannot delete workspace root" });
		if (!(await pathExistsAsync(fullPath))) return honoJson(c, 404, { error: "Not found" });
		await rm(fullPath, { recursive: true, force: true });
		return honoJson(c, 200, { deleted: true, path: itemPath });
	});

	app.post("/api/workspace/move", async (c) => {
		const body = await parseHonoValidatedBody(c, WorkspaceMoveItemSchema);
		const wsId = workspaceIdFromBody(body);
		const root = await resolveWorkspaceRoot(wsId);
		if (!root) return honoJson(c, 404, { error: "Workspace not found" });
		const sourcePath = (body.sourcePath ?? "").trim();
		const targetDir = (body.targetDir ?? "").trim();
		const normalizedSource = normalizeWorkspaceRelativePath(sourcePath);
		if (!normalizedSource || normalizedSource === ".") return honoJson(c, 400, { error: "Missing sourcePath" });
		const fullSource = await resolveWorkspacePath(root, sourcePath);
		const fullTargetDir = targetDir ? await resolveWorkspacePath(root, targetDir) : root;
		if (!fullSource || !fullTargetDir || fullSource === resolve(root)) return honoJson(c, 400, { error: "Invalid path" });
		if (!(await pathExistsAsync(fullSource))) return honoJson(c, 404, { error: "Source not found" });
		const newFullPath = await resolveContainedPathAsync(fullTargetDir, basename(fullSource));
		if (!newFullPath) return honoJson(c, 400, { error: "Invalid path" });
		if (await pathExistsAsync(newFullPath)) return honoJson(c, 409, { error: "Target already exists" });
		await mkdir(fullTargetDir, { recursive: true });
		await rename(fullSource, newFullPath);
		const movedStat = await stat(newFullPath);
		return honoJson(c, 200, {
			name: basename(newFullPath),
			path: workspaceRelativePath(root, newFullPath),
			type: movedStat.isDirectory() ? "directory" : "file",
			size: movedStat.size,
			updatedAt: movedStat.mtime.toISOString(),
		});
	});
}
