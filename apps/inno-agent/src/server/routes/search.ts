import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import { readdir, realpath, stat } from "node:fs/promises";
import { basename, relative } from "node:path";
import type { RuntimePaths } from "../../runtime.js";
import { parseFrontmatter } from "../../memory/l2/wiki-maintainer.js";
import { listWikiPagePathsAsync } from "../../memory/l2/wiki-page-files.js";
import { readJsonAsync, readTextAsync } from "../../storage/file-store.js";
import { resolveContainedPathAsync } from "../../utils/path-safety.js";
import { WORKSPACE_IGNORES } from "../../utils/file-helpers.js";
import type { SearchCategory, SearchResponse, SearchResult, SearchResultCategory } from "../../shared/search.js";
import type { WorkspaceRegistry } from "../../workspace/workspace-registry.js";
import { json } from "../http-helpers.js";
import { parseSessionFileAsync } from "../../shared/session-parser.js";

const CATEGORY_ORDER = ["conversation", "workspace", "file", "knowledge"] as const;
const RESULTS_PER_CATEGORY = 12;
const DEFAULT_MAX_WALK_ENTRIES = 10_000;
const DEFAULT_MAX_SEARCH_DURATION_MS = 2_000;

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
	const signal = options?.signal;
	const maxEntries = options?.maxWalkEntries ?? DEFAULT_MAX_WALK_ENTRIES;
	const deadline = Date.now() + (options?.maxDurationMs ?? DEFAULT_MAX_SEARCH_DURATION_MS);
	let visitedEntries = 0;
	const shouldStop = (): boolean =>
		Boolean(signal?.aborted) || visitedEntries >= maxEntries || Date.now() >= deadline;

	const matches: Array<SearchResult & { rank: number }> = [];
	for (const workspace of await ctx.workspaceRegistry.listWorkspacesAsync()) {
		if (shouldStop()) break;
		const root = await ctx.workspaceRegistry.resolveWorkspaceDirAsync(workspace);
		if (!root) continue;
		let realRoot: string;
		try {
			realRoot = await realpath(root);
		} catch {
			continue;
		}
		const visited = new Set<string>([realRoot]);
		// Search is not limited by the file tree's display depth; containment
		// checks, visited set, and entry/time budgets stop escapes, cycles, and
		// unbounded I/O storms on large workspaces.
		const walk = async (dir: string): Promise<void> => {
			if (shouldStop()) return;
			let entries;
			try {
				entries = await readdir(dir, { withFileTypes: true });
			} catch {
				return;
			}
			for (const entry of entries) {
				if (shouldStop()) return;
				if (WORKSPACE_IGNORES.has(entry.name)) continue;
				visitedEntries += 1;
				const fullPath = await resolveContainedPathAsync(root, `${relative(root, dir)}/${entry.name}`.replace(/^\//, ""));
				if (!fullPath) continue;
				let info: Awaited<ReturnType<typeof stat>>;
				let realPath: string;
				try {
					info = await stat(fullPath);
					realPath = await realpath(fullPath);
				} catch {
					continue;
				}
				if (info.isDirectory()) {
					if (visited.has(realPath)) continue;
					visited.add(realPath);
					await walk(fullPath);
					continue;
				}
				if (!info.isFile()) continue;
				const path = relative(root, fullPath).replaceAll("\\", "/");
				if (!includesQuery(path, query)) continue;
				matches.push({
					id: `file:${workspace.id}:${path}`,
					category: "file",
					title: basename(path),
					subtitle: `${workspace.name} · ${path}`,
					snippet: path,
					updatedAt: info.mtime.toISOString(),
					workspaceId: workspace.id,
					path,
					rank: rankText(basename(path), query),
				});
			}
		};
		await walk(root);
	}
	return matches
		.sort((a, b) => b.rank - a.rank || Date.parse(b.updatedAt ?? "") - Date.parse(a.updatedAt ?? "") || a.id.localeCompare(b.id))
		.map(({ rank: _rank, ...result }) => result);
}

export async function searchKnowledge(
	ctx: SearchRouteContext,
	query: string,
	options?: SearchExecutionOptions,
): Promise<SearchResult[]> {
	const signal = options?.signal;
	const deadline = Date.now() + (options?.maxDurationMs ?? DEFAULT_MAX_SEARCH_DURATION_MS);
	// Read the current pages so edits, short words and literal punctuation use
	// the same matching rules as conversations, rather than recall tokenization.
	const results: SearchResult[] = [];
	for (const path of await listWikiPagePathsAsync(ctx.paths.l2DataDir)) {
		if (signal?.aborted || Date.now() >= deadline) break;
		try {
			const filePath = await resolveContainedPathAsync(ctx.paths.l2DataDir, path);
			if (!filePath) continue;
			const content = await readTextAsync(filePath);
			const { frontmatter, body } = parseFrontmatter(content);
			const title = frontmatter?.title?.trim() || basename(path, ".md");
			const tags = frontmatter?.tags ?? [];
			if (!includesQuery(`${path} ${title} ${tags.join(" ")} ${body}`, query)) continue;
			results.push({
				id: `knowledge:${path}`,
				category: "knowledge",
				title,
				subtitle: path,
				snippet: excerpt(body || title, query),
				path,
			});
		} catch {
			// Ignore an unavailable or concurrently removed page.
		}
	}
	return results.sort((a, b) => rankText(b.title, query) - rankText(a.title, query) || a.id.localeCompare(b.id));
}

export async function searchConversations(
	ctx: SearchRouteContext,
	query: string,
	options?: SearchExecutionOptions,
): Promise<SearchResult[]> {
	const signal = options?.signal;
	const deadline = Date.now() + (options?.maxDurationMs ?? DEFAULT_MAX_SEARCH_DURATION_MS);
	// UI keyword search needs complete, current, literal matches. The recall
	// index ranks token overlaps and refreshes at turn end; its candidate cap
	// and stale chunks omitted visible messages (including the query "你好").
	const sessionDir = ctx.paths.sessionDir;
	const archivePath = await resolveContainedPathAsync(sessionDir, "archives.json");
	const archived = archivePath ? await readJsonAsync<Record<string, boolean>>(archivePath, {}) : {};
	let files: string[];
	try {
		files = (await readdir(sessionDir)).filter((file) => file.endsWith(".jsonl"));
	} catch {
		return [];
	}
	const results: Array<SearchResult & { rank: number }> = [];
	for (const file of files) {
		if (signal?.aborted || Date.now() >= deadline) break;
		const path = await resolveContainedPathAsync(sessionDir, file);
		const parsed = path ? await parseSessionFileAsync(ctx.dataDir, path) : null;
		if (!parsed) continue;
		for (const [index, message] of parsed.messages.entries()) {
			if (!includesQuery(message.content, query)) continue;
			results.push({
				id: `conversation:${parsed.summary.id}:${message.entryId ?? index}`,
				category: "conversation",
				title: parsed.summary.name,
				subtitle: new Date(message.timestamp).toISOString(),
				snippet: excerpt(message.content, query),
				updatedAt: parsed.summary.updatedAt,
				archived: archived[parsed.summary.id] === true,
				role: message.role,
				sessionId: parsed.summary.id,
				entryId: message.entryId,
				rank: rankText(message.content, query),
			});
		}
	}
	return results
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
