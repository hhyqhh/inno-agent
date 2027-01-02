import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { ContentHubCatalog } from "../../content-source/catalog-service.js";
import type { RemoteContentSource } from "../../content-source/index.js";
import { instantiatePresetAsync, listRemotePresets } from "../../presets/preset-store.js";
import { resolveRuntimePaths } from "../../runtime.js";
import { writeJsonAsync } from "../../storage/file-store.js";
import { closeStateDb } from "../../storage/state-db.js";
import { WorkspaceRegistry } from "../../workspace/workspace-registry.js";
import { requestJson, routeTestApp } from "../http-test-helpers.js";
import { registerPresetsRoutes } from "./presets.js";
import { registerSessionsRoutes } from "./sessions.js";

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

it.each(["removed", "offline", "existing"] as const)("matches the preset library to session creation when %s", async (scenario) => {
	const root = await mkdtemp(join(tmpdir(), "inno-preset-session-"));
	const paths = {
		...resolveRuntimePaths({ home: root, dataDir: join(root, "data"), workspaceDir: join(root, "workspaces") }),
		codeDir: root, presetCacheDir: join(root, "cache"),
	};
	try {
		for (const dir of [join(root, "presets", "demo"), join(paths.presetCacheDir, "demo")]) {
			await mkdir(dir, { recursive: true });
			await writeJsonAsync(join(dir, "preset.json"), { id: "demo", name: "Demo" });
			await writeFile(join(dir, "agent.md"), "template");
		}
		const registry = new WorkspaceRegistry(paths.workspaceDir, paths.dataDir);
		await registry.ensureBootstrappedAsync();
		const sessionsDir = join(paths.dataDir, "sessions");
		await mkdir(sessionsDir, { recursive: true });
		if (scenario === "existing") {
			const ws = await instantiatePresetAsync(paths, registry, "demo");
			await writeFile(join((await registry.resolveWorkspaceDirAsync(ws))!, "agent.md"), "customized");
		}
		const listItems = vi.fn<RemoteContentSource["listItems"]>().mockResolvedValue([]);
		if (scenario === "offline") listItems.mockRejectedValue(new Error("offline"));
		const source: RemoteContentSource = { listItems, downloadItem: vi.fn(), readItemTextFile: vi.fn(), invalidate: vi.fn() };
		const catalog = new ContentHubCatalog({
			dataDir: paths.dataDir, skillsDir: paths.skillsDir,
			getConfig: () => ({ defaultProvider: "", defaultModel: "", providers: {} }),
			listRemotePresets,
		});
		vi.spyOn(catalog, "getSource").mockReturnValue(source);
		const recordCurrentSessionChannel = vi.fn();
		const app = routeTestApp((router) => {
			registerPresetsRoutes(router, { paths, listPresetLibrary: refresh => catalog.listPresetLibrary(refresh) });
			registerSessionsRoutes(router, {
				paths, dataDir: paths.dataDir, workspaceRegistry: registry, recordCurrentSessionChannel,
				getContentSource: () => catalog.getSource(),
				getCachedPresetAvailability: id => catalog.getCachedPresetAvailability(id),
				parseSessionFile: vi.fn(),
				sessionRevision: vi.fn(),
				readSessionChannelMetadata: vi.fn(),
				sessionChannelMetadataPath: vi.fn(),
				readSessionTopicMetadata: vi.fn(),
				sessionTopicMetadataPath: vi.fn(),
				writeSessionTopic: vi.fn(),
				readSessionQuestionMetadata: vi.fn(),
				updateSessionQuestionMetadata: vi.fn(),
				generateSessionTopic: vi.fn(),
				sessionFileFromId: vi.fn(),
			});
		});
		const library = await requestJson(app, "GET", "/api/preset-library");
		expect(library.status).toBe(200);
		expect(library.body).toEqual(scenario === "offline" ? [{ id: "demo", name: "Demo", description: "" }] : []);
		listItems.mockClear();
		const create = () => requestJson<{ id: string }>(app, "POST", "/api/sessions", { presetId: "demo" });
		const result = await create();
		expect(source.downloadItem).not.toHaveBeenCalled();
		if (scenario === "removed") {
			expect(result).toEqual({ status: 404, body: { code: "PRESET_UNAVAILABLE", presetId: "demo" } });
			// Going offline must not resurrect a known removal from local files.
			listItems.mockRejectedValue(new Error("offline"));
			expect(await create()).toEqual(result);
			expect(recordCurrentSessionChannel).not.toHaveBeenCalled();
			expect(await registry.getWorkspaceAsync("preset-demo")).toBeFalsy();
			expect(await readdir(sessionsDir)).toEqual([]);
			return;
		}
		expect(result).toMatchObject({ status: 201, body: { workspaceId: "preset-demo" } });
		expect(await registry.getSessionWorkspaceIdAsync(result.body.id)).toBe("preset-demo");
		const ws = await registry.getWorkspaceAsync("preset-demo");
		const dir = await registry.resolveWorkspaceDirAsync(ws!);
		expect(await readFile(join(dir!, "agent.md"), "utf8")).toBe(scenario === "existing" ? "customized" : "template");
		expect(listItems).toHaveBeenCalledTimes(scenario === "existing" ? 0 : 1);
	} finally {
		closeStateDb(paths.dataDir);
		await rm(root, { recursive: true, force: true });
	}
});
