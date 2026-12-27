import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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
