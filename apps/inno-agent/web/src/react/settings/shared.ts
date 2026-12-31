import type { InnoModelInfo } from "../../types/settings.js";

export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatTokens(tokens: number): string {
	if (!Number.isFinite(tokens) || tokens <= 0) return "0";
	if (tokens >= 1_000_000) {
		const millions = tokens / 1_000_000;
		const rounded = Math.round(millions);
		return Math.abs(millions - rounded) < 0.06 || millions >= 10
			? `${rounded}M`
			: `${millions.toFixed(1)}M`;
	}
	return tokens >= 1000 ? `${Math.round(tokens / 1000)}K` : String(Math.round(tokens));
}

export function modelKey(model: Pick<InnoModelInfo, "provider" | "id">): string {
	return `${model.provider}:${model.id}`;
}

export type ModelFacetIconName = "images" | "brain" | "shield-check" | "network" | "hero-art";

export function modelFacetIconUrl(name: ModelFacetIconName): string {
	const base = import.meta.env?.BASE_URL || "/";
	const prefix = base.endsWith("/") ? base : `${base}/`;
	return `${prefix}model-facets/${name}.svg`;
}

export const MCP_ICON_OPTIONS = [
	"server",
	"weather",
	"mcp-git",
	"mcp-db",
	"mcp-search",
	"mcp-files",
	"mcp-browser",
	"mcp-chat",
	"mcp-cloud",
	"mcp-ai",
] as const;

export type McpIconName = (typeof MCP_ICON_OPTIONS)[number];

export type SettingsIconName =
	| "scope"
	| "tavily"
	| "paper"
	| "ocr"
	| "hub"
	| "mcp"
	| "services-hero"
	| McpIconName;

const MCP_ICON_SET = new Set<string>(MCP_ICON_OPTIONS);

export function isMcpIconName(value: unknown): value is McpIconName {
	return typeof value === "string" && MCP_ICON_SET.has(value);
}

const MCP_ICON_RULES: ReadonlyArray<{ icon: McpIconName; pattern: RegExp }> = [
	{ icon: "weather", pattern: /\b(weather|meteo|forecast)\b/i },
	{ icon: "mcp-git", pattern: /\b(git|github|gitlab|bitbucket|linear|jira|sentry)\b/i },
	{ icon: "mcp-db", pattern: /\b(db|database|sql|sqlite|postgres|postgresql|mysql|mariadb|redis|mongo|mongodb|supabase|prisma|clickhouse)\b/i },
	{ icon: "mcp-browser", pattern: /\b(browser|playwright|puppeteer|chrome|chromium|firefox|selenium|devtools)\b/i },
	{ icon: "mcp-search", pattern: /\b(search|tavily|brave|exa|perplexity|fetch|crawl|firecrawl|scrape|web)\b/i },
	{ icon: "mcp-files", pattern: /\b(file|files|filesystem|fs|drive|notion|obsidian|doc|docs|pdf|markdown|note|notes|wiki|confluence)\b/i },
	{ icon: "mcp-chat", pattern: /\b(chat|slack|discord|telegram|feishu|lark|dingtalk|wechat|mail|email|gmail|outlook|teams)\b/i },
	{ icon: "mcp-cloud", pattern: /\b(cloud|aws|gcp|azure|docker|k8s|kubernetes|cloudflare|vercel|netlify|terraform)\b/i },
	{ icon: "mcp-ai", pattern: /\b(ai|llm|openai|anthropic|gemini|memory|vector|rag|embed|embedding|context7|sequential|thinking)\b/i },
];

export function suggestMcpIcon(hints: {
	name?: string;
	command?: string;
	args?: readonly string[];
	url?: string;
}): McpIconName {
	const haystack = [hints.name, hints.command, ...(hints.args ?? []), hints.url]
		.filter(Boolean)
		.join(" ")
		.replace(/[/_@.-]+/g, " ");
	for (const rule of MCP_ICON_RULES) {
		if (rule.pattern.test(haystack)) return rule.icon;
	}
	return "server";
}

export function resolveMcpIcon(hints: {
	icon?: unknown;
	name?: string;
	command?: string;
	args?: readonly string[];
	url?: string;
}): McpIconName {
	if (isMcpIconName(hints.icon)) return hints.icon;
	return suggestMcpIcon(hints);
}

export function settingsIconUrl(name: SettingsIconName): string {
	const base = import.meta.env?.BASE_URL || "/";
	const prefix = base.endsWith("/") ? base : `${base}/`;
	return `${prefix}settings-icons/${name}.svg`;
}

export function sortByKeyOrder<T>(
	items: readonly T[],
	getKey: (item: T) => string,
	order: readonly string[] | undefined,
): T[] {
	if (!order?.length) return [...items];
	const rank = new Map<string, number>();
	order.forEach((key, index) => {
		if (!rank.has(key)) rank.set(key, index);
	});
	return items
		.map((item, index) => ({ item, index, r: rank.get(getKey(item)) }))
		.sort((a, b) => {
			if (a.r !== undefined && b.r !== undefined) return a.r - b.r;
			if (a.r !== undefined) return -1;
			if (b.r !== undefined) return 1;
			return a.index - b.index;
		})
		.map((entry) => entry.item);
}

export function isValidHttpUrl(raw: string): boolean {
	try {
		const url = new URL(raw.trim());
		return url.protocol === "http:" || url.protocol === "https:";
	} catch {
		return false;
	}
}

export function validateModelLimits(contextWindowRaw: string, maxTokensRaw: string): "invalid" | "exceeds" | null {
	const contextWindow = Number(contextWindowRaw);
	const maxTokens = Number(maxTokensRaw);
	if (!Number.isSafeInteger(contextWindow) || contextWindow <= 0 || !Number.isSafeInteger(maxTokens) || maxTokens <= 0) {
		return "invalid";
	}
	if (maxTokens > contextWindow) return "exceeds";
	return null;
}

export function extractHost(url?: string): string | null {
	if (!url) return null;
	try {
		return new URL(url).host;
	} catch {
		return null;
	}
}
