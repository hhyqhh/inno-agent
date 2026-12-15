import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import { readdir, realpath, stat } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import type { RuntimePaths } from "../../runtime.js";
import { parseFrontmatter } from "../../memory/l2/wiki-maintainer.js";
import { listWikiPagePathsAsync } from "../../memory/l2/wiki-page-files.js";
import { readJsonAsync, readTextAsync } from "../../storage/file-store.js";
import { isWithin, resolveContainedPathAsync } from "../../utils/path-safety.js";
import { WORKSPACE_IGNORES } from "../../utils/file-helpers.js";
import type { SearchCategory, SearchResponse, SearchResult, SearchResultCategory } from "../../shared/search.js";
import type { WorkspaceRegistry } from "../../workspace/workspace-registry.js";
import { json } from "../http-helpers.js";
import { parseSessionFileAsync } from "../../shared/session-parser.js";

const CATEGORY_ORDER = ["conversation", "workspace", "file", "knowledge"] as const;
const RESULTS_PER_CATEGORY = 12;
const DEFAULT_MAX_WALK_ENTRIES = 10_000;
const DEFAULT_MAX_SEARCH_DURATION_MS = 2_000;
const MAX_CONVERSATION_CACHE = 400;
const MAX_KNOWLEDGE_CACHE = 800;
const WORKSPACE_FILES_CACHE_TTL_MS = 3_000;

interface IndexedConversationMessage {
	entryId?: string;
	role: "user" | "assistant";
	timestamp: string;
	content: string;
	contentLower: string;
}

interface IndexedConversation {
	revision: string;
	id: string;
	name: string;
	updatedAt: string;
	messages: IndexedConversationMessage[];
}

interface IndexedKnowledgePage {
	revision: string;
	title: string;
	body: string;
	searchableLower: string;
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

function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V, maxSize: number): void {
	if (cache.has(key)) cache.delete(key);
	cache.set(key, value);
	if (cache.size > maxSize) {
		const oldest = cache.keys().next().value;
		if (oldest !== undefined) cache.delete(oldest);
	}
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
}

function normalized(value: string): string {
	return value.toLocaleLowerCase();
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
		const cached = allowCache ? workspaceFilesCache.get(realRoot) : undefined;
		let files: IndexedWorkspaceFile[];
		if (cached && cached.expiresAt > now) {
			files = cached.files;
		} else {
			files = [];
			const visited = new Set<string>([realRoot]);
			let stopped = false;
			// Search is not limited by the file tree's display depth; containment
			// checks, visited set, and entry/time budgets stop escapes, cycles, and
			// unbounded I/O storms on large workspaces.
			const walk = async (dir: string, dirReal: string): Promise<void> => {
				if (shouldStop()) {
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
					if (shouldStop()) {
						stopped = true;
						return;
					}
					if (WORKSPACE_IGNORES.has(entry.name)) return;
					visitedEntries += 1;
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
					await mapWithLimit(subdirs, 8, (sub) => walk(sub.fullPath, sub.realPath));
				}
			};
			await walk(root, realRoot);
			if (allowCache && !stopped && !shouldStop()) {
				workspaceFilesCache.set(realRoot, { expiresAt: Date.now() + WORKSPACE_FILES_CACHE_TTL_MS, files });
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
				const tags = frontmatter?.tags ?? [];
				entry = {
					revision,
					title,
					body,
					searchableLower: normalized(`${path} ${title} ${tags.join(" ")} ${body}`),
				};
				setBoundedCache(knowledgeSearchCache, filePath, entry, MAX_KNOWLEDGE_CACHE);
			}
			if (!entry.searchableLower.includes(needle)) return null;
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
	const archivePath = await resolveContainedPathAsync(sessionDir, "archives.json");
	const [archived, dirEntries] = await Promise.all([
		archivePath ? readJsonAsync<Record<string, boolean>>(archivePath, {}) : Promise.resolve({} as Record<string, boolean>),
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
			indexed = {
				revision,
				id: parsed.summary.id,
				name: parsed.summary.name,
				updatedAt: parsed.summary.updatedAt,
				messages: parsed.messages.map((message) => ({
					entryId: message.entryId,
					role: message.role,
					timestamp: new Date(message.timestamp).toISOString(),
					content: message.content,
					contentLower: normalized(message.content),
				})),
			};
			setBoundedCache(conversationSearchCache, path, indexed, MAX_CONVERSATION_CACHE);
		}
		const hits: Array<SearchResult & { rank: number }> = [];
		for (const [index, message] of indexed.messages.entries()) {
			if (!message.contentLower.includes(needle)) continue;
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

export async function handleSearchRoutes(
	req: HttpReq,
	res: ServerResponse,
	method: string,
	url: string,
	ctx: SearchRouteContext,
): Promise<boolean> {
	if (method !== "GET" || url.split("?")[0] !== "/api/search") return false;
	const params = new URL(url, "http://localhost").searchParams;
	const query = (params.get("query") ?? "").trim().slice(0, 200);
	const requestedCategory = params.get("category") ?? "all";
	const category: SearchCategory = ["all", ...CATEGORY_ORDER].includes(requestedCategory as SearchCategory)
		? requestedCategory as SearchCategory
		: "all";
	const requestedOffset = Number(params.get("offset") ?? 0);
	const offset = category !== "all" && Number.isSafeInteger(requestedOffset) && requestedOffset > 0 ? requestedOffset : 0;
	if (!query) {
		json(res, 200, { results: [], total: 0, counts: {} } satisfies SearchResponse);
		return true;
	}
	// Cancel in-flight disk scans as soon as the client aborts/disconnects
	// (e.g. rapid typing in the search bar).
	const abortController = new AbortController();
	const onClientClose = () => {
		if (!res.writableEnded) abortController.abort();
	};
	const canListenReq = typeof (req as { on?: unknown })?.on === "function";
	if (canListenReq) {
		req.once("close", onClientClose);
	}
	try {
		const categories = category === "all" ? CATEGORY_ORDER : [category];
		const execOptions: SearchExecutionOptions = { signal: abortController.signal };
		const groups = await Promise.all(
			categories.map(async (item) => ({ category: item, results: await searchCategory(ctx, query, item, execOptions) })),
		);
		if (abortController.signal.aborted || res.destroyed) return true;
		const total = groups.reduce((sum, group) => sum + group.results.length, 0);
		json(res, 200, {
			results: groups.flatMap((group) => group.results.slice(offset, offset + RESULTS_PER_CATEGORY)),
			total,
			counts: Object.fromEntries(groups.map((group) => [group.category, group.results.length])),
			nextOffset: category !== "all" && offset + RESULTS_PER_CATEGORY < total ? offset + RESULTS_PER_CATEGORY : undefined,
		} satisfies SearchResponse);
	} catch (err) {
		if (!abortController.signal.aborted && !res.destroyed) {
			json(res, 500, { error: err instanceof Error ? err.message : "Search failed" });
		}
	} finally {
		if (canListenReq && typeof req.off === "function") {
			req.off("close", onClientClose);
		}
	}
	return true;
}
