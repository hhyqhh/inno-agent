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
	// In-root aliases must share the same validation and publication queue.
	// Missing destinations are committed with an exclusive link.
	const key = await realpath(path).catch((err) => {
		const code = (err as NodeJS.ErrnoException).code;
		if (code === "ENOENT" || code === "ENOTDIR") return path;
		throw err;
	});
	const prior = pendingFileSaves.get(key) ?? Promise.resolve();
	const saving = prior.then(write);
	const settled = saving.then(() => {}, () => {});
	pendingFileSaves.set(key, settled);
	try {
		await saving;
	} finally {
		if (pendingFileSaves.get(key) === settled) pendingFileSaves.delete(key);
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

const WORKSPACE_TREE_MAX_NODES = 5_000;
const WORKSPACE_TREE_CONCURRENCY = 16;

const zhCollator = new Intl.Collator("zh-CN");

interface WorkspaceTreeBudget {
	count: number;
	truncated: boolean;
}

export interface ReadWorkspaceTreeOptions {
	maxNodes?: number;
	concurrency?: number;
	budget?: WorkspaceTreeBudget;
	limit?: <T>(fn: () => Promise<T>) => Promise<T>;
}

function createConcurrencyLimiter(maxConcurrency: number): <T>(fn: () => Promise<T>) => Promise<T> {
	const cap = Math.max(1, maxConcurrency);
	let active = 0;
	const queue: Array<() => void> = [];
	const acquire = (): Promise<void> => {
		if (active < cap) {
			active += 1;
			return Promise.resolve();
		}
		return new Promise<void>((resolve) => {
			queue.push(() => {
				active += 1;
				resolve();
			});
		});
	};
	const release = (): void => {
		active -= 1;
		const next = queue.shift();
		if (next) next();
	};
	return async <T>(fn: () => Promise<T>): Promise<T> => {
		await acquire();
		try {
			return await fn();
		} finally {
			release();
		}
	};
}

/** Recursively build the workspace file tree asynchronously, bounded by depth, node budget, concurrency, and root containment. */
export async function readWorkspaceTree(
	rootDir: string,
	dir: string,
	depth = 0,
	seen: ReadonlySet<string> = new Set(),
	resolvedRoot?: string,
	resolvedDir?: string,
	options?: ReadWorkspaceTreeOptions,
): Promise<WorkspaceTreeNode[]> {
	const maxNodes = options?.maxNodes ?? WORKSPACE_TREE_MAX_NODES;
	const budget = options?.budget ?? { count: 0, truncated: false };
	const limit = options?.limit ?? createConcurrencyLimiter(options?.concurrency ?? WORKSPACE_TREE_CONCURRENCY);
	if (depth > WORKSPACE_TREE_MAX_DEPTH) return [];
	if (budget.count >= maxNodes) {
		budget.truncated = true;
		return [];
	}
	let realRoot = resolvedRoot;
	if (!realRoot) {
		try {
			realRoot = await limit(() => realpath(rootDir));
		} catch {
			realRoot = canonicalTreeRoot(rootDir);
		}
	}
	const dirReal = resolvedDir ?? (dir === rootDir ? realRoot : await limit(() => realpath(dir)).catch(() => dir));
	let entries: Dirent<string>[];
	try {
		entries = await limit(() => readdir(dir, { withFileTypes: true }));
	} catch {
		return [];
	}
	const filtered = entries
		.filter((entry) => !WORKSPACE_IGNORES.has(entry.name))
		.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || zhCollator.compare(a.name, b.name));
	if (filtered.length > 200) {
		budget.truncated = true;
	}
	const sorted = filtered.slice(0, 200);
	const childOptions: ReadWorkspaceTreeOptions = { maxNodes, budget, limit };

	const nodes: WorkspaceTreeNode[] = [];
	const dirChildrenTasks: Array<Promise<void>> = [];

	const statResults = await Promise.all(sorted.map((entry) => limit(async () => {
		if (budget.count >= maxNodes) {
			budget.truncated = true;
			return null;
		}
		const fullPath = join(dir, entry.name);
		try {
			const entryStat = await stat(fullPath);
			return { entry, fullPath, entryStat };
		} catch {
			return null;
		}
	})));

	for (const item of statResults) {
		if (!item) continue;
		if (budget.count >= maxNodes) {
			budget.truncated = true;
			break;
		}
		budget.count += 1;
		const { entry, fullPath, entryStat } = item;
		const isDir = entryStat.isDirectory();
		const node: WorkspaceTreeNode = {
			name: entry.name,
			path: workspaceRelativePath(rootDir, fullPath),
			type: isDir ? "directory" : "file",
			size: entryStat.size,
			updatedAt: entryStat.mtime.toISOString(),
		};
		nodes.push(node);
		if (isDir) {
			dirChildrenTasks.push((async () => {
				if (budget.count >= maxNodes) {
					budget.truncated = true;
					node.children = [];
					return;
				}
				// Non-symlink subdirectories under an already-canonicalized parent
				// cannot escape realRoot, avoiding an extra realpath() syscall per dir.
				let real: string;
				if (entry.isSymbolicLink()) {
					try {
						real = await limit(() => realpath(fullPath));
					} catch {
						real = fullPath;
					}
				} else {
					real = join(dirReal, entry.name);
				}
				const withinRoot = isWithin(realRoot, real);
				node.children = withinRoot && !seen.has(real)
					? await readWorkspaceTree(rootDir, fullPath, depth + 1, new Set([...seen, real]), realRoot, real, childOptions)
					: [];
			})());
		}
	}
	if (dirChildrenTasks.length > 0) {
		await Promise.all(dirChildrenTasks);
	}
	return nodes;
}

export async function readWorkspaceTreeWithMeta(
	rootDir: string,
	options?: { maxNodes?: number; concurrency?: number },
): Promise<{ children: WorkspaceTreeNode[]; truncated: boolean; nodeCount: number }> {
	const budget: WorkspaceTreeBudget = { count: 0, truncated: false };
	const children = await readWorkspaceTree(rootDir, rootDir, 0, new Set(), undefined, undefined, {
		maxNodes: options?.maxNodes,
		concurrency: options?.concurrency,
		budget,
	});
	return { children, truncated: budget.truncated, nodeCount: budget.count };
}

const MAX_ZIP_FILES = 10_000;
const MAX_ZIP_SOURCE_BYTES = 500 * 1024 * 1024;
const MAX_ZIP_ARCHIVE_BYTES = 500 * 1024 * 1024;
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

const WINDOWS_CREATE_ZIP_SCRIPT = [
	"$ErrorActionPreference = 'Stop';",
	"Add-Type -AssemblyName System.IO.Compression,System.IO.Compression.FileSystem;",
	"$root = (Get-Item -LiteralPath $env:INNO_ZIP_SRC -Force).FullName.TrimEnd('\\');",
	"$zip = [System.IO.Compression.ZipFile]::Open($env:INNO_ZIP_OUT, [System.IO.Compression.ZipArchiveMode]::Create);",
	"try {",
	"  function Add-Dir($d) {",
	"    foreach ($e in [System.IO.Directory]::GetFileSystemEntries($d)) {",
	"      $attr = [System.IO.File]::GetAttributes($e);",
	"      if ($attr.HasFlag([System.IO.FileAttributes]::ReparsePoint)) { continue }",
	"      if ($attr.HasFlag([System.IO.FileAttributes]::Directory)) { Add-Dir $e }",
	"      else {",
	"        $rel = $e.Substring($root.Length + 1).Replace('\\', '/');",
	"        [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $e, $rel) | Out-Null;",
	"      }",
	"    }",
	"  }",
	"  Add-Dir $root;",
	"} finally { $zip.Dispose() }",
].join(" ");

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
			// Walk via .NET ZipFile skipping ReparsePoint (symlinks/junctions) so Windows
			// matches Unix `zip -y` and cannot escape the workspace root or 500MB budget.
			// Pass paths solely via env variables (never interpolated into PowerShell source)
			// because PowerShell treats Unicode curly single quotes (U+2018..U+201B) as string
			// delimiters, making naive `'` escaping injectable.
			try {
				await execFileAsync(
					"powershell.exe",
					["-NoProfile", "-NonInteractive", "-Command", WINDOWS_CREATE_ZIP_SCRIPT],
					{
						...execOptions,
						env: {
							...process.env,
							INNO_ZIP_SRC: dirPath,
							INNO_ZIP_OUT: zipPath,
						},
					},
				);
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
