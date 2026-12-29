import { readdirSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileExists, readText, readTextAsync } from "../../storage/file-store.js";
import { parseFrontmatter } from "../l2/wiki-maintainer.js";
import type { ConfidenceLevel } from "../l2/types.js";
import type { PrerequisiteEdge } from "./prerequisite-resolver.js";

function clamp01(value: number): number {
	return Math.max(0, Math.min(1, value));
}

function confidenceFromPage(value: ConfidenceLevel): number {
	if (value === "high") return 0.9;
	if (value === "low") return 0.4;
	return 0.65;
}

function markdownFiles(dir: string): string[] {
	if (!fileExists(dir)) return [];
	const result: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) result.push(...markdownFiles(path));
		else if (entry.isFile() && entry.name.endsWith(".md")) result.push(path);
	}
	return result;
}

const PREREQUISITE_READ_CONCURRENCY = 16;
const MAX_CACHED_PREREQ_DIRS = 8;

const prerequisiteDirCache = new Map<string, { fingerprint: string; byConceptId: Map<string, PrerequisiteEdge[]> }>();

export function resetPrerequisiteStoreCacheForTests(): void {
	prerequisiteDirCache.clear();
}

async function markdownFilesAsync(dir: string): Promise<string[]> {
	let entries;
	try {
		entries = await readdir(dir, { withFileTypes: true });
	} catch {
		return [];
	}
	const result: string[] = [];
	for (const entry of entries) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) result.push(...await markdownFilesAsync(path));
		else if (entry.isFile() && entry.name.endsWith(".md")) result.push(path);
	}
	return result.sort();
}

function extractEdgesFromContent(content: string): { conceptId: string; edges: PrerequisiteEdge[] } | null {
	const parsed = parseFrontmatter(content);
	const frontmatter = parsed.frontmatter;
	if (!frontmatter || !frontmatter.concept_id) return null;
	const edges: PrerequisiteEdge[] = [];
	for (const item of frontmatter.prerequisites ?? []) {
		edges.push({
			target_concept_id: frontmatter.concept_id,
			prerequisite_concept_id: item.concept_id,
			relation: item.relation ?? "required",
			required_level: clamp01(item.required_level ?? 0.65),
			importance: clamp01(item.importance ?? 0.8),
			source: item.source ?? "imported",
			source_confidence: clamp01(item.source_confidence ?? confidenceFromPage(frontmatter.confidence)),
			rationale: item.rationale ?? `L2 概念页声明 ${item.concept_id} 为前置知识。`,
			scope: item.scope,
		});
	}
	return { conceptId: frontmatter.concept_id, edges };
}

/**
 * Non-blocking cached variant of `loadPrerequisiteEdges` for HTTP routes.
 * Validates a lightweight async stat fingerprint across `wiki/concepts/*.md`
 * before re-parsing frontmatter.
 */
export async function loadPrerequisiteEdgesAsync(
	l2DataDir: string | undefined,
	targetConceptId: string,
	options: LoadPrerequisiteOptions = {},
): Promise<PrerequisiteEdge[]> {
	if (!l2DataDir || !targetConceptId.trim()) return [];
	const conceptsDir = join(l2DataDir, "wiki", "concepts");
	const files = await markdownFilesAsync(conceptsDir);
	if (files.length === 0) {
		prerequisiteDirCache.delete(conceptsDir);
		return [];
	}
	const stamps = new Array<string>(files.length);
	let cursor = 0;
	const workers = Math.min(PREREQUISITE_READ_CONCURRENCY, files.length);
	await Promise.all(Array.from({ length: workers }, async () => {
		while (cursor < files.length) {
			const idx = cursor++;
			const file = files[idx];
			try {
				const info = await stat(file);
				stamps[idx] = `${file}:${info.size}:${info.mtimeMs}`;
			} catch {
				stamps[idx] = `${file}:missing`;
			}
		}
	}));
	const fingerprint = stamps.join("\n");
	let cached = prerequisiteDirCache.get(conceptsDir);
	if (!cached || cached.fingerprint !== fingerprint) {
		const byConceptId = new Map<string, PrerequisiteEdge[]>();
		let readCursor = 0;
		await Promise.all(Array.from({ length: workers }, async () => {
			while (readCursor < files.length) {
				const idx = readCursor++;
				const content = await readTextAsync(files[idx]);
				const extracted = content ? extractEdgesFromContent(content) : null;
				if (!extracted || extracted.edges.length === 0) continue;
				const bucket = byConceptId.get(extracted.conceptId) ?? [];
				bucket.push(...extracted.edges);
				byConceptId.set(extracted.conceptId, bucket);
			}
		}));
		prerequisiteDirCache.delete(conceptsDir);
		while (prerequisiteDirCache.size >= MAX_CACHED_PREREQ_DIRS) {
			const oldest = prerequisiteDirCache.keys().next().value;
			if (oldest === undefined) break;
			prerequisiteDirCache.delete(oldest);
		}
		cached = { fingerprint, byConceptId };
		prerequisiteDirCache.set(conceptsDir, cached);
	}
	const edges = cached.byConceptId.get(targetConceptId) ?? [];
	if (!options.scope) return [...edges];
	return edges.filter((edge) => !edge.scope || edge.scope === options.scope);
}

export interface LoadPrerequisiteOptions {
	scope?: string;
}

/**
 * Read explicit prerequisite edges from L2 concept-page frontmatter.
 * Ordinary wikilinks are intentionally ignored because relatedness is not a
 * directional teaching dependency.
 */
export function loadPrerequisiteEdges(
	l2DataDir: string | undefined,
	targetConceptId: string,
	options: LoadPrerequisiteOptions = {},
): PrerequisiteEdge[] {
	if (!l2DataDir || !targetConceptId.trim()) return [];
	const edges: PrerequisiteEdge[] = [];
	for (const path of markdownFiles(join(l2DataDir, "wiki", "concepts"))) {
		const parsed = parseFrontmatter(readText(path));
		const frontmatter = parsed.frontmatter;
		if (!frontmatter || frontmatter.concept_id !== targetConceptId) continue;
		for (const item of frontmatter.prerequisites ?? []) {
			if (options.scope && item.scope && item.scope !== options.scope) continue;
			edges.push({
				target_concept_id: targetConceptId,
				prerequisite_concept_id: item.concept_id,
				relation: item.relation ?? "required",
				required_level: clamp01(item.required_level ?? 0.65),
				importance: clamp01(item.importance ?? 0.8),
				source: item.source ?? "imported",
				source_confidence: clamp01(item.source_confidence ?? confidenceFromPage(frontmatter.confidence)),
				rationale: item.rationale ?? `L2 概念页声明 ${item.concept_id} 为前置知识。`,
				scope: item.scope,
			});
		}
	}
	return edges;
}
