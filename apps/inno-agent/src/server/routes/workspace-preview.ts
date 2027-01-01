import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import type { Stats } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { basename } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { logger } from "../../logger.js";
import { convertPptxToSvg, MAX_PPTX_BYTES } from "../../office/pptx-svg.js";
import { getWordPdfPreview, WordPreviewError } from "../../office/word-preview.js";
import type { RuntimePaths } from "../../runtime.js";
import { getFileExcerptAsync } from "../../utils/file-excerpt.js";
import {
	contentDispositionAttachment,
	contentTypeForWorkspaceFile,
	normalizeWorkspaceRelativePath,
	officeFormat,
	rawFileHeaders,
	workspaceFileKind,
} from "../../utils/file-helpers.js";
import { openContainedFileAsync, readContainedFileAsync } from "../../utils/path-safety.js";
import {
	createDirectoryZipFile,
	readWorkspaceTreeWithMeta,
	workspaceRelativePath,
	ZipArchiveTooLargeError,
} from "../../workspace/workspace-fs.js";
import { streamRangeFile } from "../file-response.js";
import { honoJson, type HttpApp } from "../hono-helpers.js";
import { ifNoneMatchMatches } from "../http-helpers.js";
import { servePdf } from "../pdf-response.js";

export interface WorkspacePreviewRouteContext {
	dataDir: string;
	paths: RuntimePaths;
	resolveWorkspaceRoot: (id: string) => Promise<string | null>;
	workspaceIdFromQuery: (value: string | undefined) => string;
	safeWorkspacePath: (workspaceId: string | null | undefined, userPath: string) => Promise<string | null>;
	statOrNullAsync: (filePath: string) => Promise<Stats | null>;
}

/**
 * Read-only workspace browsing and document preview endpoints:
 * `/api/workspace/tree`, `/file` (GET), `/raw` (GET|HEAD|Range),
 * `/download-folder` (GET|HEAD), `/word-preview` (GET|HEAD),
 * `/file-excerpt`, `/office-preview`, `/pptx-preview`.
 */
export function registerWorkspacePreviewRoutes(app: HttpApp, ctx: WorkspacePreviewRouteContext) {
	const { dataDir, paths, resolveWorkspaceRoot, workspaceIdFromQuery, safeWorkspacePath, statOrNullAsync } = ctx;

	// Coalesce concurrent /api/workspace/tree scans for the same workspace root.
	const inFlightTreeReads = new Map<string, Promise<{ body: string; etag: string }>>();

	app.get("/api/workspace/tree", async (c) => {
		const wsId = workspaceIdFromQuery(c.req.query("workspaceId"));
		const root = await resolveWorkspaceRoot(wsId);
		if (!root) return honoJson(c, 404, { error: "Workspace not found" });
		const inflightKey = `${wsId}\u0000${root}`;
		let pending = inFlightTreeReads.get(inflightKey);
		if (!pending) {
			pending = (async () => {
				await mkdir(root, { recursive: true });
				const [rootStat, tree] = await Promise.all([
					stat(root),
					readWorkspaceTreeWithMeta(root),
				]);
				const body = JSON.stringify({
					root,
					workspaceId: wsId,
					name: basename(root),
					path: "",
					type: "directory",
					size: rootStat.size,
					updatedAt: rootStat.mtime.toISOString(),
					truncated: tree.truncated,
					nodeCount: tree.nodeCount,
					children: tree.children,
				});
				const etag = `W/"${createHash("sha256").update(body).digest("hex").slice(0, 16)}"`;
				return { body, etag };
			})().finally(() => {
				if (inFlightTreeReads.get(inflightKey) === pending) {
					inFlightTreeReads.delete(inflightKey);
				}
			});
			inFlightTreeReads.set(inflightKey, pending);
		}
		const result = await pending;
		if (ifNoneMatchMatches(c.req.header("if-none-match"), result.etag)) {
			return c.body(null, 304, {
				ETag: result.etag,
				"Cache-Control": "no-cache",
				"X-Content-Type-Options": "nosniff",
			});
		}
		return c.body(result.body, 200, {
			"Content-Type": "application/json; charset=utf-8",
			"Content-Length": String(Buffer.byteLength(result.body)),
			ETag: result.etag,
			"Cache-Control": "no-cache",
			"X-Content-Type-Options": "nosniff",
		});
	});

	app.get("/api/workspace/file", async (c) => {
		const requestedPath = c.req.query("path") ?? "";
		const wsId = workspaceIdFromQuery(c.req.query("workspaceId"));
		const root = await resolveWorkspaceRoot(wsId);
		if (!root) return honoJson(c, 404, { error: "Workspace not found" });
		const filePath = await safeWorkspacePath(wsId, requestedPath);
		const fileStat = filePath ? await statOrNullAsync(filePath) : null;
		if (!filePath || !fileStat || !fileStat.isFile()) {
			return honoJson(c, 404, { error: "Workspace file not found" });
		}
		const kind = workspaceFileKind(filePath);
		const contentType = contentTypeForWorkspaceFile(filePath);
		const forceText = c.req.query("forceText") === "1";
		if (!forceText && (kind === "binary" || kind === "pdf" || kind === "image" || kind === "office")) {
			const relPath = workspaceRelativePath(root, filePath);
			const rawUrl = `/api/workspace/raw?workspaceId=${encodeURIComponent(wsId)}&path=${encodeURIComponent(relPath)}`;
			const format = kind === "office" ? officeFormat(filePath) : undefined;
			// Word uses fixed-page PDF previews; HTML reflow changed its print layout.
			let previewUrl: string | undefined;
			let pdfPreviewUrl: string | undefined;
			if (format === "pptx") {
				previewUrl = `/api/workspace/pptx-preview?workspaceId=${encodeURIComponent(wsId)}&path=${encodeURIComponent(relPath)}`;
				pdfPreviewUrl = `/api/workspace/word-preview?workspaceId=${encodeURIComponent(wsId)}&path=${encodeURIComponent(relPath)}`;
			} else if (format === "doc" || format === "docx") {
				previewUrl = `/api/workspace/word-preview?workspaceId=${encodeURIComponent(wsId)}&path=${encodeURIComponent(relPath)}`;
			}
			return honoJson(c, 200, {
				path: relPath,
				name: basename(filePath),
				kind,
				format,
				mimeType: contentType,
				size: fileStat.size,
				updatedAt: fileStat.mtime.toISOString(),
				url: rawUrl,
				previewUrl,
				pdfPreviewUrl,
			});
		}
		if (fileStat.size > 1024 * 1024) {
			return honoJson(c, 413, { error: "File is too large to preview as text" });
		}
		const normalized = normalizeWorkspaceRelativePath(requestedPath);
		const bytes = await readContainedFileAsync(root, normalized);
		return honoJson(c, 200, {
			path: workspaceRelativePath(root, filePath),
			name: basename(filePath),
			kind: forceText ? "text" : kind,
			mimeType: forceText ? "text/plain; charset=utf-8" : contentType,
			size: bytes.length,
			updatedAt: fileStat.mtime.toISOString(),
			content: bytes.toString("utf-8"),
			contentHash: createHash("sha256").update(bytes).digest("hex"),
		});
	});

	app.on(["GET", "HEAD"], "/api/workspace/raw", async (c) => {
		const incoming = c.env?.incoming;
		const res = c.env?.outgoing;
		if (!incoming || !res) return honoJson(c, 500, { error: "Streaming response requires Node HTTP" });
		const requestedPath = c.req.query("path") ?? "";
		const wantsDownload = c.req.query("download") === "1";
		const wsId = workspaceIdFromQuery(c.req.query("workspaceId"));
		const root = await resolveWorkspaceRoot(wsId);
		if (!root) return honoJson(c, 404, { error: "Workspace file not found" });
		let opened: Awaited<ReturnType<typeof openContainedFileAsync>>;
		try {
			opened = await openContainedFileAsync(root, normalizeWorkspaceRelativePath(requestedPath), "read");
		} catch {
			return honoJson(c, 404, { error: "Workspace file not found" });
		}
		try {
			const fileStat = await opened.handle.stat();
			if (!fileStat.isFile()) return honoJson(c, 404, { error: "Workspace file not found" });
			const filePath = opened.resolvedPath;
			const etag = `W/"${fileStat.size}-${Math.floor(fileStat.mtimeMs)}"`;
			const headers = rawFileHeaders(
				filePath,
				contentTypeForWorkspaceFile(filePath),
				fileStat.size,
				{ wantsDownload, cacheControl: wantsDownload ? "no-store" : "no-cache" },
			);
			await streamRangeFile(incoming, res, {
				size: fileStat.size,
				etag,
				headers,
				notModifiedHeaders: { ETag: etag, "Cache-Control": "no-cache" },
				ignoreIfNoneMatch: wantsDownload,
				head: c.req.method === "HEAD",
				createReadStream: ({ start, end }) => opened.handle.createReadStream({ start, end, autoClose: false }),
				onStreamError: (error) => {
					logger.warn({ err: error, path: filePath }, "workspace raw stream failed");
				},
			});
			return RESPONSE_ALREADY_SENT;
		} finally {
			await opened.handle.close().catch(() => {});
		}
	});

	// Download a directory as a zip archive. Empty path zips the whole workspace root.
	app.on(["GET", "HEAD"], "/api/workspace/download-folder", async (c) => {
		const requestedPath = c.req.query("path") ?? "";
		const wsId = workspaceIdFromQuery(c.req.query("workspaceId"));
		const root = await resolveWorkspaceRoot(wsId);
		if (!root) return honoJson(c, 404, { error: "Workspace not found" });
		const dirPath = requestedPath ? await safeWorkspacePath(wsId, requestedPath) : root;
		const dirStat = dirPath ? await statOrNullAsync(dirPath) : null;
		if (!dirPath || !dirStat || !dirStat.isDirectory()) {
			return honoJson(c, 404, { error: "Workspace folder not found" });
		}
		const archiveName = `${basename(dirPath) || basename(root) || "workspace"}.zip`;
		if (c.req.method === "HEAD") {
			return c.body(null, 200, {
				"Content-Type": "application/zip",
				"Content-Disposition": contentDispositionAttachment(archiveName),
				"Cache-Control": "no-store",
			});
		}
		try {
			const zip = await createDirectoryZipFile(dirPath);
			if (c.req.raw.signal.aborted || c.env?.outgoing.destroyed) {
				await zip.cleanup();
				return RESPONSE_ALREADY_SENT;
			}
			const headers = {
				"Content-Type": "application/zip",
				"Content-Length": String(zip.size),
				"Content-Disposition": contentDispositionAttachment(archiveName),
				"Cache-Control": "no-store",
			};
			const outgoing = c.env?.outgoing;
			if (outgoing) {
				try {
					outgoing.writeHead(200, headers);
					const readStream = createReadStream(zip.zipPath);
					await pipeline(readStream, outgoing).catch((err) => {
						if (!outgoing.destroyed) {
							logger.warn({ err, path: dirPath }, "folder zip stream failed");
						}
					});
				} finally {
					await zip.cleanup();
				}
				return RESPONSE_ALREADY_SENT;
			}
			// Fetch-based test path: stream from disk without buffering into a Buffer.
			const readStream = createReadStream(zip.zipPath);
			const cleanup = () => {
				void zip.cleanup();
			};
			readStream.once("close", cleanup);
			readStream.once("error", cleanup);
			const webStream = Readable.toWeb(readStream) as unknown as ReadableStream<Uint8Array>;
			return c.body(webStream, 200, headers);
		} catch (err) {
			if (err instanceof ZipArchiveTooLargeError) {
				return honoJson(c, 413, { error: err.message, code: "FOLDER_TOO_LARGE" });
			}
			logger.error({ err }, "failed to create zip archive");
			return honoJson(c, 500, { error: err instanceof Error ? err.message : "Failed to create zip archive" });
		}
	});

	app.on(["GET", "HEAD"], "/api/workspace/word-preview", async (c) => {
		const params = new URL(c.req.url).searchParams;
		const root = await resolveWorkspaceRoot(workspaceIdFromQuery(params.get("workspaceId") ?? undefined));
		if (!root) return honoJson(c, 404, { error: "Workspace not found" });
		try {
			const pdf = await getWordPdfPreview(dataDir, root, params.get("path") ?? "");
			if (c.env?.outgoing.destroyed) return RESPONSE_ALREADY_SENT;
			if (params.get("metadata") === "1") {
				params.delete("metadata");
				// Never echo query-string auth tokens back into JSON response URLs.
				params.delete("token");
				params.set("v", pdf.etag.replaceAll('"', ""));
				return honoJson(c, 200, { url: `/api/workspace/word-preview?${params}`, size: pdf.size });
			}
			const incoming = c.env?.incoming;
			const outgoing = c.env?.outgoing;
			if (!incoming || !outgoing) return honoJson(c, 500, { error: "Streaming response requires Node HTTP" });
			await servePdf(incoming, outgoing, pdf, c.req.method === "HEAD");
			return RESPONSE_ALREADY_SENT;
		} catch (error) {
			if (c.env?.outgoing.destroyed || c.env?.outgoing.headersSent) return RESPONSE_ALREADY_SENT;
			const failure = error instanceof WordPreviewError ? error : new WordPreviewError("WORD_PREVIEW_FAILED", 422, "Unable to preview this Word document.");
			return honoJson(c, failure.status, { error: failure.message, code: failure.code });
		}
	});

	// Lightweight opening excerpt for start-page inspector (text/code + docx/pptx/xlsx;
	// pure Node async partial reads, no LibreOffice or whole-file loads).
	app.get("/api/workspace/file-excerpt", async (c) => {
		const requestedPath = c.req.query("path") ?? "";
		const wsId = workspaceIdFromQuery(c.req.query("workspaceId"));
		const filePath = await safeWorkspacePath(wsId, requestedPath);
		if (!filePath) return honoJson(c, 404, { error: "Workspace file not found" });
		try {
			const info = await stat(filePath);
			if (!info.isFile()) return honoJson(c, 404, { error: "Workspace file not found" });
			return honoJson(c, 200, await getFileExcerptAsync(filePath));
		} catch (err) {
			if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
				return honoJson(c, 404, { error: "Workspace file not found" });
			}
			logger.warn({ err }, "failed to extract file excerpt");
			return honoJson(c, 200, { supported: false, excerpt: "" });
		}
	});

	// Extract text from office documents (docx/xlsx/pptx) for in-browser preview.
	app.get("/api/workspace/office-preview", async (c) => {
		const requestedPath = c.req.query("path") ?? "";
		const wsId = workspaceIdFromQuery(c.req.query("workspaceId"));
		const filePath = await safeWorkspacePath(wsId, requestedPath);
		const fileStat = filePath ? await statOrNullAsync(filePath) : null;
		if (!filePath || !fileStat || !fileStat.isFile()) {
			return honoJson(c, 404, { error: "Workspace file not found" });
		}
		try {
			const { parseDocument } = await import("../../utils/document-parser.js");
			const parsed = await parseDocument(filePath);
			return honoJson(c, 200, {
				name: basename(filePath),
				pageCount: parsed.pageCount,
				text: parsed.text,
				pages: parsed.pages,
			});
		} catch (err) {
			logger.warn({ err }, "failed to parse office document");
			return honoJson(c, 422, { error: err instanceof Error ? err.message : "Failed to parse document" });
		}
	});

	// Render a .pptx as per-slide SVG via the vendored Python converter.
	app.get("/api/workspace/pptx-preview", async (c) => {
		const requestedPath = c.req.query("path") ?? "";
		const wsId = workspaceIdFromQuery(c.req.query("workspaceId"));
		const filePath = await safeWorkspacePath(wsId, requestedPath);
		const fileStat = filePath ? await statOrNullAsync(filePath) : null;
		if (!filePath || !fileStat || !fileStat.isFile()) {
			return honoJson(c, 404, { error: "Workspace file not found" });
		}
		if (fileStat.size > MAX_PPTX_BYTES) {
			return honoJson(c, 413, { error: "Presentation is too large to preview" });
		}
		try {
			const result = await convertPptxToSvg(paths.codeDir, filePath);
			return honoJson(c, 200, {
				name: basename(filePath),
				slideCount: result.slides.length,
				slides: result.slides,
				canvasPx: result.canvasPx,
			});
		} catch (err) {
			logger.warn({ err }, "failed to convert pptx to svg");
			return honoJson(c, 422, {
				error: err instanceof Error ? err.message : "Failed to render presentation",
				code: "PPTX_CONVERT_FAILED",
			});
		}
	});
}
