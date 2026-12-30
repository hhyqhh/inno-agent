import { randomUUID } from "node:crypto";
import { access, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, join, relative, sep } from "node:path";
import { logger } from "../../logger.js";
import { getL2Memory } from "../../memory/l2/l2-memory.js";
import { readManifestAsync, removeWikiPathFromManifestAsync } from "../../memory/l2/manifest-store.js";
import { buildWikiGraphAsync, invalidateWikiGraphCache } from "../../memory/l2/wiki-graph.js";
import { parseFrontmatter, rebuildIndex } from "../../memory/l2/wiki-maintainer.js";
import type { WikiIngestReview } from "../../memory/l2/wiki-generator.js";
import { readJsonlAsync, readTextAsync } from "../../storage/file-store.js";
import {
	ContainedFileEscapeError,
	isWithin,
	openContainedFileAsync,
	resolveContainedPathAsync,
	writeContainedFileAsync,
} from "../../utils/path-safety.js";
import {
	requestBodyStream,
	honoJson,
	isBinaryUpload,
	parseHonoValidatedBody,
	rejectEarlyUpload,
	type HttpApp,
} from "../hono-helpers.js";
import { JsonObjectSchema, WikiPageWriteSchema } from "../route-schemas.js";
import {
	isValidBase64,
	streamBodyToTempFile,
	UPLOAD_MAX_BINARY_BYTES,
	UPLOAD_MAX_BODY_BYTES,
} from "../http-helpers.js";
import { listWikiPagePathsAsync } from "../../memory/l2/wiki-page-files.js";

const WIKI_ROUTE_CONCURRENCY = 16;

async function mapWithLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
	if (items.length === 0) return [];
	const out = new Array<R>(items.length);
	let cursor = 0;
	const workers = Math.min(limit, items.length);
	await Promise.all(Array.from({ length: workers }, async () => {
		while (cursor < items.length) {
			const idx = cursor++;
			out[idx] = await fn(items[idx]);
		}
	}));
	return out;
}

export interface WikiRouteContext {
	l2DataDir: string;
}

// ---------------------------------------------------------------------------
// Helpers moved verbatim from server.ts (P2 route split). The two wiki
// listing helpers closed over server.ts's module-level l2DataDir; they take
// it as an explicit parameter instead.
// ---------------------------------------------------------------------------

async function manifestSourceIdByWikiPath(l2DataDir: string): Promise<Map<string, string>> {
	const map = new Map<string, string>();
	for (const entry of await readManifestAsync(l2DataDir)) {
		for (const wikiPath of entry.wikiPages) {
			map.set(wikiPath, entry.id);
		}
	}
	return map;
}

function sanitizeUploadName(name: string): string {
	const cleaned = name
		.replace(/[/\\?%*:|"<>]/g, "-")
		.replace(/\s+/g, " ")
		.trim();
	return cleaned || "upload";
}

function uploadExtension(fileName: string, mimeType: string): string {
	const ext = extname(fileName);
	if (ext) return ext;
	if (mimeType === "application/pdf") return ".pdf";
	if (mimeType.includes("wordprocessingml")) return ".docx";
	if (mimeType.includes("spreadsheetml")) return ".xlsx";
	if (mimeType.includes("presentationml")) return ".pptx";
	if (mimeType === "text/markdown") return ".md";
	if (mimeType.startsWith("image/")) return `.${mimeType.slice("image/".length).replace("jpeg", "jpg")}`;
	if (mimeType.startsWith("text/")) return ".txt";
	return ".bin";
}

/**
 * /api/wiki/* and /api/l2/raw/upload route domain. Returns true when the
 * request was handled. Extracted verbatim from server.ts during the P2 route
 * split — behavior unchanged. (The L2 upload route previously sat ~170 lines
 * below the wiki routes; exact-path matching makes the reordering inert.)
 */
const MAX_WIKI_PAGE_BYTES = 2 * 1024 * 1024;

/**
 * Confine `/api/wiki/page` strictly to Markdown files inside `<l2DataDir>/wiki/`.
 * Prevents reading, overwriting, or deleting internal L2 store metadata
 * (`manifest.json`, `reviews.jsonl`) or arbitrarily large `raw/` uploads.
 */
async function resolveWikiPageTargetAsync(
	l2DataDir: string,
	rawPath: string,
): Promise<{ wikiRoot: string; relUnderWiki: string; wikiPath: string; fullPath: string } | null> {
	const normalized = rawPath.trim().replaceAll("\\", "/").replace(/^\/+/, "");
	if (!normalized || normalized.includes("\0") || !normalized.startsWith("wiki/")) return null;
	if (!normalized.toLowerCase().endsWith(".md")) return null;
	// Resolve against l2DataDir (which exists even before the first wiki page
	// creates `<l2DataDir>/wiki/`), then verify the canonical path stays inside
	// `<canonicalL2DataDir>/wiki/` so missing pages return 404 while traversal
	// and symlink escapes still fail closed with 400.
	const canonicalL2Root = await resolveContainedPathAsync(l2DataDir, ".");
	if (!canonicalL2Root) return null;
	const fullPath = await resolveContainedPathAsync(l2DataDir, normalized);
	const wikiRoot = join(canonicalL2Root, "wiki");
	if (!fullPath || !isWithin(wikiRoot, fullPath) || fullPath === wikiRoot) return null;
	const relUnderWiki = relative(wikiRoot, fullPath).split(sep).join("/");
	if (!relUnderWiki || !relUnderWiki.toLowerCase().endsWith(".md")) return null;
	return { wikiRoot, relUnderWiki, wikiPath: `wiki/${relUnderWiki}`, fullPath };
}

async function fileExistsAsync(filePath: string): Promise<boolean> {
	try {
		await access(filePath);
		return true;
	} catch {
		return false;
	}
}

export function registerWikiRoutes(app: HttpApp, { l2DataDir }: WikiRouteContext) {
	app.get("/api/wiki/pages", async (c) => {
		try {
			const [sourceIds, wikiPaths] = await Promise.all([
				manifestSourceIdByWikiPath(l2DataDir),
				listWikiPagePathsAsync(l2DataDir),
			]);
			const loaded = await mapWithLimit(wikiPaths, WIKI_ROUTE_CONCURRENCY, async (wikiPath) => {
				const fullPath = join(l2DataDir, wikiPath);
				if (!(await fileExistsAsync(fullPath))) return null;
				const content = await readTextAsync(fullPath);
				const { frontmatter, body } = parseFrontmatter(content);
				return {
					path: wikiPath,
					frontmatter,
					bodyPreview: body.slice(0, 200),
					sourceId: sourceIds.get(wikiPath) ?? "",
				};
			});
			return honoJson(c, 200, loaded.filter((page) => page !== null));
		} catch (err) {
			logger.warn({ err }, "failed to list wiki pages");
			return honoJson(c, 200, []);
		}
	});

	app.get("/api/wiki/page", async (c) => {
		const path = c.req.query("path");
		if (!path) return honoJson(c, 400, { error: "Missing path parameter" });
		const target = await resolveWikiPageTargetAsync(l2DataDir, path);
		if (!target) return honoJson(c, 400, { error: "Invalid wiki path" });
		if (!(await fileExistsAsync(target.wikiRoot))) return honoJson(c, 404, { error: "Wiki page not found" });
		try {
			const opened = await openContainedFileAsync(target.wikiRoot, target.relUnderWiki, "read");
			try {
				const info = await opened.handle.stat();
				if (!info.isFile()) return honoJson(c, 404, { error: "Wiki page not found" });
				if (info.size > MAX_WIKI_PAGE_BYTES) {
					return honoJson(c, 413, { error: "Wiki page exceeds maximum allowed size" });
				}
				const content = await opened.handle.readFile({ encoding: "utf-8" });
				return honoJson(c, 200, { path: target.wikiPath, content });
			} finally {
				await opened.handle.close();
			}
		} catch (err) {
			if (err instanceof ContainedFileEscapeError) return honoJson(c, 400, { error: "Invalid wiki path" });
			if ((err as NodeJS.ErrnoException).code === "ENOENT") return honoJson(c, 404, { error: "Wiki page not found" });
			logger.warn({ err }, "failed to read wiki page");
			return honoJson(c, 500, { error: "Failed to read wiki page" });
		}
	});

	app.put("/api/wiki/page", async (c) => {
		const body = await parseHonoValidatedBody(c, WikiPageWriteSchema);
		const path = typeof body.path === "string" ? body.path : "";
		const content = typeof body.content === "string" ? body.content : undefined;
		if (!path || content === undefined) return honoJson(c, 400, { error: "Missing path or content" });
		const target = await resolveWikiPageTargetAsync(l2DataDir, path);
		if (!target) return honoJson(c, 400, { error: "Invalid wiki path" });
		if (Buffer.byteLength(content, "utf-8") > MAX_WIKI_PAGE_BYTES) {
			return honoJson(c, 413, { error: "Wiki page exceeds maximum allowed size" });
		}
		try {
			await writeContainedFileAsync(target.wikiRoot, target.relUnderWiki, content, { createParents: true });
		} catch (err) {
			if (err instanceof ContainedFileEscapeError) return honoJson(c, 400, { error: "Invalid wiki path" });
			throw err;
		}
		invalidateWikiGraphCache(l2DataDir);
		await getL2Memory(l2DataDir).indexPageByPath(target.wikiPath);
		try {
			await rebuildIndex(l2DataDir);
		} catch (err) {
			logger.warn({ err, path: target.wikiPath }, "failed to rebuild wiki index after page update");
		}
		return honoJson(c, 200, { path: target.wikiPath, saved: true });
	});

	app.delete("/api/wiki/page", async (c) => {
		const path = c.req.query("path");
		if (!path) return honoJson(c, 400, { error: "Missing path parameter" });
		const target = await resolveWikiPageTargetAsync(l2DataDir, path);
		if (!target) return honoJson(c, 400, { error: "Invalid wiki path" });
		if (!(await fileExistsAsync(target.fullPath))) return honoJson(c, 404, { error: "Wiki page not found" });
		try {
			await rm(target.fullPath);
			invalidateWikiGraphCache(l2DataDir);
			await removeWikiPathFromManifestAsync(l2DataDir, target.wikiPath);
			await getL2Memory(l2DataDir).removePage(target.wikiPath);
			try {
				await rebuildIndex(l2DataDir);
			} catch (err) {
				logger.warn({ err, path: target.wikiPath }, "failed to rebuild wiki index after page deletion");
			}
			return honoJson(c, 200, { path: target.wikiPath, deleted: true });
		} catch (err) {
			logger.warn({ err }, "failed to delete wiki page");
			return honoJson(c, 500, { error: "Failed to delete wiki page" });
		}
	});

	app.get("/api/wiki/reviews", async (c) => {
		try {
			const reviews = (await readJsonlAsync<WikiIngestReview>(join(l2DataDir, "reviews.jsonl")))
				.sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
			return honoJson(c, 200, reviews);
		} catch (err) {
			logger.warn({ err }, "failed to list wiki reviews");
			return honoJson(c, 200, []);
		}
	});

	app.get("/api/wiki/graph", async (c) => {
		try {
			return honoJson(c, 200, await buildWikiGraphAsync(l2DataDir));
		} catch (err) {
			logger.warn({ err }, "failed to build wiki graph");
			return honoJson(c, 200, { nodes: [], edges: [] });
		}
	});

	app.get("/api/wiki/stats", async (c) => {
		try {
			const [entries, wikiPaths] = await Promise.all([
				readManifestAsync(l2DataDir),
				listWikiPagePathsAsync(l2DataDir),
			]);
			const sizes = await mapWithLimit(wikiPaths, WIKI_ROUTE_CONCURRENCY, async (wikiPath) => {
				try {
					return (await stat(join(l2DataDir, wikiPath))).size;
				} catch {
					return null;
				}
			});
			let totalSize = 0;
			let pageCount = 0;
			for (const size of sizes) {
				if (size !== null) {
					totalSize += size;
					pageCount++;
				}
			}
			return honoJson(c, 200, { pageCount, totalSize, entryCount: entries.length });
		} catch (err) {
			logger.warn({ err }, "failed to compute wiki stats");
			return honoJson(c, 200, { pageCount: 0, totalSize: 0, entryCount: 0 });
		}
	});

	app.post("/api/l2/raw/upload", async (c) => {
		const dir = join(l2DataDir, "raw", "uploads");
		await mkdir(dir, { recursive: true });
		const timestamp = new Date().toISOString().replace(/[:.]/g, "-");

		if (isBinaryUpload(c)) {
			const fileName = (c.req.query("fileName") ?? "").trim();
			const mimeType = (c.req.query("mimeType") ?? "").trim() || "application/octet-stream";
			if (!fileName) return rejectEarlyUpload(c, 400, { error: "Missing fileName" });
			const safeName = sanitizeUploadName(fileName);
			const ext = uploadExtension(safeName, mimeType);
			const base = basename(safeName, ext).slice(0, 80) || "upload";
			const outputName = `${timestamp}-${randomUUID().slice(0, 8)}-${base}${ext}`;
			const outputPath = await resolveContainedPathAsync(dir, outputName);
			if (!outputPath) return rejectEarlyUpload(c, 400, { error: "Invalid upload filename" });
			const streamed = await streamBodyToTempFile(requestBodyStream(c), {
				maxBytes: UPLOAD_MAX_BINARY_BYTES,
				dir,
				prefix: ".l2-upload-",
			});
			try {
				await rename(streamed.tempPath, outputPath);
			} catch (err) {
				await streamed.cleanup();
				throw err;
			}
			return honoJson(c, 201, {
				fileName,
				mimeType,
				size: streamed.size,
				rawPath: join("raw", "uploads", outputName),
			});
		}

		const body = await parseHonoValidatedBody(c, JsonObjectSchema, { maxBytes: UPLOAD_MAX_BODY_BYTES });
		const fileName = typeof body.fileName === "string" ? body.fileName : "";
		const mimeType = typeof body.mimeType === "string" ? body.mimeType : "application/octet-stream";
		const dataBase64 = typeof body.dataBase64 === "string" ? body.dataBase64 : "";
		if (!fileName || !dataBase64) return honoJson(c, 400, { error: "Missing fileName or dataBase64" });
		if (!isValidBase64(dataBase64)) return honoJson(c, 400, { error: "Invalid base64 content" });

		const safeName = sanitizeUploadName(fileName);
		const ext = uploadExtension(safeName, mimeType);
		const base = basename(safeName, ext).slice(0, 80) || "upload";
		const outputName = `${timestamp}-${randomUUID().slice(0, 8)}-${base}${ext}`;
		const outputPath = await resolveContainedPathAsync(dir, outputName);
		if (!outputPath) return honoJson(c, 400, { error: "Invalid upload filename" });
		const data = Buffer.from(dataBase64, "base64");
		await writeFile(outputPath, data);
		return honoJson(c, 201, {
			fileName,
			mimeType,
			size: data.length,
			rawPath: join("raw", "uploads", outputName),
		});
	});
}
