import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readManifestAsync } from "../../memory/l2/manifest-store.js";
import { generateRichWikiPages } from "../../memory/l2/wiki-generator.js";
import { closeL2Memory } from "../../memory/l2/l2-memory.js";
import { getSourcePagePath } from "../../memory/l2/wiki-maintainer.js";
import type { ManifestEntry } from "../../memory/l2/types.js";
import { routeTestApp, requestJson } from "../http-test-helpers.js";
import { registerWikiRoutes } from "./wiki.js";

vi.mock("../../memory/l2/manifest-store.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../memory/l2/manifest-store.js")>();
	return {
		...actual,
		readManifestAsync: vi.fn(actual.readManifestAsync),
	};
});

let l2DataDir: string;

beforeEach(async () => {
	vi.clearAllMocks();
	l2DataDir = await mkdtemp(join(tmpdir(), "wiki-routes-test-"));
	await mkdir(join(l2DataDir, "wiki", "concepts"), { recursive: true });
	await writeFile(
		join(l2DataDir, "wiki", "concepts", "alpha.md"),
		"---\ntitle: Alpha\n---\nHello wiki\n",
		"utf-8",
	);
	await writeFile(
		join(l2DataDir, "manifest.jsonl"),
		`${JSON.stringify({ id: "src-1", wikiPages: ["wiki/concepts/alpha.md"] })}\n`,
		"utf-8",
	);
});

afterEach(async () => {
	closeL2Memory(l2DataDir);
	await rm(l2DataDir, { recursive: true, force: true });
});

describe("generated page commits", () => {
	const entry: ManifestEntry = {
		id: "l2src_demo", title: "Demo", sourceType: "markdown",
		rawPath: "raw/demo.md", extractedPath: "extracted/demo.md", wikiPages: [],
		tags: [], contentHash: "demo", status: "indexed", source: { origin: "user_upload" },
		createdAt: "2026-07-30T00:00:00.000Z", updatedAt: "2026-07-30T00:00:00.000Z",
	};
	const context = { index: "", schema: "" };
	const path = "wiki/entities/example.md";
	const page = "---\ntype: entity\ntitle: Example\nsources: [old]\nsource_ids: [old]\n---\n";
	const generated = `---FILE: ${path}---\n${page}generated text\n---END FILE---`;

	it("reserves the wiki root for managed navigation and instruction pages", async () => {
		const reserved = ["SCHEMA.md", "PURPOSE.md", "Index.md", "Log.md", "overview.md", "other.md"];
		const blocks = reserved.map((name) => "---FILE: wiki/" + name + "---\n---\ntitle: Article\n---\n正文内容\n---END FILE---");
		const result = await generateRichWikiPages(l2DataDir, entry, "analysis", "text", context, {
			complete: async () => ({ accepted: true, text: [...blocks, generated].join("\n") }),
		});
		expect(result?.created).toContain(path);
		expect(await readdir(join(l2DataDir, "wiki"))).not.toEqual(expect.arrayContaining(["SCHEMA.md"]));
		for (const name of reserved) expect(result?.pages).not.toContain("wiki/" + name);
	});

	it("rejects a stale model merge after a concurrent Web save", async () => {
		const app = routeTestApp((router) => registerWikiRoutes(router, { l2DataDir }));
		await mkdir(join(l2DataDir, "wiki", "entities"));
		await writeFile(join(l2DataDir, path), page + "initial content");
		let requests = 0;
		const result = await generateRichWikiPages(l2DataDir, entry, "analysis", "text", context, {
			async complete() {
				if (++requests === 1) return { accepted: true, text: generated };
				const edit = await requestJson(app, "PUT", "/api/wiki/page", { path, content: page + "web edit" });
				expect(edit.status).toBe(200);
				return { accepted: true, text: page + "merged result based on old version" };
			},
		});
		expect(requests).toBe(2);
		expect(await readFile(join(l2DataDir, path), "utf8")).toBe(page + "web edit");
		expect(result?.hardFailures).toContain(path);
		expect(result?.updated).not.toContain(path);
	});

	it("preserves an existing source page when the model omits its block", async () => {
		const source = getSourcePagePath(entry);
		await mkdir(join(l2DataDir, "wiki", "sources"));
		await writeFile(join(l2DataDir, source), "edited source");
		const result = await generateRichWikiPages(l2DataDir, entry, "analysis", "text", context, {
			complete: async () => ({ accepted: true, text: generated }),
		});
		expect(await readFile(join(l2DataDir, source), "utf8")).toBe("edited source");
		expect(result?.created).not.toContain(source);
		expect(result?.pages).toContain(source);
	});

	it("does not overwrite a source that changed during the first generation call", async () => {
		const source = getSourcePagePath(entry);
		await mkdir(join(l2DataDir, "wiki", "sources"));
		const owned = `---\ntype: source\nsource_ids: [${entry.id}]\n---\n`;
		await writeFile(join(l2DataDir, source), owned + "original");
		const result = await generateRichWikiPages(l2DataDir, entry, "analysis", "text", context, {
			async complete() {
				await writeFile(join(l2DataDir, source), owned + "edited during generation");
				return { accepted: true, text: `---FILE: ${source}---\n${owned}new content\n---END FILE---` };
			},
		});
		expect(result?.hardFailures).toContain(source);
		expect(await readFile(join(l2DataDir, source), "utf8")).toBe(owned + "edited during generation");
	});

	it("rejects generated pages and Web edits through a wiki directory alias into L2 private storage", async () => {
		const raw = join(l2DataDir, "raw");
		await mkdir(raw);
		await symlink(raw, join(l2DataDir, "wiki", "entities"), "junction");
		const app = routeTestApp((router) => registerWikiRoutes(router, { l2DataDir }));
		const result = await generateRichWikiPages(l2DataDir, entry, "analysis", "text", context, {
			complete: async () => ({ accepted: true, text: generated }),
		});
		const edit = await requestJson(app, "PUT", "/api/wiki/page", { path, content: page });
		expect(edit.status).toBe(400);
		expect(result?.hardFailures).toContain(path);
		expect(await readdir(raw)).toEqual([]);
	});
});

describe("wiki routes", () => {
	it("rejects a stale Web save after a generator update or deletion", async () => {
		const app = routeTestApp((router) => registerWikiRoutes(router, { l2DataDir }));
		const path = "wiki/concepts/alpha.md";
		const base = await requestJson<{ contentHash: string }>(app, "GET", `/api/wiki/page?path=${path}`);
		expect(base.body.contentHash).toMatch(/^[a-f0-9]{64}$/);
		const saved = await requestJson<{ contentHash: string }>(app, "PUT", "/api/wiki/page", {
			path, content: "first edit", expectedContentHash: base.body.contentHash,
		});
		expect(saved.status).toBe(200);
		expect(saved.body.contentHash).not.toBe(base.body.contentHash);
		const edit = { path, content: "stale", expectedContentHash: saved.body.contentHash };
		await writeFile(join(l2DataDir, path), "generated");
		expect((await requestJson(app, "PUT", "/api/wiki/page", edit)).status).toBe(409);
		expect(await readFile(join(l2DataDir, path), "utf8")).toBe("generated");
		await rm(join(l2DataDir, path));
		expect((await requestJson(app, "PUT", "/api/wiki/page", edit)).status).toBe(409);
		expect((await app.request(`/api/wiki/page?path=${path}`)).status).toBe(404);
	});

	it.each([
		{ path: 123, content: "ok" },
		{ path: ["wiki/concepts/alpha.md"], content: "ok" },
		{ path: null, content: "ok" },
		{ path: "wiki/concepts/alpha.md", content: 123 },
		{ path: "wiki/concepts/alpha.md", content: {} },
		{ path: "wiki/concepts/alpha.md", content: null },
		null,
		"raw-string",
		42,
	])("returns 400 on PUT /api/wiki/page for invalid payload %j", async (payload) => {
		const app = routeTestApp((router) => registerWikiRoutes(router, { l2DataDir }));
		const res = await requestJson<{ error?: string }>(app, "PUT", "/api/wiki/page", payload);
		expect(res.status).toBe(400);
		expect(res.body.error).toContain("Invalid request body");
	});

	it("returns 400 on PUT /api/wiki/page when path or content is missing", async () => {
		const app = routeTestApp((router) => registerWikiRoutes(router, { l2DataDir }));
		expect(await requestJson(app, "PUT", "/api/wiki/page", {})).toEqual({
			status: 400,
			body: { error: "Missing path or content" },
		});
	});

	it("loads manifest asynchronously for GET /api/wiki/pages and GET /api/wiki/stats", async () => {
		const app = routeTestApp((router) => registerWikiRoutes(router, { l2DataDir }));

		const pagesRes = await app.request("/api/wiki/pages");
		expect(pagesRes.status).toBe(200);
		expect(await pagesRes.json()).toEqual([
			expect.objectContaining({
				path: "wiki/concepts/alpha.md",
				sourceId: "src-1",
				bodyPreview: "Hello wiki\n",
			}),
		]);

		const statsRes = await app.request("/api/wiki/stats");
		expect(statsRes.status).toBe(200);
		expect(await statsRes.json()).toMatchObject({
			pageCount: 1,
			entryCount: 1,
		});
		expect(readManifestAsync).toHaveBeenCalledTimes(2);
	});

	it("rejects invalid base64 and keeps concurrent same-name l2/raw/upload writes distinct", async () => {
		const app = routeTestApp((router) => registerWikiRoutes(router, { l2DataDir }));

		const bad = await requestJson(app, "POST", "/api/l2/raw/upload", {
			fileName: "junk.txt",
			mimeType: "text/plain",
			dataBase64: "!!!@@@",
		});
		expect(bad).toEqual({ status: 400, body: { error: "Invalid base64 content" } });

		const responses = await Promise.all(
			Array.from({ length: 20 }, (_, i) =>
				requestJson<{ rawPath: string }>(app, "POST", "/api/l2/raw/upload", {
					fileName: "same.txt",
					mimeType: "text/plain",
					dataBase64: Buffer.from(`payload-${i}`).toString("base64"),
				}),
			),
		);
		expect(responses.every((r) => r.status === 201)).toBe(true);
		const uniquePaths = new Set(responses.map((r) => r.body.rawPath));
		expect(uniquePaths.size).toBe(20);
		expect(await readdir(join(l2DataDir, "raw", "uploads"))).toHaveLength(20);
	});

	it("normalizes non-canonical wiki paths on PUT and DELETE before updating manifest and L2 index", async () => {
		const app = routeTestApp((router) => registerWikiRoutes(router, { l2DataDir }));
		const putRes = await requestJson<{ path: string; saved: boolean }>(app, "PUT", "/api/wiki/page", {
			path: "/wiki\\concepts//alpha.md",
			content: "---\ntitle: Alpha Updated\n---\nUpdated body\n",
		});
		expect(putRes).toEqual({ status: 200, body: { path: "wiki/concepts/alpha.md", saved: true } });

		const delRes = await app.request("/api/wiki/page?path=%2Fwiki%2Fconcepts%2Falpha.md", { method: "DELETE" });
		expect(delRes.status).toBe(200);
		expect(await delRes.json()).toEqual({ path: "wiki/concepts/alpha.md", deleted: true });

		const manifest = await readManifestAsync(l2DataDir);
		expect(manifest.every((entry) => !entry.wikiPages.includes("wiki/concepts/alpha.md"))).toBe(true);
	});
});
