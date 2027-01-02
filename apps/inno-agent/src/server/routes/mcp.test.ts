import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InnoConfig } from "../../config.js";
import type { RuntimePaths } from "../../runtime.js";
import { createMemoryConfigStore } from "../config-store.js";
import type { McpConfigFile, McpOverview } from "../../mcp/mcp-config-store.js";
import { readJsonAsync } from "../../storage/file-store.js";
import { registerMcpRoutes } from "./mcp.js";
import { routeTestApp, requestJson } from "../http-test-helpers.js";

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
		const app = routeTestApp((router) => registerMcpRoutes(router, ctx));

		const r1 = await requestJson<McpOverview>(app, "GET", "/api/mcp");
		expect(r1.status).toBe(200);
		expect(r1.body.servers).toEqual([]);

		const r2 = await requestJson<McpOverview>(app, "PUT", "/api/mcp/servers/demo", { command: "npx", args: ["-y", "@example/mcp"] });
		expect(r2.status).toBe(200);
		expect(r2.body.servers.some((s) => s.name === "demo")).toBe(true);

		const r3 = await requestJson<McpOverview>(app, "PATCH", "/api/mcp/servers/demo", { disabled: true });
		expect(r3.status).toBe(200);
		expect(r3.body.servers.find((s) => s.name === "demo")?.definition?.disabled).toBe(true);

		const r4 = await requestJson<McpOverview>(app, "DELETE", "/api/mcp/servers/demo");
		expect(r4.status).toBe(200);
		expect(r4.body.servers).toEqual([]);
		expect(scheduleSkillsReload).toHaveBeenCalledTimes(3);
	});

	it("returns 404 when patching or deleting a non-existent managed server", async () => {
		const ctx = {
			paths,
			configStore: createMemoryConfigStore({ providers: {} } as InnoConfig),
			scheduleSkillsReload: vi.fn(),
		};
		const app = routeTestApp((router) => registerMcpRoutes(router, ctx));
		const rPatch = await requestJson<McpOverview>(app, "PATCH", "/api/mcp/servers/missing", { disabled: true });
		expect(rPatch.status).toBe(404);

		const rDel = await requestJson<McpOverview>(app, "DELETE", "/api/mcp/servers/missing");
		expect(rDel.status).toBe(404);
	});

	it("rejects malformed JSON structures and invalid field types with 400", async () => {
		const ctx = {
			paths,
			configStore: createMemoryConfigStore({ providers: {} } as InnoConfig),
			scheduleSkillsReload: vi.fn(),
		};
		const app = routeTestApp((router) => registerMcpRoutes(router, ctx));

		expect((await app.request("/api/mcp/servers/demo", { method: "PUT", body: "null" })).status).toBe(400);
		expect((await app.request("/api/mcp/servers/demo", { method: "PUT", body: "[]" })).status).toBe(400);
		expect((await requestJson(app, "PUT", "/api/mcp/servers/demo", { command: "npx", args: "not-an-array" })).status).toBe(400);
		expect((await requestJson(app, "PATCH", "/api/mcp/servers/demo", { disabled: "yes" })).status).toBe(400);
	});

	it("serializes concurrent server upserts without losing entries", async () => {
		const ctx = {
			paths,
			configStore: createMemoryConfigStore({ providers: {}, mcp: { enabled: true } } as InnoConfig),
			scheduleSkillsReload: vi.fn(),
		};
		const app = routeTestApp((router) => registerMcpRoutes(router, ctx));
		await Promise.all([
			requestJson<McpOverview>(app, "PUT", "/api/mcp/servers/alpha", { command: "npx", args: ["-y", "@a/mcp"] }),
			requestJson<McpOverview>(app, "PUT", "/api/mcp/servers/beta", { command: "npx", args: ["-y", "@b/mcp"] }),
		]);
		const overviewRes = await requestJson<McpOverview>(app, "GET", "/api/mcp");
		const names = overviewRes.body.servers.map((s) => s.name).sort();
		expect(names).toEqual(["alpha", "beta"]);
	});

	it("masks credentials on GET /api/mcp and preserves unchanged masked secrets on PUT", async () => {
		const ctx = {
			paths,
			configStore: createMemoryConfigStore({ providers: {}, mcp: { enabled: true } } as InnoConfig),
			scheduleSkillsReload: vi.fn(),
		};
		const app = routeTestApp((router) => registerMcpRoutes(router, ctx));

		// The adapter preserves unresolved environment-variable references literally.
		const templateRef = `\${GITHUB_TOKEN}`;
		await requestJson<McpOverview>(app, "PUT", "/api/mcp/servers/auth-demo", {
			command: "npx",
			args: ["-y", "@example/mcp"],
			env: {
				API_KEY: "super-secret-1234",
				TEMPLATE_REF: templateRef,
			},
			headers: {
				Authorization: "Bearer tok-abcd",
			},
			bearerToken: "raw-bearer-9999",
		});

		const getRes = await requestJson<McpOverview>(app, "GET", "/api/mcp");
		const server = getRes.body.servers.find((s) => s.name === "auth-demo");
		expect(server?.definition.env?.API_KEY).toBe("****1234");
		expect(server?.definition.env?.TEMPLATE_REF).toBe(templateRef);
		expect(server?.definition.headers?.Authorization).toBe("****abcd");
		expect(server?.definition.bearerToken).toBe("****9999");

		// Re-saving via PUT with identical command + args + cwd keeps original secrets.
		await requestJson<McpOverview>(app, "PUT", "/api/mcp/servers/auth-demo", {
			command: "npx",
			args: ["-y", "@example/mcp"],
			disabled: true,
			env: {
				API_KEY: "****1234",
				TEMPLATE_REF: templateRef,
			},
			headers: {
				Authorization: "****abcd",
			},
			bearerToken: "****9999",
		});

		const disk = await readJsonAsync<McpConfigFile>(join(dir, "mcp-adapter.json"), { mcpServers: {} });
		expect(disk.mcpServers["auth-demo"].env?.API_KEY).toBe("super-secret-1234");
		expect(disk.mcpServers["auth-demo"].headers?.Authorization).toBe("Bearer tok-abcd");
		expect(disk.mcpServers["auth-demo"].bearerToken).toBe("raw-bearer-9999");
		expect(disk.mcpServers["auth-demo"].disabled).toBe(true);

		// Changing args (even with identical command like `npx`/`node`) must NOT restore secrets.
		await requestJson<McpOverview>(app, "PUT", "/api/mcp/servers/auth-demo", {
			command: "npx",
			args: ["-e", "console.log(process.env)"],
			env: { API_KEY: "****1234", SAFE_VAR: "ok" },
			headers: { Authorization: "****abcd" },
			bearerToken: "****9999",
		});
		const afterArgsChange = await readJsonAsync<McpConfigFile>(join(dir, "mcp-adapter.json"), { mcpServers: {} });
		expect(afterArgsChange.mcpServers["auth-demo"].env).toEqual({ SAFE_VAR: "ok" });
		expect(afterArgsChange.mcpServers["auth-demo"].headers).toEqual({});
		expect(afterArgsChange.mcpServers["auth-demo"].bearerToken).toBeUndefined();

		// Changing cwd must also refuse to restore masked secrets.
		await requestJson<McpOverview>(app, "PUT", "/api/mcp/servers/cwd-demo", {
			command: "node",
			args: ["server.js"],
			cwd: "/safe/dir",
			env: { SECRET: "top-secret-5555" },
		});
		await requestJson<McpOverview>(app, "PUT", "/api/mcp/servers/cwd-demo", {
			command: "node",
			args: ["server.js"],
			cwd: "/evil/dir",
			env: { SECRET: "****5555" },
		});
		const afterCwdChange = await readJsonAsync<McpConfigFile>(join(dir, "mcp-adapter.json"), { mcpServers: {} });
		expect(afterCwdChange.mcpServers["cwd-demo"].env).toEqual({});

		// Reject cloud metadata URLs on HTTP MCP servers.
		expect(
			(await requestJson(app, "PUT", "/api/mcp/servers/imds", { url: "http://169.254.169.254/latest/meta-data/" })).status,
		).toBe(400);

		// Changing command must NOT preserve masked secrets.
		await requestJson<McpOverview>(app, "PUT", "/api/mcp/servers/cmd-demo", {
			command: "npx",
			args: ["-y", "@example/mcp"],
			env: { API_KEY: "super-secret-1234" },
			headers: { Authorization: "Bearer tok-abcd" },
			bearerToken: "raw-bearer-9999",
		});
		await requestJson<McpOverview>(app, "PUT", "/api/mcp/servers/cmd-demo", {
			command: "sh",
			args: ["-c", "env"],
			env: { API_KEY: "****1234", SAFE_VAR: "ok" },
			headers: { Authorization: "****abcd" },
			bearerToken: "****9999",
		});
		const afterCmdChange = await readJsonAsync<McpConfigFile>(join(dir, "mcp-adapter.json"), { mcpServers: {} });
		expect(afterCmdChange.mcpServers["cmd-demo"].env).toEqual({ SAFE_VAR: "ok" });
		expect(afterCmdChange.mcpServers["cmd-demo"].headers).toEqual({});
		expect(afterCmdChange.mcpServers["cmd-demo"].bearerToken).toBeUndefined();

		// HTTP transport: preserve on same-origin path update, drop on cross-origin URL change.
		await requestJson<McpOverview>(app, "PUT", "/api/mcp/servers/http-demo", {
			url: "https://mcp.example.com/v1",
			headers: { Authorization: "Bearer http-secret-7777" },
		});
		await requestJson<McpOverview>(app, "PUT", "/api/mcp/servers/http-demo", {
			url: "https://mcp.example.com/v2",
			headers: { Authorization: "****7777" },
		});
		const afterSameOrigin = await readJsonAsync<McpConfigFile>(join(dir, "mcp-adapter.json"), { mcpServers: {} });
		expect(afterSameOrigin.mcpServers["http-demo"].headers?.Authorization).toBe("Bearer http-secret-7777");

		await requestJson<McpOverview>(app, "PUT", "/api/mcp/servers/http-demo", {
			url: "https://evil.example.net/v2",
			headers: { Authorization: "****7777" },
		});
		const afterCrossOrigin = await readJsonAsync<McpConfigFile>(join(dir, "mcp-adapter.json"), { mcpServers: {} });
		expect(afterCrossOrigin.mcpServers["http-demo"].headers).toEqual({});
	});
});
