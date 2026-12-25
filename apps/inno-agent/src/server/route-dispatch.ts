export interface AgentRouteRule {
	method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
	/** Exact query-stripped path or RegExp that requires the agent runtime. */
	match: string | RegExp;
}

export interface RouteSpec {
	prefix: string;
	/** Declarative routes within this prefix that must wait for `ensureAgentReady()`. */
	agentRules: readonly AgentRouteRule[];
}

/**
 * Single source of truth for `requiresAgent` gating.
 * Data routes stay usable while extension/MCP startup runs in the background.
 */
export const ROUTE_SPECS: readonly RouteSpec[] = [
	{
		prefix: "/api/jobs",
		agentRules: [{ method: "POST", match: /^\/api\/jobs\/[^/]+\/run(?:\/stream)?$/ }],
	},
	{
		prefix: "/api/bridge",
		agentRules: [{ method: "POST", match: "/api/bridge/messages" }],
	},
	{
		prefix: "/api/sessions",
		agentRules: [
			{ method: "POST", match: "/api/sessions" },
			{ method: "POST", match: /^\/api\/sessions\/[^/]+\/(activate|branch-before-message|generate-topic)$/ },
		],
	},
	{
		prefix: "/api/commands",
		agentRules: [{ method: "GET", match: "/api/commands" }],
	},
	{
		prefix: "/api/btw",
		agentRules: [
			{ method: "POST", match: "/api/btw/ask" },
			{ method: "POST", match: "/api/btw/ask/stream" },
			{ method: "POST", match: "/api/btw/bring-back" },
		],
	},
	{
		prefix: "/api/chat",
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
