import type { Stats } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import { basename } from "node:path";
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
import { readWorkspaceTree, workspaceRelativePath, zipDirectory } from "../../workspace/workspace-fs.js";
import type { WorkspaceRegistry } from "../../workspace/workspace-registry.js";
import { json } from "../http-helpers.js";
import { servePdf } from "../pdf-response.js";

export interface WorkspacePreviewRouteContext {
	workspaceRegistry: WorkspaceRegistry;
	dataDir: string;
	paths: RuntimePaths;
	workspaceIdFromQuery: (url: string) => string;
	safeWorkspacePath: (workspaceId: string | null | undefined, userPath: string) => Promise<string | null>;
	statOrNullAsync: (filePath: string) => Promise<Stats | null>;
}

/**
 * Read-only workspace browsing and document preview endpoints:
 * `/api/workspace/tree`, `/file` (GET), `/raw`, `/download-folder`,
 * `/word-preview`, `/file-excerpt`, `/office-preview`, `/pptx-preview`.
 */
export async function handleWorkspacePreviewRoutes(
	req: HttpReq,
	res: ServerResponse,
	method: string,
	url: string,
	ctx: WorkspacePreviewRouteContext,
): Promise<boolean> {
	const { workspaceRegistry, dataDir, paths, workspaceIdFromQuery, safeWorkspacePath, statOrNullAsync } = ctx;

	if (method === "GET" && url.split("?")[0] === "/api/workspace/tree") {
		const wsId = workspaceIdFromQuery(url);
		const root = workspaceRegistry.resolveWorkspaceDir(wsId);
		if (!root) { json(res, 404, { error: "Workspace not found" }); return true; }
		await mkdir(root, { recursive: true });
		const rootStat = await stat(root);
		json(res, 200, {
			root,
			workspaceId: wsId,
			name: basename(root),
			path: "",
			type: "directory",
			size: rootStat.size,
			updatedAt: rootStat.mtime.toISOString(),
			children: await readWorkspaceTree(root, root),
		});
		return true;
	}

	if (method === "GET" && url.startsWith("/api/workspace/file?")) {
		const params = new URL(url, "http://localhost").searchParams;
		const requestedPath = params.get("path") ?? "";
		const wsId = workspaceIdFromQuery(url);
		const root = workspaceRegistry.resolveWorkspaceDir(wsId);
		if (!root) { json(res, 404, { error: "Workspace not found" }); return true; }
		const filePath = await safeWorkspacePath(wsId, requestedPath);
		const fileStat = filePath ? await statOrNullAsync(filePath) : null;
		if (!filePath || !fileStat || !fileStat.isFile()) {
			json(res, 404, { error: "Workspace file not found" });
			return true;
		}
		const kind = workspaceFileKind(filePath);
		const contentType = contentTypeForWorkspaceFile(filePath);
		const forceText = params.get("forceText") === "1";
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
			json(res, 200, {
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
			return true;
		}
		if (fileStat.size > 1024 * 1024) {
			json(res, 413, { error: "File is too large to preview as text" });
			return true;
		}
		const normalized = normalizeWorkspaceRelativePath(requestedPath);
		const textContent = await readContainedFileAsync(root, normalized, { encoding: "utf-8" });
		json(res, 200, {
			path: workspaceRelativePath(root, filePath),
			name: basename(filePath),
			kind: forceText ? "text" : kind,
			mimeType: forceText ? "text/plain; charset=utf-8" : contentType,
			size: fileStat.size,
			updatedAt: fileStat.mtime.toISOString(),
			content: textContent,
		});
		return true;
	}

	if ((method === "GET" || method === "HEAD") && url.startsWith("/api/workspace/raw?")) {
		const params = new URL(url, "http://localhost").searchParams;
		const requestedPath = params.get("path") ?? "";
		const wantsDownload = params.get("download") === "1";
		const wsId = workspaceIdFromQuery(url);
		const root = workspaceRegistry.resolveWorkspaceDir(wsId);
		if (!root) {
			json(res, 404, { error: "Workspace file not found" });
			return true;
		}
		let opened: Awaited<ReturnType<typeof openContainedFileAsync>>;
		try {
			opened = await openContainedFileAsync(root, normalizeWorkspaceRelativePath(requestedPath), "read");
		} catch {
			json(res, 404, { error: "Workspace file not found" });
			return true;
		}
		try {
			const fileStat = await opened.handle.stat();
			if (!fileStat.isFile()) {
				json(res, 404, { error: "Workspace file not found" });
				return true;
			}
			const filePath = opened.resolvedPath;
			const etag = `W/"${fileStat.size}-${Math.floor(fileStat.mtimeMs)}"`;
			const ifNoneMatch = typeof req.headers?.["if-none-match"] === "string" ? req.headers["if-none-match"].trim() : "";
			if (!wantsDownload && ifNoneMatch && ifNoneMatch === etag) {
				res.writeHead(304, { ETag: etag, "Cache-Control": "no-cache" });
				res.end();
				return true;
			}
			const baseHeaders = rawFileHeaders(
				filePath,
				contentTypeForWorkspaceFile(filePath),
				fileStat.size,
				{ wantsDownload, cacheControl: wantsDownload ? "no-store" : "no-cache" },
			);
			const headers: Record<string, string | number> = {
				...baseHeaders,
				ETag: etag,
				"Accept-Ranges": "bytes",
			};
			const rangeHeader = typeof req.headers?.range === "string" ? req.headers.range.trim() : "";
			if (rangeHeader && fileStat.size > 0) {
				const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
				if (match) {
					const start = match[1] ? Number.parseInt(match[1], 10) : Math.max(0, fileStat.size - Number.parseInt(match[2] || "0", 10));
					const end = match[1]
						? (match[2] ? Math.min(fileStat.size - 1, Number.parseInt(match[2], 10)) : fileStat.size - 1)
						: fileStat.size - 1;
					if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && start < fileStat.size) {
						headers["Content-Length"] = end - start + 1;
						headers["Content-Range"] = `bytes ${start}-${end}/${fileStat.size}`;
						res.writeHead(206, headers);
						if (method === "HEAD") {
							res.end();
							return true;
						}
						await pipeline(opened.handle.createReadStream({ start, end, autoClose: false }), res).catch(() => {});
						return true;
					}
				}
			}
			res.writeHead(200, headers);
			if (method === "HEAD") {
				res.end();
				return true;
			}
			await pipeline(opened.handle.createReadStream({ start: 0, autoClose: false }), res).catch(() => {});
			return true;
		} finally {
			await opened.handle.close().catch(() => {});
		}
	}

	// Download a directory as a zip archive.
	if ((method === "GET" || method === "HEAD") && url.startsWith("/api/workspace/download-folder?")) {
		const params = new URL(url, "http://localhost").searchParams;
		const requestedPath = params.get("path") ?? "";
		const wsId = workspaceIdFromQuery(url);
		const root = workspaceRegistry.resolveWorkspaceDir(wsId);
		if (!root) { json(res, 404, { error: "Workspace not found" }); return true; }
		// Empty path → zip the whole workspace root.
		const dirPath = requestedPath ? await safeWorkspacePath(wsId, requestedPath) : root;
		const dirStat = dirPath ? await statOrNullAsync(dirPath) : null;
		if (!dirPath || !dirStat || !dirStat.isDirectory()) {
			json(res, 404, { error: "Workspace folder not found" });
			return true;
		}
		const archiveName = `${basename(dirPath) || basename(root) || "workspace"}.zip`;
		if (method === "HEAD") {
			res.writeHead(200, {
				"Content-Type": "application/zip",
				"Content-Disposition": contentDispositionAttachment(archiveName),
				"Cache-Control": "no-store",
			});
			res.end();
			return true;
		}
		try {
			const zipData = await zipDirectory(dirPath);
			res.writeHead(200, {
				"Content-Type": "application/zip",
				"Content-Length": zipData.length,
				"Content-Disposition": contentDispositionAttachment(archiveName),
				"Cache-Control": "no-store",
			});
			res.end(zipData);
		} catch (err) {
			logger.error({ err }, "failed to create zip archive");
			json(res, 500, { error: err instanceof Error ? err.message : "Failed to create zip archive" });
		}
		return true;
	}

	if ((method === "GET" || method === "HEAD") && url.startsWith("/api/workspace/word-preview?")) {
		const params = new URL(url, "http://localhost").searchParams;
		const root = workspaceRegistry.resolveWorkspaceDir(workspaceIdFromQuery(url));
		if (!root) { json(res, 404, { error: "Workspace not found" }); return true; }
		try {
			const pdf = await getWordPdfPreview(dataDir, root, params.get("path") ?? "");
			if (!res.destroyed) {
				if (params.get("metadata") === "1") {
					params.delete("metadata");
					params.set("v", pdf.etag.replaceAll('"', ""));
					json(res, 200, { url: `/api/workspace/word-preview?${params}`, size: pdf.size });
				} else await servePdf(req, res, pdf, method === "HEAD");
			}
		} catch (error) {
			if (!res.destroyed && !res.headersSent) {
				const failure = error instanceof WordPreviewError ? error : new WordPreviewError("WORD_PREVIEW_FAILED", 422, "Unable to preview this Word document.");
				json(res, failure.status, { error: failure.message, code: failure.code });
			}
		}
		return true;
	}

	// Lightweight opening excerpt for start-page inspector (text/code + docx/pptx/xlsx;
	// pure Node async partial reads, no LibreOffice or whole-file loads).
	if (method === "GET" && url.startsWith("/api/workspace/file-excerpt?")) {
		const params = new URL(url, "http://localhost").searchParams;
		const requestedPath = params.get("path") ?? "";
		const wsId = workspaceIdFromQuery(url);
		const filePath = await safeWorkspacePath(wsId, requestedPath);
		if (!filePath) {
			json(res, 404, { error: "Workspace file not found" });
			return true;
		}
		try {
			const info = await stat(filePath);
			if (!info.isFile()) {
				json(res, 404, { error: "Workspace file not found" });
				return true;
			}
			const excerpt = await getFileExcerptAsync(filePath);
			json(res, 200, excerpt);
		} catch (err) {
			if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
				json(res, 404, { error: "Workspace file not found" });
			} else {
				logger.warn({ err }, "failed to extract file excerpt");
				json(res, 200, { supported: false, excerpt: "" });
			}
		}
		return true;
	}

	// Extract text from office documents (docx/xlsx/pptx) for in-browser preview.
	if (method === "GET" && url.startsWith("/api/workspace/office-preview?")) {
		const params = new URL(url, "http://localhost").searchParams;
		const requestedPath = params.get("path") ?? "";
		const wsId = workspaceIdFromQuery(url);
		const filePath = await safeWorkspacePath(wsId, requestedPath);
		const fileStat = filePath ? await statOrNullAsync(filePath) : null;
		if (!filePath || !fileStat || !fileStat.isFile()) {
			json(res, 404, { error: "Workspace file not found" });
			return true;
		}
		try {
			const { parseDocument } = await import("../../utils/document-parser.js");
			const parsed = await parseDocument(filePath);
			json(res, 200, {
				name: basename(filePath),
				pageCount: parsed.pageCount,
				text: parsed.text,
				pages: parsed.pages,
			});
		} catch (err) {
			logger.warn({ err }, "failed to parse office document");
			json(res, 422, { error: err instanceof Error ? err.message : "Failed to parse document" });
		}
		return true;
	}

	// Render a .pptx as per-slide SVG via the vendored Python converter.
	if (method === "GET" && url.startsWith("/api/workspace/pptx-preview?")) {
		const params = new URL(url, "http://localhost").searchParams;
		const requestedPath = params.get("path") ?? "";
		const wsId = workspaceIdFromQuery(url);
		const filePath = await safeWorkspacePath(wsId, requestedPath);
		const fileStat = filePath ? await statOrNullAsync(filePath) : null;
		if (!filePath || !fileStat || !fileStat.isFile()) {
			json(res, 404, { error: "Workspace file not found" });
			return true;
		}
		if (fileStat.size > MAX_PPTX_BYTES) {
			json(res, 413, { error: "Presentation is too large to preview" });
			return true;
		}
		try {
			const result = await convertPptxToSvg(paths.codeDir, filePath);
			json(res, 200, {
				name: basename(filePath),
				slideCount: result.slides.length,
				slides: result.slides,
				canvasPx: result.canvasPx,
			});
		} catch (err) {
			logger.warn({ err }, "failed to convert pptx to svg");
			json(res, 422, {
				error: err instanceof Error ? err.message : "Failed to render presentation",
				code: "PPTX_CONVERT_FAILED",
			});
		}
		return true;
	}

	return false;
}
