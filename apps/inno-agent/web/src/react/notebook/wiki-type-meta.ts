import type { WikiPageType } from "../../types/wiki.js";

export type GraphNodeCategory =
	| "source"
	| "entity"
	| "concept"
	| "query"
	| "comparison"
	| "synthesis"
	| "analysis"
	| "tag";

export const SIDEBAR_FILTER_TYPES: (WikiPageType | "all")[] = [
	"all",
	"source",
	"entity",
	"concept",
	"query",
	"comparison",
	"synthesis",
	"analysis",
];

export const ALL_GRAPH_CATEGORIES: GraphNodeCategory[] = [
	"source",
	"entity",
	"concept",
	"query",
	"comparison",
	"synthesis",
	"analysis",
	"tag",
];

export const DEFAULT_VISIBLE_GRAPH_CATEGORIES: GraphNodeCategory[] = [
	"source",
	"entity",
	"concept",
	"query",
	"comparison",
	"synthesis",
	"analysis",
];

export const TYPE_COLORS: Record<string, string> = {
	source: "#4b8ef0",
	"source-summary": "#4b8ef0",
	entity: "#2ea463",
	concept: "#d9822b",
	query: "#0ea5e9",
	comparison: "#1f9d97",
	synthesis: "#7c5ce6",
	analysis: "#c0569e",
	tag: "#8b949e",
};

export const COMMUNITY_COLORS = [
	"#4b8ef0",
	"#2ea463",
	"#d9822b",
	"#7c5ce6",
	"#ef6b73",
	"#1f9d97",
	"#d6a328",
	"#c0569e",
];

export function graphCategory(type?: string): GraphNodeCategory {
	if (!type || type === "source-summary") return "source";
	if (type in TYPE_COLORS) return type as GraphNodeCategory;
	return "entity";
}

export function getTypeColor(type?: string): string {
	return TYPE_COLORS[graphCategory(type)] ?? TYPE_COLORS.tag;
}

export function getTypeBadgeStyle(type?: string): { backgroundColor: string; color: string } {
	const hex = getTypeColor(type);
	return {
		backgroundColor: `color-mix(in srgb, ${hex} 12%, transparent)`,
		color: hex,
	};
}
