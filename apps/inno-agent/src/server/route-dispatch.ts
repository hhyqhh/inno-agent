import type { IncomingMessage, ServerResponse } from "node:http";

type RouteHandler = (req: IncomingMessage, res: ServerResponse, method: string, url: string) => Promise<boolean>;

export type RouteHandlers = Record<
	| "checkins" | "jobs" | "channels" | "skills" | "plugins" | "sessions" | "search" | "wiki" | "learner"
	| "workspaces" | "presets" | "practice" | "settings" | "mcp" | "commands" | "btw" | "chat",
	RouteHandler
>;

export interface AgentRouteRule {
	method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
	/** Exact query-stripped path or RegExp that requires the agent runtime. */
	match: string | RegExp;
}

export interface RouteSpec {
	prefix: string;
	domain: keyof RouteHandlers;
	/** Declarative routes within this prefix that must wait for `ensureAgentReady()`. */
	agentRules?: readonly AgentRouteRule[];
}

/**
 * Single source of truth for HTTP prefix dispatch and `requiresAgent` gating.
 * Keeping dispatch order and agent-readiness rules co-located prevents drift
 * when new routes are added. Data routes stay usable while extension/MCP
 * startup runs in the background.
 */
export const ROUTE_SPECS: readonly RouteSpec[] = [
	{ prefix: "/api/checkins", domain: "checkins" },
	{
		prefix: "/api/jobs",
		domain: "jobs",
		agentRules: [{ method: "POST", match: /^\/api\/jobs\/[^/]+\/run(?:\/stream)?$/ }],
	},
	{ prefix: "/api/channels", domain: "channels" },
	{
		prefix: "/api/bridge",
		domain: "channels",
		agentRules: [{ method: "POST", match: "/api/bridge/messages" }],
	},
	{ prefix: "/api/skills", domain: "skills" },
	{ prefix: "/api/skill-library", domain: "skills" },
	{ prefix: "/api/plugins", domain: "plugins" },
	{
		prefix: "/api/sessions",
		domain: "sessions",
		agentRules: [
			{ method: "POST", match: "/api/sessions" },
			{ method: "POST", match: /^\/api\/sessions\/[^/]+\/(activate|branch-before-message|generate-topic)$/ },
		],
	},
	// Keep the WIP unified-search route reachable after the prefix-dispatch merge.
	{ prefix: "/api/search", domain: "search" },
	{ prefix: "/api/wiki", domain: "wiki" },
	{ prefix: "/api/l2", domain: "wiki" },
	{ prefix: "/api/learner", domain: "learner" },
	{ prefix: "/api/workspace", domain: "workspaces" },
	{ prefix: "/api/workspaces", domain: "workspaces" },
	// Preserve the old chain's sessions -> workspaces order. Sessions must
	// decline before workspaces handles /api/sessions/:id/workspace[/...].
	{ prefix: "/api/sessions", domain: "workspaces" },
	{ prefix: "/api/presets", domain: "presets" },
	{ prefix: "/api/preset-library", domain: "presets" },
	{ prefix: "/api/terminal", domain: "practice" },
	{ prefix: "/api/runs", domain: "practice" },
	{ prefix: "/api/settings", domain: "settings" },
	{ prefix: "/api/version", domain: "settings" },
	{ prefix: "/api/mcp", domain: "mcp" },
	{
		prefix: "/api/commands",
		domain: "commands",
		agentRules: [{ method: "GET", match: "/api/commands" }],
	},
	{
		prefix: "/api/btw",
		domain: "btw",
		agentRules: [
			{ method: "POST", match: "/api/btw/ask" },
			{ method: "POST", match: "/api/btw/ask/stream" },
			{ method: "POST", match: "/api/btw/bring-back" },
		],
	},
	{
		prefix: "/api/chat",
		domain: "chat",
		agentRules: [
			{ method: "POST", match: "/api/chat" },
			{ method: "POST", match: "/api/chat/stream" },
		],
	},
];

const AGENT_RULES_BY_PREFIX = new Map<string, AgentRouteRule[]>();
for (const spec of ROUTE_SPECS) {
	if (!spec.agentRules?.length) continue;
	const existing = AGENT_RULES_BY_PREFIX.get(spec.prefix) ?? [];
	existing.push(...spec.agentRules);
	AGENT_RULES_BY_PREFIX.set(spec.prefix, existing);
}

export function createRouteDispatcher(handlers: RouteHandlers) {
	const registry = ROUTE_SPECS.map((spec) => ({
		prefix: spec.prefix,
		handler: handlers[spec.domain],
	}));
	const byPrefix = new Map<string, RouteHandler[]>();
	for (const { prefix, handler } of registry) {
		const candidates = byPrefix.get(prefix) ?? [];
		candidates.push(handler);
		byPrefix.set(prefix, candidates);
	}

	const dispatch: RouteHandler = async (req, res, method, url) => {
		// Strip only the query for lookup; handlers receive the original URL.
		// Whole path segments keep /api/workspace and /api/workspaces distinct.
		const prefix = url.split("?", 1)[0].split("/", 3).join("/");
		for (const handler of byPrefix.get(prefix) ?? []) {
			if (await handler(req, res, method, url)) return true;
		}
		return false;
	};
	return { registry, dispatch };
}

/** Data routes stay usable while extension/MCP startup runs in the background. */
export function requiresAgent(method: string, url: string): boolean {
	const path = url.split("?", 1)[0];
	const prefix = path.split("/", 3).join("/");
	const rules = AGENT_RULES_BY_PREFIX.get(prefix);
	if (!rules) return false;
	for (const rule of rules) {
		if (rule.method !== method) continue;
		if (typeof rule.match === "string" ? path === rule.match : rule.match.test(path)) {
			return true;
		}
	}
	return false;
}
