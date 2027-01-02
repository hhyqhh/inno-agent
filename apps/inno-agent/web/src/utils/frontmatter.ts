import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import type { ConfidenceLevel, WikiPageFrontmatter, WikiPageStatus, WikiPageType } from "../types/wiki.js";

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/;

function toScalarString(value: unknown): string {
	if (typeof value === "string") return value;
	if (value instanceof Date) return value.toISOString();
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	return "";
}

function toStringArray(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value.map((item) => toScalarString(item)).filter((item) => item.length > 0);
}

function toOptionalBoolean(value: unknown): boolean | undefined {
	if (typeof value === "boolean") return value;
	if (value === "true") return true;
	if (value === "false") return false;
	return undefined;
}

/**
 * Parse YAML frontmatter from markdown content (supports LF and CRLF).
 * Uses the `yaml` package to handle quoted colons, multiline strings, comments,
 * and nested/flow arrays accurately.
 */
export function parseFrontmatter(content: string): { frontmatter: WikiPageFrontmatter | null; body: string } {
	const match = content.match(FRONTMATTER_RE);
	if (!match) return { frontmatter: null, body: content };

	const yamlBlock = match[1];
	const body = match[2];

	let raw: unknown;
	try {
		raw = parseYaml(yamlBlock);
	} catch {
		return { frontmatter: null, body: content };
	}

	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { frontmatter: null, body: content };
	}

	const fm = raw as Record<string, unknown>;
	const updated = toScalarString(fm.updated);
	const created = toScalarString(fm.created) || updated;
	const related = Array.isArray(fm.related) ? toStringArray(fm.related) : undefined;

	return {
		frontmatter: {
			title: toScalarString(fm.title),
			created,
			type: (toScalarString(fm.type) as WikiPageType) || "source-summary",
			tags: toStringArray(fm.tags),
			...(related ? { related } : {}),
			sources: toStringArray(fm.sources),
			source_ids: toStringArray(fm.source_ids),
			updated,
			status: (toScalarString(fm.status) as WikiPageStatus) || "draft",
			confidence: (toScalarString(fm.confidence) as ConfidenceLevel) || "medium",
			contested: toOptionalBoolean(fm.contested),
			contradictions: toStringArray(fm.contradictions),
		},
		body,
	};
}

export function serializeFrontmatter(fm: WikiPageFrontmatter): string {
	const payload: Record<string, unknown> = {
		title: fm.title,
		created: fm.created || fm.updated,
		type: fm.type,
		tags: fm.tags,
		...(fm.related && fm.related.length > 0 ? { related: fm.related } : {}),
		sources: fm.sources,
		source_ids: fm.source_ids,
		updated: fm.updated,
		status: fm.status,
		confidence: fm.confidence,
		...(fm.contested !== undefined ? { contested: fm.contested } : {}),
		...(fm.contradictions && fm.contradictions.length > 0 ? { contradictions: fm.contradictions } : {}),
	};
	const serialized = stringifyYaml(payload).trimEnd();
	return `---\n${serialized}\n---`;
}
