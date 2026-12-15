import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
});
