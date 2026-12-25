import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { requiresAgent } from "./route-dispatch.js";

const routesDir = join(import.meta.dirname, "routes");
// Count method/path pairs, including aliases, independently of the legacy prefix table.
const MIGRATED_DOMAINS = new Map([
	["fonts.ts", 2], ["commands.ts", 1], ["presets.ts", 2], ["mcp.ts", 4], ["settings-ui.ts", 13],
	["learner.ts", 9], ["checkins.ts", 6], ["channels.ts", 11], ["search.ts", 1],
	["settings.ts", 17], ["settings-providers.ts", 8], ["practice.ts", 5], ["sessions.ts", 13],
	["workspaces.ts", 15], ["workspace-files.ts", 7], ["workspace-preview.ts", 8],
	["chat-stream.ts", 2], ["chat.ts", 8], ["btw.ts", 5], ["jobs.ts", 10], ["plugins.ts", 7],
	["skills.ts", 15], ["wiki.ts", 8],
]);
const routeFiles = readdirSync(routesDir).filter((file) =>
	file.endsWith(".ts") && !file.endsWith(".test.ts"),
);

describe("Hono registrations", () => {
	it("mounts every route file once with full API paths and unique method/path pairs", () => {
		const server = readFileSync(join(import.meta.dirname, "../server-app.ts"), "utf8");
		const seen = new Set<string>();
		expect(routeFiles.sort()).toEqual([...MIGRATED_DOMAINS.keys()].sort());
		for (const [file, count] of MIGRATED_DOMAINS) {
			const source = readFileSync(join(routesDir, file), "utf8");
			const register = source.match(/export function (register\w+Routes)\(/)?.[1];
			expect(register, file).toBeDefined();
			const owner = file === "workspace-files.ts" || file === "workspace-preview.ts"
				? readFileSync(join(routesDir, "workspaces.ts"), "utf8")
				: server;
			expect(owner.split(register + "(app").length - 1, file).toBe(1);
			const routes = [
				...source.matchAll(/app\.(get|post|put|patch|delete)\("(\/api\/[^"]+)"/g),
				...source.matchAll(/app\.on\(\[[^\]]+\],\s*"(\/api\/[^"]+)"/g),
			];
			expect(routes, file).toHaveLength(count);
			for (const match of routes) {
				const key = match[2] ? `${match[1]} ${match[2]}` : `on ${match[1]}`;
				expect(seen.has(key), key).toBe(false);
				seen.add(key);
			}
		}
	});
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
