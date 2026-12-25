import { getRequestListener } from "@hono/node-server";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { createHttpApp } from "./http-app.js";
import { honoJson, parseHonoJsonBody, type HttpApp } from "./hono-helpers.js";

function setup() {
	const bootstrap = vi.fn(async () => {});
	const ready = vi.fn(async () => {});
	const get = vi.fn();
	const headRaw = vi.fn();
	const app = createHttpApp({
		loopbackOnly: true, apiToken: "test", logDir: "", webDistDir: "",
		ensureBootstrapped: bootstrap, ensureAgentReady: ready,
		getConfig: vi.fn(), getDiagnostics: vi.fn(), getReadiness: vi.fn(),
		registerRoutes(router) {
			router.get("/api/commands", (c) => {
				get();
				return honoJson(c, 200, {});
			});
			router.on(["GET", "HEAD"], "/api/workspace/raw", (c) => {
				headRaw(c.req.method);
				return c.body(null, 200);
			});
			router.post("/api/bridge/messages", (c) => honoJson(c, 200, {}));
			router.post("/api/body", async (c) => honoJson(c, 200, await parseHonoJsonBody(c, { maxBytes: 8 })));
		},
	});
	return { app, bootstrap, ready, get, headRaw };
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
		const { app, bootstrap, ready, get, headRaw } = setup();
		const headers = { origin: "https://example.com" };
		expect((await app.request("/health", { headers })).status).toBe(200);
		for (const url of ["/api/health", "/readyz", "/api/commands"]) {
			expect((await app.request(url, { headers })).status).toBe(403);
		}
		expect((await app.request("/api/commands")).status).toBe(401);
		expect((await app.request("/api/diagnostics/bundle")).status).toBe(401);
		expect((await app.request("/%61pi/commands")).status).toBe(400);
		expect((await app.request("/api%2Fcommands")).status).toBe(400);
		expect(bootstrap).not.toHaveBeenCalled();
		expect((await app.request("/api/commands?token=test", { method: "HEAD" })).status).toBe(404);
		expect(bootstrap).not.toHaveBeenCalled();
		expect(get).not.toHaveBeenCalled();
		expect(ready).not.toHaveBeenCalled();
		expect((await app.request("/api/workspace/raw?token=test", { method: "HEAD" })).status).toBe(200);
		expect(headRaw).toHaveBeenCalledExactlyOnceWith("HEAD");
		expect((await app.request("/api/commands?token=test")).status).toBe(200);
		expect((await app.request("/api/bridge/messages", { method: "POST", headers: { authorization: "Bearer test" } })).status).toBe(200);
		expect(ready).toHaveBeenCalledTimes(2);
		expect(get).toHaveBeenCalledOnce();
		expect(bootstrap.mock.invocationCallOrder[1]).toBeLessThan(ready.mock.invocationCallOrder[0]);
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
			const req = request({ host: "127.0.0.1", port, path: "/api/commands?token=test" });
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
					host: "127.0.0.1", port, path: "/api/body?token=test", method: "POST",
					headers: declared ? { "Content-Length": 100 } : { "Transfer-Encoding": "chunked" },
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
