import { createHash } from "node:crypto";
import { lstat, rm } from "node:fs/promises";
import { relative } from "node:path";
import { withFileLockAsync } from "../../storage/file-store.js";
import {
	ContainedFileChangedError,
	ContainedFileEscapeError,
	readContainedFileAsync,
	resolveContainedPathAsync,
	writeContainedFileAsync,
} from "../../utils/path-safety.js";
import { toWikiPath, wikiPathJoin } from "./wiki-paths.js";

export interface WikiPageTarget {
	wikiRoot: string;
	relUnderWiki: string;
	wikiPath: string;
	fullPath: string;
}

/** The wiki root itself cannot redirect navigation into a sibling L2 store. */
export async function resolveWikiRootAsync(l2DataDir: string): Promise<string | null> {
	const wikiRoot = await resolveContainedPathAsync(l2DataDir, "wiki");
	if (!wikiRoot) return null;
	try {
		if ((await lstat(wikiRoot)).isSymbolicLink()) return null;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
	}
	return wikiRoot;
}

/** Check both boundaries. An alias into raw/ is within L2 but outside the wiki. */
export async function resolveWikiPageTargetAsync(l2DataDir: string, rawPath: string): Promise<WikiPageTarget | null> {
	const normalized = toWikiPath(rawPath.trim()).replace(/^\/+/, "");
	if (!normalized.startsWith("wiki/") || normalized.includes("\0") || !normalized.toLowerCase().endsWith(".md")) return null;
	const wikiRoot = await resolveWikiRootAsync(l2DataDir);
	if (!wikiRoot) return null;
	const path = normalized.slice("wiki/".length).replace(/^\/+/, "");
	if (/^[a-z]:/i.test(path)) return null;
	const fullPath = await resolveContainedPathAsync(wikiRoot, path);
	if (!fullPath) return null;
	const relUnderWiki = toWikiPath(relative(wikiRoot, fullPath));
	if (!relUnderWiki.toLowerCase().endsWith(".md")) return null;
	return { wikiRoot, relUnderWiki, wikiPath: wikiPathJoin("wiki", relUnderWiki), fullPath };
}

export async function wikiPageTarget(l2DataDir: string, path: string): Promise<WikiPageTarget> {
	const target = await resolveWikiPageTargetAsync(l2DataDir, path);
	if (!target) throw new ContainedFileEscapeError("Invalid wiki page path");
	return target;
}

export function wikiContentHash(content: string | Buffer): string {
	return createHash("sha256").update(content).digest("hex");
}

/** A missing page differs from a page intentionally saved with an empty body. */
export async function readWikiPageSnapshot(target: WikiPageTarget): Promise<string | null> {
	try {
		await lstat(target.wikiRoot);
		return await readContainedFileAsync(target.wikiRoot, target.relUnderWiki, { encoding: "utf-8" });
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw err;
	}
}

/** Snapshot the known provenance paths before the potentially long model work. */
export async function snapshotWikiPageVersions(l2DataDir: string, paths: string[]): Promise<Map<string, string | null>> {
	const versions = new Map<string, string | null>();
	for (const path of new Set(paths)) {
		const target = await wikiPageTarget(l2DataDir, path);
		const content = await readWikiPageSnapshot(target);
		versions.set(target.wikiPath, content === null ? null : wikiContentHash(content));
	}
	return versions;
}

/** Serialize only the validation and commit, never an intervening model call.
 * null means exclusive creation, undefined allows a legacy unconditional Web save.
 */
export async function commitWikiPage(
	target: WikiPageTarget,
	content: string,
	expectedHash: string | null | undefined,
	signal?: AbortSignal,
): Promise<void> {
	await withFileLockAsync(target.fullPath, () => writeWikiPageLocked(target, content, expectedHash, signal));
}

/** Navigation maintenance reads and updates the same snapshot under one lock.
 * Returning null leaves the file untouched, including its modification time.
 */
export async function updateWikiPageAsync(
	target: WikiPageTarget,
	transform: (current: string | null) => string | null | Promise<string | null>,
): Promise<boolean> {
	return withFileLockAsync(target.fullPath, async () => {
		const current = await readWikiPageSnapshot(target);
		const next = await transform(current);
		if (next === null || next === current) return false;
		await writeWikiPageLocked(target, next, current === null ? null : wikiContentHash(current));
		return true;
	});
}

async function writeWikiPageLocked(
	target: WikiPageTarget,
	content: string,
	expectedHash: string | null | undefined,
	signal?: AbortSignal,
): Promise<void> {
	try {
		await writeContainedFileAsync(target.wikiRoot, target.relUnderWiki, content, {
			createParents: true,
			createOnly: expectedHash === null,
			requireExisting: typeof expectedHash === "string",
			signal,
			beforeReplace: async ({ handle }) => {
				if (typeof expectedHash === "string" && wikiContentHash(await handle.readFile()) !== expectedHash) {
					throw new ContainedFileChangedError();
				}
			},
		});
	} catch (err) {
		if (typeof expectedHash === "string" && (err as NodeJS.ErrnoException).code === "ENOENT") {
			throw new ContainedFileChangedError();
		}
		throw err;
	}
}

export async function deleteWikiPage(target: WikiPageTarget): Promise<void> {
	await withFileLockAsync(target.fullPath, async () => {
		const path = await resolveContainedPathAsync(target.wikiRoot, target.relUnderWiki);
		if (!path) throw new ContainedFileEscapeError();
		await rm(path);
	});
}
