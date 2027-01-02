import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeContentHubConfig } from "../config.js";
import { GitHubContentSource } from "./github-source.js";

describe("GitHubContentSource.downloadItem", () => {
	const tempDirs: string[] = [];

	afterEach(() => {
		vi.unstubAllGlobals();
		for (const dir of tempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it.each(["failed blob", "short blob", "truncated tree"])("preserves the last complete directory on %s", async (failure) => {
		const target = mkdtempSync(join(tmpdir(), "inno-gh-source-"));
		tempDirs.push(target);
		writeFileSync(join(target, "preset.json"), "old metadata");
		writeFileSync(join(target, "agent.md"), "old instructions");
		const hub = normalizeContentHubConfig(undefined);
		const tree = ["preset.json", "agent.md"].map((name) => ({
			path: `${hub.presetsPath}/demo/${name}`, type: "blob",
			size: failure === "short blob" && name === "agent.md" ? 30 : 3,
		}));
		vi.stubGlobal("fetch", vi.fn(async (url: string) => {
			if (url.includes("/git/trees/")) return Response.json({ tree, truncated: failure === "truncated tree" });
			if (url.endsWith("/agent.md") && failure === "failed blob") {
				return new Response(null, { status: 404 });
			}
			return new Response("new");
		}));
		const source = new GitHubContentSource(hub);
		await expect(source.downloadItem("presets", "demo", target)).rejects.toThrow();
		expect(readdirSync(target).sort()).toEqual(["agent.md", "preset.json"]);
		expect(readFileSync(join(target, "preset.json"), "utf8")).toBe("old metadata");
		expect(readFileSync(join(target, "agent.md"), "utf8")).toBe("old instructions");
	});

	it("downloads multi-file skills with bounded concurrency and preserves relative directories", async () => {
		const blobPaths = Array.from({ length: 12 }, (_, idx) =>
			idx === 0
				? "skill-library/canvas-design/SKILL.md"
				: `skill-library/canvas-design/canvas-fonts/font-${idx}.txt`,
		);
		let active = 0;
		let maxConcurrent = 0;

		vi.stubGlobal("fetch", vi.fn(async (url: string | URL) => {
			const href = String(url);
			if (href.includes("/git/trees/")) {
				return new Response(
					JSON.stringify({
						tree: blobPaths.map((path) => ({ path, type: "blob", url: href })),
						truncated: false,
					}),
					{ status: 200 },
				);
			}
			active += 1;
			maxConcurrent = Math.max(maxConcurrent, active);
			await new Promise((resolve) => setTimeout(resolve, 15));
			active -= 1;
			return new Response(`content:${href.split("/").at(-1)}`, { status: 200 });
		}));

		const targetDir = mkdtempSync(join(tmpdir(), "inno-gh-source-"));
		tempDirs.push(targetDir);
		const source = new GitHubContentSource(normalizeContentHubConfig(undefined));

		await source.downloadItem("skills", "canvas-design", targetDir);

		expect(maxConcurrent).toBeGreaterThan(1);
		expect(maxConcurrent).toBeLessThanOrEqual(6);
		expect(readFileSync(join(targetDir, "SKILL.md"), "utf-8")).toBe("content:SKILL.md");
		expect(readFileSync(join(targetDir, "canvas-fonts/font-11.txt"), "utf-8")).toBe("content:font-11.txt");
	});
});
