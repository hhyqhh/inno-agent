import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InnoConfig } from "../../config.js";
import type { RuntimePaths } from "../../runtime.js";
import { createMemoryConfigStore } from "../config-store.js";
import { handleMcpRoutes } from "./mcp.js";

function makeReq(body?: unknown): IncomingMessage {
	const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as IncomingMessage;
	req.headers = {};
	return req;
}

function makeRes() {
	let status = 0;
	let payload = "";
	const res = {
		writeHead: vi.fn((code: number) => { status = code; }),
		end: vi.fn((chunk?: string) => { payload = chunk ?? ""; }),
	} as unknown as ServerResponse;
	return { res, getStatus: () => status, getJson: () => (payload ? JSON.parse(payload) : null) };
}

describe("MCP routes", () => {
	let dir: string;
	let paths: RuntimePaths;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "inno-mcp-route-"));
		paths = {
			configDir: dir,
			configPath: join(dir, "config.json"),
			workspaceDir: dir,
		} as RuntimePaths;
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("supports GET, PUT, PATCH, DELETE lifecycle on /api/mcp", async () => {
		const scheduleSkillsReload = vi.fn();
		const configStore = createMemoryConfigStore({ providers: {}, mcp: { enabled: true } } as InnoConfig);
		const ctx = { paths, configStore, scheduleSkillsReload };

		const r1 = makeRes();
		expect(await handleMcpRoutes(makeReq(), r1.res, "GET", "/api/mcp", ctx)).toBe(true);
		expect(r1.getStatus()).toBe(200);
		expect(r1.getJson().servers).toEqual([]);

		const r2 = makeRes();
		expect(await handleMcpRoutes(
			makeReq({ command: "npx", args: ["-y", "@example/mcp"] }),
			r2.res,
			"PUT",
			"/api/mcp/servers/demo",
			ctx,
		)).toBe(true);
		expect(r2.getStatus()).toBe(200);
		expect(r2.getJson().servers.some((s: { name: string }) => s.name === "demo")).toBe(true);

		const r3 = makeRes();
		expect(await handleMcpRoutes(makeReq({ disabled: true }), r3.res, "PATCH", "/api/mcp/servers/demo", ctx)).toBe(true);
		expect(r3.getStatus()).toBe(200);
		expect(r3.getJson().servers.find((s: { name: string }) => s.name === "demo")?.definition?.disabled).toBe(true);

		const r4 = makeRes();
		expect(await handleMcpRoutes(makeReq(), r4.res, "DELETE", "/api/mcp/servers/demo", ctx)).toBe(true);
		expect(r4.getStatus()).toBe(200);
		expect(r4.getJson().servers).toEqual([]);
		expect(scheduleSkillsReload).toHaveBeenCalledTimes(3);
	});

	it("returns 404 when patching or deleting a non-existent managed server", async () => {
		const ctx = {
			paths,
			configStore: createMemoryConfigStore({ providers: {} } as InnoConfig),
			scheduleSkillsReload: vi.fn(),
		};
		const rPatch = makeRes();
		await handleMcpRoutes(makeReq({ disabled: true }), rPatch.res, "PATCH", "/api/mcp/servers/missing", ctx);
		expect(rPatch.getStatus()).toBe(404);

		const rDel = makeRes();
		await handleMcpRoutes(makeReq(), rDel.res, "DELETE", "/api/mcp/servers/missing", ctx);
		expect(rDel.getStatus()).toBe(404);
	});

	it("serializes concurrent server upserts without losing entries", async () => {
		const ctx = {
			paths,
			configStore: createMemoryConfigStore({ providers: {}, mcp: { enabled: true } } as InnoConfig),
			scheduleSkillsReload: vi.fn(),
		};
		await Promise.all([
			handleMcpRoutes(makeReq({ command: "npx", args: ["-y", "@a/mcp"] }), makeRes().res, "PUT", "/api/mcp/servers/alpha", ctx),
			handleMcpRoutes(makeReq({ command: "npx", args: ["-y", "@b/mcp"] }), makeRes().res, "PUT", "/api/mcp/servers/beta", ctx),
		]);
		const overviewRes = makeRes();
		await handleMcpRoutes(makeReq(), overviewRes.res, "GET", "/api/mcp", ctx);
		const names = overviewRes.getJson().servers.map((s: { name: string }) => s.name).sort();
		expect(names).toEqual(["alpha", "beta"]);
	});

	it("masks credentials on GET /api/mcp and preserves unchanged masked secrets on PUT", async () => {
		const ctx = {
			paths,
			configStore: createMemoryConfigStore({ providers: {}, mcp: { enabled: true } } as InnoConfig),
			scheduleSkillsReload: vi.fn(),
		};

		await handleMcpRoutes(
			makeReq({
				command: "npx",
				args: ["-y", "@example/mcp"],
				env: {
					API_KEY: "super-secret-1234",
					TEMPLATE_REF: "${GITHUB_TOKEN}",
				},
				headers: {
					Authorization: "Bearer tok-abcd",
				},
				bearerToken: "raw-bearer-9999",
			}),
			makeRes().res,
			"PUT",
			"/api/mcp/servers/auth-demo",
			ctx,
		);

		const getRes = makeRes();
		await handleMcpRoutes(makeReq(), getRes.res, "GET", "/api/mcp", ctx);
		const server = getRes.getJson().servers.find((s: { name: string }) => s.name === "auth-demo");
		expect(server.definition.env.API_KEY).toBe("****1234");
		expect(server.definition.env.TEMPLATE_REF).toBe("${GITHUB_TOKEN}");
		expect(server.definition.headers.Authorization).toBe("****abcd");
		expect(server.definition.bearerToken).toBe("****9999");

		// Re-saving via PUT with masked placeholders keeps original secrets while updating args.
		await handleMcpRoutes(
			makeReq({
				command: "npx",
				args: ["-y", "@example/mcp", "--v2"],
				env: {
					API_KEY: "****1234",
					TEMPLATE_REF: "${GITHUB_TOKEN}",
				},
				headers: {
					Authorization: "****abcd",
				},
				bearerToken: "****9999",
			}),
			makeRes().res,
			"PUT",
			"/api/mcp/servers/auth-demo",
			ctx,
		);

		const { readFileSync } = await import("node:fs");
		const disk = JSON.parse(readFileSync(join(dir, "mcp-adapter.json"), "utf-8"));
		expect(disk.mcpServers["auth-demo"].env.API_KEY).toBe("super-secret-1234");
		expect(disk.mcpServers["auth-demo"].headers.Authorization).toBe("Bearer tok-abcd");
		expect(disk.mcpServers["auth-demo"].bearerToken).toBe("raw-bearer-9999");
		expect(disk.mcpServers["auth-demo"].args).toEqual(["-y", "@example/mcp", "--v2"]);
	});
});
