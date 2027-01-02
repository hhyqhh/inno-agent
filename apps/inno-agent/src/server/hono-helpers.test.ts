import { getRequestListener } from "@hono/node-server";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { obj, str } from "@earendil-works/pi-schema";
import { ContainedFileEscapeError } from "../utils/path-safety.js";
import {
	honoJson,
	parseHonoJsonBody,
	parseHonoValidatedBody,
	requestBodyStream,
} from "./hono-helpers.js";
import { streamBodyToTempFile } from "./http-helpers.js";
import { routeTestApp } from "./http-test-helpers.js";
import { JsonObjectSchema } from "./route-schemas.js";

describe("Hono request helpers", () => {
	const app = routeTestApp((router) => {
		router.post("/body", async (c) => honoJson(c, 200, await parseHonoJsonBody(c, { maxBytes: 12 })));
		router.post("/validated", async (c) => honoJson(c, 200, await parseHonoValidatedBody(c, obj({ name: str() }))));
		router.post("/object", async (c) => honoJson(c, 200, await parseHonoValidatedBody(c, JsonObjectSchema)));
		router.post("/double-read", async (c) => {
			await parseHonoJsonBody(c);
			await parseHonoJsonBody(c);
			return honoJson(c, 200, { ok: true });
		});
		router.post("/binary", async (c) => {
			const streamed = await streamBodyToTempFile(requestBodyStream(c), { maxBytes: 16, computeSha256: true });
			try {
				const content = await readFile(streamed.tempPath, "utf8");
				return honoJson(c, 200, { size: streamed.size, content, sha256: streamed.sha256 });
			} finally {
				await streamed.cleanup();
			}
		});
		router.get("/escape", () => { throw new ContainedFileEscapeError(); });
		router.get("/fail", () => { throw new Error("private detail"); });
		router.get("/id/:id", (c) => honoJson(c, 200, { id: c.req.param("id") }));
	});

	it("preserves JSON headers, byte length and empty body conventions", async () => {
		const res = await app.request("/body", { method: "POST", body: '"中文"' });
		expect(res.headers.get("content-length")).toBe("8");
		expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
		expect(res.headers.get("x-content-type-options")).toBe("nosniff");
		expect(res.headers.get("cache-control")).toBe("no-store");
		expect(await res.json()).toBe("中文");
		expect(await (await app.request("/body", { method: "POST" })).json()).toEqual({});
	});

	it("validates JSON, limits and TypeBox field errors", async () => {
		const post = (path: string, body: string) => app.request(path, { method: "POST", body });
		expect((await post("/body", "{")).status).toBe(400);
		const large = await post("/body", '"12345678901"');
		expect(large.status).toBe(413);
		expect(large.headers.get("connection")).toBe("close");
		const bad = await post("/validated", '{"name":1}');
		expect(bad.status).toBe(400);
		expect(await bad.text()).toContain("/name");
		expect((await post("/validated", '{"name":"n"}')).status).toBe(200);
	});

	it("maps errors without exposing internal details", async () => {
		expect((await app.request("/escape")).status).toBe(403);
		const res = await app.request("/fail");
		expect(res.status).toBe(500);
		expect(await res.json()).toEqual({ error: "Internal server error" });
	});

	it("rejects null, arrays, and primitives with 400 under JsonObjectSchema while keeping empty body as {}", async () => {
		for (const payload of ["null", "[]", "[1,2]", '"text"', "123", "true"]) {
			const res = await app.request("/object", { method: "POST", body: payload });
			expect(res.status, payload).toBe(400);
		}
		const emptyRes = await app.request("/object", { method: "POST" });
		expect(emptyRes.status).toBe(200);
		expect(await emptyRes.json()).toEqual({});

		const okRes = await app.request("/object", { method: "POST", body: '{"a":1}' });
		expect(okRes.status).toBe(200);
		expect(await okRes.json()).toEqual({ a: 1 });
	});

	it("forbids consuming the same request body twice in both Fetch and Node HTTP modes", async () => {
		const fetchRes = await app.request("/double-read", { method: "POST", body: '{"a":1}' });
		expect(fetchRes.status).toBe(500);

		const listener = getRequestListener(app.fetch, { overrideGlobalObjects: false });
		const server = createServer((req, res) => listener(req, res));
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		const addr = server.address();
		if (!addr || typeof addr === "string") throw new Error("no port");
		try {
			const nodeRes = await fetch(`http://127.0.0.1:${addr.port}/double-read`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: '{"a":1}',
			});
			expect(nodeRes.status).toBe(500);
		} finally {
			server.closeAllConnections();
			server.close();
		}
	});

	it("streams binary bodies via requestBodyStream in Fetch tests with size caps intact", async () => {
		const ok = await app.request("/binary", {
			method: "POST",
			headers: { "content-type": "application/octet-stream" },
			body: "hello-stream",
		});
		expect(ok.status).toBe(200);
		expect(await ok.json()).toMatchObject({ size: 12, content: "hello-stream" });

		const tooLarge = await app.request("/binary", {
			method: "POST",
			headers: { "content-type": "application/octet-stream" },
			body: "0123456789abcdefX",
		});
		expect(tooLarge.status).toBe(413);
	});

	it("validates UTF-8 on the original path and decodes params only once", async () => {
		for (const id of ["%", "%GG", "%C2"]) expect((await app.request("/id/" + id)).status).toBe(400);
		expect(await (await app.request("/id/%252F?x=%")).json()).toEqual({ id: "%2F" });
		expect(await (await app.request("/id/%25")).json()).toEqual({ id: "%" });
	});
});
