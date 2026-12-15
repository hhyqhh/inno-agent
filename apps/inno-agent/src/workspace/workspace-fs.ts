import { execFile } from "node:child_process";
import type { Dirent } from "node:fs";
import { mkdir, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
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

/** Zip a directory asynchronously and return the archive as a Buffer. */
export async function zipDirectory(dirPath: string): Promise<Buffer> {
	const tempRoot = join(tmpdir(), `inno-zip-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	const zipPath = join(tempRoot, "archive.zip");
	await mkdir(tempRoot, { recursive: true });
	try {
		if (process.platform === "win32") {
			const ps = `Compress-Archive -Path '${dirPath.replace(/'/g, "''")}\\*' ` +
				`-DestinationPath '${zipPath.replace(/'/g, "''")}' -Force`;
			try {
				await execFileAsync("powershell.exe", ["-NoProfile", "-Command", ps], { encoding: "utf-8" });
			} catch (err) {
				const stderr = (err as { stderr?: string }).stderr;
				throw new Error((stderr || "").trim() || "Unable to create zip archive");
			}
		} else {
			try {
				await execFileAsync("/usr/bin/zip", ["-r", "-y", "-q", zipPath, "."], { cwd: dirPath, encoding: "utf-8" });
			} catch (err) {
				const stderr = (err as { stderr?: string }).stderr;
				throw new Error((stderr || "").trim() || "Unable to create zip archive");
			}
		}
		return await readFile(zipPath);
	} finally {
		await rm(tempRoot, { recursive: true, force: true });
	}
}
