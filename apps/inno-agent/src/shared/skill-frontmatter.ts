import { isMap, isScalar, parseDocument } from "yaml";

const FRONTMATTER_RE = /^---\n([\s\S]*?)\n---(?:\n|$)/;

function extractFrontmatterBlock(content: string): string | null {
	const normalized = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
	const match = normalized.match(FRONTMATTER_RE);
	return match ? match[1] : null;
}

/**
 * Parse SKILL.md YAML frontmatter into flat scalar fields using the `yaml`
 * package (preserving first occurrence when duplicate keys exist and tolerating
 * block scalars, quoted colons, comments, and CRLF line endings).
 */
export function parseSkillFrontmatter(content: string): Record<string, string | boolean> {
	const yamlBlock = extractFrontmatterBlock(content);
	if (!yamlBlock) return {};

	let doc;
	try {
		doc = parseDocument(yamlBlock, { uniqueKeys: false });
	} catch {
		return {};
	}
	if (doc.errors.length > 0 || !isMap(doc.contents)) return {};

	const fm: Record<string, string | boolean> = {};
	for (const pair of doc.contents.items) {
		if (!isScalar(pair.key) || !isScalar(pair.value)) continue;
		const key = String(pair.key.value ?? "").trim();
		if (!key || key in fm) continue;

		const val = pair.value.value;
		if (typeof val === "boolean") {
			fm[key] = val;
		} else if (typeof val === "string") {
			fm[key] = val;
		} else if (typeof val === "number") {
			// Preserve raw literal formatting for unquoted versions such as `version: 1.0`.
			fm[key] = pair.value.source?.trim() || String(val);
		} else if (val instanceof Date) {
			fm[key] = pair.value.source?.trim() || val.toISOString();
		} else if (val != null) {
			fm[key] = String(val);
		}
	}
	return fm;
}

/** Read the small subset of SKILL.md frontmatter needed by the UI (supports YAML block scalars). */
export function extractFrontmatterFields(content: string): { description: string; category: string; version: string } {
	const fm = parseSkillFrontmatter(content);
	const asTrimmed = (key: string): string => {
		const raw = fm[key];
		if (typeof raw === "string") return raw.replace(/\s+/g, " ").trim();
		if (typeof raw === "boolean") return String(raw);
		return "";
	};
	return {
		description: asTrimmed("description"),
		category: asTrimmed("category"),
		version: asTrimmed("version"),
	};
}
