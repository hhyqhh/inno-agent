import { mkdir } from "node:fs/promises";
import { basename } from "node:path";
import { isWindowsSafePathSegment, toWikiPath, wikiPathJoin } from "./wiki-paths.js";
import { currentWikiDate } from "./wiki-date.js";
import { parse as parseYaml, Document as YamlDocument } from "yaml";
import type {
	WikiPageFrontmatter,
	WikiPageType,
	WikiPageStatus,
	ConfidenceLevel,
	ManifestEntry,
	WikiPrerequisite,
} from "./types.js";
import { logger } from "../../logger.js";
import { ContainedFileEscapeError, resolveContainedPathAsync } from "../../utils/path-safety.js";
import { readManifestAsync } from "./manifest-store.js";
import { commitWikiPage, readWikiPageSnapshot, resolveWikiRootAsync, updateWikiPageAsync, wikiContentHash, wikiPageTarget } from "./wiki-page-store.js";
import { splitFrontmatter } from "./wiki-page-model-view.js";
import { listWikiPagePathsAsync } from "./wiki-page-files.js";

// ============================================================================
// Frontmatter serialization — backed by the `yaml` library
// ============================================================================

/**
 * Serialize wiki frontmatter to a `---`-delimited YAML block. Keys are emitted
 * in the historical on-disk order and `tags` is kept as an inline flow sequence
 * so pages touched by an update produce minimal diffs.
 */
export function serializeFrontmatter(fm: WikiPageFrontmatter): string {
	const obj: Record<string, unknown> = {
		title: fm.title,
		created: fm.created || fm.updated,
		type: fm.type,
		tags: fm.tags,
		related: fm.related ?? [],
		sources: fm.sources,
		source_ids: fm.source_ids,
		updated: fm.updated,
		status: fm.status,
		confidence: fm.confidence,
	};
	if (fm.contested !== undefined) obj.contested = fm.contested;
	if (fm.contradictions && fm.contradictions.length > 0) obj.contradictions = fm.contradictions;
	if (fm.concept_id) obj.concept_id = fm.concept_id;
	if (fm.prerequisites && fm.prerequisites.length > 0) obj.prerequisites = fm.prerequisites;

	const doc = new YamlDocument(obj);
	const tagsNode = doc.get("tags", true) as { flow?: boolean } | undefined;
	if (tagsNode && typeof tagsNode === "object") tagsNode.flow = true;
	const relatedNode = doc.get("related", true) as { flow?: boolean } | undefined;
	if (relatedNode && typeof relatedNode === "object") relatedNode.flow = true;

	// The yaml lib pads flow collections (`[ a, b ]`); strip the inner padding
	// to match the legacy `[a, b]` format and minimize diffs.
	const yamlBody = doc.toString({ lineWidth: 0 })
		.replace(/^tags: \[ (.*) \]$/m, "tags: [$1]")
		.replace(/^related: \[ (.*) \]$/m, "related: [$1]");
	return `---\n${yamlBody}---`;
}

export function parseFrontmatter(content: string): { frontmatter: WikiPageFrontmatter | null; body: string } {
	const parts = splitFrontmatter(content);
	if (!parts) return { frontmatter: null, body: content };

	const body = parts.markdown;
	let raw: Record<string, unknown>;
	try {
		const parsed = parseYaml(parts.yaml) as unknown;
		raw = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
	} catch (err) {
		logger.warn({ err }, "failed to parse wiki frontmatter YAML");
		raw = {};
	}

	const asString = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
	const asStringArray = (v: unknown): string[] =>
		Array.isArray(v) ? v.map((x) => asString(x)).filter(Boolean) : [];
	const contestedRaw = raw.contested;
	const contested =
		contestedRaw === true || contestedRaw === "true"
			? true
			: contestedRaw === false || contestedRaw === "false"
				? false
				: undefined;
	const prerequisites: WikiPrerequisite[] = Array.isArray(raw.prerequisites)
		? raw.prerequisites.flatMap((value) => {
			if (!value || typeof value !== "object" || Array.isArray(value)) return [];
			const item = value as Record<string, unknown>;
			const conceptId = asString(item.concept_id).trim();
			if (!conceptId) return [];
			const relation = item.relation === "supporting" ? "supporting" as const : "required" as const;
			const source: WikiPrerequisite["source"] = item.source === "curated"
				|| item.source === "teacher"
				|| item.source === "model_inferred"
				? item.source
				: "imported" as const;
			const numberOrUndefined = (candidate: unknown): number | undefined =>
				typeof candidate === "number" && Number.isFinite(candidate) ? candidate : undefined;
			return [{
				concept_id: conceptId,
				relation,
				required_level: numberOrUndefined(item.required_level),
				importance: numberOrUndefined(item.importance),
				source,
				source_confidence: numberOrUndefined(item.source_confidence),
				rationale: asString(item.rationale) || undefined,
				scope: asString(item.scope) || undefined,
			}];
		})
		: [];
	const frontmatter: WikiPageFrontmatter = {
		title: asString(raw.title),
		created: asString(raw.created) || asString(raw.updated),
		type: (raw.type as WikiPageType) ?? "source-summary",
		tags: asStringArray(raw.tags),
		sources: asStringArray(raw.sources),
		source_ids: asStringArray(raw.source_ids),
		updated: asString(raw.updated),
		status: (raw.status as WikiPageStatus) ?? "draft",
		confidence: (raw.confidence as ConfidenceLevel) ?? "medium",
		contested,
		contradictions: asStringArray(raw.contradictions),
	};
	const related = asStringArray(raw.related);
	frontmatter.related = related;
	const conceptId = asString(raw.concept_id).trim();
	if (conceptId) frontmatter.concept_id = conceptId;
	if (prerequisites.length > 0) frontmatter.prerequisites = prerequisites;

	return {
		frontmatter,
		body,
	};
}

function defaultSchemaContent(): string {
	return `# Wiki Schema

## Page Types

| Type | Directory | Purpose |
|------|-----------|---------|
| entity | wiki/entities/ | Named things (people, tools, organizations, datasets) |
| concept | wiki/concepts/ | Ideas, techniques, phenomena, frameworks |
| source | wiki/sources/ | Papers, articles, talks, books, blog posts |
| query | wiki/queries/ | Open questions under active investigation |
| comparison | wiki/comparisons/ | Side-by-side analysis of related entities |
| synthesis | wiki/synthesis/ | Cross-cutting summaries and conclusions |
| overview | wiki/ | High-level project summary (one per project) |

## Naming Conventions

- Files: \`kebab-case.md\`
- Entities: match official name where possible (e.g., \`openai.md\`, \`gpt-4.md\`)
- Concepts: descriptive noun phrases (e.g., \`chain-of-thought.md\`)
- Sources: \`author-year-slug.md\` (e.g., \`wei-2022-cot.md\`)
- Queries: question as slug (e.g., \`does-scale-improve-reasoning.md\`)

## Frontmatter

Source pages also include:
\`\`\`yaml
authors: []
year: YYYY
url: ""
venue: ""
\`\`\`

All pages must include YAML frontmatter:

\`\`\`yaml
---
type: entity | concept | source | query | comparison | synthesis | overview
title: Human-readable title
tags: []
related: []
created: YYYY-MM-DD
updated: YYYY-MM-DD
---
\`\`\`

Concept pages may additionally declare a stable concept id and directional teaching dependencies:

\`\`\`yaml
concept_id: physics.inclined_plane_acceleration
prerequisites:
  - concept_id: physics.force_decomposition
    relation: required
    required_level: 0.65
    importance: 0.9
    source: teacher
    source_confidence: 0.9
    rationale: The learner must resolve forces along the incline.
    scope: high-school-physics-standard-problem
\`\`\`

An ordinary \`[[wikilink]]\` means only that two pages are related. It must not be treated as a prerequisite unless the directional relationship is declared above.

## Index Format

\`wiki/index.md\` lists all pages grouped by type. Each entry:
\`\`\`
- [[page-slug]] — one-line description
\`\`\`

## Log Format

\`wiki/log.md\` records activity in reverse chronological order:
\`\`\`
## YYYY-MM-DD

- Action taken / finding noted
\`\`\`

## Cross-referencing Rules

- Use \`[[page-slug]]\` syntax to link between wiki pages
- Every entity and concept should appear in \`wiki/index.md\`
- Queries link to the sources and concepts they draw on
- Synthesis pages cite all contributing sources via \`related:\`

## Contradiction Handling

When sources contradict each other:
1. Note the contradiction in the relevant concept or entity page
2. Create or update a query page to track the open question
3. Link both sources from the query page
4. Resolve in a synthesis page once sufficient evidence exists
`;
}

function defaultPurposeContent(): string {
	return `# Project Purpose

## Goal

<!-- What are you trying to understand or build? -->

## Key Questions

<!-- List the primary questions driving this project -->

1.
2.
3.

## Scope

**In scope:**
-

**Out of scope:**
-

## Thesis

<!-- Your current working hypothesis or conclusion (update as the project progresses) -->

> TBD
`;
}

function initialIndexContent(): string {
	// Project setup creates no index. Ingestion materializes this
	// seed when the first successful ingest adds Recently Updated entries.
	return "# Wiki Index\n";
}

function initialLogContent(): string {
	const today = currentWikiDate();
	return [
		"# L2 Wiki Log",
		"",
		"> Chronological record of L2 wiki maintenance actions. Append-only.",
		"> Format: `## [YYYY-MM-DD] action | subject`.",
		"",
		`## [${today}] create | L2 Wiki initialized`,
		"- System default initialization completed automatically.",
		"",
	].join("\n");
}

async function ensureNavigationPage(l2DataDir: string, name: string, seed: () => string): Promise<void> {
	const target = await wikiPageTarget(l2DataDir, wikiPathJoin("wiki", name));
	await updateWikiPageAsync(target, (current) => current === null ? seed() : null);
}

async function readPageText(l2DataDir: string, path: string): Promise<string> {
	const target = await wikiPageTarget(l2DataDir, path);
	return (await readWikiPageSnapshot(target)) ?? "";
}

export async function readMaintenanceContext(l2DataDir: string) {
	await ensureL2Directories(l2DataDir);
	const [schema, purpose, storedIndex, overview, log] = await Promise.all([
		readPageText(l2DataDir, "wiki/SCHEMA.md"),
		readPageText(l2DataDir, "wiki/PURPOSE.md"),
		readPageText(l2DataDir, "wiki/index.md"),
		readPageText(l2DataDir, "wiki/analysis/overview.md"),
		readPageText(l2DataDir, "wiki/log.md"),
	]);
	const index = storedIndex === initialIndexContent() ? "" : storedIndex;
	const recentLog = log.split("\n").slice(-80).join("\n");
	return { schema, purpose, index, overview, recentLog };
}

// ============================================================================
// Source summary page
// ============================================================================

function sourcePageFilename(title: string, id: string): string {
	const slug = title
		.toLowerCase()
		.replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 50);
	return `${slug}-${id.slice(-6)}.md`;
}

function stableSourceSlugHash(value: string): string {
	let hash = 0x811c9dc5;
	for (let index = 0; index < value.length; index += 1) {
		hash ^= value.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(36);
}

/** Derive a stable source-page slug from the source identity. */
function sourceSummarySlugFromIdentity(sourceIdentity: string): string {
	const parts = toWikiPath(sourceIdentity).replace(/\.[^/.]+$/, "").split("/").map((part) => part.trim()).filter(Boolean);
	if (parts.length === 1 && isWindowsSafePathSegment(parts[0]) && !/[\x00-\x1f]/.test(parts[0]) && parts[0].length <= 120) {
		return parts[0];
	}
	const slug = parts.map((part) => {
		const structural = part.normalize("NFKC").trim().replace(/\s+/g, "-")
			.replace(/[^\p{L}\p{N}-]/gu, "").replace(/^-|-$/g, "").toLowerCase();
		const readable = structural.replace(/-+/g, "-") || "source";
		return `${Math.max(1, Array.from(structural || "source").length)}-${readable}`;
	}).join("--");
	const hash = stableSourceSlugHash(sourceIdentity);
	const full = `${slug || "source"}--${hash}`;
	if (full.length <= 120) return full;
	const prefix = slug.slice(0, 120 - hash.length - 2).replace(/-+$/, "");
	return `${prefix || "source"}--${hash}`;
}

export function getSourcePagePath(entry: Pick<ManifestEntry, "title" | "id">, sourceIdentity?: string): string {
	const filename = sourceIdentity
		? `${sourceSummarySlugFromIdentity(sourceIdentity)}.md`
		: sourcePageFilename(entry.title, entry.id);
	return wikiPathJoin("wiki", "sources", filename);
}

/** Choose a source page and its CAS baseline together. A matching filename
 * alone never grants a new source permission to replace an existing note. */
export async function resolveSourcePage(
	l2DataDir: string, entry: ManifestEntry, identity: string,
): Promise<{ path: string; version: string | null }> {
	const base = getSourcePagePath(entry, identity);
	const alternate = base.slice(0, -3) + "--" + stableSourceSlugHash(entry.id) + ".md";
	const prior = entry.wikiPages.find((path) => path === base || path === alternate);
	for (const path of new Set([prior ?? base, alternate])) {
		const target = await wikiPageTarget(l2DataDir, path);
		const existing = await readWikiPageSnapshot(target);
		if (existing === null) return { path, version: null };
		const ids = parseFrontmatter(existing).frontmatter?.source_ids ?? [];
		if ((ids.length === 1 && ids[0] === entry.id) || (!ids.length && path === prior)) {
			return { path, version: wikiContentHash(existing) };
		}
	}
	throw new Error("Source summary path already belongs to another source");
}

/**
 * Create a wiki source summary page.
 * @param summaryBody - LLM-generated summary markdown (or full content as fallback)
 * @param extractedPath - relative path to the full extracted file, for reference
 * Returns the relative path from l2DataDir.
 */
export async function createSourcePage(
	l2DataDir: string,
	entry: ManifestEntry,
	summaryBody: string,
	extractedPath?: string,
	sourceIdentity?: string,
	expectedHash: string | null = null,
	sourcePagePath = getSourcePagePath(entry, sourceIdentity),
): Promise<string> {
	const target = await wikiPageTarget(l2DataDir, sourcePagePath);
	const fm: WikiPageFrontmatter = {
		title: entry.title,
		created: new Date().toISOString().slice(0, 10),
		type: "source-summary",
		tags: mergeUniqueTags(["source-summary"], entry.tags),
		sources: [sourceIdentity ?? entry.source.identity ?? entry.rawPath],
		source_ids: [entry.id],
		updated: new Date().toISOString().slice(0, 10),
		status: "draft",
		confidence: "medium",
	};
	const ref = extractedPath ? `\n## 来源\n\n完整提取文本: \`${extractedPath}\`\n` : "";
	const body = `\n# ${entry.title}\n\n${summaryBody}\n${ref}`;
	await commitWikiPage(target, serializeFrontmatter(fm) + body, expectedHash);
	return target.wikiPath;
}

// ============================================================================
// Index maintenance
// ============================================================================

async function readWikiPageIndexItem(
	l2DataDir: string,
	fallbackTitle: string,
	wikiPath: string,
): Promise<{ type: WikiPageType; title: string; path: string }> {
	const content = await readPageText(l2DataDir, wikiPath);
	const { frontmatter } = parseFrontmatter(content);
	if (frontmatter) {
		return { type: frontmatter.type, title: frontmatter.title || fallbackTitle, path: wikiPath };
	}
	if (wikiPath.includes("wiki/entities/")) return { type: "entity", title: fallbackTitle, path: wikiPath };
	if (wikiPath.includes("wiki/concepts/")) return { type: "concept", title: fallbackTitle, path: wikiPath };
	if (wikiPath.includes("wiki/queries/")) return { type: "query", title: fallbackTitle, path: wikiPath };
	if (wikiPath.includes("wiki/comparisons/")) return { type: "comparison", title: fallbackTitle, path: wikiPath };
	if (wikiPath.includes("wiki/synthesis/")) return { type: "synthesis", title: fallbackTitle, path: wikiPath };
	if (wikiPath.includes("wiki/analysis/")) return { type: "analysis", title: fallbackTitle, path: wikiPath };
	return { type: "source-summary", title: fallbackTitle, path: wikiPath };
}

/**
 * Rebuild wiki/index.md from all manifest entries, grouped by page frontmatter type.
 */
export async function rebuildIndex(l2DataDir: string, entries?: ManifestEntry[]): Promise<void> {
	const target = await wikiPageTarget(l2DataDir, "wiki/index.md");
	await ensureNavigationPage(l2DataDir, "SCHEMA.md", defaultSchemaContent);
	// Concurrent archives and page edits must not publish an older snapshot last.
	await updateWikiPageAsync(target, async () => {
		const manifest = entries ?? await readManifestAsync(l2DataDir);
		return renderIndex(manifest, await listWikiPagesForIndex(l2DataDir, manifest));
	});
}

function renderIndex(entries: ManifestEntry[], allPages: Awaited<ReturnType<typeof listWikiPagesForIndex>>): string {
	const byPath = new Map(allPages.map((item) => [item.path, item]));
	const orderedPaths: string[] = [];
	const seen = new Set<string>();
	for (const entry of [...entries].reverse()) {
		for (const wikiPath of entry.wikiPages) {
			if (seen.has(wikiPath) || !byPath.has(wikiPath)) continue;
			seen.add(wikiPath);
			orderedPaths.push(wikiPath);
		}
	}
	for (const item of allPages) {
		if (seen.has(item.path)) continue;
		seen.add(item.path);
		orderedPaths.push(item.path);
	}
	const lines = [
		"# Wiki Index", "", "## Entities", "", "## Concepts", "", "## Sources", "",
		"## Queries", "", "## Comparisons", "", "## Synthesis", "", "## Recently Updated",
	];
	for (const wikiPath of orderedPaths.slice(0, 200)) {
		const item = byPath.get(wikiPath)!;
		const target = wikiPath.replace(/^wiki\//, "").replace(/\.md$/i, "");
		lines.push(`- [[${target}]] — ${item.title}`);
	}
	lines.push("");
	return lines.join("\n");
}

function normalizeIndexTarget(target: string): string {
	return target.replaceAll("\\", "/").replace(/^\.\//, "").replace(/^wiki\//i, "").replace(/\.md$/i, "").toLowerCase();
}

function updateBoundedRecentIndexSection(index: string, additions: string[]): string {
	const section = "## Recently Updated";
	const lines = index.trimEnd().split("\n");
	const start = lines.findIndex((line) => line.trim() === section);
	const prefix = start >= 0 ? lines.slice(0, start) : lines;
	const sectionEnd = start >= 0
		? lines.findIndex((line, position) => position > start && /^##\s+/.test(line))
		: -1;
	const existing = start >= 0
		? lines.slice(start + 1, sectionEnd >= 0 ? sectionEnd : undefined).filter((line) => /^-\s+/.test(line))
		: [];
	const suffix = sectionEnd >= 0 ? lines.slice(sectionEnd) : [];
	const recent = Array.from(new Set([...additions, ...existing])).slice(0, 200);
	return [...prefix, "", section, ...recent, ...(suffix.length ? ["", ...suffix] : []), ""].join("\n");
}

/** Update the deterministic wiki index after an ingest. */
export async function updateIndexAfterIngestAsync(l2DataDir: string, writtenPaths: string[]): Promise<boolean> {
	const candidates = Array.from(new Set(writtenPaths.map((path) => path.replaceAll("\\", "/"))))
		.filter((path) => path.startsWith("wiki/") && path.endsWith(".md")
			&& !["wiki/index.md", "wiki/overview.md", "wiki/log.md"].includes(path));
	if (candidates.length === 0) return false;

	const indexPage = await wikiPageTarget(l2DataDir, "wiki/index.md");
	return updateWikiPageAsync(indexPage, async (rawIndex) => {
		const index = rawIndex || "# Wiki Index\n";
		const knownTargets = new Set(
			Array.from(index.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g))
				.map((match) => normalizeIndexTarget(match[1])),
		);
		const additions: string[] = [];
		for (const path of candidates) {
			const target = path.replace(/^wiki\//, "").replace(/\.md$/i, "");
			if (knownTargets.has(normalizeIndexTarget(target))) continue;
			const content = await readPageText(l2DataDir, path);
			const parsed = parseFrontmatter(content);
			const title = parsed.frontmatter?.title?.trim() || basename(path).replace(/\.md$/i, "");
			additions.push(`- [[${target}]] — ${title}`);
		}
		return additions.length > 0 ? updateBoundedRecentIndexSection(index, additions) : null;
	});
}

// ============================================================================
// Log maintenance
// ============================================================================

async function updateWikiLog(l2DataDir: string, append: (existing: string) => string): Promise<void> {
	const target = await wikiPageTarget(l2DataDir, "wiki/log.md");
	await updateWikiPageAsync(target, (current) => append(current ?? ""));
}

export async function appendLogAsync(l2DataDir: string, action: string, title: string, details?: string): Promise<void> {
	await updateWikiLog(l2DataDir, (existing) => {
		const base = existing.trim() ? existing : initialLogContent();
		let entry = `\n## [${currentWikiDate()}] ${action} | ${title}\n`;
		if (details) entry += `${details.trim()}\n`;
		return `${base}${entry}`;
	});
}

export async function appendDeterministicIngestLogAsync(l2DataDir: string, sourceIdentity: string): Promise<void> {
	await updateWikiLog(l2DataDir, (existing) => {
		const entry = `## [${currentWikiDate()}] ingest | ${sourceIdentity}`;
		return existing.trim()
			? `${existing.trimEnd()}\n\n${entry}\n`
			: `# Wiki Log\n\n${entry}\n`;
	});
}

export async function appendRawLogBlockAsync(l2DataDir: string, rawBlock: string): Promise<void> {
	const content = rawBlock.trim();
	if (!content) return;
	await updateWikiLog(l2DataDir, (existing) => existing.trim() ? `${existing.trim()}\n\n${content}` : content);
}

// ============================================================================
// Directory initialization
// ============================================================================

export async function ensureL2Directories(l2DataDir: string): Promise<void> {
	const wikiRoot = await resolveWikiRootAsync(l2DataDir);
	if (!wikiRoot) throw new ContainedFileEscapeError("Invalid wiki root");
	const directories = await Promise.all([
		...["raw/uploads", "raw/web", "raw/conversations", "raw/research", "extracted"]
			.map((path) => resolveContainedPathAsync(l2DataDir, path)),
		...["sources", "entities", "concepts", "queries", "comparisons", "synthesis", "analysis"]
			.map((path) => resolveContainedPathAsync(wikiRoot, path)),
	]);
	for (const directory of directories) {
		if (!directory) throw new ContainedFileEscapeError("Invalid L2 directory");
		await mkdir(directory, { recursive: true });
	}
	await ensureNavigationPage(l2DataDir, "SCHEMA.md", defaultSchemaContent);
	await ensureNavigationPage(l2DataDir, "PURPOSE.md", defaultPurposeContent);
	await ensureNavigationPage(l2DataDir, "index.md", initialIndexContent);
	// The first ingest owns the first model-visible log entry.
	await ensureNavigationPage(l2DataDir, "log.md", () => "");
}

function mergeUniqueTags(...tagGroups: string[][]): string[] {
	const seen = new Set<string>();
	const tags: string[] = [];
	for (const group of tagGroups) {
		for (const tag of group) {
			const trimmed = tag.trim();
			if (!trimmed || seen.has(trimmed)) continue;
			seen.add(trimmed);
			tags.push(trimmed);
		}
	}
	return tags;
}

async function listWikiPagesForIndex(
	l2DataDir: string,
	entries: ManifestEntry[],
): Promise<{ type: WikiPageType; title: string; path: string }[]> {
	const items: { type: WikiPageType; title: string; path: string }[] = [];
	const fallbackTitleByPath = new Map<string, string>();
	for (const entry of entries) {
		for (const wikiPath of entry.wikiPages) {
			fallbackTitleByPath.set(wikiPath, entry.title);
		}
	}
	for (const wikiPath of await listWikiPagePathsAsync(l2DataDir)) {
		const file = basename(wikiPath);
		items.push(await readWikiPageIndexItem(l2DataDir, fallbackTitleByPath.get(wikiPath) ?? file.replace(/\.md$/, ""), wikiPath));
	}
	return items;
}
