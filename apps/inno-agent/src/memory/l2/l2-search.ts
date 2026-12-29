/**
 * L2 retrieval: lexical (BM25) candidate ranking, then one-hop graph expansion
 * over the wiki link graph.
 *
 * The graph signals combine explicit links, shared provenance, and common
 * neighbors, scaled for a personal-size wiki:
 *   - DIRECT_LINK   — pages connected via `[[wikilinks]]` (out-links + backlinks)
 *   - SOURCE_OVERLAP — pages sharing a raw source (frontmatter source_ids)
 *   - ADAMIC_ADAR   — pages sharing neighbors, weighted toward rare (low-degree) ones
 *   - TYPE_AFFINITY  — small bonus for same page type
 * Two-hop expansion is intentionally avoided (explodes / dilutes on a small graph).
 *
 * Link resolution uses the shared alias index (wiki-links.ts) so retrieval and
 * the graph viz resolve `[[links]]` identically. Everything runs in-memory from
 * the index store; at personal scale (hundreds of short pages) this is cheap
 * and keeps ranking logic out of SQL.
 */

import { segmentForFts } from "../l3/sqlite-store.js";
import { buildAliasIndex, extractOutgoingLinks, pageStem } from "./wiki-links.js";
import { OVERVIEW_PATH } from "./wiki-graph.js";
import type { L2IndexStore, L2PageMeta } from "./l2-index-store.js";

/** Rank-decay constant for turning a lexical rank into a base score. */
const RANK_DECAY_K = 60;
const LEX_CANDIDATES = 30;
const GRAPH_SEEDS = 8;
/**
 * Minimum IDF-weighted query token coverage required for a lexical hit to enter
 * ranking/graph expansion on multi-token queries. Blocks OR-matched false
 * positives that only hit generic words (e.g. "基础"/"类型") while missing all
 * domain-specific query terms.
 * - 2-token queries require >= 0.50 so matching only the more-common token
 *   (e.g. "基础" in "Python 基础") cannot pass when the rarer token misses.
 * - 3-token queries require >= 0.35.
 * - 4+ token queries allow >= 0.22 to accommodate CJK cross-word bigram artifacts.
 */
function minLexicalIdfCoverage(queryTokenCount: number): number {
	if (queryTokenCount <= 1) return 0;
	if (queryTokenCount === 2) return 0.5;
	if (queryTokenCount === 3) return 0.35;
	return 0.22;
}
/**
 * Cap pure-graph (zero lexical hit) neighbors relative to the strongest lexical
 * seed so high-degree hub pages can never outrank direct lexical matches.
 */
const PURE_GRAPH_SCORE_CAP_RATIO = 0.75;
// NOTE: these graph-expansion weights are hand-picked, not calibrated against
// a relevance dataset. Combined with the rank-decay base score (which drops
// the raw BM25 magnitude), `score` in results is valid for ORDERING ONLY —
// never compare scores across queries. Retrieval-quality regressions are
// guarded by the eval thresholds instead of score assertions.
const WEIGHT_DIRECT_LINK = 0.5;
const WEIGHT_SOURCE_OVERLAP = 0.4;
const WEIGHT_ADAMIC_ADAR = 0.3;
const WEIGHT_TYPE_AFFINITY = 0.1;

function tokenizeDistinct(input: string): string[] {
	return Array.from(new Set(segmentForFts(input).split(" ").filter((t) => t.length > 0)));
}

export type L2SearchSignal = "lexical" | "graph";

export interface L2SearchResult {
	path: string;
	title: string;
	type: string;
	sourceIds: string[];
	score: number;
	via: L2SearchSignal[];
}

/**
 * Run the search: BM25 lexical candidates seed a one-hop graph expansion.
 */
interface CachedL2Graph {
	revision: number;
	byPath: Map<string, L2PageMeta>;
	adj: Map<string, Set<string>>;
	sourceIndex: Map<string, Set<string>>;
	pageTokens: Map<string, Set<string>>;
	docFreq: Map<string, number>;
}

const l2GraphCache = new WeakMap<L2IndexStore, CachedL2Graph>();

function getOrBuildL2Graph(store: L2IndexStore): CachedL2Graph | null {
	const cached = l2GraphCache.get(store);
	if (cached && cached.revision === store.revision) {
		return cached;
	}
	const pages = store.getAllPages();
	if (pages.length === 0) {
		const empty: CachedL2Graph = {
			revision: store.revision,
			byPath: new Map(),
			adj: new Map(),
			sourceIndex: new Map(),
			pageTokens: new Map(),
			docFreq: new Map(),
		};
		l2GraphCache.set(store, empty);
		return null;
	}
	const byPath = new Map<string, L2PageMeta>(pages.map((p) => [p.path, p]));

	// Undirected resolved-link adjacency, via the shared alias index.
	const alias = buildAliasIndex(pages);
	const adj = new Map<string, Set<string>>();
	const sourceIndex = new Map<string, Set<string>>();
	const pageTokens = new Map<string, Set<string>>();
	const docFreq = new Map<string, number>();
	for (const p of pages) {
		adj.set(p.path, new Set());
		const tokens = new Set(tokenizeDistinct([p.title, p.tags.join(" "), p.body].join(" ")));
		pageTokens.set(p.path, tokens);
		for (const token of tokens) {
			docFreq.set(token, (docFreq.get(token) ?? 0) + 1);
		}
		for (const sourceId of p.sourceIds) {
			let bucket = sourceIndex.get(sourceId);
			if (!bucket) {
				bucket = new Set();
				sourceIndex.set(sourceId, bucket);
			}
			bucket.add(p.path);
		}
	}
	for (const p of pages) {
		if (p.path === OVERVIEW_PATH) continue; // meta page — keep it out of the link graph
		for (const link of extractOutgoingLinks(p.body)) {
			const target = alias.resolve(link);
			if (!target || target === p.path || !adj.has(target)) continue;
			adj.get(p.path)!.add(target);
			adj.get(target)!.add(p.path);
		}
	}
	const built: CachedL2Graph = {
		revision: store.revision,
		byPath,
		adj,
		sourceIndex,
		pageTokens,
		docFreq,
	};
	l2GraphCache.set(store, built);
	return built;
}

export async function searchL2(
	store: L2IndexStore,
	query: string,
	opts: { limit?: number } = {},
): Promise<L2SearchResult[]> {
	const q = query.trim();
	if (!q) return [];
	const limit = opts.limit ?? 5;
	const queryTokens = tokenizeDistinct(q);
	if (queryTokens.length === 0) return [];

	const graphData = getOrBuildL2Graph(store);
	if (!graphData || graphData.byPath.size === 0) return [];
	const { byPath, adj, sourceIndex, pageTokens, docFreq } = graphData;
	const totalPages = byPath.size;
	const degree = (path: string): number => adj.get(path)?.size ?? 0;

	// IDF weights using max(1, df) so unseen terms do not outweigh unique matches,
	// while high-frequency generic terms carry proportionally lower weight.
	const tokenWeights = queryTokens.map((token) => ({
		token,
		weight: Math.log(1 + (totalPages + 1) / Math.max(1, docFreq.get(token) ?? 0)),
	}));
	const totalWeight = tokenWeights.reduce((sum, item) => sum + item.weight, 0);

	// ---- 1. lexical candidates → relevance-gated base score ----
	const base = new Map<string, number>();
	const via = new Map<string, Set<L2SearchSignal>>();
	const addVia = (path: string, sig: L2SearchSignal) =>
		(via.get(path) ?? via.set(path, new Set()).get(path)!).add(sig);

	store.searchLexical(q, LEX_CANDIDATES).forEach((hit, rank) => {
		const tokens = pageTokens.get(hit.path);
		if (!tokens) return;
		let matchedWeight = 0;
		let matchedCount = 0;
		for (const item of tokenWeights) {
			if (tokens.has(item.token)) {
				matchedWeight += item.weight;
				matchedCount += 1;
			}
		}
		if (matchedCount === 0) return;
		const idfCoverage = totalWeight > 0 ? matchedWeight / totalWeight : 0;
		if (idfCoverage < minLexicalIdfCoverage(queryTokens.length)) return;
		const rankScore = 1 / (RANK_DECAY_K + rank);
		base.set(hit.path, (base.get(hit.path) ?? 0) + rankScore * (0.4 + 0.6 * idfCoverage));
		addVia(hit.path, "lexical");
	});

	if (base.size === 0) return [];

	// ---- 2. one-hop graph expansion from top lexical seeds ----
	const seeds = [...base.entries()].sort((a, b) => b[1] - a[1]).slice(0, GRAPH_SEEDS);
	const maxSeedBase = seeds[0]?.[1] ?? 0;
	const graph = new Map<string, number>();
	const bump = (path: string, amount: number) => {
		graph.set(path, (graph.get(path) ?? 0) + amount);
		addVia(path, "graph");
	};
	for (const [seedPath, seedScore] of seeds) {
		const seed = byPath.get(seedPath);
		if (!seed) continue;
		const seedNeighbors = adj.get(seedPath) ?? new Set();

		// direct-link + type-affinity neighbors (dampened by target degree to curb hub hijacking)
		for (const nb of seedNeighbors) {
			const nbPage = byPath.get(nb);
			if (!nbPage) continue;
			let w = WEIGHT_DIRECT_LINK;
			if (nbPage.type === seed.type) w += WEIGHT_TYPE_AFFINITY;
			const hubDampening = 1 / Math.sqrt(Math.max(1, degree(nb)));
			bump(nb, seedScore * w * hubDampening);
		}

		// Adamic-Adar: pages sharing neighbors with the seed, weighted toward
		// rare (low-degree) shared neighbors. Σ_{w∈N(seed)∩N(c)} 1/log(1+deg(w)).
		const aa = new Map<string, number>();
		for (const w of seedNeighbors) {
			const wDeg = degree(w);
			if (wDeg < 2) continue; // a neighbor shared by <2 pages carries no AA signal
			const contribution = 1 / Math.log(1 + wDeg);
			for (const c of adj.get(w) ?? []) {
				if (c === seedPath || seedNeighbors.has(c)) continue; // skip seed + direct neighbors
				aa.set(c, (aa.get(c) ?? 0) + contribution);
			}
		}
		for (const [c, score] of aa) bump(c, seedScore * WEIGHT_ADAMIC_ADAR * score);

		// source-overlap neighbors (O(1) inverted index lookup instead of scanning all pages)
		if (seed.sourceIds.length > 0) {
			const matchedOthers = new Set<string>();
			for (const id of seed.sourceIds) {
				const bucket = sourceIndex.get(id);
				if (!bucket) continue;
				for (const otherPath of bucket) {
					if (otherPath !== seedPath) matchedOthers.add(otherPath);
				}
			}
			const overlapDampening = 1 / Math.sqrt(Math.max(1, matchedOthers.size));
			for (const otherPath of matchedOthers) {
				bump(otherPath, seedScore * WEIGHT_SOURCE_OVERLAP * overlapDampening);
			}
		}
	}

	// ---- 3. combine + rank ----
	const finalScore = new Map<string, number>();
	for (const [path, s] of base) finalScore.set(path, (finalScore.get(path) ?? 0) + s);
	const pureGraphCap = maxSeedBase * PURE_GRAPH_SCORE_CAP_RATIO;
	for (const [path, s] of graph) {
		const effective = base.has(path) ? s : Math.min(s, pureGraphCap);
		finalScore.set(path, (finalScore.get(path) ?? 0) + effective);
	}

	return [...finalScore.entries()]
		.map(([path, score]) => {
			const p = byPath.get(path);
			return {
				path,
				title: p?.title ?? pageStem(path),
				type: p?.type ?? "",
				sourceIds: p?.sourceIds ?? [],
				score,
				via: [...(via.get(path) ?? [])],
			};
		})
		.filter((r) => byPath.has(r.path))
		.sort((a, b) => b.score - a.score)
		.slice(0, limit);
}
