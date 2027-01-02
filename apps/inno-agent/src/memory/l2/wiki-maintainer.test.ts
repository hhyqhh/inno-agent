import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { commitWikiPage, wikiContentHash, wikiPageTarget } from "./wiki-page-store.js";
import { setWikiFrontmatterScalar } from "./wiki-page-model-view.js";
import type { ManifestEntry, WikiPageFrontmatter } from "./types.js";
import { readManifestAsync, upsertManifestAsync } from "./manifest-store.js";
import { listWikiPagePathsAsync } from "./wiki-page-files.js";
import { queryWikiHybridDetailed } from "./wiki-query.js";
import {
	appendLogAsync,
	appendRawLogBlockAsync,
	createSourcePage,
	ensureL2Directories,
	getSourcePagePath,
	parseFrontmatter,
	readMaintenanceContext,
	resolveSourcePage,
	rebuildIndex,
	serializeFrontmatter,
	updateIndexAfterIngestAsync,
} from "./wiki-maintainer.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "inno-l2-maintainer-"));
	tempDirs.push(dir);
	return dir;
}

function entry(overrides: Partial<ManifestEntry> = {}): ManifestEntry {
	return {
		id: "l2src_source1",
		title: "测试资料",
		sourceType: "markdown",
		rawPath: "raw/uploads/source.md",
		extractedPath: "extracted/source.md",
		wikiPages: [],
		tags: ["学习", "yaml:value"],
		contentHash: "abc123",
		status: "indexed",
		source: { origin: "user_upload" },
		createdAt: "2026-07-30T00:00:00.000Z",
		updatedAt: "2026-07-30T00:00:00.000Z",
		...overrides,
	};
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("L2 wiki maintenance", () => {
	it("reads CRLF source metadata without changing the body or the revision bytes", async () => {
		const root = makeTempDir();
		const source = entry();
		const identity = "assignment.md";
		const path = getSourcePagePath(source, identity);
		const target = await wikiPageTarget(root, path);
		const lf = "---\ntitle: 测试资料\nsource_ids: [l2src_source1]\ntags: [标签]\n---\n第一行\n第二行\n";
		const crlf = lf.replaceAll("\n", "\r\n");
		await commitWikiPage(target, crlf, null);
		expect(parseFrontmatter(crlf)).toEqual({ frontmatter: parseFrontmatter(lf).frontmatter, body: "第一行\r\n第二行\r\n" });
		expect(await resolveSourcePage(root, source, identity)).toEqual({ path, version: wikiContentHash(crlf) });
		await expect(commitWikiPage(target, "wrong revision", wikiContentHash(lf))).rejects.toMatchObject({ code: "FILE_CHANGED" });
		expect(readFileSync(target.fullPath, "utf8")).toBe(crlf);
		await commitWikiPage(target, lf, wikiContentHash(crlf));
		expect(readFileSync(target.fullPath, "utf8")).toBe(lf);
	});

	it("keeps index queries and navigation listings inside the same wiki boundary", async () => {
		const root = makeTempDir();
		const privateDir = join(root, "private");
		mkdirSync(privateDir);
		writeFileSync(join(privateDir, "index.md"), "private index");
		writeFileSync(join(privateDir, "notes.md"), "private notes");
		symlinkSync(privateDir, join(root, "wiki"), "junction");
		const memory = { dataDir: root, search: async () => [] };
		await expect(queryWikiHybridDetailed(memory, "")).rejects.toMatchObject({ code: "EPERM" });
		expect(await listWikiPagePathsAsync(root)).toEqual([]);
	});

	it("rejects a wiki root alias before initializing any navigation file", async () => {
		const root = makeTempDir();
		const privateDir = join(root, "private");
		mkdirSync(privateDir);
		symlinkSync(privateDir, join(root, "wiki"), "junction");
		await expect(ensureL2Directories(root)).rejects.toMatchObject({ code: "EPERM" });
		expect(readdirSync(privateDir)).toEqual([]);
	});

	it("refuses a navigation directory that resolves outside the canonical wiki", async () => {
		const root = makeTempDir();
		mkdirSync(join(root, "wiki"));
		mkdirSync(join(root, "private"));
		symlinkSync(join(root, "private"), join(root, "wiki", "analysis"), "junction");
		await expect(ensureL2Directories(root)).rejects.toMatchObject({ code: "EPERM" });
		await expect(readMaintenanceContext(root)).rejects.toMatchObject({ code: "EPERM" });
	});

	it("validates the root for every index and log update, even outside ingestion", async () => {
		const root = makeTempDir();
		const privateDir = join(root, "private");
		mkdirSync(privateDir);
		symlinkSync(privateDir, join(root, "wiki"), "junction");
		await expect(appendRawLogBlockAsync(root, "test")).rejects.toMatchObject({ code: "EPERM" });
		await expect(updateIndexAfterIngestAsync(root, ["wiki/concepts/test.md"])).rejects.toMatchObject({ code: "EPERM" });
		await expect(rebuildIndex(root)).rejects.toMatchObject({ code: "EPERM" });
		expect(readdirSync(privateDir)).toEqual([]);
	});

	it("never reseeds previously edited navigation files during concurrent initialization", async () => {
		const root = makeTempDir();
		mkdirSync(join(root, "wiki"));
		for (const name of ["PURPOSE.md", "SCHEMA.md", "index.md", "log.md"]) {
			writeFileSync(join(root, "wiki", name), `custom ${name}`);
		}
		await Promise.all(Array.from({ length: 4 }, () => ensureL2Directories(root)));
		expect(await readMaintenanceContext(root)).toMatchObject({
			purpose: "custom PURPOSE.md", schema: "custom SCHEMA.md", index: "custom index.md", recentLog: "custom log.md",
		});
	});

	it.each(["Lesson: summary?", "CON", "a\\b.pdf", "..\\notes.md", "NUL.txt"])("keeps source slug %s portable", (identity) => {
		const path = getSourcePagePath(entry(), identity);
		expect(path).toMatch(/^wiki\/sources\/[^\\/:*?"<>|]+\.md$/);
		expect(path).not.toMatch(/\/(con|nul)\.md$/i);
	});

	it.each(["Source: Algebra", "Lesson #1", "Name\nstatus: altered", "true"])("quotes title %s as a YAML scalar", (title) => {
		const page = setWikiFrontmatterScalar("---\ntitle: old\ntags: [keep]\n---\ncontent", "title", title);
		expect(parseFrontmatter(page).frontmatter).toMatchObject({ title, tags: ["keep"] });
	});

	it("uses portable logical paths for source pages", () => {
		for (const pagePath of [
			getSourcePagePath(entry()),
			getSourcePagePath(entry(), "notes/algebra.md"),
		]) {
			expect(pagePath).toMatch(/^wiki\/sources\/[^/\\]+\.md$/);
		}
	});

	it("round-trips frontmatter through the YAML parser", () => {
		const frontmatter: WikiPageFrontmatter = {
			title: "包含: 冒号与 # 符号",
			created: "2026-07-30",
			type: "concept",
			tags: ["yaml:value", "中文 标签"],
			related: [],
			sources: ["wiki/sources/source.md"],
			source_ids: ["l2src_source1"],
			updated: "2026-07-30",
			status: "reviewed",
			confidence: "high",
			contested: false,
		};

		const parsed = parseFrontmatter(`${serializeFrontmatter(frontmatter)}\n正文`);
		expect(parsed.frontmatter).toEqual({ ...frontmatter, contradictions: [] });
		expect(parsed.body).toBe("正文");
	});

	it("creates navigation and schema files without user setup", async () => {
		const root = makeTempDir();
		await ensureL2Directories(root);

		expect(readFileSync(join(root, "wiki", "SCHEMA.md"), "utf8")).toContain("# Wiki Schema");
		const purpose = readFileSync(join(root, "wiki", "PURPOSE.md"), "utf8");
		expect(purpose).toContain("## Scope\n\n**In scope:**\n-");
		expect(purpose).not.toContain("What is in scope? What is explicitly out of scope?");
		expect(readFileSync(join(root, "wiki", "index.md"), "utf8")).toBe("# Wiki Index\n");
		expect((await readMaintenanceContext(root)).index).toBe("");
		expect(readFileSync(join(root, "wiki", "log.md"), "utf8")).toBe("");
		await appendLogAsync(root, "ingest", "Fallback");
		expect(readFileSync(join(root, "wiki", "log.md"), "utf8")).toContain("# L2 Wiki Log");
	});

	it("keeps source provenance in the page and rebuilt index", async () => {
		const root = makeTempDir();
		await ensureL2Directories(root);
		const source = entry();
		const pagePath = await createSourcePage(root, source, "## 摘要\n\n核心结论。", source.extractedPath);
		source.wikiPages = [pagePath];
		await rebuildIndex(root, [source]);

		const page = readFileSync(join(root, pagePath), "utf8");
		const parsed = parseFrontmatter(page);
		expect(parsed.frontmatter?.source_ids).toEqual([source.id]);
		expect(parsed.frontmatter?.sources).toEqual([source.rawPath]);
		expect(page).toContain(source.extractedPath);
		expect(readFileSync(join(root, "wiki", "index.md"), "utf8")).toContain(`[[${pagePath.replace(/^wiki\//, "").replace(/\.md$/, "")}]]`);
	});

	it("materializes the target first-ingest index shape", async () => {
		const root = makeTempDir();
		await ensureL2Directories(root);
		const source = entry();
		const pagePath = await createSourcePage(root, source, "## 摘要\n\n核心结论。", source.extractedPath);

		expect((await readMaintenanceContext(root)).index).toBe("");
		expect(await updateIndexAfterIngestAsync(root, [pagePath])).toBe(true);
		expect(readFileSync(join(root, "wiki", "index.md"), "utf8")).toBe([
			"# Wiki Index",
			"",
			"## Recently Updated",
			`- [[${pagePath.replace(/^wiki\//, "").replace(/\.md$/, "")}]] — ${source.title}`,
			"",
		].join("\n"));
	});

	it("updates the ingest index incrementally and preserves existing sections", async () => {
		const root = makeTempDir();
		await ensureL2Directories(root);
		const source = entry();
		const pagePath = await createSourcePage(root, source, "## 摘要\n\n核心结论。", source.extractedPath);
		const indexPath = join(root, "wiki", "index.md");
		const existing = `${readFileSync(indexPath, "utf8").trimEnd()}\n\n## Custom\n- Keep me\n`;
		writeFileSync(indexPath, existing, "utf8");

		expect(await updateIndexAfterIngestAsync(root, [pagePath])).toBe(true);
		const updated = readFileSync(indexPath, "utf8");
		expect(updated).toContain("## Custom\n- Keep me");
		expect(updated).toContain(`[[${pagePath.replace(/^wiki\//, "").replace(/\.md$/, "")}]]`);
		expect(await updateIndexAfterIngestAsync(root, [pagePath])).toBe(false);
	});

	it("preserves schema-defined directories when rebuilding the index", async () => {
		const root = makeTempDir();
		await ensureL2Directories(root);
		mkdirSync(join(root, "wiki", "methods"), { recursive: true });
		writeFileSync(join(root, "wiki", "methods", "custom.md"), `${serializeFrontmatter({
			title: "Custom method", created: "2026-07-30", type: "method", tags: [], sources: [], source_ids: [],
			updated: "2026-07-30", status: "draft", confidence: "medium",
		})}\n# Custom method\n`, "utf8");

		await rebuildIndex(root, []);
		expect(readFileSync(join(root, "wiki", "index.md"), "utf8")).toContain("[[methods/custom]] — Custom method");
	});

	it("serializes concurrent async manifest, index, and log updates via file locks (B7)", async () => {
		const root = makeTempDir();
		await ensureL2Directories(root);

		const entries = Array.from({ length: 6 }, (_, i) => entry({
			id: `l2src_concurrent_${i}`,
			title: `资料 ${i}`,
			contentHash: `hash_${i}`,
		}));
		const pagePaths = await Promise.all(entries.map((item) => createSourcePage(root, item, `## 摘要\n\n内容 ${item.id}`, item.extractedPath)));

		await Promise.all(entries.map((item, idx) => upsertManifestAsync(root, { ...item, wikiPages: [pagePaths[idx]] })));
		await Promise.all(pagePaths.map((pagePath) => updateIndexAfterIngestAsync(root, [pagePath])));
		await Promise.all(entries.map((item) => appendLogAsync(root, "ingest", item.title, `- ID: ${item.id}`)));

		const manifest = await readManifestAsync(root);
		expect(manifest.map((m) => m.id).sort()).toEqual(entries.map((e) => e.id).sort());

		const indexText = readFileSync(join(root, "wiki", "index.md"), "utf8");
		for (const pagePath of pagePaths) {
			expect(indexText).toContain(`[[${pagePath.replace(/^wiki\//, "").replace(/\.md$/, "")}]]`);
		}

		const logText = readFileSync(join(root, "wiki", "log.md"), "utf8");
		for (const item of entries) {
			expect(logText).toContain(`- ID: ${item.id}`);
		}
	});
});
