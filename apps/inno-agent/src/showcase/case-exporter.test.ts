import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { exportShowcaseCase, isValidShowcaseCaseId, upsertShowcaseIndex } from "./case-exporter.js";

describe("showcase case-exporter id validation", () => {
	it("accepts safe slug case ids and rejects traversal or separator payloads", () => {
		expect(isValidShowcaseCaseId("demo-case_01.v2")).toBe(true);
		expect(isValidShowcaseCaseId("../../config/config")).toBe(false);
		expect(isValidShowcaseCaseId("../evil")).toBe(false);
		expect(isValidShowcaseCaseId("a/b")).toBe(false);
		expect(isValidShowcaseCaseId("a\\b")).toBe(false);
		expect(isValidShowcaseCaseId(".hidden")).toBe(false);
		expect(isValidShowcaseCaseId("")).toBe(false);
	});

	it("throws before touching disk when exportShowcaseCase receives a traversal id", async () => {
		await expect(
			exportShowcaseCase(
				{
					id: "../../config/config",
					sessionFile: "nonexistent.jsonl",
					title: "t",
					titleEn: "t",
					description: "",
					tags: [],
				},
				{ sessionsDir: "/tmp", dataDir: "/tmp", outDir: "/tmp/showcase-out" },
				[],
			),
		).rejects.toThrow(/Invalid showcase case id/i);
	});
});

it("excludes links from snapshots and atomically merges concurrent index entries", async () => {
	const home = await mkdtemp(join(tmpdir(), "showcase-export-"));
	try {
		const cwd = join(home, "workspace");
		const outDir = join(home, "out");
		await mkdir(cwd);
		await writeFile(join(cwd, "note.md"), "ordinary data");
		await writeFile(join(home, "outside.md"), "excluded fixture");
		await symlink(join(home, "outside.md"), join(cwd, "link.md"));
		const sessionFile = "2026-01-01.jsonl";
		await writeFile(join(home, sessionFile), JSON.stringify({ type: "session", timestamp: new Date(Date.now() + 60_000).toISOString(), cwd }) + "\n");
		const item = await exportShowcaseCase(
			{ id: "example", sessionFile, title: "Example", titleEn: "", description: "", tags: [] },
			{ sessionsDir: home, dataDir: home, outDir }, [],
		);
		const output = await readFile(join(outDir, "example.json"), "utf8");
		expect(output).toContain("ordinary data");
		expect(output).not.toContain("excluded fixture");
		expect(output).not.toContain("link.md");
		await Promise.all(["one", "two"].map((id) => upsertShowcaseIndex(outDir, [{ ...item!, id }])));
		const index = JSON.parse(await readFile(join(outDir, "index.json"), "utf8"));
		expect(index.cases).toHaveLength(2);
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});
