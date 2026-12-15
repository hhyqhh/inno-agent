import { readFileSync, readdirSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createRouteDispatcher, requiresAgent, type RouteHandlers } from "./route-dispatch.js";

const routesDir = join(import.meta.dirname, "routes");
// Sub-handlers delegated by settings.ts / workspaces.ts; their URLs are verified under their owning domain.
const SUB_ROUTE_FILES: Record<string, readonly string[]> = {
	settings: ["fonts.ts", "settings-providers.ts", "settings-ui.ts"],
	workspaces: ["workspace-preview.ts", "workspace-files.ts"],
	chat: ["chat-stream.ts"],
};
const ALL_SUB_ROUTE_FILES = new Set(Object.values(SUB_ROUTE_FILES).flat());
const routeFiles = readdirSync(routesDir).filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && !ALL_SUB_ROUTE_FILES.has(file));
const req = {} as IncomingMessage;
const res = {} as ServerResponse;

function makeHandlers() {
	return {
		checkins: vi.fn<RouteHandlers["checkins"]>().mockResolvedValue(false),
		jobs: vi.fn<RouteHandlers["jobs"]>().mockResolvedValue(false),
		channels: vi.fn<RouteHandlers["channels"]>().mockResolvedValue(false),
		skills: vi.fn<RouteHandlers["skills"]>().mockResolvedValue(false),
		plugins: vi.fn<RouteHandlers["plugins"]>().mockResolvedValue(false),
		sessions: vi.fn<RouteHandlers["sessions"]>().mockResolvedValue(false),
		search: vi.fn<RouteHandlers["search"]>().mockResolvedValue(false),
		wiki: vi.fn<RouteHandlers["wiki"]>().mockResolvedValue(false),
		learner: vi.fn<RouteHandlers["learner"]>().mockResolvedValue(false),
		workspaces: vi.fn<RouteHandlers["workspaces"]>().mockResolvedValue(false),
		presets: vi.fn<RouteHandlers["presets"]>().mockResolvedValue(false),
		practice: vi.fn<RouteHandlers["practice"]>().mockResolvedValue(false),
		settings: vi.fn<RouteHandlers["settings"]>().mockResolvedValue(false),
		mcp: vi.fn<RouteHandlers["mcp"]>().mockResolvedValue(false),
		commands: vi.fn<RouteHandlers["commands"]>().mockResolvedValue(false),
		btw: vi.fn<RouteHandlers["btw"]>().mockResolvedValue(false),
		chat: vi.fn<RouteHandlers["chat"]>().mockResolvedValue(false),
	} satisfies RouteHandlers;
}

// TypeScript 7 (tsgo) no longer ships a JS AST Compiler API; extract /api/ literals and anchored regexes directly.
function routePatterns(file: string): string[] {
	const text = readFileSync(join(routesDir, file), "utf8");
	const patterns = new Set<string>();
	// Quoted string literals ("/api/..." or '/api/...')
	for (const match of text.matchAll(/(["'])(\/api\/[^"'\\]*)\1/g)) {
		patterns.add(match[2]);
	}
	// Template literals (`/api/...${expr}...`)
	for (const match of text.matchAll(/`(\/api\/[^`]*)`/g)) {
		patterns.add(match[1].replace(/\$\{[^}]+\}/g, "route-probe"));
	}
	// Anchored regex literals (/^\/api\/.../)
	for (const match of text.matchAll(/\/(\^\\\/api\\\/(?:[^/\n\\]|\\.)+)\//g)) {
		const pattern = match[1].replaceAll("\\/", "/");
		patterns.add(pattern.replace(/^\^|\$$/g, "").replaceAll("[^/]+", "route-probe"));
	}
	return [...patterns].map((pattern) => pattern.replace(/:[A-Za-z]\w*/g, "route-probe"));
}

function domainRoutePatterns(domain: string): string[] {
	const subFiles = SUB_ROUTE_FILES[domain];
	if (subFiles) {
		return [...new Set([
			...routePatterns(`${domain}.ts`),
			...subFiles.flatMap((file) => routePatterns(file)),
		])];
	}
	return routePatterns(`${domain}.ts`);
}

describe("route prefix dispatch", () => {
	it("registers every route domain and every registry entry covers a declared URL", () => {
		const handlers = makeHandlers();
		const { registry } = createRouteDispatcher(handlers);
		expect(routeFiles.map((file) => file.slice(0, -3)).sort()).toEqual(Object.keys(handlers).sort());
		for (const { prefix, handler } of registry) {
			const domain = Object.entries(handlers).find(([, candidate]) => candidate === handler)![0];
			expect(domainRoutePatterns(domain).some((pattern) => pattern.split("?", 1)[0].split("/", 3).join("/") === prefix), prefix)
				.toBe(true);
		}
	});

	it.each(routeFiles)("dispatches every URL literal/pattern in %s to its owning handler", async (file) => {
		const handlers = makeHandlers();
		const domain = file.slice(0, -3) as keyof RouteHandlers;
		handlers[domain].mockResolvedValue(true);
		const { dispatch } = createRouteDispatcher(handlers);
		const patterns = domainRoutePatterns(domain);
		expect(patterns.length).toBeGreaterThan(0);
		for (const url of patterns) {
			vi.clearAllMocks();
			expect(await dispatch(req, res, "GET", url), `${file}: ${url}`).toBe(true);
			expect(handlers[domain], url).toHaveBeenCalledExactlyOnceWith(req, res, "GET", url);
			for (const [other, handler] of Object.entries(handlers)) {
				if (other !== domain && !(domain === "workspaces" && url.startsWith("/api/sessions/"))) {
					expect(handler, `${file}: unrelated ${other} called for ${url}`).not.toHaveBeenCalled();
				}
			}
		}
	});

	it("uses the query-free prefix while passing the original URL and method to the handler", async () => {
		const handlers = makeHandlers();
		handlers.jobs.mockResolvedValue(true);
		const { dispatch } = createRouteDispatcher(handlers);
		const url = "/api/jobs?next=/api/chat&bad=%";
		expect(await dispatch(req, res, "POST", url)).toBe(true);
		expect(handlers.jobs).toHaveBeenCalledExactlyOnceWith(req, res, "POST", url);
		expect(handlers.chat).not.toHaveBeenCalled();
	});

	it("tries sessions before workspaces on their shared prefix and stops when handled", async () => {
		const handlers = makeHandlers();
		handlers.workspaces.mockResolvedValue(true);
		const { dispatch } = createRouteDispatcher(handlers);
		const url = "/api/sessions/session.jsonl/workspace/switch-preview?targetWorkspaceId=test";
		expect(await dispatch(req, res, "GET", url)).toBe(true);
		expect(handlers.sessions.mock.invocationCallOrder[0]).toBeLessThan(handlers.workspaces.mock.invocationCallOrder[0]);
		vi.clearAllMocks();
		handlers.sessions.mockResolvedValue(true);
		expect(await dispatch(req, res, "GET", "/api/sessions/session.jsonl")).toBe(true);
		expect(handlers.sessions).toHaveBeenCalledOnce();
		expect(handlers.workspaces).not.toHaveBeenCalled();
	});

	it("declines when all handlers on a known prefix decline", async () => {
		const handlers = makeHandlers();
		const { dispatch } = createRouteDispatcher(handlers);
		expect(await dispatch(req, res, "DELETE", "/api/sessions/session.jsonl/unknown")).toBe(false);
		expect(handlers.sessions).toHaveBeenCalledOnce();
		expect(handlers.workspaces).toHaveBeenCalledOnce();
		expect(handlers.chat).not.toHaveBeenCalled();
	});

	it.each(["/", "/health", "/api/health", "/api", "/assets/app.js", "/api/unknown", "/api/chatty", "/api/workspaces-extra", "/api/skill-library-extra"])(
		"leaves unmatched or special URL %s to the server skeleton",
		async (url) => {
			const handlers = makeHandlers();
			const { dispatch } = createRouteDispatcher(handlers);
			expect(await dispatch(req, res, "GET", url)).toBe(false);
			for (const handler of Object.values(handlers)) expect(handler).not.toHaveBeenCalled();
		},
	);
});


describe("Agent readiness boundary", () => {
	it.each([
		["GET", "/api/sessions"], ["GET", "/api/sessions/history.jsonl"],
		["GET", "/api/sessions/history.jsonl/context-usage"],
		["GET", "/api/workspaces"], ["GET", "/api/workspace/raw?path=test.docx"],
		["GET", "/api/workspace/word-preview?path=test.docx"],
		["GET", "/api/workspace/tree"], ["GET", "/api/workspace/activity"],
		["GET", "/api/search?q=test"], ["GET", "/api/settings"],
		["POST", "/api/settings/model"], ["PUT", "/api/settings/providers"],
		["GET", "/api/jobs"], ["POST", "/api/jobs"],
		["POST", "/api/terminal"], ["GET", "/api/chat/status/history.jsonl"],
		["POST", "/api/chat/abort"], ["POST", "/api/jobs/run/stop"],
		["GET", "/api/mcp"], ["GET", "/api/skills"],
	])("does not wait for Agent: %s %s", (method, path) => {
		expect(requiresAgent(method, path)).toBe(false);
	});
	it.each([
		["GET", "/api/commands"], ["POST", "/api/chat"], ["POST", "/api/chat/stream"],
		["POST", "/api/sessions"], ["POST", "/api/sessions/a.jsonl/activate?source=history"],
		["POST", "/api/sessions/a.jsonl/branch-before-message"], ["POST", "/api/sessions/a.jsonl/generate-topic"],
		["POST", "/api/btw/ask"], ["POST", "/api/btw/bring-back"],
		["POST", "/api/bridge/messages"], ["POST", "/api/jobs/a/run"], ["POST", "/api/jobs/a/run/stream"],
	])("waits for runtime operations: %s %s", (method, path) => {
		expect(requiresAgent(method, path)).toBe(true);
	});
});
