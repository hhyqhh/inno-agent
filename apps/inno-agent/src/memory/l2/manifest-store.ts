import { join } from "node:path";
import { readJsonl, readJsonlAsync, withFileLockAsync, writeText, writeTextAsync } from "../../storage/file-store.js";
import type { ManifestEntry } from "./types.js";

const MANIFEST_FILE = "manifest.jsonl";

function getManifestPath(l2DataDir: string): string {
	return join(l2DataDir, MANIFEST_FILE);
}

/** Insert a manifest entry or atomically replace the existing record with the same id. */
export function upsertManifest(l2DataDir: string, entry: ManifestEntry): void {
	const entries = readManifest(l2DataDir);
	const index = entries.findIndex((candidate) => candidate.id === entry.id);
	if (index >= 0) entries[index] = entry;
	else entries.push(entry);
	const lines = entries.map((candidate) => JSON.stringify(candidate)).join("\n");
	writeText(getManifestPath(l2DataDir), lines ? `${lines}\n` : "");
}

/** Cross-process lock-protected async variant of manifest upsert for concurrent workers. */
export async function upsertManifestAsync(l2DataDir: string, entry: ManifestEntry): Promise<void> {
	const path = getManifestPath(l2DataDir);
	await withFileLockAsync(path, async () => {
		const entries = await readJsonlAsync<ManifestEntry>(path);
		const index = entries.findIndex((candidate) => candidate.id === entry.id);
		if (index >= 0) entries[index] = entry;
		else entries.push(entry);
		const lines = entries.map((candidate) => JSON.stringify(candidate)).join("\n");
		await writeTextAsync(path, lines ? `${lines}\n` : "");
	});
}

export function readManifest(l2DataDir: string): ManifestEntry[] {
	return readJsonl<ManifestEntry>(getManifestPath(l2DataDir));
}

export function readManifestAsync(l2DataDir: string): Promise<ManifestEntry[]> {
	return readJsonlAsync<ManifestEntry>(getManifestPath(l2DataDir));
}

/** Cross-process lock-protected async variant of manifest wiki path removal. */
export async function removeWikiPathFromManifestAsync(l2DataDir: string, wikiPath: string): Promise<boolean> {
	const path = getManifestPath(l2DataDir);
	return withFileLockAsync(path, async () => {
		const entries = await readJsonlAsync<ManifestEntry>(path);
		let changed = false;
		for (const entry of entries) {
			if (entry.wikiPages.includes(wikiPath)) {
				entry.wikiPages = entry.wikiPages.filter((p) => p !== wikiPath);
				changed = true;
			}
		}
		if (changed) {
			const lines = entries.map((e) => JSON.stringify(e)).join("\n");
			await writeTextAsync(path, lines ? `${lines}\n` : "");
		}
		return changed;
	});
}

export function findManifestByHash(l2DataDir: string, contentHash: string): ManifestEntry | undefined {
	return readManifest(l2DataDir).find((e) => e.contentHash === contentHash);
}

export function findManifestBySourceIdentity(l2DataDir: string, identity: string): ManifestEntry | undefined {
	const normalized = identity.trim();
	if (!normalized) return undefined;
	return readManifest(l2DataDir).find((entry) => entry.source.identity?.trim() === normalized);
}
