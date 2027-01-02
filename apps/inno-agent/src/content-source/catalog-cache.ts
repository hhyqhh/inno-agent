import { join } from "node:path";
import { createHash } from "node:crypto";
import { readJsonAsync, writeJsonAsync } from "../storage/file-store.js";
import type { ContentCategory } from "./types.js";

type CatalogCacheEntry = {
	items: unknown[];
};

// v3 retains the v2 item schema but replaces raw configuration keys with digests.
const CATALOG_CACHE_VERSION = 3;

export function catalogKey(serializedHub: string): string {
	return createHash("sha256").update(serializedHub).digest("hex");
}

type CatalogCacheFile = {
	version: number;
	hubKey: string;
	entries: Partial<Record<ContentCategory, CatalogCacheEntry>>;
};

/** Persistent stale-while-revalidate snapshots for the remote content hub. */
export class CatalogSnapshotCache {
	private readonly cachePath: string;
	private cacheHubKey = "";
	private entries: Partial<Record<ContentCategory, CatalogCacheEntry>> = {};

	constructor(dataDir: string, private readonly getHubKey: () => string) {
		this.cachePath = join(dataDir, "content-hub", "catalog.json");
	}

	async getItems<T>(category: ContentCategory): Promise<T[] | null> {
		await this.ensureLoaded();
		const entry = this.entries[category];
		return entry ? entry.items as T[] : null;
	}

	async save(category: ContentCategory, items: unknown[], key: string): Promise<void> {
		if (this.getHubKey() !== key) return;
		await this.ensureLoaded();
		if (this.getHubKey() !== key) return;
		this.entries[category] = {
			items,
		};
		await writeJsonAsync<CatalogCacheFile>(this.cachePath, {
			version: CATALOG_CACHE_VERSION,
			hubKey: key,
			entries: this.entries,
		}, { mode: 0o600 });
	}

	invalidate(): void {
		this.cacheHubKey = "";
		this.entries = {};
	}

	private loading?: Promise<void>;

	private async ensureLoaded(): Promise<void> {
		while (this.cacheHubKey !== this.getHubKey()) {
			this.loading ??= this.load().finally(() => { this.loading = undefined; });
			await this.loading;
		}
	}

	private async load(): Promise<void> {
		const key = this.getHubKey();
		if (this.cacheHubKey === key) return;
		let persisted = await readJsonAsync<CatalogCacheFile | null>(this.cachePath, null);
		// Scrub the old key even offline or after a token change, before serving a cached result.
		if (persisted && persisted.version < CATALOG_CACHE_VERSION && typeof persisted.hubKey === "string") {
			persisted = {
				version: CATALOG_CACHE_VERSION,
				hubKey: catalogKey(persisted.hubKey),
				entries: persisted.version === 2 ? persisted.entries : {},
			};
			await writeJsonAsync(this.cachePath, persisted, { mode: 0o600 });
		}
		if (key !== this.getHubKey()) return;
		this.cacheHubKey = key;
		this.entries = {};
		if (persisted?.version !== CATALOG_CACHE_VERSION || persisted.hubKey !== key || !persisted.entries) return;
		for (const category of ["skills", "presets"] as const) {
			const entry = persisted.entries[category];
			if (entry && Array.isArray(entry.items)) this.entries[category] = entry;
		}
	}
}
