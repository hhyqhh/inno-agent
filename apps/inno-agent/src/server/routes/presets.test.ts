import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { resolveRuntimePaths } from "../../runtime.js";
import { writeJsonAsync } from "../../storage/file-store.js";
import { routeTestApp } from "../http-test-helpers.js";
import { registerPresetsRoutes } from "./presets.js";

it("prefers cached presets offline and only surfaces failures on explicit refresh", async () => {
	const root = await mkdtemp(join(tmpdir(), "inno-presets-"));
	try {
		const paths = { ...resolveRuntimePaths({ home: root }), codeDir: root, presetCacheDir: join(root, "cache") };
		for (const name of ["presets", "cache"]) {
			const dir = join(root, name, "demo");
			await mkdir(dir, { recursive: true });
			await writeJsonAsync(join(dir, "preset.json"), { id: "demo", name });
		}
		const listPresetLibrary = vi.fn().mockRejectedValue(new Error("offline"));
		const app = routeTestApp((router) => registerPresetsRoutes(router, { paths, listPresetLibrary }));
		for (const url of ["/api/presets", "/api/preset-library"]) {
			expect(await (await app.request(url)).json()).toMatchObject([{ id: "demo", name: "cache" }]);
		}
		expect((await app.request("/api/preset-library?refresh=1")).status).toBe(502);
		expect(listPresetLibrary.mock.calls).toEqual([[false], [true]]);
		listPresetLibrary.mockResolvedValue([]);
		expect(await (await app.request("/api/preset-library")).json()).toEqual([]);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
