import { describe, expect, it } from "vitest";
import { Type } from "typebox";
import { ContainedFileEscapeError } from "../utils/path-safety.js";
import { honoJson, parseHonoJsonBody, parseHonoValidatedBody } from "./hono-helpers.js";
import { routeTestApp } from "./http-test-helpers.js";

describe("Hono request helpers", () => {
	const app = routeTestApp((router) => {
		router.post("/body", async (c) => honoJson(c, 200, await parseHonoJsonBody(c, { maxBytes: 12 })));
		router.post("/validated", async (c) => honoJson(c, 200, await parseHonoValidatedBody(c, Type.Object({ name: Type.String() }))));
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

	it("validates UTF-8 on the original path and decodes params only once", async () => {
		for (const id of ["%", "%GG", "%C2"]) expect((await app.request("/id/" + id)).status).toBe(400);
		expect(await (await app.request("/id/%252F?x=%")).json()).toEqual({ id: "%2F" });
		expect(await (await app.request("/id/%25")).json()).toEqual({ id: "%" });
	});
});
