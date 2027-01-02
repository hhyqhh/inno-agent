import { createRequire } from "node:module";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { indexAllPages } from "./l2-indexer.js";
import { L2IndexStore } from "./l2-index-store.js";

let tempDir: string | null = null;
afterEach(async () => {
	if (tempDir) {
		await rm(tempDir, { recursive: true, force: true });
		tempDir = null;
	}
});

describe("L2 indexAllPages nested transaction safety", () => {
	it("prunes deleted wiki pages inside indexAllPages without crashing on nested SQLite transactions", async () => {
		tempDir = await mkdtemp(join(tmpdir(), "l2-indexer-tx-"));
		const wikiDir = join(tempDir, "wiki", "concepts");
		await mkdir(wikiDir, { recursive: true });
		const pageA = join(wikiDir, "alpha.md");
		const pageB = join(wikiDir, "beta.md");
		await writeFile(pageA, "---\ntitle: Alpha\n---\nAlpha content\n");
		await writeFile(pageB, "---\ntitle: Beta\n---\nBeta content\n");

		const store = await L2IndexStore.open(tempDir);
		expect(store).not.toBeNull();
		if (!store) return;
		try {
			const first = await indexAllPages(store, tempDir);
			expect(first).toEqual({ indexed: 2, pruned: 0 });

			// Delete pageB and add pageC so indexAllPages both upserts AND prunes inside one transaction.
			await rm(pageB);
			await writeFile(join(wikiDir, "gamma.md"), "---\ntitle: Gamma\n---\nGamma content\n");

			const second = await indexAllPages(store, tempDir);
			expect(second).toEqual({ indexed: 1, pruned: 1 });
			expect(store.listIndexedPaths().sort()).toEqual([
				"wiki/concepts/alpha.md",
				"wiki/concepts/gamma.md",
			]);
		} finally {
			store.close();
		}
	});

	it("closes the raw SQLite handle when opening a corrupt index database fails", async () => {
		tempDir = await mkdtemp(join(tmpdir(), "l2-corrupt-"));
		await writeFile(join(tempDir, "index.db"), "NOT_A_SQLITE_DB");
		const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
			DatabaseSync: { prototype: { close: () => void } };
		};
		const closeSpy = vi.spyOn(DatabaseSync.prototype, "close");
		try {
			await expect(L2IndexStore.open(tempDir)).resolves.toBeNull();
			expect(closeSpy).toHaveBeenCalledTimes(1);
		} finally {
			closeSpy.mockRestore();
		}
	});

	it("keeps pages and pages_fts consistent when upsertPage fails mid-update", async () => {
		tempDir = await mkdtemp(join(tmpdir(), "l2-upsert-tx-"));
		const store = await L2IndexStore.open(tempDir);
		expect(store).not.toBeNull();
		if (!store) return;
		try {
			store.upsertPage({
				path: "wiki/concepts/alpha.md",
				title: "Original Title",
				type: "concept",
				tags: ["a"],
				sourceIds: [],
				body: "original body alpha",
				contentHash: "h1",
				mtimeMs: 1000,
			});
			const rawDb = (store as unknown as { db: { prepare: (sql: string) => unknown } }).db;
			const origPrepare = rawDb.prepare.bind(rawDb);
			rawDb.prepare = (sql: string) => {
				if (sql.includes("INSERT INTO pages_fts")) {
					return { run: () => { throw new Error("simulated_fts_fault"); } };
				}
				return origPrepare(sql);
			};
			expect(() => store.upsertPage({
				path: "wiki/concepts/alpha.md",
				title: "Updated Title",
				type: "concept",
				tags: ["a"],
				sourceIds: [],
				body: "updated body alpha",
				contentHash: "h2",
				mtimeMs: 2000,
			})).toThrow("simulated_fts_fault");
			rawDb.prepare = origPrepare;
			expect(store.getAllPages()[0]?.title).toBe("Original Title");
			expect(store.searchLexical("original")).toHaveLength(1);
		} finally {
			store.close();
		}
	});
});
