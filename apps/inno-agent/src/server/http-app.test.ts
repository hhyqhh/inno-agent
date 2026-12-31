import { getRequestListener } from "@hono/node-server";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ChannelRegistry } from "../channels/channel.js";
import type { PersonalChannelDispatcher } from "../channels/personal-dispatcher.js";
import type { InnoConfig } from "../config.js";
import { createMemoryConfigStore } from "./config-store.js";
import {
	apiHeadMethodGuard,
	createApiTokenGuard,
	createBootstrapGuard,
	createHttpApp,
	createSecurityGuard,
} from "./http-app.js";
import { createRouter, honoJson, parseHonoJsonBody, requireAgent, type HttpApp } from "./hono-helpers.js";
import { routeTestApp } from "./http-test-helpers.js";
import { registerChannelsRoutes } from "./routes/channels.js";

function setup() {
	const bootstrap = vi.fn(async () => {});
	const ready = vi.fn(async () => {});
	const get = vi.fn();
	const sessions = vi.fn();
	const headRaw = vi.fn();
	const diagnostics = vi.fn(() => ({ uptimeMs: 1 }));
	const app = createHttpApp({
		loopbackOnly: true, apiToken: "test", logDir: "", webDistDir: "",
		ensureBootstrapped: bootstrap, ensureAgentReady: ready,
		getConfig: vi.fn(() => ({}) as never), getDiagnostics: diagnostics as never, getReadiness: vi.fn(() => ({ ready: true }) as never),
		registerRoutes(router) {
			router.get("/api/commands", requireAgent, (c) => {
				get();
				return honoJson(c, 200, {});
			});
			router.get("/api/sessions", (c) => {
				sessions();
				return honoJson(c, 200, []);
			});
			router.on(["GET", "HEAD"], "/api/workspace/raw", (c) => {
				headRaw(c.req.method);
				return c.body(null, 200);
			});
			router.post("/api/bridge/messages", requireAgent, (c) => honoJson(c, 200, {}));
			router.post("/api/body", async (c) => honoJson(c, 200, await parseHonoJsonBody(c, { maxBytes: 8 })));
		},
	});
	return { app, bootstrap, ready, get, sessions, headRaw, diagnostics };
}

async function listen(app: HttpApp) {
	const listener = getRequestListener(app.fetch, { overrideGlobalObjects: false });
	const completed = vi.fn();
	const server = createServer((req, res) => {
		res.setHeader("x-request-id", "outer-id");
		return listener(req, res).finally(completed);
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const addr = server.address();
	if (!addr || typeof addr === "string") throw new Error("no port");
	return { server, port: addr.port, completed };
}

describe("HTTP app boundaries", () => {
	it("protects probes, preserves method gates and never dispatches HEAD as a GET", async () => {
		const { app, bootstrap, ready, get, sessions, headRaw, diagnostics } = setup();
		const headers = { origin: "https://example.com" };
		expect((await app.request("/health", { headers })).status).toBe(200);
		expect((await app.request("/health", { method: "HEAD", headers })).status).toBe(403);
		for (const url of ["/api/health", "/readyz", "/api/commands"]) {
			expect((await app.request(url, { headers })).status).toBe(403);
		}
		expect((await app.request("/api/health")).status).toBe(200);
		expect((await app.request("/api/health", { method: "HEAD" })).status).toBe(401);
		expect((await app.request("/api/health", { method: "HEAD", headers: { authorization: "Bearer test" } })).status).toBe(404);
		expect((await app.request("/api/commands")).status).toBe(401);
		expect((await app.request("/api/diagnostics/bundle")).status).toBe(401);
		expect((await app.request("/%61pi/commands")).status).toBe(400);
		expect((await app.request("/api%2Fcommands")).status).toBe(400);
		expect((await app.request("/api/diagnostics", { method: "HEAD", headers: { authorization: "Bearer test" } })).status).toBe(404);
		expect(diagnostics).not.toHaveBeenCalled();
		expect((await app.request("/api/diagnostics", { headers: { authorization: "Bearer test" } })).status).toBe(200);
		expect(diagnostics).toHaveBeenCalledOnce();
		expect(bootstrap).not.toHaveBeenCalled();
		expect((await app.request("/api/commands", { method: "HEAD", headers: { authorization: "Bearer test" } })).status).toBe(404);
		expect(bootstrap).not.toHaveBeenCalled();
		expect(get).not.toHaveBeenCalled();
		expect(ready).not.toHaveBeenCalled();
		expect((await app.request("/api/workspace/raw?token=test", { method: "HEAD" })).status).toBe(200);
		expect(headRaw).toHaveBeenCalledExactlyOnceWith("HEAD");
		expect((await app.request("/api/sessions?token=test")).status).toBe(401);
		expect((await app.request("/api/sessions", { headers: { authorization: "Bearer test" } })).status).toBe(200);
		expect(sessions).toHaveBeenCalledOnce();
		expect(ready).not.toHaveBeenCalled();
		expect((await app.request("/api/commands", { headers: { authorization: "Bearer test" } })).status).toBe(200);
		expect((await app.request("/api/bridge/messages", { method: "POST", headers: { authorization: "Bearer test" } })).status).toBe(200);
		expect(ready).toHaveBeenCalledTimes(2);
		expect(get).toHaveBeenCalledOnce();
		expect(bootstrap.mock.invocationCallOrder[2]).toBeLessThan(ready.mock.invocationCallOrder[0]);
	});

	it("exports individual middleware guards that can be tested in isolation", async () => {
		const securityApp = createRouter();
		securityApp.use("*", createSecurityGuard({ loopbackOnly: true }));
		securityApp.get("/ok", (c) => honoJson(c, 200, { ok: true }));
		expect((await securityApp.request("/ok", { headers: { origin: "https://evil.example" } })).status).toBe(403);
		expect((await securityApp.request("/ok")).status).toBe(200);

		const authApp = createRouter();
		authApp.use("/api/*", createApiTokenGuard("secret"), apiHeadMethodGuard);
		authApp.get("/api/data", (c) => honoJson(c, 200, { ok: true }));
		expect((await authApp.request("/api/data")).status).toBe(401);
		expect((await authApp.request("/api/data?token=secret")).status).toBe(401);
		expect((await authApp.request("/api/data", { method: "HEAD", headers: { authorization: "Bearer secret" } })).status).toBe(404);
		expect((await authApp.request("/api/data", { headers: { authorization: "Bearer secret" } })).status).toBe(200);

		const ensureBootstrapped = vi.fn(async () => {});
		const ensureAgentReady = vi.fn(async () => {});
		const gatedApp = createRouter();
		gatedApp.use("/api/*", createBootstrapGuard({ ensureBootstrapped, ensureAgentReady }));
		gatedApp.get("/api/data", (c) => honoJson(c, 200, { ok: true }));
		gatedApp.post("/api/run", requireAgent, (c) => honoJson(c, 200, { ok: true }));

		expect((await gatedApp.request("/api/data")).status).toBe(200);
		expect(ensureBootstrapped).toHaveBeenCalledTimes(1);
		expect(ensureAgentReady).not.toHaveBeenCalled();

		expect((await gatedApp.request("/api/run", { method: "POST" })).status).toBe(200);
		expect(ensureBootstrapped).toHaveBeenCalledTimes(2);
		expect(ensureAgentReady).toHaveBeenCalledTimes(1);

		// Standalone router without createBootstrapGuard must fail closed with 500
		// instead of silently skipping Agent initialization.
		const standalone = createRouter();
		const standaloneHandler = vi.fn((c) => honoJson(c, 200, { ok: true }));
		standalone.post("/api/run", requireAgent, standaloneHandler);
		const missingDep = await standalone.request("/api/run", { method: "POST" });
		expect(missingDep.status).toBe(500);
		expect(await missingDep.json()).toEqual({ error: "Internal server error" });
		expect(standaloneHandler).not.toHaveBeenCalled();

		// Unit tests using routeTestApp() explicitly inject a stub ensureAgentReady.
		const unitApp = routeTestApp((router) => {
			router.post("/api/run", requireAgent, (c) => honoJson(c, 200, { ok: true }));
		});
		expect((await unitApp.request("/api/run", { method: "POST" })).status).toBe(200);
	});

	it("keeps HEAD probes off SPA index.html over real Node HTTP while allowing static and download HEAD", async () => {
		const webDistDir = await mkdtemp(join(tmpdir(), "inno-http-app-web-"));
		await mkdir(join(webDistDir, "assets"), { recursive: true });
		await writeFile(join(webDistDir, "index.html"), "<!doctype html><html><body>SPA</body></html>");
		await writeFile(join(webDistDir, "assets", "app.js"), "console.log('ok');");

		let readyState = true;
		const getReadiness = vi.fn(() => ({ ready: readyState }) as never);
		const headDownloadCalls: string[] = [];
		const app = createHttpApp({
			loopbackOnly: true,
			apiToken: "test",
			logDir: "",
			webDistDir,
			ensureBootstrapped: vi.fn(async () => {}),
			ensureAgentReady: vi.fn(async () => {}),
			getConfig: vi.fn(() => ({}) as never),
			getDiagnostics: vi.fn(() => ({ uptimeMs: 1 }) as never),
			getReadiness,
			registerRoutes(router) {
				for (const path of ["/api/workspace/raw", "/api/workspace/download-folder", "/api/workspace/word-preview"]) {
					router.on(["GET", "HEAD"], path, (c) => {
						headDownloadCalls.push(`${c.req.method} ${path}`);
						return c.req.method === "HEAD" ? c.body(null, 200) : c.text("ok", 200);
					});
				}
			},
		});

		const { server, port } = await listen(app);
		const baseUrl = `http://127.0.0.1:${port}`;
		try {
			// Root probes: GET returns probe response, HEAD returns 404 JSON (never SPA HTML)
			// while preserving Host/Origin validation ordering.
			for (const path of ["/health", "/healthz"]) {
				const getRes = await fetch(`${baseUrl}${path}`);
				expect(getRes.status, `GET ${path}`).toBe(200);

				const headRes = await fetch(`${baseUrl}${path}`, { method: "HEAD" });
				expect(headRes.status, `HEAD ${path}`).toBe(404);
				expect(headRes.headers.get("content-type")).toContain("application/json");

				const badOriginHead = await fetch(`${baseUrl}${path}`, {
					method: "HEAD",
					headers: { origin: "https://evil.example" },
				});
				expect(badOriginHead.status, `HEAD ${path} bad origin`).toBe(403);
			}

			// /readyz: GET 200/503, HEAD 404 without invoking getReadiness.
			expect((await fetch(`${baseUrl}/readyz`)).status).toBe(200);
			readyState = false;
			expect((await fetch(`${baseUrl}/readyz`)).status).toBe(503);
			getReadiness.mockClear();
			const readyHead = await fetch(`${baseUrl}/readyz`, { method: "HEAD" });
			expect(readyHead.status).toBe(404);
			expect(readyHead.headers.get("content-type")).toContain("application/json");
			expect(getReadiness).not.toHaveBeenCalled();

			// /api/health: GET 200, HEAD 401 without token and 404 after auth.
			expect((await fetch(`${baseUrl}/api/health`)).status).toBe(200);
			expect((await fetch(`${baseUrl}/api/health`, { method: "HEAD" })).status).toBe(401);
			expect((await fetch(`${baseUrl}/api/health`, { method: "HEAD", headers: { authorization: "Bearer test" } })).status).toBe(404);

			// /api/diagnostics: GET 200, HEAD 404.
			expect((await fetch(`${baseUrl}/api/diagnostics`, { headers: { authorization: "Bearer test" } })).status).toBe(200);
			expect((await fetch(`${baseUrl}/api/diagnostics`, { method: "HEAD", headers: { authorization: "Bearer test" } })).status).toBe(404);

			// Three download endpoints support both GET and HEAD.
			for (const path of ["/api/workspace/raw", "/api/workspace/download-folder", "/api/workspace/word-preview"]) {
				expect((await fetch(`${baseUrl}${path}?token=test`)).status, `GET ${path}`).toBe(200);
				expect((await fetch(`${baseUrl}${path}?token=test`, { method: "HEAD" })).status, `HEAD ${path}`).toBe(200);
			}
			expect(headDownloadCalls).toEqual([
				"GET /api/workspace/raw",
				"HEAD /api/workspace/raw",
				"GET /api/workspace/download-folder",
				"HEAD /api/workspace/download-folder",
				"GET /api/workspace/word-preview",
				"HEAD /api/workspace/word-preview",
			]);

			// Static assets and SPA client routes serve both GET and HEAD from real index.html.
			expect((await fetch(`${baseUrl}/assets/app.js`)).status).toBe(200);
			expect((await fetch(`${baseUrl}/assets/app.js`, { method: "HEAD" })).status).toBe(200);
			const spaGet = await fetch(`${baseUrl}/sessions/abc`);
			expect(spaGet.status).toBe(200);
			expect(await spaGet.text()).toContain("SPA");
			const spaHead = await fetch(`${baseUrl}/sessions/abc`, { method: "HEAD" });
			expect(spaHead.status).toBe(200);
			expect(spaHead.headers.get("content-type")).toContain("text/html");
		} finally {
			server.closeAllConnections();
			server.close();
			await rm(webDistDir, { recursive: true, force: true });
		}
	});

	it("separates global API token from X-Inno-Bridge-Token and runs bridge auth before requireAgent", async () => {
		const buildBridgeApp = (options: { apiToken?: string; bridgeToken?: string; hasDispatcher?: boolean }) => {
			const order: string[] = [];
			const ensureBootstrapped = vi.fn(async () => { order.push("bootstrap"); });
			const ensureAgentReady = vi.fn(async () => { order.push("requireAgent"); });
			const registry = new ChannelRegistry();
			const dispatcher = options.hasDispatcher === false
				? null
				: ({ handle: vi.fn(async () => {}) } as unknown as PersonalChannelDispatcher);
			const configStore = createMemoryConfigStore({ providers: {} } as InnoConfig);
			const app = createHttpApp({
				loopbackOnly: true,
				apiToken: options.apiToken,
				logDir: "",
				webDistDir: "",
				ensureBootstrapped,
				ensureAgentReady,
				getConfig: vi.fn(() => ({}) as never),
				getDiagnostics: vi.fn(() => ({}) as never),
				getReadiness: vi.fn(() => ({ ready: true }) as never),
				registerRoutes(router) {
					registerChannelsRoutes(router, {
						channelRegistry: registry,
						dataDir: "/tmp/inno-test-data",
						configPath: "/tmp/inno-test-config.json",
						configStore,
						getDispatcher: () => dispatcher,
						getBridgeToken: () => options.bridgeToken,
						reloadFeishuChannel: vi.fn(async () => {}),
						getWechatChannel: () => null,
						setWechatChannel: vi.fn(),
					});
				},
			});
			return { app, order, ensureBootstrapped, ensureAgentReady };
		};

		const payload = JSON.stringify({ channel: "qq", messageId: "m1", text: "hi" });

		// 1. Both global API token and distinct bridge token configured.
		const dual = buildBridgeApp({ apiToken: "global-secret", bridgeToken: "bridge-secret" });

		// Missing global token -> 401 before bootstrap/requireAgent.
		const noGlobal = await dual.app.request("/api/bridge/messages", {
			method: "POST",
			headers: { "content-type": "application/json", "x-inno-bridge-token": "bridge-secret" },
			body: payload,
		});
		expect(noGlobal.status).toBe(401);
		expect(dual.ensureBootstrapped).not.toHaveBeenCalled();
		expect(dual.ensureAgentReady).not.toHaveBeenCalled();

		// Passing bridge token in Authorization fails global token guard before bootstrap.
		const bridgeAsBearer = await dual.app.request("/api/bridge/messages", {
			method: "POST",
			headers: { "content-type": "application/json", authorization: "Bearer bridge-secret" },
			body: payload,
		});
		expect(bridgeAsBearer.status).toBe(401);
		expect(dual.ensureBootstrapped).not.toHaveBeenCalled();

		// Valid global token without X-Inno-Bridge-Token -> 401 after bootstrap, before requireAgent.
		const missingBridge = await dual.app.request("/api/bridge/messages", {
			method: "POST",
			headers: { "content-type": "application/json", authorization: "Bearer global-secret" },
			body: payload,
		});
		expect(missingBridge.status).toBe(401);
		expect(dual.ensureBootstrapped).toHaveBeenCalledTimes(1);
		expect(dual.ensureAgentReady).not.toHaveBeenCalled();

		// Valid global token + wrong X-Inno-Bridge-Token -> 401 before requireAgent.
		const wrongBridge = await dual.app.request("/api/bridge/messages", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				authorization: "Bearer global-secret",
				"x-inno-bridge-token": "wrong",
			},
			body: payload,
		});
		expect(wrongBridge.status).toBe(401);
		expect(dual.ensureAgentReady).not.toHaveBeenCalled();

		// Valid global token + valid X-Inno-Bridge-Token -> passes bridge auth, invokes requireAgent, hits handler (400 unregistered qq).
		dual.order.length = 0;
		const bothValid = await dual.app.request("/api/bridge/messages", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				authorization: "Bearer global-secret",
				"x-inno-bridge-token": "bridge-secret",
			},
			body: payload,
		});
		expect(bothValid.status).toBe(400);
		expect(await bothValid.json()).toMatchObject({ ok: false, error: expect.stringContaining("not registered") });
		expect(dual.order).toEqual(["bootstrap", "requireAgent"]);

		// 2. Unconfigured bridge returns 404 before requireAgent.
		const unconfigured = buildBridgeApp({ apiToken: "global-secret", bridgeToken: undefined });
		const missingCfg = await unconfigured.app.request("/api/bridge/messages", {
			method: "POST",
			headers: { "content-type": "application/json", authorization: "Bearer global-secret" },
			body: payload,
		});
		expect(missingCfg.status).toBe(404);
		expect(unconfigured.ensureAgentReady).not.toHaveBeenCalled();

		// 3. No global API token configured: supports X-Inno-Bridge-Token AND legacy Bearer fallback,
		// but never falls back when X-Inno-Bridge-Token is explicitly supplied and wrong.
		const legacy = buildBridgeApp({ apiToken: undefined, bridgeToken: "bridge-secret" });
		const dedicatedOnly = await legacy.app.request("/api/bridge/messages", {
			method: "POST",
			headers: { "content-type": "application/json", "x-inno-bridge-token": "bridge-secret" },
			body: payload,
		});
		expect(dedicatedOnly.status).toBe(400);

		const legacyBearer = await legacy.app.request("/api/bridge/messages", {
			method: "POST",
			headers: { "content-type": "application/json", authorization: "Bearer bridge-secret" },
			body: payload,
		});
		expect(legacyBearer.status).toBe(400);

		legacy.ensureAgentReady.mockClear();
		const wrongDedicatedWithGoodBearer = await legacy.app.request("/api/bridge/messages", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-inno-bridge-token": "wrong",
				authorization: "Bearer bridge-secret",
			},
			body: payload,
		});
		expect(wrongDedicatedWithGoodBearer.status).toBe(401);
		expect(legacy.ensureAgentReady).not.toHaveBeenCalled();
	});

	it("does not start the Agent or dispatch when the client disconnects during bootstrap", async () => {
		const { app, bootstrap, ready, get } = setup();
		let release!: () => void;
		const pending = new Promise<void>((resolve) => { release = resolve; });
		bootstrap.mockReturnValueOnce(pending);
		const { server, port, completed } = await listen(app);
		try {
			const closed = new Promise<void>((resolve) => {
				server.once("request", (_req, res) => res.once("close", resolve));
			});
			const req = request({ host: "127.0.0.1", port, path: "/api/commands", headers: { authorization: "Bearer test" } });
			req.on("error", () => { /* expected client reset */ });
			req.end();
			await vi.waitFor(() => expect(bootstrap).toHaveBeenCalledOnce());
			req.destroy();
			await closed;
			release();
			await vi.waitFor(() => expect(completed).toHaveBeenCalledOnce());
			expect(ready).not.toHaveBeenCalled();
			expect(get).not.toHaveBeenCalled();
		} finally {
			release();
			server.closeAllConnections();
			server.close();
		}
	});

	it.each([true, false])("returns 413 with a preserved request id and closes the connection (declared=%s)", async (declared) => {
		const { server, port } = await listen(setup().app);
		try {
			const res = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
				const req = request({
					host: "127.0.0.1", port, path: "/api/body", method: "POST",
					headers: {
						authorization: "Bearer test",
						...(declared ? { "Content-Length": 100 } : { "Transfer-Encoding": "chunked" }),
					},
				}, resolve);
				req.on("error", reject);
				req.flushHeaders();
				if (!declared) {
					req.write("12345");
					req.write("6789");
				}
			});
			expect(res.statusCode).toBe(413);
			expect(res.headers.connection).toBe("close");
			expect(res.headers["x-request-id"]).toBe("outer-id");
			res.resume();
			await once(res, "end");
		} finally {
			server.closeAllConnections();
			server.close();
		}
	});
});
