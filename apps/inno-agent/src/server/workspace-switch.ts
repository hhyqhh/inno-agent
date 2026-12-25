import { constants } from "node:fs";
import { copyFile, lstat, mkdir, stat, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import type { WorkspaceMeta, WorkspaceRegistry } from "../workspace/workspace-registry.js";
import { resolveContainedPathAsync } from "../utils/path-safety.js";
import {
	WORKSPACE_IGNORES,
	normalizeWorkspaceRelativePath,
} from "../utils/file-helpers.js";
import { getWorkspaceFileActivities } from "./workspace-activity-store.js";

export type WorkspaceFileAccess = "read" | "write" | "read_write";
export type WorkspaceSwitchFileAction = "move" | "copy" | "none";

export interface WorkspaceSwitchFile {
	path: string;
	access: WorkspaceFileAccess;
	exists: boolean;
	selectable: boolean;
}

export interface WorkspaceSwitchPreview {
	sourceWorkspace: WorkspaceMeta;
	targetWorkspace: WorkspaceMeta;
	files: WorkspaceSwitchFile[];
	trackingIncomplete: boolean;
}

export type WorkspaceSwitchFileStatus = "moved" | "copied" | "conflict" | "missing" | "failed";
type TransferAction = Exclude<WorkspaceSwitchFileAction, "none">;

export interface WorkspaceSwitchFileResult {
	path: string;
	access: WorkspaceFileAccess;
	action: TransferAction;
	status: WorkspaceSwitchFileStatus;
	error?: string;
	/** A move can leave a successfully copied target when source deletion fails. */
	copied?: boolean;
}

export function isSwitchableWorkspace(workspace: WorkspaceMeta | null | undefined): workspace is WorkspaceMeta {
	if (!workspace) return false;
	return !workspace.id.startsWith("channel-");
}

function normalizeTransferPath(rawPath: string): string | null {
	if (typeof rawPath !== "string") return null;
	const value = rawPath.trim().replaceAll("\\", "/");
	if (!value || value.includes("\0") || value.startsWith("/") || /^[A-Za-z]:\//.test(value)) return null;
	const normalized = normalizeWorkspaceRelativePath(value);
	if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:\//.test(normalized)) return null;
	const parts = normalized.split("/");
	if (parts.some((part) => !part || part === "." || part === ".." || WORKSPACE_IGNORES.has(part))) return null;
	return normalized;
}

async function isSafeWorkspaceRoot(rootDir: string): Promise<boolean> {
	try {
		const info = await lstat(rootDir);
		return info.isDirectory() && !info.isSymbolicLink();
	} catch {
		return false;
	}
}

interface InspectedSourceFile {
	path: string;
	fullPath: string | null;
	exists: boolean;
	selectable: boolean;
	reason?: string;
}

async function inspectSourceFile(rootDir: string, path: string): Promise<InspectedSourceFile> {
	const normalized = normalizeTransferPath(path);
	if (!normalized) return { path, fullPath: null, exists: false, selectable: false, reason: "invalid_path" };
	const fullPath = await resolveContainedPathAsync(rootDir, normalized);
	if (!fullPath) {
		return { path: normalized, fullPath: null, exists: false, selectable: false, reason: "unsafe_path" };
	}
	try {
		const info = await lstat(fullPath);
		if (info.isSymbolicLink()) return { path: normalized, fullPath: null, exists: false, selectable: false, reason: "symlink" };
		if (!info.isFile()) return { path: normalized, fullPath, exists: true, selectable: false, reason: "not_file" };
		return { path: normalized, fullPath, exists: true, selectable: true };
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT" || code === "ENOTDIR") {
			return { path: normalized, fullPath, exists: false, selectable: false, reason: "missing" };
		}
		return { path: normalized, fullPath: null, exists: false, selectable: false, reason: "unreadable" };
	}
}

async function sourceHistoryExists(sessionPath: string | null): Promise<boolean> {
	if (!sessionPath) return false;
	try {
		return (await stat(sessionPath)).size > 0;
	} catch {
		return false;
	}
}

export async function buildWorkspaceSwitchPreview(input: {
	dataDir: string;
	sessionId: string;
	sessionPath: string | null;
	workspaceRegistry: WorkspaceRegistry;
	targetWorkspaceId: string;
}): Promise<WorkspaceSwitchPreview> {
	const sourceWorkspaceId = await input.workspaceRegistry.getSessionWorkspaceIdAsync(input.sessionId);
	const sourceWorkspace = await input.workspaceRegistry.getWorkspaceAsync(sourceWorkspaceId);
	const targetWorkspace = await input.workspaceRegistry.getWorkspaceAsync(input.targetWorkspaceId);
	if (!sourceWorkspace) throw new Error("Source workspace not found");
	if (!isSwitchableWorkspace(targetWorkspace)) throw new Error("Target workspace is not available for conversation switching");
	const sourceRoot = await input.workspaceRegistry.resolveWorkspaceDirAsync(sourceWorkspace);
	const targetRoot = await input.workspaceRegistry.resolveWorkspaceDirAsync(targetWorkspace);
	if (!sourceRoot || !targetRoot || !(await isSafeWorkspaceRoot(sourceRoot)) || !(await isSafeWorkspaceRoot(targetRoot))) {
		throw new Error("Workspace path is not available or safe");
	}
	const activity = getWorkspaceFileActivities(input.dataDir, {
		sessionId: input.sessionId,
		workspaceId: sourceWorkspace.id,
		workspaceRoot: sourceRoot,
		hasSessionHistory: await sourceHistoryExists(input.sessionPath),
	});
	const inspectedEntries = await Promise.all(
		activity.files.map(async (entry) => {
			const inspected = await inspectSourceFile(sourceRoot, entry.path);
			return {
				path: inspected.path,
				access: entry.access,
				exists: inspected.exists,
				selectable: inspected.selectable,
			};
		}),
	);
	const files = inspectedEntries.sort((a, b) => a.path.localeCompare(b.path, "zh-CN"));
	return {
		sourceWorkspace,
		targetWorkspace,
		files,
		trackingIncomplete: activity.trackingIncomplete,
	};
}

async function ensureSafeTargetParent(rootDir: string, path: string): Promise<string | null> {
	const fullPath = await resolveContainedPathAsync(rootDir, path);
	if (!fullPath) return null;
	try {
		await mkdir(dirname(fullPath), { recursive: true });
	} catch {
		return null;
	}
	const verifiedParent = await resolveContainedPathAsync(rootDir, dirname(path));
	return verifiedParent ? fullPath : null;
}

async function targetConflictOrUnsafe(rootDir: string, path: string): Promise<"conflict" | "unsafe" | null> {
	const target = await resolveContainedPathAsync(rootDir, path);
	if (!target) return "unsafe";
	try {
		const info = await lstat(target);
		if (info.isSymbolicLink() || !info.isFile()) return "unsafe";
		return "conflict";
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		return code === "ENOENT" || code === "ENOTDIR" ? null : "unsafe";
	}
}

function fileResult(
	path: string,
	access: WorkspaceFileAccess,
	action: TransferAction,
	status: WorkspaceSwitchFileStatus,
	error?: string,
	copied = false,
): WorkspaceSwitchFileResult {
	return {
		path,
		access,
		action,
		status,
		...(error === undefined ? {} : { error }),
		...(copied ? { copied: true } : {}),
	};
}

export async function transferWorkspaceFiles(input: {
	preview: WorkspaceSwitchPreview;
	sourceRoot: string;
	targetRoot: string;
	fileActions: Record<string, WorkspaceSwitchFileAction>;
}): Promise<WorkspaceSwitchFileResult[]> {
	const allowed = new Map(input.preview.files.filter((file) => file.selectable).map((file) => [file.path, file]));
	const entries = Object.entries(input.fileActions)
		.filter(([, action]) => action !== "none")
		.map(([rawPath, action]) => [rawPath, action as TransferAction, normalizeTransferPath(rawPath)] as const);
	if (!(await isSafeWorkspaceRoot(input.sourceRoot)) || !(await isSafeWorkspaceRoot(input.targetRoot))) {
		return entries.map(([rawPath, action, path]) => {
			const access = path ? (allowed.get(path)?.access ?? "read") : "read";
			return fileResult(
				path ?? rawPath,
				access,
				action,
				"failed",
				"Source or target workspace root is unsafe or unavailable",
			);
		});
	}
	const results: WorkspaceSwitchFileResult[] = [];
	for (const [rawPath, action, path] of entries) {
		const previewFile = path ? allowed.get(path) : undefined;
		if (!path || !previewFile) {
			results.push(fileResult(path ?? rawPath, previewFile?.access ?? "read", action, "failed", "File is not an existing selectable file from the switch preview"));
			continue;
		}
		const source = await inspectSourceFile(input.sourceRoot, path);
		if (!source.exists || !source.fullPath) {
			results.push(fileResult(path, previewFile.access, action, "missing", "Source file no longer exists"));
			continue;
		}
		if (!source.selectable) {
			results.push(fileResult(path, previewFile.access, action, "failed", source.reason ?? "Source is not a regular file"));
			continue;
		}
		const targetStatus = await targetConflictOrUnsafe(input.targetRoot, path);
		if (targetStatus === "conflict") {
			results.push(fileResult(path, previewFile.access, action, "conflict", "Target file already exists"));
			continue;
		}
		if (targetStatus === "unsafe") {
			results.push(fileResult(path, previewFile.access, action, "failed", "Target path is unsafe or not a regular file"));
			continue;
		}

		const target = await ensureSafeTargetParent(input.targetRoot, path);
		if (!target) {
			results.push(fileResult(path, previewFile.access, action, "failed", "Target directory is unsafe or cannot be created"));
			continue;
		}
		try {
			await copyFile(source.fullPath, target, constants.COPYFILE_EXCL);
			const copiedStat = await lstat(target);
			if (!copiedStat.isFile()) throw new Error("Target copy is not a regular file");
			if (action === "copy") {
				results.push(fileResult(path, previewFile.access, action, "copied"));
				continue;
			}
			try {
				await unlink(source.fullPath);
			} catch (error) {
				results.push(fileResult(path, previewFile.access, action, "failed", error instanceof Error ? `Copied, but source deletion failed: ${error.message}` : "Copied, but source deletion failed", true));
				continue;
			}
			results.push(fileResult(path, previewFile.access, action, "moved"));
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "EEXIST") {
				results.push(fileResult(path, previewFile.access, action, "conflict", "Target file already exists"));
			} else {
				results.push(fileResult(path, previewFile.access, action, "failed", error instanceof Error ? error.message : "File operation failed"));
			}
		}
	}
	return results;
}

export function workspaceSwitchStatistics(files: WorkspaceSwitchFileResult[]): {
	success: number;
	conflicts: number;
	failures: number;
	missing: number;
	selected: number;
} {
	return {
		success: files.filter((file) => file.status === "copied" || file.status === "moved").length,
		conflicts: files.filter((file) => file.status === "conflict").length,
		failures: files.filter((file) => file.status === "failed").length,
		missing: files.filter((file) => file.status === "missing").length,
		selected: files.length,
	};
}
