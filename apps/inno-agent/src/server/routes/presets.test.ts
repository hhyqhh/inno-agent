import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { instantiatePresetAsync } from "../../presets/preset-store.js";
import { resolveRuntimePaths } from "../../runtime.js";
import { writeJsonAsync } from "../../storage/file-store.js";
import { closeStateDb } from "../../storage/state-db.js";
import { WorkspaceRegistry } from "../../workspace/workspace-registry.js";
import { routeTestApp } from "../http-test-helpers.js";
import { registerPresetsRoutes } from "./presets.js";

it("prefers cached presets offline and only surfaces failures on explicit refresh", async () => {
	const root = await mkdtemp(join(tmpdir(), "inno-presets-"));
	try {
		const paths = { ...resolveRuntimePaths({ home: root, dataDir: join(root, "data"), workspaceDir: join(root, "workspaces") }), codeDir: root, presetCacheDir: join(root, "cache") };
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

		// Async preset instantiation seeds workspace files without blocking sync FS and reuses on second open.
		const cacheDir = join(paths.presetCacheDir, "demo");
		await writeFile(join(cacheDir, "agent.md"), "preset instructions", "utf-8");
		await mkdir(join(cacheDir, ".skills", "s1"), { recursive: true });
		await writeFile(join(cacheDir, ".skills", "s1", "SKILL.md"), "---\nname: s1\n---\nbody", "utf-8");
		const registry = new WorkspaceRegistry(paths.workspaceDir, paths.dataDir);
		await registry.ensureBootstrappedAsync();
		const ws1 = await instantiatePresetAsync(paths, registry, "demo");
		const destDir = (await registry.resolveWorkspaceDirAsync(ws1))!;
		expect(await readFile(join(destDir, "agent.md"), "utf-8")).toBe("preset instructions");
		expect(await readFile(join(destDir, ".skills", "s1", "SKILL.md"), "utf-8")).toContain("name: s1");
		await expect(readFile(join(destDir, "preset.json"), "utf-8")).rejects.toThrow();

		await writeFile(join(destDir, "agent.md"), "user customized", "utf-8");
		const ws2 = await instantiatePresetAsync(paths, registry, "demo");
		expect(ws2.id).toBe(ws1.id);
		expect(await readFile(join(destDir, "agent.md"), "utf-8")).toBe("user customized");
	} finally {
		closeStateDb(join(root, "data"));
		await rm(root, { recursive: true, force: true });
	}
});
