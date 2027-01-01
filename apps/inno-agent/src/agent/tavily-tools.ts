/**
 * Web search tool — wraps the Tavily Search API (@tavily/core) as the agent's
 * default internet search capability. Reads the API key live from configHolder
 * (`config.tavily.apiKey`) so settings changes take effect without a restart.
 * Unconfigured → the tool returns a "not configured" hint.
 */

import { tavily, type TavilySearchResponse } from "@tavily/core";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { bool, num, opt, str } from "@earendil-works/pi-schema";
import { defineInnoTool, toolObj } from "../shared/define-inno-tool.js";
import type { ConfigHolder } from "./config-holder.js";
import { logger } from "../logger.js";

/** Upper bound for a single search request (seconds, Tavily API timeout). */
const REQUEST_TIMEOUT_S = 60;
const DEFAULT_MAX_RESULTS = 5;
const MAX_RESULTS_LIMIT = 10;

function resolveApiKey(holder: ConfigHolder): string | undefined {
	const key = holder.current.tavily?.apiKey?.trim();
	return key || undefined;
}

/** Format a Tavily search response into agent-readable markdown text. */
function formatResults(resp: TavilySearchResponse): string {
	const parts: string[] = [];
	if (resp.answer?.trim()) {
		parts.push(`## 摘要\n\n${resp.answer.trim()}`);
	}
	const results = resp.results ?? [];
	if (results.length > 0) {
		const lines = results.map((r, i) => {
			const published = r.publishedDate ? ` (${r.publishedDate})` : "";
			return `${i + 1}. [${r.title}](${r.url})${published}\n   ${r.content}`;
		});
		parts.push(`## 搜索结果\n\n${lines.join("\n\n")}`);
	}
	return parts.join("\n\n") || "未找到相关结果。";
}

export interface TavilySearchParams {
	query: string;
	searchDepth?: "basic" | "advanced";
	maxResults?: number;
	topic?: "general" | "news" | "finance";
	includeAnswer?: boolean;
}

export interface TavilySearchDeps {
	apiKey?: string;
	clientFactory?: typeof tavily;
}

/** Pure async domain kernel for `web_search`, decoupled from ConfigHolder and PI wrappers. */
export async function executeTavilySearch(
	params: TavilySearchParams,
	deps: TavilySearchDeps,
) {
	const query = String(params.query ?? "").trim();
	if (!query) {
		return {
			content: [{ type: "text" as const, text: "请提供 query（搜索查询词）。" }],
			details: { error: "missing_query" } as Record<string, unknown>,
		};
	}

	const apiKey = deps.apiKey?.trim();
	if (!apiKey) {
		return {
			content: [{
				type: "text" as const,
				text: "尚未配置 Tavily API Key。请在设置面板的「联网搜索 (Tavily)」卡片填入 API Key 后重试。",
			}],
			details: { error: "tavily_not_configured" } as Record<string, unknown>,
		};
	}

	const maxResults = Math.min(
		Math.max(Math.floor(params.maxResults ?? DEFAULT_MAX_RESULTS), 1),
		MAX_RESULTS_LIMIT,
	);

	try {
		const client = (deps.clientFactory ?? tavily)({ apiKey });
		const resp = await client.search(query, {
			searchDepth: params.searchDepth ?? "basic",
			topic: params.topic ?? "general",
			maxResults,
			includeAnswer: params.includeAnswer ?? true,
			timeout: REQUEST_TIMEOUT_S,
		});

		return {
			content: [{ type: "text" as const, text: formatResults(resp) }],
			details: {
				query: resp.query,
				responseTime: resp.responseTime,
				resultCount: resp.results?.length ?? 0,
				results: (resp.results ?? []).map((r) => ({
					title: r.title,
					url: r.url,
					score: r.score,
				})),
			} as Record<string, unknown>,
		};
	} catch (err) {
		// Provider exceptions may echo the query and authorization headers.
		const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
		logger.warn({ timedOut, queryLength: query.length }, "web_search: tavily search failed");
		const msg = timedOut ? "搜索超时" : "搜索服务暂不可用";
		return {
			content: [{ type: "text" as const, text: `联网搜索失败：${msg}` }],
			details: { error: "search_failed", message: msg } as Record<string, unknown>,
		};
	}
}

export function createTavilyTools(configHolder: ConfigHolder): ToolDefinition[] {
	const tool = defineInnoTool({
		name: "web_search",
		label: "联网搜索 (Tavily)",
		annotations: { readOnly: true, idempotent: true, external: true },
		description:
			"通过 Tavily 搜索引擎联网检索最新信息，返回结果标题、URL、内容摘要和可选的综合答案。" +
			"当用户的问题涉及时事、最新资讯、超出知识截止日期的事实，或明确要求「查一下」「搜一下」「联网」时使用。" +
			"优先用用户的语言构造 query；需要更全面结果时把 searchDepth 设为 advanced，查新闻把 topic 设为 news。" +
			"回答时基于搜索结果作答并标注关键来源（标题/链接）；若工具提示未配置 Tavily API Key，如实告知用户在设置中填入后重试，不要编造结果。",
		parameters: toolObj({
			query: str({ description: "搜索查询词" }),
			searchDepth: opt(
				StringEnum(["basic", "advanced"] as const, {
					description: "检索深度：basic 快速（默认），advanced 更全但更慢更贵",
				}),
			),
			maxResults: opt(
				num({ description: `返回结果条数（1-${MAX_RESULTS_LIMIT}，默认 ${DEFAULT_MAX_RESULTS}）` }),
			),
			topic: opt(
				StringEnum(["general", "news", "finance"] as const, {
					description: "搜索主题：general（默认）/ news / finance",
				}),
			),
			includeAnswer: opt(
				bool({ description: "是否返回 Tavily 综合摘要答案（默认 true）" }),
			),
		}),
		async execute(_toolCallId, params) {
			return executeTavilySearch(params, { apiKey: resolveApiKey(configHolder) });
		},
	});

	return [tool];
}
