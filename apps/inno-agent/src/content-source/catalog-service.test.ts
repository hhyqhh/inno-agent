import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { normalizeContentHubConfig } from "../config.js";
import { resolveRuntimePaths } from "../runtime.js";
import { writeJsonAsync } from "../storage/file-store.js";
import { ContentHubCatalog } from "./catalog-service.js";

it("migrates plaintext catalog keys offline and isolates caches after credential rotation", async () => {
	const home = await mkdtemp(join(tmpdir(), "inno-catalog-"));
	try {
		const paths = resolveRuntimePaths({ home });
		const path = join(home, "content-hub", "catalog.json");
		let hub = normalizeContentHubConfig(undefined, "synthetic-old-key");
		const preset = { id: "one", name: "One", description: "" };
		await writeJsonAsync(path, { version: 2, hubKey: JSON.stringify(hub), entries: { presets: { items: [preset] } } });
		const load = vi.fn(async () => [preset]);
		const catalog = new ContentHubCatalog({
			dataDir: home, skillsDir: paths.skillsDir,
			getConfig: () => ({ defaultProvider: "", defaultModel: "", providers: {}, contentHub: hub }),
			listRemotePresets: load,
		});
		expect(await catalog.listPresetLibrary()).toEqual([preset]);
		expect(load).not.toHaveBeenCalled();
		expect(await readFile(path, "utf8")).not.toContain("synthetic-old-key");
		hub = normalizeContentHubConfig(undefined, "synthetic-new-key");
		expect(await catalog.getCachedPresetAvailability("one")).toBeNull();
		await catalog.listPresetLibrary();
		expect(load).toHaveBeenCalledOnce();
		expect(await readFile(path, "utf8")).not.toContain("synthetic-new-key");
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});

it("keeps a successful empty preset snapshot authoritative across reads and failed refreshes", async () => {
	const home = await mkdtemp(join(tmpdir(), "inno-preset-catalog-"));
	try {
		const paths = resolveRuntimePaths({ home });
		const preset = { id: "one", name: "One", description: "" };
		const load = vi.fn().mockResolvedValueOnce([preset]).mockResolvedValueOnce([]).mockRejectedValue(new Error("offline"));
		const catalog = new ContentHubCatalog({
			dataDir: home, skillsDir: paths.skillsDir,
			getConfig: () => ({ defaultProvider: "", defaultModel: "", providers: {} }),
			listRemotePresets: load,
		});
		expect(await catalog.listPresetLibrary()).toEqual([preset]);
		expect(await catalog.getCachedPresetAvailability(preset.id)).toBe(true);
		expect(await catalog.listPresetLibrary(true)).toEqual([]);
		expect(await catalog.getCachedPresetAvailability(preset.id)).toBe(false);
		await expect(catalog.listPresetLibrary(true)).rejects.toThrow("offline");
		expect(await catalog.listPresetLibrary()).toEqual([]);
		expect(load).toHaveBeenCalledTimes(3);
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});
