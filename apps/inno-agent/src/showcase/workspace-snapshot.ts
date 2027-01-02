import type { Stats } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { openContainedFileAsync, resolveContainedPathAsync, writeContainedFileAsync } from "../utils/path-safety.js";

async function regularPath(root: string, path: string): Promise<Stats | null> {
	const full = await resolveContainedPathAsync(root, path);
	if (!full) return null;
	try {
		let current = root;
		const parts = relative(root, full).split(sep);
		for (const part of parts.slice(0, -1)) {
			current = join(current, part);
			if ((await lstat(current)).isSymbolicLink()) return null;
		}
		const info = await lstat(full);
		return info.isSymbolicLink() ? null : info;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

/** The exported workspace is a snapshot of ordinary files, never link targets. */
export async function* exportableFiles(root: string, dir = ""): AsyncGenerator<{ relPath: string; stat: Stats }> {
	const folder = await regularPath(root, dir);
	if (!folder?.isDirectory()) return;
	for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
		if (entry.isSymbolicLink() || entry.name.startsWith(".") || entry.name === "node_modules") continue;
		const relPath = dir ? `${dir}/${entry.name}` : entry.name;
		if (entry.isDirectory()) yield* exportableFiles(root, relPath);
		else if (entry.isFile()) {
			const stat = await lstat(join(root, relPath));
			if (stat.isFile()) yield { relPath, stat };
		}
	}
}

export async function readExportFile(root: string, path: string, limit: number): Promise<Buffer | null> {
	const stat = await regularPath(root, path);
	if (!stat?.isFile() || stat.size > limit) return null;
	const { handle } = await openContainedFileAsync(root, path, "read");
	try {
		const current = await handle.stat();
		if (!current.isFile() || current.size > limit) return null;
		return await handle.readFile();
	} finally {
		await handle.close();
	}
}

export async function saveExportAsset(assetsDir: string, path: string, data: Buffer): Promise<void> {
	const root = dirname(dirname(assetsDir));
	await writeContainedFileAsync(root, join(assetsDir, path), data, { createParents: true });
}
