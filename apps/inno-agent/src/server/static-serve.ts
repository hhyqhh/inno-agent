import { readFile, realpath, stat } from "node:fs/promises";
import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import { extname, relative, sep } from "node:path";
import { ifNoneMatchMatches } from "./http-helpers.js";
import { isWithin, resolveContainedPathAsync } from "../utils/path-safety.js";

const MIME_TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "application/javascript; charset=utf-8",
	".mjs": "application/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".svg": "image/svg+xml",
	".ico": "image/x-icon",
	// HarfBuzz uses streaming WASM compilation, which requires this exact MIME.
	".wasm": "application/wasm",
	".otf": "font/otf",
	".ttf": "font/ttf",
	".woff": "font/woff",
	".woff2": "font/woff2",
};

function isHashedStaticAsset(filePath: string, staticRoot: string): boolean {
	const rel = relative(staticRoot, filePath).split(sep).join("/");
	return /^assets\/.+-[A-Za-z0-9_-]{8,}\.[^.]+$/.test(rel);
}

function acceptEncodingHeader(req: HttpReq): string {
	const value = req.headers["accept-encoding"];
	return Array.isArray(value) ? value.join(",") : value ?? "";
}

function encodingAccepted(acceptEncoding: string, encoding: "br" | "gzip"): boolean {
	let wildcardQ: number | undefined;
	for (const part of acceptEncoding.split(",")) {
		const [rawToken, ...params] = part.trim().split(";");
		const token = rawToken.trim().toLowerCase();
		if (!token) continue;
		let q = 1;
		for (const param of params) {
			const [name, value] = param.trim().split("=", 2);
			if (name?.trim().toLowerCase() !== "q") continue;
			const parsed = Number.parseFloat(value?.trim() ?? "");
			q = Number.isFinite(parsed) ? parsed : 0;
			break;
		}
		if (token === encoding) return q > 0;
		if (token === "*") wildcardQ = q;
	}
	return wildcardQ !== undefined ? wildcardQ > 0 : false;
}

const COMPRESSIBLE_EXTS = new Set([".html", ".js", ".mjs", ".css", ".json", ".svg", ".txt", ".xml", ".wasm", ".map"]);

export async function serveStatic(
	req: HttpReq,
	res: ServerResponse,
	filePath: string,
	sendBody = true,
	staticRoot?: string,
	extraHeaders?: Record<string, string | number>,
): Promise<boolean> {
	try {
		const info = await stat(filePath).catch(() => null);
		if (!info || !info.isFile()) return false;
		const ext = extname(filePath);
		const contentType = MIME_TYPES[ext] || "application/octet-stream";
		const acceptEncoding = acceptEncodingHeader(req);
		let responsePath = filePath;
		let responseSize = info.size;
		let responseMtimeMs = info.mtimeMs;
		let contentEncoding: "br" | "gzip" | undefined;
		if (COMPRESSIBLE_EXTS.has(ext)) {
			// The pre-compressed sibling never went through containment check, so verify
			// its realpath stays inside the static root — a planted symlink like
			// `assets/index.js.gz -> /etc/passwd` must not be served.
			const canonicalRoot = staticRoot ? await realpath(staticRoot) : null;
			const pickCompressedSibling = async (suffix: string): Promise<{ path: string; size: number; mtimeMs: number } | null> => {
				const candidate = `${filePath}${suffix}`;
				try {
					const siblingStat = await stat(candidate);
					if (canonicalRoot && !isWithin(canonicalRoot, await realpath(candidate))) return null;
					return { path: candidate, size: siblingStat.size, mtimeMs: siblingStat.mtimeMs };
				} catch {
					return null;
				}
			};
			const brSibling = encodingAccepted(acceptEncoding, "br") ? await pickCompressedSibling(".br") : null;
			const gzSibling = !brSibling && encodingAccepted(acceptEncoding, "gzip") ? await pickCompressedSibling(".gz") : null;
			if (brSibling) {
				responsePath = brSibling.path;
				responseSize = brSibling.size;
				responseMtimeMs = brSibling.mtimeMs;
				contentEncoding = "br";
			} else if (gzSibling) {
				responsePath = gzSibling.path;
				responseSize = gzSibling.size;
				responseMtimeMs = gzSibling.mtimeMs;
				contentEncoding = "gzip";
			}
		}

		const etag = `W/"${responseSize}-${Math.floor(responseMtimeMs)}${contentEncoding ? `-${contentEncoding}` : ""}"`;
		const cacheControl = ext === ".html"
			? "no-cache"
			: staticRoot && isHashedStaticAsset(filePath, staticRoot)
				? "public, max-age=31536000, immutable"
				: "no-cache";
		const ifNoneMatch = typeof req.headers["if-none-match"] === "string" ? req.headers["if-none-match"].trim() : "";
		if (ifNoneMatchMatches(ifNoneMatch, etag)) {
			const notModifiedHeaders: Record<string, string | number> = {
				ETag: etag,
				"Cache-Control": cacheControl,
			};
			if (contentEncoding) notModifiedHeaders.Vary = "Accept-Encoding";
			if (extraHeaders) Object.assign(notModifiedHeaders, extraHeaders);
			res.writeHead(304, notModifiedHeaders);
			res.end();
			return true;
		}

		const content = sendBody ? await readFile(responsePath) : undefined;
		const headers: Record<string, string | number> = {
			"Content-Type": contentType,
			"Content-Length": content ? content.length : responseSize,
			"Cache-Control": cacheControl,
			ETag: etag,
		};
		if (contentEncoding) {
			headers["Content-Encoding"] = contentEncoding;
			headers.Vary = "Accept-Encoding";
		}
		if (extraHeaders) {
			Object.assign(headers, extraHeaders);
		}
		res.writeHead(200, headers);
		res.end(sendBody ? content : undefined);
		return true;
	} catch {
		return false;
	}
}

const PPTIST_CSP = [
	"default-src 'self'",
	"script-src 'self'",
	"style-src 'self' 'unsafe-inline'",
	"img-src 'self' data: blob:",
	"font-src 'self' data:",
	// Disallow 'self' XHR/fetch/WebSocket from inside PPTist so document data
	// flows strictly via postMessage from the host frame, never calling /api/*.
	"connect-src data: blob:",
	"worker-src 'self' blob:",
	"child-src 'self' blob:",
	"frame-src 'none'",
	"object-src 'none'",
	"base-uri 'none'",
	"form-action 'none'",
	"frame-ancestors 'self'",
].join("; ");

/** Resolve the URL inside the web root before trying the SPA shell. */
export async function serveWeb(req: HttpReq, res: ServerResponse, root: string, path: string): Promise<boolean> {
	// Drive-qualified paths can change roots on Windows. Never fall through to index.html.
	if (/^\/[a-z]:/i.test(path) || path.includes("\0")) return false;
	const sendBody = req.method === "GET";
	const target = await resolveContainedPathAsync(root, path.slice(1));
	if (!target) return false;
	// Normalize resolved relative path (case-insensitive) so `/PPTist/index.HTML`,
	// `/pptist//index.html`, or `/assets/../pptist/index.html` still receive PPTIST_CSP.
	const relPath = relative(root, target).split(sep).join("/").toLowerCase();
	const headers = relPath.startsWith("pptist/") && relPath.endsWith(".html")
		? { "Content-Security-Policy": PPTIST_CSP, "X-Content-Type-Options": "nosniff" }
		: undefined;
	if (await serveStatic(req, res, target, sendBody, root, headers)) return true;
	if (/^\/(api|assets)(\/|$)/.test(path)) return false;
	const index = await resolveContainedPathAsync(root, "index.html");
	return !!index && serveStatic(req, res, index, sendBody, root);
}
