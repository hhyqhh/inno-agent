import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { writeText } from "../../storage/file-store.js";
import type { L2Memory } from "./l2-memory.js";
import {
	MAX_WIKI_QUERY_PAGE_CHARS,
	MAX_WIKI_QUERY_TOTAL_CHARS,
	queryWikiHybridDetailed,
} from "./wiki-query.js";

const tempDirs: string[] = [];

function tempDir(): string {
	const root = mkdtempSync(join(tmpdir(), "inno-wiki-query-"));
	tempDirs.push(root);
	return root;
}

afterEach(() => {
	for (const root of tempDirs.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("structured Wiki query results", () => {
	it("keeps path, score, match signals, and source provenance in details", async () => {
		const root = tempDir();
		writeText(join(root, "wiki/index.md"), "# Index");
		writeText(join(root, "wiki/concepts/retrieval.md"), "# 检索练习\n\n正文");
		const memory = {
			dataDir: root,
			search: async () => [{
				path: "wiki/concepts/retrieval.md",
				title: "检索练习",
				type: "concept",
				sourceIds: ["l2src_learning"],
				score: 0.42,
				via: ["lexical", "graph"],
			}],
		} as unknown as L2Memory;

		const result = await queryWikiHybridDetailed(memory, "主动回忆");
		expect(result.mode).toBe("indexed");
		expect(result.hits).toEqual([{
			path: "wiki/concepts/retrieval.md",
			title: "检索练习",
			score: 0.42,
			via: ["lexical", "graph"],
			sourceIds: ["l2src_learning"],
		}]);
		expect(result.text).toContain("wiki/concepts/retrieval.md");
		expect(result.text).not.toContain("## Wiki 索引");
	});

	it("returns wiki index only on empty query and stays compact on no-match", async () => {
		const root = tempDir();
		writeText(join(root, "wiki/index.md"), "# Index\n- [[concepts/math]]");
		const memory = {
			dataDir: root,
			search: async () => [],
		} as unknown as L2Memory;

		const overview = await queryWikiHybridDetailed(memory, "");
		expect(overview.text).toContain("## Wiki 索引");
		expect(overview.text).toContain("concepts/math");

		const missed = await queryWikiHybridDetailed(memory, "Python 异步编程");
		expect(missed.hits).toEqual([]);
		expect(missed.text).toContain("未找到");
		expect(missed.text).not.toContain("## Wiki 索引");
		expect(missed.text).not.toContain("concepts/math");
	});

	it("truncates oversized pages and caps total inline body length across hits", async () => {
		const root = tempDir();
		writeText(join(root, "wiki/index.md"), "# Index");
		const hugeLine = "这是很长的正文段落内容，用来验证单页与总输出长度预算控制。\n";
		const hugeBody = hugeLine.repeat(200);
		const hits = Array.from({ length: 5 }, (_, idx) => {
			const pagePath = `wiki/concepts/page-${idx}.md`;
			writeText(join(root, pagePath), `# 页面 ${idx}\n\n${hugeBody}`);
			return {
				path: pagePath,
				title: `页面 ${idx}`,
				type: "concept",
				sourceIds: [`src-${idx}`],
				score: 1 - idx * 0.1,
				via: ["lexical" as const],
			};
		});
		const memory = {
			dataDir: root,
			search: async () => hits,
		} as unknown as L2Memory;

		const result = await queryWikiHybridDetailed(memory, "正文段落");
		expect(result.hits).toHaveLength(5);
		expect(result.text).toContain("正文已截断");
		expect(result.text).toContain("已达本次返回长度上限");
		expect(result.text.length).toBeLessThan(MAX_WIKI_QUERY_TOTAL_CHARS + 1_500);
		expect(hugeBody.length).toBeGreaterThan(MAX_WIKI_QUERY_PAGE_CHARS);
	});
});
