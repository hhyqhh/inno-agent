import { execFile } from "node:child_process";
import type { Dirent } from "node:fs";
import { lstat, mkdir, readdir, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import {
	canonicalTreeRoot,
	WORKSPACE_IGNORES,
	WORKSPACE_TREE_MAX_DEPTH,
	type WorkspaceTreeNode,
} from "../utils/file-helpers.js";
import { isWithin } from "../utils/path-safety.js";

const execFileAsync = promisify(execFile);

/** Per-workspace private skills directory (matches inno-extension WORKSPACE_SKILLS_DIR). */
export const WORKSPACE_PRIVATE_SKILLS_DIR = ".skills";

// Serialize concurrent writes/backups to the same workspace file so a second
// request never backs up partial bytes from an in-flight write.
const pendingFileSaves = new Map<string, Promise<void>>();
export async function serializeFileSave(path: string, write: () => Promise<void>): Promise<void> {
	const prior = pendingFileSaves.get(path) ?? Promise.resolve();
	const saving = prior.then(write);
	const settled = saving.then(() => {}, () => {});
	pendingFileSaves.set(path, settled);
	try {
		await saving;
	} finally {
		if (pendingFileSaves.get(path) === settled) pendingFileSaves.delete(path);
	}
}

export function workspaceRelativePath(rootDir: string, filePath: string): string {
	return relative(rootDir, filePath) || "";
}

/** Read installed private skill names from `<workspace>/.skills` without blocking the event loop. */
export async function readPrivateSkillNames(skillsRoot: string): Promise<string[]> {
	let entries: Dirent<string>[];
	try {
		entries = await readdir(skillsRoot, { withFileTypes: true });
	} catch {
		return [];
	}
	const names = new Set<string>();
	await Promise.all(entries.map(async (entry) => {
		if (entry.name.startsWith(".")) return;
		if (entry.isDirectory() || entry.isSymbolicLink()) {
			try {
				const skillFile = await stat(join(skillsRoot, entry.name, "SKILL.md"));
				if (skillFile.isFile()) names.add(entry.name);
			} catch { /* ignore directories without SKILL.md */ }
			return;
		}
		if (entry.isFile() && entry.name.toLowerCase().endsWith(".md") && entry.name.toLowerCase() !== "readme.md") {
			names.add(entry.name.slice(0, -3));
		}
	}));
	return [...names].sort((a, b) => a.localeCompare(b));
}

/** Build a tree node for an installed private skill directory under `<root>/.skills`. */
export async function workspaceSkillNode(root: string, skillName: string): Promise<{ name: string; path: string; type: string; size: number; updatedAt: string }> {
	const dir = join(root, WORKSPACE_PRIVATE_SKILLS_DIR, skillName);
	const info = await stat(dir);
	return {
		name: skillName,
		path: workspaceRelativePath(root, dir),
		type: "directory",
		size: info.size,
		updatedAt: info.mtime.toISOString(),
	};
}

/** Recursively build the workspace file tree asynchronously, bounded by depth and root containment. */
export async function readWorkspaceTree(
	rootDir: string,
	dir: string,
	depth = 0,
	seen: ReadonlySet<string> = new Set(),
	resolvedRoot?: string,
	resolvedDir?: string,
): Promise<WorkspaceTreeNode[]> {
	if (depth > WORKSPACE_TREE_MAX_DEPTH) return [];
	let realRoot = resolvedRoot;
	if (!realRoot) {
		try {
			realRoot = await realpath(rootDir);
		} catch {
			realRoot = canonicalTreeRoot(rootDir);
		}
	}
	const dirReal = resolvedDir ?? (dir === rootDir ? realRoot : await realpath(dir).catch(() => dir));
	let entries: Dirent<string>[];
	try {
		entries = await readdir(dir, { withFileTypes: true });
	} catch {
		return [];
	}
	const sorted = entries
		.filter((entry) => !WORKSPACE_IGNORES.has(entry.name))
		.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, "zh-CN"))
		.slice(0, 200);
	const nodes = await Promise.all(sorted.map(async (entry): Promise<WorkspaceTreeNode | null> => {
		const fullPath = join(dir, entry.name);
		let entryStat: Awaited<ReturnType<typeof stat>>;
		try {
			entryStat = await stat(fullPath);
		} catch {
			return null;
		}
		const isDir = entryStat.isDirectory();
		const node: WorkspaceTreeNode = {
			name: entry.name,
			path: workspaceRelativePath(rootDir, fullPath),
			type: isDir ? "directory" : "file",
			size: entryStat.size,
			updatedAt: entryStat.mtime.toISOString(),
		};
		if (isDir) {
			// Non-symlink subdirectories under an already-canonicalized parent
			// cannot escape realRoot, avoiding an extra realpath() syscall per dir.
			let real: string;
			if (entry.isSymbolicLink()) {
				try {
					real = await realpath(fullPath);
				} catch {
					real = fullPath;
				}
			} else {
				real = join(dirReal, entry.name);
			}
			const withinRoot = isWithin(realRoot, real);
			node.children = withinRoot && !seen.has(real)
				? await readWorkspaceTree(rootDir, fullPath, depth + 1, new Set([...seen, real]), realRoot, real)
				: [];
		}
		return node;
	}));
	return nodes.filter((node): node is WorkspaceTreeNode => node !== null);
}

export const MAX_ZIP_FILES = 10_000;
export const MAX_ZIP_SOURCE_BYTES = 500 * 1024 * 1024;
export const MAX_ZIP_ARCHIVE_BYTES = 500 * 1024 * 1024;
const ZIP_EXEC_TIMEOUT_MS = 60_000;
const ZIP_MAX_BUFFER_BYTES = 10 * 1024 * 1024;

export interface ZipDirectoryLimits {
	maxFiles?: number;
	maxSourceBytes?: number;
	maxArchiveBytes?: number;
}

export interface DirectoryZipFile {
	zipPath: string;
	size: number;
	cleanup: () => Promise<void>;
}

export class ZipArchiveTooLargeError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ZipArchiveTooLargeError";
	}
}

async function assertDirectoryZipBudgetAsync(
	dirPath: string,
	maxFiles: number,
	maxSourceBytes: number,
	totals: { files: number; bytes: number } = { files: 0, bytes: 0 },
): Promise<void> {
	for (const entry of await readdir(dirPath, { withFileTypes: true })) {
		const fullPath = join(dirPath, entry.name);
		// Use lstat so symlinks are never followed into outside trees or loops.
		const info = await lstat(fullPath);
		if (info.isSymbolicLink()) continue;
		if (info.isDirectory()) {
			await assertDirectoryZipBudgetAsync(fullPath, maxFiles, maxSourceBytes, totals);
		} else if (info.isFile()) {
			totals.files += 1;
			totals.bytes += info.size;
			if (totals.files > maxFiles) {
				throw new ZipArchiveTooLargeError(`Folder exceeds maximum file count (${maxFiles})`);
			}
			if (totals.bytes > maxSourceBytes) {
				throw new ZipArchiveTooLargeError(`Folder exceeds maximum download size (${Math.round(maxSourceBytes / (1024 * 1024))} MB)`);
			}
		}
	}
}

/**
 * Zip a directory into a bounded temporary archive on disk so callers can
 * stream it to HTTP clients without buffering the entire archive in RAM.
 */
export async function createDirectoryZipFile(
	dirPath: string,
	limits?: ZipDirectoryLimits,
): Promise<DirectoryZipFile> {
	const maxFiles = limits?.maxFiles ?? MAX_ZIP_FILES;
	const maxSourceBytes = limits?.maxSourceBytes ?? MAX_ZIP_SOURCE_BYTES;
	const maxArchiveBytes = limits?.maxArchiveBytes ?? MAX_ZIP_ARCHIVE_BYTES;
	await assertDirectoryZipBudgetAsync(dirPath, maxFiles, maxSourceBytes);

	const tempRoot = join(tmpdir(), `inno-zip-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	const zipPath = join(tempRoot, "archive.zip");
	let cleaned = false;
	const cleanup = async (): Promise<void> => {
		if (cleaned) return;
		cleaned = true;
		await rm(tempRoot, { recursive: true, force: true }).catch(() => {});
	};
	await mkdir(tempRoot, { recursive: true });
	const execOptions = { encoding: "utf-8" as const, timeout: ZIP_EXEC_TIMEOUT_MS, maxBuffer: ZIP_MAX_BUFFER_BYTES, windowsHide: true };
	try {
		if (process.platform === "win32") {
			const ps = `Compress-Archive -Path '${dirPath.replace(/'/g, "''")}\\*' ` +
				`-DestinationPath '${zipPath.replace(/'/g, "''")}' -Force`;
			try {
				await execFileAsync("powershell.exe", ["-NoProfile", "-Command", ps], execOptions);
			} catch (err) {
				const stderr = (err as { stderr?: string }).stderr;
				throw new Error((stderr || "").trim() || "Unable to create zip archive");
			}
		} else {
			try {
				await execFileAsync("/usr/bin/zip", ["-r", "-y", "-q", zipPath, "."], { ...execOptions, cwd: dirPath });
			} catch (err) {
				const stderr = (err as { stderr?: string }).stderr;
				throw new Error((stderr || "").trim() || "Unable to create zip archive");
			}
		}
		const zipStat = await stat(zipPath);
		if (zipStat.size > maxArchiveBytes) {
			throw new ZipArchiveTooLargeError(`Archive exceeds maximum download size (${Math.round(maxArchiveBytes / (1024 * 1024))} MB)`);
		}
		return { zipPath, size: zipStat.size, cleanup };
	} catch (err) {
		await cleanup();
		throw err;
	}
}
