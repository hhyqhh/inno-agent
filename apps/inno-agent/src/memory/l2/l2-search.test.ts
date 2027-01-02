import { describe, expect, it } from "vitest";

import { segmentForFts } from "../l3/sqlite-store.js";
import type { L2IndexStore, L2LexHit, L2PageMeta } from "./l2-index-store.js";
import { searchL2 } from "./l2-search.js";

function page(path: string, title: string, body: string, sourceIds: string[] = [], type = "concept"): L2PageMeta {
	return { path, title, body, sourceIds, type, tags: [] };
}

function lexicalHit(value: L2PageMeta): L2LexHit {
	return { ...value, bm25: -1 };
}

function fakeStore(pages: L2PageMeta[], hits: L2LexHit[]): L2IndexStore {
	return {
		getAllPages: () => pages,
		searchLexical: () => hits,
	} as unknown as L2IndexStore;
}

describe("L2 retrieval", () => {
	it("segments CJK runs into discriminative bigrams", () => {
		expect(segmentForFts("学习计划 Agent42")).toBe("学习 习计 计划 agent42");
	});

	it("expands lexical hits to directly linked pages", async () => {
		const alpha = page("wiki/concepts/alpha.md", "Alpha", "关联 [[Beta]]");
		const beta = page("wiki/concepts/beta.md", "Beta", "Beta details");
		const results = await searchL2(fakeStore([alpha, beta], [lexicalHit(alpha)]), "alpha", { limit: 5 });

		expect(results.map((result) => result.path)).toEqual([alpha.path, beta.path]);
		expect(results[1].via).toContain("graph");
	});

	it("uses shared source provenance as a graph signal", async () => {
		const seed = page("wiki/concepts/seed.md", "Seed", "Seed body", ["source-1"]);
		const sibling = page("wiki/entities/sibling.md", "Sibling", "Sibling body", ["source-1"], "entity");
		const unrelated = page("wiki/entities/other.md", "Other", "Other body", ["source-2"], "entity");
		const results = await searchL2(
			fakeStore([seed, sibling, unrelated], [lexicalHit(seed)]),
			"seed",
			{ limit: 5 },
		);

		expect(results.map((result) => result.path)).toEqual([seed.path, sibling.path]);
		expect(results.find((result) => result.path === sibling.path)?.via).toContain("graph");
	});

	it("rejects OR-matched false positives that only hit generic words while missing domain terms", async () => {
		const pages = [
			page("wiki/concepts/math-order.md", "运算顺序错误", "数学基础计算与常见错误类型分析", ["src-math"]),
			page("wiki/concepts/math-brackets.md", "括号的意义", "二年级数学基础运算题型与类型总结", ["src-math"]),
			page("wiki/concepts/vocab-1.md", "四六级词汇第1批", "英语基础核心词汇列表", ["src-cet"]),
			page("wiki/concepts/vocab-2.md", "四六级词汇第2批", "英语基础与阅读常见题型类型", ["src-cet"]),
			page("wiki/entities/cet.md", "大学英语四六级考试", "汇总 [[四六级词汇第1批]] [[四六级词汇第2批]]", ["src-cet"], "entity"),
		];
		const fakeHits = pages.slice(0, 4).map(lexicalHit);

		const longQuery = await searchL2(fakeStore(pages, fakeHits), "Python 基础 变量 类型 str int print input", { limit: 5 });
		expect(longQuery).toEqual([]);

		const shortQuery = await searchL2(fakeStore(pages, fakeHits), "Python 基础", { limit: 5 });
		expect(shortQuery).toEqual([]);
	});

	it("prevents a zero-lexical-hit hub page from outranking direct lexical matches", async () => {
		const hub = page("wiki/entities/hub.md", "总览中心", "汇总所有笔记", ["src-1", "src-2", "src-3"], "entity");
		const seed1 = page("wiki/concepts/py-var.md", "Python 变量", "Python 变量赋值基础，见 [[总览中心]]", ["src-1"]);
		const seed2 = page("wiki/concepts/py-str.md", "Python 字符串", "Python str 格式化，见 [[总览中心]]", ["src-2"]);
		const seed3 = page("wiki/concepts/py-int.md", "Python 整数", "Python int 运算，见 [[总览中心]]", ["src-3"]);
		const results = await searchL2(
			fakeStore([hub, seed1, seed2, seed3], [lexicalHit(seed1), lexicalHit(seed2), lexicalHit(seed3)]),
			"Python 变量",
			{ limit: 5 },
		);

		expect(results[0]?.path).toBe(seed1.path);
		expect(results[0]?.via).toContain("lexical");
		const hubResult = results.find((result) => result.path === hub.path);
		if (hubResult) {
			expect(hubResult.score).toBeLessThan(results[0]!.score);
		}
	});
});
