import { join } from "node:path";
import { readText, fileExists } from "../../storage/file-store.js";
import { readManifest } from "./manifest-store.js";
import type { ManifestEntry } from "./types.js";
import type { L2Memory } from "./l2-memory.js";
import type { L2SearchResult } from "./l2-search.js";

/** Per-page character cap when returning query hits inline. */
export const MAX_WIKI_QUERY_PAGE_CHARS = 2_400;
/** Total character budget for matched page bodies in a single `l2_query` result. */
export const MAX_WIKI_QUERY_TOTAL_CHARS = 8_000;
/** Minimum remaining budget worth inlining a page snippet; below this, emit path pointer only. */
const MIN_WIKI_QUERY_PAGE_SLICE_CHARS = 200;
/** Character cap for `wiki/index.md` overview returned on empty `l2_query`. */
export const MAX_WIKI_INDEX_OVERVIEW_CHARS = 8_000;

function clipAtBoundary(text: string, maxChars: number): { text: string; truncated: boolean } {
	if (text.length <= maxChars) return { text, truncated: false };
	const slice = text.slice(0, maxChars);
	const lastBreak = slice.lastIndexOf("\n");
	const cut = lastBreak > maxChars * 0.6 ? slice.slice(0, lastBreak) : slice;
	return { text: cut.trimEnd(), truncated: true };
}

function formatIndexOverview(index: string): string {
	const clipped = clipAtBoundary(index, MAX_WIKI_INDEX_OVERVIEW_CHARS);
	const body = clipped.truncated
		? `${clipped.text}\n\n…（索引已截断，共 ${index.length} 字；请传入更具体的 query 检索特定页面。）`
		: clipped.text;
	return `## Wiki 索引\n\n${body}\n\n---\n\n提示：传入 query 参数（如「Python async」）可定位并返回相关页面内容。`;
}

function formatNoMatch(trimmed: string): string {
	return `未找到与「${trimmed}」直接相关的 L2 Wiki 页面。\n\n提示：如需查看知识库现有目录，请调用 l2_query（省略或留空 query）；或更换更具体的关键词重试。`;
}

function formatMatchedPages(
	trimmed: string,
	pages: Array<{ title: string; path: string; viaLabel?: string; content: string }>,
): string {
	const sections: string[] = [
		`## 查询结果: "${trimmed}" (${pages.length} 条匹配)`,
		"",
	];
	let remainingBudget = MAX_WIKI_QUERY_TOTAL_CHARS;
	let omittedCount = 0;

	for (const page of pages) {
		const heading = page.viaLabel
			? `### [[${page.title}]]  \`${page.path}\`  (${page.viaLabel})`
			: `### [[${page.title}]]  \`${page.path}\``;
		if (remainingBudget < MIN_WIKI_QUERY_PAGE_SLICE_CHARS) {
			sections.push(`${heading}\n（已达本次返回长度上限，完整内容请按需读取 \`${page.path}\`）\n`);
			omittedCount += 1;
			continue;
		}
		const pageCap = Math.min(MAX_WIKI_QUERY_PAGE_CHARS, remainingBudget);
		const clipped = clipAtBoundary(page.content, pageCap);
		remainingBudget -= clipped.text.length;
		sections.push(`${heading}\n`);
		sections.push(
			clipped.truncated
				? `${clipped.text}\n\n…（正文已截断，共 ${page.content.length} 字；如需全文请读取 \`${page.path}\`）`
				: clipped.text,
		);
		sections.push("---\n");
	}

	if (omittedCount > 0) {
		sections.push(`注：另有 ${omittedCount} 条匹配仅列出标题与路径，避免上下文膨胀。`);
	}
	return sections.join("\n");
}

export interface WikiQueryHit {
	path: string;
	title: string;
	score: number | null;
	via: string[];
	sourceIds: string[];
}

export interface WikiQueryDetailedResult {
	text: string;
	mode: "indexed" | "substring";
	hits: WikiQueryHit[];
}

/**
 * Read the wiki index.
 */
export function readIndex(l2DataDir: string): string {
	const indexPath = join(l2DataDir, "wiki", "index.md");
	if (!fileExists(indexPath)) return "L2 Wiki 尚未初始化，暂无索引。";
	return readText(indexPath);
}

/**
 * Read a specific wiki page by relative path.
 */
export function readWikiPage(l2DataDir: string, relativePath: string): string | null {
	const absPath = join(l2DataDir, relativePath);
	if (!fileExists(absPath)) return null;
	return readText(absPath);
}

/**
 * Search manifest entries by keyword.
 * Searches title, tags, AND wiki page body content for full recall.
 */
export function searchEntries(l2DataDir: string, query: string): ManifestEntry[] {
	const entries = readManifest(l2DataDir);
	const keywords = query.toLowerCase().split(/\s+/).filter(Boolean);
	return entries.filter((entry) => {
		// Search title + tags first (fast path)
		const metaText = [entry.title, ...entry.tags].join(" ").toLowerCase();
		if (keywords.some((kw) => metaText.includes(kw))) return true;
		// Fall back to searching wiki page body content
		for (const wikiPath of entry.wikiPages) {
			const content = readWikiPage(l2DataDir, wikiPath);
			if (content && keywords.some((kw) => content.toLowerCase().includes(kw))) return true;
		}
		return false;
	});
}

/**
 * Query wiki: return index on empty query, or budgeted matched page contents.
 */
export function queryWiki(l2DataDir: string, query: string): string {
	const trimmed = (query ?? "").trim();

	// Empty query → return the index overview (budgeted).
	if (!trimmed) {
		return formatIndexOverview(readIndex(l2DataDir));
	}

	const matches = searchEntries(l2DataDir, trimmed);

	if (matches.length === 0) {
		return formatNoMatch(trimmed);
	}

	const pages: Array<{ title: string; path: string; content: string }> = [];
	for (const entry of matches.slice(0, 5)) {
		for (const wikiPath of entry.wikiPages) {
			const content = readWikiPage(l2DataDir, wikiPath);
			if (content) {
				pages.push({ title: entry.title, path: wikiPath, content });
			}
		}
	}

	if (pages.length === 0) {
		return formatNoMatch(trimmed);
	}
	return formatMatchedPages(trimmed, pages);
}

/**
 * Query wiki via indexed retrieval (BM25 + graph), falling back to
 * the substring {@link queryWiki} when the index store is unavailable.
 */
export async function queryWikiHybridDetailed(l2Memory: L2Memory, query: string): Promise<WikiQueryDetailedResult> {
	const l2DataDir = l2Memory.dataDir;
	const trimmed = (query ?? "").trim();

	if (!trimmed) {
		return {
			text: formatIndexOverview(readIndex(l2DataDir)),
			mode: "indexed",
			hits: [],
		};
	}

	const results = await l2Memory.search(trimmed, 5);
	if (results === null) {
		const matches = searchEntries(l2DataDir, trimmed);
		return {
			text: queryWiki(l2DataDir, query),
			mode: "substring",
			hits: matches.slice(0, 5).flatMap((entry) => entry.wikiPages.map((path) => ({
				path,
				title: entry.title,
				score: null,
				via: ["substring"],
				sourceIds: [entry.id],
			}))),
		};
	}
	if (results.length === 0) {
		return {
			text: formatNoMatch(trimmed),
			mode: "indexed",
			hits: [],
		};
	}

	const pages: Array<{ title: string; path: string; viaLabel: string; content: string }> = [];
	for (const r of results) {
		const content = readWikiPage(l2DataDir, r.path);
		if (content) {
			pages.push({
				title: r.title,
				path: r.path,
				viaLabel: r.via.join("+"),
				content,
			});
		}
	}
	return {
		text: pages.length > 0 ? formatMatchedPages(trimmed, pages) : formatNoMatch(trimmed),
		mode: "indexed",
		hits: results.map((result: L2SearchResult) => ({
			path: result.path,
			title: result.title,
			score: result.score,
			via: result.via,
			sourceIds: result.sourceIds,
		})),
	};
}
