import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import { readdir, realpath, stat } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import type { RuntimePaths } from "../../runtime.js";
import { parseFrontmatter } from "../../memory/l2/wiki-maintainer.js";
import { listWikiPagePathsAsync } from "../../memory/l2/wiki-page-files.js";
import { readJsonAsync, readTextAsync } from "../../storage/file-store.js";
import { getOpenStateDb, getOrOpenStateDbSync } from "../../storage/state-db.js";
import { isWithin, resolveContainedPathAsync } from "../../utils/path-safety.js";
import { WORKSPACE_IGNORES } from "../../utils/file-helpers.js";
import type { SearchCategory, SearchResponse, SearchResult, SearchResultCategory } from "../../shared/search.js";
import type { WorkspaceRegistry } from "../../workspace/workspace-registry.js";
import { honoJson, type HttpApp } from "../hono-helpers.js";
import { parseSessionFileAsync } from "../../shared/session-parser.js";

const CATEGORY_ORDER = ["conversation", "workspace", "file", "knowledge"] as const;
const RESULTS_PER_CATEGORY = 12;
const DEFAULT_MAX_WALK_ENTRIES = 10_000;
const DEFAULT_MAX_SEARCH_DURATION_MS = 2_000;
const MAX_CONVERSATION_CACHE = 400;
const MAX_KNOWLEDGE_CACHE = 800;
const DEFAULT_MAX_SEARCH_TEXT_CACHE_BYTES = 32 * 1024 * 1024;
const MAX_WORKSPACE_FILES_CACHE = 32;
const WORKSPACE_FILES_CACHE_TTL_MS = 3_000;

interface IndexedConversationMessage {
	entryId?: string;
	role: "user" | "assistant";
	timestamp: string;
	content: string;
}

interface IndexedConversation {
	revision: string;
	id: string;
	name: string;
	updatedAt: string;
	messages: IndexedConversationMessage[];
	bytes: number;
	lastUsedSeq: number;
}

interface IndexedKnowledgePage {
	revision: string;
	title: string;
	body: string;
	tagsText: string;
	path: string;
	bytes: number;
	lastUsedSeq: number;
}

interface IndexedWorkspaceFile {
	path: string;
	pathLower: string;
	name: string;
	updatedAt: string;
}

const conversationSearchCache = new Map<string, IndexedConversation>();
const knowledgeSearchCache = new Map<string, IndexedKnowledgePage>();
const workspaceFilesCache = new Map<string, { expiresAt: number; files: IndexedWorkspaceFile[] }>();
let searchTextCacheBytes = 0;
let searchTextCacheSeq = 0;
let searchTextCacheBudgetBytes = DEFAULT_MAX_SEARCH_TEXT_CACHE_BYTES;

function approxStringBytes(value: string | undefined): number {
	return value ? value.length * 2 : 0;
}

function measureConversationBytes(entry: Omit<IndexedConversation, "bytes" | "lastUsedSeq">): number {
	let bytes = approxStringBytes(entry.revision) + approxStringBytes(entry.id) + approxStringBytes(entry.name) + approxStringBytes(entry.updatedAt);
	for (const message of entry.messages) {
		bytes += approxStringBytes(message.entryId) + approxStringBytes(message.timestamp) + approxStringBytes(message.content) + 32;
	}
	return bytes;
}

function measureKnowledgeBytes(entry: Omit<IndexedKnowledgePage, "bytes" | "lastUsedSeq">): number {
	return approxStringBytes(entry.revision) + approxStringBytes(entry.title) + approxStringBytes(entry.body)
		+ approxStringBytes(entry.tagsText) + approxStringBytes(entry.path) + 32;
}

function touchCacheEntry<K, V>(cache: Map<K, V>, key: K, value: V): void {
	cache.delete(key);
	cache.set(key, value);
}

function deleteTextCacheEntry<K, V extends { bytes: number }>(cache: Map<K, V>, key: K): void {
	const existing = cache.get(key);
	if (!existing) return;
	cache.delete(key);
	searchTextCacheBytes = Math.max(0, searchTextCacheBytes - existing.bytes);
}

function evictOldestSharedTextEntry(): boolean {
	const oldestConv = conversationSearchCache.entries().next();
	const oldestKnow = knowledgeSearchCache.entries().next();
	if (oldestConv.done && oldestKnow.done) return false;
	if (!oldestConv.done && (oldestKnow.done || oldestConv.value[1].lastUsedSeq <= oldestKnow.value[1].lastUsedSeq)) {
		deleteTextCacheEntry(conversationSearchCache, oldestConv.value[0]);
		return true;
	}
	if (!oldestKnow.done) {
		deleteTextCacheEntry(knowledgeSearchCache, oldestKnow.value[0]);
		return true;
	}
	return false;
}

function setBoundedTextCache<V extends { bytes: number; lastUsedSeq: number }>(
	cache: Map<string, V>,
	key: string,
	value: V,
	maxCount: number,
): void {
	// Drop any prior revision before checking budget so replacement accounts cleanly.
	deleteTextCacheEntry(cache, key);
	if (value.bytes > searchTextCacheBudgetBytes) return;
	while (cache.size >= maxCount) {
		const oldest = cache.keys().next().value;
		if (oldest === undefined) break;
		deleteTextCacheEntry(cache, oldest);
	}
	while (searchTextCacheBytes + value.bytes > searchTextCacheBudgetBytes) {
		if (!evictOldestSharedTextEntry()) break;
	}
	value.lastUsedSeq = ++searchTextCacheSeq;
	cache.set(key, value);
	searchTextCacheBytes += value.bytes;
}

function pruneWorkspaceFilesCache(now: number): void {
	for (const [key, entry] of workspaceFilesCache) {
		if (entry.expiresAt <= now) workspaceFilesCache.delete(key);
	}
}

function getWorkspaceFilesCached(realRoot: string, now: number): IndexedWorkspaceFile[] | undefined {
	pruneWorkspaceFilesCache(now);
	const cached = workspaceFilesCache.get(realRoot);
	if (!cached) return undefined;
	touchCacheEntry(workspaceFilesCache, realRoot, cached);
	return cached.files;
}

function setWorkspaceFilesCached(realRoot: string, files: IndexedWorkspaceFile[], now: number): void {
	pruneWorkspaceFilesCache(now);
	workspaceFilesCache.delete(realRoot);
	while (workspaceFilesCache.size >= MAX_WORKSPACE_FILES_CACHE) {
		const oldest = workspaceFilesCache.keys().next().value;
		if (oldest === undefined) break;
		workspaceFilesCache.delete(oldest);
	}
	workspaceFilesCache.set(realRoot, { expiresAt: now + WORKSPACE_FILES_CACHE_TTL_MS, files });
}

export function resetSearchCachesForTests(): void {
	conversationSearchCache.clear();
	knowledgeSearchCache.clear();
	workspaceFilesCache.clear();
	searchTextCacheBytes = 0;
	searchTextCacheSeq = 0;
	searchTextCacheBudgetBytes = DEFAULT_MAX_SEARCH_TEXT_CACHE_BYTES;
}

export function setSearchTextCacheBudgetForTests(maxBytes: number): void {
	searchTextCacheBudgetBytes = Math.max(0, maxBytes);
	while (searchTextCacheBytes > searchTextCacheBudgetBytes) {
		if (!evictOldestSharedTextEntry()) break;
	}
}

export function getSearchCacheStatsForTests(): {
	conversations: number;
	knowledge: number;
	workspaceFiles: number;
	textCacheBytes: number;
	workspaceFileKeys: string[];
} {
	return {
		conversations: conversationSearchCache.size,
		knowledge: knowledgeSearchCache.size,
		workspaceFiles: workspaceFilesCache.size,
		textCacheBytes: searchTextCacheBytes,
		workspaceFileKeys: [...workspaceFilesCache.keys()],
	};
}

async function mapWithLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
	if (items.length === 0) return [];
	const out = new Array<R>(items.length);
	let cursor = 0;
	const workerCount = Math.min(limit, items.length);
	await Promise.all(Array.from({ length: workerCount }, async () => {
		while (cursor < items.length) {
			const idx = cursor++;
			out[idx] = await fn(items[idx]);
		}
	}));
	return out;
}

export interface SearchExecutionOptions {
	signal?: AbortSignal;
	/** Hard cap on filesystem entries visited during a single file search. */
	maxWalkEntries?: number;
	/** Soft time budget (ms) before stopping further disk scans. */
	maxDurationMs?: number;
}

export interface SearchRouteContext {
	dataDir: string;
	paths: RuntimePaths;
	workspaceRegistry: WorkspaceRegistry;
	readSessionArchiveMetadataAsync?: () => Promise<Record<string, boolean>>;
}

function normalized(value: string): string {
	return value.toLowerCase();
}

function excerpt(text: string, query: string, maxLength = 180): string {
	const content = text.replace(/\s+/g, " ").trim();
	if (content.length <= maxLength) return content;
	const lower = normalized(content);
	const terms = query.trim().split(/\s+/).filter(Boolean);
	const index = terms.map((term) => lower.indexOf(normalized(term))).filter((at) => at >= 0).sort((a, b) => a - b)[0] ?? -1;
	if (index < 0) return `${content.slice(0, maxLength).trimEnd()}…`;
	const start = Math.max(0, index - Math.floor(maxLength / 3));
	const end = Math.min(content.length, start + maxLength);
	return `${start > 0 ? "…" : ""}${content.slice(start, end).trim()}${end < content.length ? "…" : ""}`;
}

function includesQuery(value: string, query: string): boolean {
	return normalized(value).includes(normalized(query));
}

function rankText(value: string, query: string): number {
	const target = normalized(value);
	const needle = normalized(query);
	if (target === needle) return 3;
	if (target.startsWith(needle)) return 2;
	return target.includes(needle) ? 1 : 0;
}

async function searchWorkspaces(ctx: SearchRouteContext, query: string): Promise<SearchResult[]> {
	return (await ctx.workspaceRegistry.listWorkspacesAsync())
		.filter((workspace) => includesQuery(workspace.name, query))
		.sort((a, b) => rankText(b.name, query) - rankText(a.name, query) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.id.localeCompare(b.id))
		.map((workspace) => ({
			id: `workspace:${workspace.id}`,
			category: "workspace",
			title: workspace.name,
			subtitle: workspace.relPath,
			snippet: workspace.isTemp ? "临时工作区" : workspace.relPath,
			updatedAt: workspace.updatedAt,
			workspaceId: workspace.id,
		}));
}

export async function searchWorkspaceFiles(
	ctx: SearchRouteContext,
	query: string,
	options?: SearchExecutionOptions,
): Promise<SearchResult[]> {
	const needle = normalized(query);
	const signal = options?.signal;
	const maxEntries = options?.maxWalkEntries ?? DEFAULT_MAX_WALK_ENTRIES;
	const deadline = Date.now() + (options?.maxDurationMs ?? DEFAULT_MAX_SEARCH_DURATION_MS);
	const allowCache = options?.maxWalkEntries === undefined;
	let visitedEntries = 0;
	const shouldStop = (): boolean =>
		Boolean(signal?.aborted) || visitedEntries >= maxEntries || Date.now() >= deadline;

	const workspaces = await ctx.workspaceRegistry.listWorkspacesAsync();
	// Reserve a fair per-workspace quota and max traversal depth so one huge
	// monorepo workspace cannot exhaust `maxEntries` and starve other workspaces.
	const perWorkspaceLimit = Math.max(500, Math.floor(maxEntries / Math.max(1, workspaces.length)));
	const MAX_WALK_DEPTH = 24;
	const perWorkspace = await mapWithLimit(workspaces, 4, async (workspace) => {
		if (shouldStop()) return [] as Array<SearchResult & { rank: number }>;
		const root = await ctx.workspaceRegistry.resolveWorkspaceDirAsync(workspace);
		if (!root) return [] as Array<SearchResult & { rank: number }>;
		let realRoot: string;
		try {
			realRoot = await realpath(root);
		} catch {
			return [] as Array<SearchResult & { rank: number }>;
		}
		const now = Date.now();
		const cached = allowCache ? getWorkspaceFilesCached(realRoot, now) : undefined;
		let files: IndexedWorkspaceFile[];
		if (cached) {
			files = cached;
		} else {
			files = [];
			const visited = new Set<string>([realRoot]);
			let workspaceVisited = 0;
			let stopped = false;
			const shouldStopWorkspace = (): boolean => shouldStop() || workspaceVisited >= perWorkspaceLimit;
			// Containment checks, visited set, max depth, and per-workspace + global
			// entry/time budgets stop escapes, cycles, and single-workspace starvation.
			const walk = async (dir: string, dirReal: string, depth: number): Promise<void> => {
				if (depth > MAX_WALK_DEPTH || shouldStopWorkspace()) {
					stopped = true;
					return;
				}
				let entries;
				try {
					entries = await readdir(dir, { withFileTypes: true });
				} catch {
					return;
				}
				const subdirs: Array<{ fullPath: string; realPath: string }> = [];
				await mapWithLimit(entries, 16, async (entry) => {
					if (shouldStopWorkspace()) {
						stopped = true;
						return;
					}
					if (WORKSPACE_IGNORES.has(entry.name)) return;
					visitedEntries += 1;
					workspaceVisited += 1;
					const isSymlink = entry.isSymbolicLink();
					let fullPath: string;
					let realPath: string;
					if (isSymlink) {
						const relCandidate = relative(root, join(dir, entry.name)).replace(/^\//, "");
						const safe = await resolveContainedPathAsync(root, relCandidate);
						if (!safe) return;
						fullPath = safe;
						try {
							realPath = await realpath(fullPath);
						} catch {
							return;
						}
						if (!isWithin(realRoot, realPath)) return;
					} else {
						fullPath = join(dir, entry.name);
						realPath = join(dirReal, entry.name);
					}
					let info: Awaited<ReturnType<typeof stat>>;
					try {
						info = await stat(fullPath);
					} catch {
						return;
					}
					if (info.isDirectory()) {
						if (visited.has(realPath)) return;
						visited.add(realPath);
						subdirs.push({ fullPath, realPath });
						return;
					}
					if (!info.isFile()) return;
					const path = relative(root, fullPath).replaceAll("\\", "/");
					files.push({
						path,
						pathLower: normalized(path),
						name: basename(path),
						updatedAt: info.mtime.toISOString(),
					});
				});
				if (!stopped && subdirs.length > 0) {
					await mapWithLimit(subdirs, 8, (sub) => walk(sub.fullPath, sub.realPath, depth + 1));
				}
			};
			await walk(root, realRoot, 0);
			if (allowCache && !stopped && !shouldStop()) {
				setWorkspaceFilesCached(realRoot, files, Date.now());
			}
		}
		const localMatches: Array<SearchResult & { rank: number }> = [];
		for (const file of files) {
			if (!file.pathLower.includes(needle)) continue;
			localMatches.push({
				id: `file:${workspace.id}:${file.path}`,
				category: "file",
				title: file.name,
				subtitle: `${workspace.name} · ${file.path}`,
				snippet: file.path,
				updatedAt: file.updatedAt,
				workspaceId: workspace.id,
				path: file.path,
				rank: rankText(file.name, query),
			});
		}
		return localMatches;
	});
	return perWorkspace
		.flat()
		.sort((a, b) => b.rank - a.rank || Date.parse(b.updatedAt ?? "") - Date.parse(a.updatedAt ?? "") || a.id.localeCompare(b.id))
		.map(({ rank: _rank, ...result }) => result);
}

export async function searchKnowledge(
	ctx: SearchRouteContext,
	query: string,
	options?: SearchExecutionOptions,
): Promise<SearchResult[]> {
	const needle = normalized(query);
	const signal = options?.signal;
	const deadline = Date.now() + (options?.maxDurationMs ?? DEFAULT_MAX_SEARCH_DURATION_MS);
	// Read the current pages so edits, short words and literal punctuation use
	// the same matching rules as conversations, rather than recall tokenization.
	const paths = await listWikiPagePathsAsync(ctx.paths.l2DataDir);
	const matched = await mapWithLimit(paths, 12, async (path): Promise<SearchResult | null> => {
		if (signal?.aborted || Date.now() >= deadline) return null;
		try {
			const filePath = await resolveContainedPathAsync(ctx.paths.l2DataDir, path);
			if (!filePath) return null;
			const info = await stat(filePath);
			const revision = `${info.size}:${info.mtimeMs}`;
			let entry = knowledgeSearchCache.get(filePath);
			if (!entry || entry.revision !== revision) {
				const content = await readTextAsync(filePath);
				const { frontmatter, body } = parseFrontmatter(content);
				const title = frontmatter?.title?.trim() || basename(path, ".md");
				const tagsText = (frontmatter?.tags ?? []).join(" ");
				const base = { revision, title, body, tagsText, path };
				entry = {
					...base,
					bytes: measureKnowledgeBytes(base),
					lastUsedSeq: 0,
				};
				setBoundedTextCache(knowledgeSearchCache, filePath, entry, MAX_KNOWLEDGE_CACHE);
			} else {
				entry.lastUsedSeq = ++searchTextCacheSeq;
				touchCacheEntry(knowledgeSearchCache, filePath, entry);
			}
			// Keep literal case-insensitive substring matching without duplicating lowercased bodies in RAM.
			const searchable = normalized(`${entry.path} ${entry.title} ${entry.tagsText} ${entry.body}`);
			if (!searchable.includes(needle)) return null;
			return {
				id: `knowledge:${path}`,
				category: "knowledge",
				title: entry.title,
				subtitle: path,
				snippet: excerpt(entry.body || entry.title, query),
				path,
			};
		} catch {
			// Ignore an unavailable or concurrently removed page.
			return null;
		}
	});
	return matched
		.filter((item): item is SearchResult => item !== null)
		.sort((a, b) => rankText(b.title, query) - rankText(a.title, query) || a.id.localeCompare(b.id));
}

export async function searchConversations(
	ctx: SearchRouteContext,
	query: string,
	options?: SearchExecutionOptions,
): Promise<SearchResult[]> {
	const needle = normalized(query);
	const signal = options?.signal;
	const deadline = Date.now() + (options?.maxDurationMs ?? DEFAULT_MAX_SEARCH_DURATION_MS);
	// UI keyword search needs complete, current, literal matches. The recall
	// index ranks token overlaps and refreshes at turn end; its candidate cap
	// and stale chunks omitted visible messages (including the query "你好").
	const sessionDir = ctx.paths.sessionDir;
	const readArchivedMap = async (): Promise<Record<string, boolean>> => {
		if (ctx.readSessionArchiveMetadataAsync) return ctx.readSessionArchiveMetadataAsync();
		const db = getOpenStateDb(ctx.dataDir) ?? getOrOpenStateDbSync(ctx.dataDir, { createIfMissing: false });
		if (db) return db.getAllSessionArchives();
		const archivePath = await resolveContainedPathAsync(sessionDir, "archives.json");
		return archivePath ? readJsonAsync<Record<string, boolean>>(archivePath, {}) : {};
	};
	const [archived, dirEntries] = await Promise.all([
		readArchivedMap(),
		readdir(sessionDir).catch(() => [] as string[]),
	]);
	const files = dirEntries.filter((file) => file.endsWith(".jsonl"));
	if (files.length === 0) return [];

	const perFile = await mapWithLimit(files, 8, async (file): Promise<Array<SearchResult & { rank: number }>> => {
		if (signal?.aborted || Date.now() >= deadline) return [];
		const path = await resolveContainedPathAsync(sessionDir, file);
		if (!path) return [];
		let info;
		try {
			info = await stat(path);
		} catch {
			return [];
		}
		const revision = `${info.size}:${info.mtimeMs}`;
		let indexed = conversationSearchCache.get(path);
		if (!indexed || indexed.revision !== revision) {
			const parsed = await parseSessionFileAsync(ctx.dataDir, path);
			if (!parsed) return [];
			const base = {
				revision,
				id: parsed.summary.id,
				name: parsed.summary.name,
				updatedAt: parsed.summary.updatedAt,
				messages: parsed.messages.map((message) => ({
					entryId: message.entryId,
					role: message.role,
					timestamp: new Date(message.timestamp).toISOString(),
					content: message.content,
				})),
			};
			indexed = {
				...base,
				bytes: measureConversationBytes(base),
				lastUsedSeq: 0,
			};
			setBoundedTextCache(conversationSearchCache, path, indexed, MAX_CONVERSATION_CACHE);
		} else {
			indexed.lastUsedSeq = ++searchTextCacheSeq;
			touchCacheEntry(conversationSearchCache, path, indexed);
		}
		const hits: Array<SearchResult & { rank: number }> = [];
		for (const [index, message] of indexed.messages.entries()) {
			if (!normalized(message.content).includes(needle)) continue;
			hits.push({
				id: `conversation:${indexed.id}:${message.entryId ?? index}`,
				category: "conversation",
				title: indexed.name,
				subtitle: message.timestamp,
				snippet: excerpt(message.content, query),
				updatedAt: indexed.updatedAt,
				archived: archived[indexed.id] === true,
				role: message.role,
				sessionId: indexed.id,
				entryId: message.entryId,
				rank: rankText(message.content, query),
			});
		}
		return hits;
	});
	return perFile
		.flat()
		.sort((a, b) => b.rank - a.rank || Date.parse(b.updatedAt ?? "") - Date.parse(a.updatedAt ?? "") || a.id.localeCompare(b.id))
		.map(({ rank: _rank, ...result }) => result);
}

async function searchCategory(
	ctx: SearchRouteContext,
	query: string,
	category: SearchResultCategory,
	options?: SearchExecutionOptions,
): Promise<SearchResult[]> {
	switch (category) {
		case "conversation": return searchConversations(ctx, query, options);
		case "workspace": return searchWorkspaces(ctx, query);
		case "file": return searchWorkspaceFiles(ctx, query, options);
		case "knowledge": return searchKnowledge(ctx, query, options);
	}
}

export function registerSearchRoutes(app: HttpApp, ctx: SearchRouteContext) {
	app.get("/api/search", async (c) => {
		const query = (c.req.query("query") ?? "").trim().slice(0, 200);
		const requestedCategory = c.req.query("category") ?? "all";
		const category: SearchCategory = ["all", ...CATEGORY_ORDER].includes(requestedCategory as SearchCategory)
			? requestedCategory as SearchCategory
			: "all";
		const requestedOffset = Number(c.req.query("offset") ?? 0);
		const offset = category !== "all" && Number.isSafeInteger(requestedOffset) && requestedOffset > 0 ? requestedOffset : 0;
		if (!query) {
			return honoJson(c, 200, { results: [], total: 0, counts: {} } satisfies SearchResponse);
		}
		// IncomingMessage.close can signal a completed request. The adapter signal
		// tracks the response socket and only aborts on premature disconnection.
		const { signal } = c.req.raw;
		if (signal.aborted) return RESPONSE_ALREADY_SENT;
		try {
			const categories = category === "all" ? CATEGORY_ORDER : [category];
			const execOptions: SearchExecutionOptions = { signal };
			const groups = await Promise.all(
				categories.map(async (item) => ({ category: item, results: await searchCategory(ctx, query, item, execOptions) })),
			);
			if (signal.aborted) return RESPONSE_ALREADY_SENT;
			const total = groups.reduce((sum, group) => sum + group.results.length, 0);
			return honoJson(c, 200, {
				results: groups.flatMap((group) => group.results.slice(offset, offset + RESULTS_PER_CATEGORY)),
				total,
				counts: Object.fromEntries(groups.map((group) => [group.category, group.results.length])),
				nextOffset: category !== "all" && offset + RESULTS_PER_CATEGORY < total ? offset + RESULTS_PER_CATEGORY : undefined,
			} satisfies SearchResponse);
		} catch (err) {
			if (signal.aborted) return RESPONSE_ALREADY_SENT;
			return honoJson(c, 500, { error: err instanceof Error ? err.message : "Search failed" });
		}
	});
}
