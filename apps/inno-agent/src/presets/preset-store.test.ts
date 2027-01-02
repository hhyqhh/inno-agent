import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { RemoteContentSource } from "../content-source/index.js";
import { resolveRuntimePaths } from "../runtime.js";
import { writeJsonAsync } from "../storage/file-store.js";
import { ensurePresetAvailable, listPresets } from "./preset-store.js";

it.each(["interrupted", "metadata-only cache", "invalid metadata"])("redownloads a preset after %s", async (scenario) => {
	const home = await mkdtemp(join(tmpdir(), "inno-preset-retry-"));
	try {
		const paths = { ...resolveRuntimePaths({ home, dataDir: join(home, "data") }), codeDir: home };
		const cache = join(paths.presetCacheDir, "demo");
		const meta = { id: "demo", name: "Demo" };
		const downloadItem = vi.fn<RemoteContentSource["downloadItem"]>(async (_category, _name, dest) => {
			await mkdir(dest, { recursive: true });
			await writeJsonAsync(join(dest, "preset.json"), meta);
			await writeFile(join(dest, "agent.md"), "complete");
		});
		const source: RemoteContentSource = {
			listItems: async () => [{ name: "demo" }], readItemTextFile: vi.fn(), downloadItem, invalidate: vi.fn(),
		};
		if (scenario === "metadata-only cache") {
			await writeJsonAsync(join(cache, "preset.json"), meta);
		} else {
			downloadItem.mockImplementationOnce(async (_category, _name, dest) => {
				await mkdir(dest, { recursive: true });
				await writeJsonAsync(join(dest, "preset.json"), scenario === "interrupted" ? meta : { ...meta, id: "wrong" });
				if (scenario === "interrupted") throw new Error("connection lost");
			});
			await expect(ensurePresetAvailable(paths, source, "demo")).rejects.toThrow();
			expect(await readdir(paths.presetCacheDir)).toEqual([]);
			expect(await listPresets(paths)).toEqual([]);
		}
		await ensurePresetAvailable(paths, source, "demo");
		expect(await readFile(join(cache, "agent.md"), "utf8")).toBe("complete");
		await ensurePresetAvailable(paths, source, "demo");
		expect(downloadItem).toHaveBeenCalledTimes(scenario === "metadata-only cache" ? 1 : 2);
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});

it("uses a clean bundled fallback without files left by an interrupted remote", async () => {
	const home = await mkdtemp(join(tmpdir(), "inno-preset-fallback-"));
	try {
		const paths = { ...resolveRuntimePaths({ home, dataDir: join(home, "data") }), codeDir: home };
		const bundled = join(home, "presets", "demo");
		await writeJsonAsync(join(bundled, "preset.json"), { id: "demo", name: "Demo" });
		await writeFile(join(bundled, "agent.md"), "bundled instructions");
		const source: RemoteContentSource = {
			listItems: async () => [{ name: "demo" }], readItemTextFile: vi.fn(), invalidate: vi.fn(),
			downloadItem: async (_category, _name, dest) => {
				await mkdir(dest, { recursive: true });
				await writeFile(join(dest, "remote-only.txt"), "partial");
				throw new Error("interrupted");
			},
		};
		const cache = await ensurePresetAvailable(paths, source, "demo");
		expect((await readdir(cache)).sort()).toEqual(["agent.md", "preset.json"]);
		expect(await readFile(join(cache, "agent.md"), "utf8")).toBe("bundled instructions");
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});
