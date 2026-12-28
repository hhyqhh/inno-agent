import { createHash } from "node:crypto";
import { normalizeWikiLink } from "./wiki-links.js";

export type LinkablePageType = "entity" | "concept";

export interface LinkedItem {
	title: string;
	type: LinkablePageType;
	description: string;
	tags: string[];
}

export const MAX_LINKED_ITEMS = 20;
const MAX_ITEM_TAGS = 3;

export function slugifyTitle(title: string): string {
	const slug = title
		.toLowerCase()
		.replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 60);
	if (slug) return slug;
	return createHash("sha256").update(title).digest("hex").slice(0, 12);
}

export function cleanTitle(title: string): string {
	return title
		.split("|")[0]
		.trim()
		.replace(/^#+\s*/, "")
		.replace(/\s+/g, " ");
}

export function cleanTag(tag: string): string {
	return tag.trim().replace(/^#+/, "").replace(/\s+/g, "-").slice(0, 40);
}

export function isUsefulTitle(title: string): boolean {
	if (title.length < 2 || title.length > 80) return false;
	if (/^https?:\/\//i.test(title)) return false;
	if (/[\\/*?:"<>|]/.test(title)) return false;
	return true;
}

export function extractWikiLinks(content: string): string[] {
	const seen = new Set<string>();
	const titles: string[] = [];
	const linkPattern = /\[\[([^\]]+)\]\]/g;
	let match: RegExpExecArray | null;
	while ((match = linkPattern.exec(content)) !== null) {
		const title = cleanTitle(match[1]);
		if (!isUsefulTitle(title) || seen.has(title)) continue;
		seen.add(title);
		titles.push(title);
	}
	return titles;
}

export function looksLikeEntity(title: string): boolean {
	if (/\b(et al\.?|Inc\.?|Corp\.?|Ltd\.?|LLC)\b/i.test(title)) return true;
	if (/\b(IEEE|ACM|ISO)\b/.test(title)) return true;
	if (/[A-Za-z]+\s+\d{4}/.test(title)) return true;
	return false;
}

export function fallbackItems(content: string): LinkedItem[] {
	return extractWikiLinks(content).slice(0, MAX_LINKED_ITEMS).map((title) => ({
		title,
		type: looksLikeEntity(title) ? "entity" : "concept",
		description: "由 L2 自动从资料摘要中的双链识别，待进一步完善。",
		tags: [],
	}));
}

/**
 * The source summary is the authority for which wikilinks must become pages.
 * LLM extraction may improve their types/descriptions, but it cannot silently
 * omit a link that is already present in the persisted summary.
 */
export function reconcileSummaryItems(summary: string, extracted: LinkedItem[]): LinkedItem[] {
	const explicitTitles = extractWikiLinks(summary).slice(0, MAX_LINKED_ITEMS);
	if (explicitTitles.length === 0) return extracted.slice(0, MAX_LINKED_ITEMS);

	const extractedByTitle = new Map(extracted.map((item) => [normalizeWikiLink(item.title), item]));
	return explicitTitles.map((title) => {
		const item = extractedByTitle.get(normalizeWikiLink(title));
		return item
			? { ...item, title }
			: {
					title,
					type: looksLikeEntity(title) ? "entity" : "concept",
					description: "由 L2 自动从资料摘要中的双链识别，待进一步完善。",
					tags: [],
				};
	});
}

export function parseLinkedItemsJson(text: string): LinkedItem[] {
	const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
	const start = trimmed.indexOf("{");
	const end = trimmed.lastIndexOf("}");
	if (start < 0 || end < start) return [];
	const parsed = JSON.parse(trimmed.slice(start, end + 1)) as { items?: unknown };
	if (!Array.isArray(parsed.items)) return [];

	const items: LinkedItem[] = [];
	const seen = new Set<string>();
	for (const raw of parsed.items) {
		if (!raw || typeof raw !== "object") continue;
		const record = raw as Record<string, unknown>;
		const title = typeof record.title === "string" ? cleanTitle(record.title) : "";
		const type = record.type === "entity" ? "entity" : record.type === "concept" ? "concept" : null;
		if (!title || !type || !isUsefulTitle(title) || seen.has(title)) continue;
		seen.add(title);
		items.push({
			title,
			type,
			description:
				typeof record.description === "string" && record.description.trim()
					? record.description.trim()
					: "由 L2 自动识别，待进一步完善。",
			tags: Array.isArray(record.tags)
				? record.tags
						.filter((value): value is string => typeof value === "string")
						.map(cleanTag)
						.filter(Boolean)
						.slice(0, MAX_ITEM_TAGS)
				: [],
		});
	}
	return items;
}
