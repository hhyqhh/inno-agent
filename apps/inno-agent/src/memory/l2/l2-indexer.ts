/**
 * L2 page indexer.
 *
 * Reads wiki pages from `wiki/{sources,entities,concepts,analysis}/`, parses
 * their frontmatter, and upserts them into the L2 index store. Indexing is
 * incremental by content hash: a page is re-indexed only when its bytes change.
 * `indexAllPages` also prunes index rows whose file no longer exists, so it
 * doubles as an idempotent backfill.
 */

import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { resolveContainedPathAsync } from "../../utils/path-safety.js";
import { readTextAsync } from "../../storage/file-store.js";
import { parseFrontmatter } from "./wiki-maintainer.js";
import type { L2IndexStore, L2PageDoc } from "./l2-index-store.js";
import { listWikiPagePathsAsync } from "./wiki-page-files.js";

function contentHashOf(s: string): string {
	return createHash("sha256").update(s).digest("hex").slice(0, 16);
}

function inferTypeFromPath(wikiPath: string): string {
	if (wikiPath.includes("entities/")) return "entity";
	if (wikiPath.includes("concepts/")) return "concept";
	if (wikiPath.includes("queries/")) return "query";
	if (wikiPath.includes("comparisons/")) return "comparison";
	if (wikiPath.includes("synthesis/")) return "synthesis";
	if (wikiPath.includes("analysis/")) return "analysis";
	return "source-summary";
}

async function preparePageDoc(store: L2IndexStore, l2DataDir: string, wikiPath: string): Promise<L2PageDoc | null> {
	const abs = await resolveContainedPathAsync(l2DataDir, wikiPath);
	if (!abs) return null;

	let mtimeMs = 0;
	try {
		mtimeMs = Math.floor((await stat(abs)).mtimeMs);
	} catch {
		return null;
	}
	const prev = store.getIndexState(wikiPath);
	// Fast skip for unchanged historical files without reading or hashing the body.
	// Keep a 1s guard window so same-second overwrites (e.g. in tests or rapid edits)
	// still fall through to content-hash verification.
	if (prev && prev.mtimeMs > 0 && prev.mtimeMs === mtimeMs && Date.now() - mtimeMs > 1_000) {
		return null;
	}

	const content = await readTextAsync(abs);
	if (!content.trim()) return null;

	const hash = contentHashOf(content);
	if (prev && prev.contentHash === hash) return null; // unchanged

	const { frontmatter, body } = parseFrontmatter(content);

	return {
		path: wikiPath,
		title: frontmatter?.title || wikiPath.split("/").pop()?.replace(/\.md$/, "") || wikiPath,
		type: frontmatter?.type || inferTypeFromPath(wikiPath),
		tags: frontmatter?.tags ?? [],
		sourceIds: frontmatter?.source_ids ?? [],
		body,
		contentHash: hash,
		mtimeMs,
	};
}

/**
 * Index one wiki page by its wiki-relative path. Returns true if the store was
 * written (false when the file is missing/empty or unchanged since last index).
 */
export async function indexPage(store: L2IndexStore, l2DataDir: string, wikiPath: string): Promise<boolean> {
	const doc = await preparePageDoc(store, l2DataDir, wikiPath);
	if (!doc) return false;
	store.runInTransaction(() => {
		store.upsertPage(doc);
		store.setIndexState(wikiPath, doc.contentHash, doc.mtimeMs);
	});
	return true;
}

/**
 * Index every wiki page, pruning index rows for files that no longer exist.
 * Reads changed pages concurrently and commits all updates + prunes in a single
 * SQLite transaction (1 commit instead of 2N autocommits).
 */
export async function indexAllPages(store: L2IndexStore, l2DataDir: string): Promise<{ indexed: number; pruned: number }> {
	const wikiPaths = await listWikiPagePathsAsync(l2DataDir);
	const present = new Set<string>(wikiPaths);
	const docsToWrite: L2PageDoc[] = [];

	let cursor = 0;
	const concurrency = Math.min(12, Math.max(1, wikiPaths.length));
	await Promise.all(Array.from({ length: concurrency }, async () => {
		while (cursor < wikiPaths.length) {
			const wikiPath = wikiPaths[cursor++];
			const doc = await preparePageDoc(store, l2DataDir, wikiPath);
			if (doc) docsToWrite.push(doc);
		}
	}));

	const toPrune = store.listIndexedPaths().filter((p) => !present.has(p));
	if (docsToWrite.length > 0 || toPrune.length > 0) {
		store.runInTransaction(() => {
			for (const doc of docsToWrite) {
				store.upsertPage(doc);
				store.setIndexState(doc.path, doc.contentHash, doc.mtimeMs);
			}
			for (const p of toPrune) {
				store.deletePage(p);
			}
		});
	}
	return { indexed: docsToWrite.length, pruned: toPrune.length };
}

export function removePageFromIndex(store: L2IndexStore, wikiPath: string): void {
	store.deletePage(wikiPath);
}
