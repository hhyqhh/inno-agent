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

export type SettingsIconName =
	| "scope"
	| "tavily"
	| "paper"
	| "ocr"
	| "hub"
	| "server"
	| "weather"
	| "mcp"
	| "services-hero";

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
