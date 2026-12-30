import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readManifestAsync } from "../../memory/l2/manifest-store.js";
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
	await rm(l2DataDir, { recursive: true, force: true });
});

describe("wiki routes", () => {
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
