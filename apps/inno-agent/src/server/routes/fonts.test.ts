import { describe, expect, it, vi } from "vitest";
import { routeTestApp } from "../http-test-helpers.js";
import { registerFontRoutes } from "./fonts.js";

describe("local font routes", () => {
	it("exposes metadata and serves bytes only for opaque font ids", async () => {
		const id = "a".repeat(64);
		const fonts = { list: vi.fn().mockResolvedValue([{ family: "SimSun", id }]), read: vi.fn().mockResolvedValue(Buffer.from([0, 1])) };
		const app = routeTestApp((router) => registerFontRoutes(router, fonts));
		expect(await (await app.request("/api/settings/fonts")).json()).toEqual({ faces: [{ family: "SimSun", id }] });
		const res = await app.request("/api/settings/fonts/" + id);
		expect(res.headers.get("content-type")).toBe("application/octet-stream");
		expect(res.headers.get("cache-control")).toBe("private, max-age=86400");
		expect(res.headers.get("content-length")).toBe("2");
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([0, 1]));
		expect(fonts.read).toHaveBeenCalledWith(id);
		for (const value of ["../../etc/passwd", id.toUpperCase(), id.slice(1), id + "0"]) {
			expect((await app.request("/api/settings/fonts/" + value)).status).toBe(404);
		}
		expect((await app.request("/api/settings/fonts", { method: "POST" })).status).toBe(404);
		expect(fonts.read).toHaveBeenCalledOnce();
	});
	it("returns a 404 for an unavailable catalog entry", async () => {
		const app = routeTestApp((router) => registerFontRoutes(router, { list: vi.fn(), read: vi.fn().mockResolvedValue(null) }));
		expect((await app.request("/api/settings/fonts/" + "b".repeat(64))).status).toBe(404);
	});
});
