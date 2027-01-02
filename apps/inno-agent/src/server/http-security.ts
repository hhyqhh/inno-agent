import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

const IPV4_LOOPBACK_RE = /^127\.(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.(?:25[0-5]|2[0-4]\d|[01]?\d\d?)$/;

export interface RequestSecurityOptions {
	/**
	 * When true, accept only loopback Host headers (`localhost`, `127.0.0.0/8`,
	 * `[::1]`, `[::ffff:127.0.0.1]`) so DNS-rebinding pages cannot pass same-origin
	 * checks against a loopback-bound server.
	 */
	loopbackOnly: boolean;
}

export interface RequestSecurityResult {
	ok: boolean;
	statusCode?: 400 | 401 | 403;
	error?: string;
}

export interface ParsedHostHeader {
	raw: string;
	hostname: string;
	host: string;
}

/**
 * Return true when `host` refers to a loopback bind target (`127.0.0.0/8`,
 * `::1`, `::ffff:127.0.0.1`, or `localhost`).
 */
export function isLoopbackHost(host: string): boolean {
	const normalized = host.trim().replace(/^\[|\]$/g, "").toLowerCase();
	if (!normalized) return false;
	if (normalized === "localhost" || normalized === "::1" || normalized === "::ffff:127.0.0.1" || normalized === "::ffff:7f00:1") {
		return true;
	}
	if (/^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(normalized)) {
		return true;
	}
	return IPV4_LOOPBACK_RE.test(normalized);
}

/**
 * Parse and validate an HTTP `Host` header, rejecting userinfo, paths,
 * whitespace, or comma-separated values.
 */
export function parseHostHeader(rawHost: string | string[] | undefined): ParsedHostHeader | null {
	if (typeof rawHost !== "string") return null;
	const trimmed = rawHost.trim();
	if (!trimmed || /[\s@/?#\\,]/.test(trimmed)) return null;
	try {
		const parsed = new URL(`http://${trimmed}`);
		if (!parsed.hostname || parsed.username || parsed.password) return null;
		return {
			raw: trimmed,
			hostname: parsed.hostname.toLowerCase(),
			host: parsed.host.toLowerCase(),
		};
	} catch {
		return null;
	}
}

function parseOriginHeader(rawOrigin: string | string[] | undefined): URL | null {
	if (typeof rawOrigin !== "string") return null;
	const trimmed = rawOrigin.trim();
	if (!trimmed || /\s/.test(trimmed) || trimmed.endsWith("/")) return null;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
		if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
			return null;
		}
		return parsed;
	} catch {
		return null;
	}
}

/**
 * Validate `Host` (when loopback-bound) and `Origin` (when present) on an
 * incoming HTTP or WebSocket upgrade request. Clients that omit `Origin`
 * (curl, Electron main process, bridge sidecars) remain unaffected as long as
 * `Host` satisfies the loopback check.
 */
export function validateHttpRequestSecurity(
	req: Pick<IncomingMessage, "headers">,
	options: RequestSecurityOptions,
): RequestSecurityResult {
	const hasOrigin = req.headers.origin !== undefined;
	if (!options.loopbackOnly && !hasOrigin) {
		return { ok: true };
	}

	const parsedHost = parseHostHeader(req.headers.host);
	if (!parsedHost) {
		return { ok: false, statusCode: 400, error: "Invalid or missing Host header" };
	}

	if (options.loopbackOnly && !isLoopbackHost(parsedHost.hostname)) {
		return { ok: false, statusCode: 403, error: "Forbidden Host header" };
	}

	if (!hasOrigin) {
		return { ok: true };
	}

	const originUrl = parseOriginHeader(req.headers.origin);
	if (!originUrl) {
		return { ok: false, statusCode: 403, error: "Cross-origin request rejected" };
	}

	try {
		const expectedHost = new URL(`${originUrl.protocol}//${parsedHost.raw}`).host.toLowerCase();
		if (originUrl.host.toLowerCase() !== expectedHost) {
			return { ok: false, statusCode: 403, error: "Cross-origin request rejected" };
		}
	} catch {
		return { ok: false, statusCode: 403, error: "Cross-origin request rejected" };
	}

	return { ok: true };
}

function constantTimeEquals(a: string, b: string): boolean {
	const hashA = createHash("sha256").update(a, "utf-8").digest();
	const hashB = createHash("sha256").update(b, "utf-8").digest();
	return timingSafeEqual(hashA, hashB);
}

/**
 * Routes where browsers cannot attach an `Authorization` header (EventSource,
 * WebSocket upgrades, raw asset `<img src>`/`<iframe>` loads, and direct file
 * downloads) and therefore legitimately authenticate via `?token=` on GET/HEAD.
 */
const QUERY_TOKEN_ALLOWED_PATHS = [
	/^\/api\/chat\/events\/[^/]+$/,
	/^\/api\/terminal\/sessions\/[^/]+\/ws$/,
	/^\/api\/plugins\/office-engine\/install\/stream$/,
	/^\/api\/subagents\/[^/]+\/stream$/,
	/^\/api\/workspace\/(?:raw|download-folder|word-preview|pptx-preview)$/,
	/^\/api\/skills\/[^/]+\/raw$/,
	/^\/api\/diagnostics\/bundle$/,
];

function isQueryTokenAllowedRequest(req: Pick<IncomingMessage, "url" | "method">): boolean {
	const method = (req.method ?? "GET").toUpperCase();
	if (method !== "GET" && method !== "HEAD") return false;
	if (typeof req.url !== "string") return false;
	try {
		const pathname = new URL(req.url, "http://localhost").pathname;
		return QUERY_TOKEN_ALLOWED_PATHS.some((pattern) => pattern.test(pathname));
	} catch {
		return false;
	}
}

/**
 * Optional Bearer token authentication for non-loopback / containerized
 * deployments (enabled when `INNO_API_TOKEN` is configured). Accepts
 * `Authorization: Bearer <token>` on all routes, and `?token=<token>` strictly
 * on read-only EventSource/WebSocket/media/download endpoints.
 */
export function validateApiToken(
	req: Pick<IncomingMessage, "headers" | "url" | "method">,
	expectedToken: string | undefined,
): RequestSecurityResult {
	const expected = expectedToken?.trim();
	if (!expected) return { ok: true };

	const authHeader = typeof req.headers.authorization === "string" ? req.headers.authorization.trim() : "";
	let candidate = "";
	if (/^bearer\s+/i.test(authHeader)) {
		candidate = authHeader.replace(/^bearer\s+/i, "").trim();
	} else if (typeof req.url === "string" && req.url.includes("token=") && isQueryTokenAllowedRequest(req)) {
		try {
			candidate = new URL(req.url, "http://localhost").searchParams.get("token")?.trim() ?? "";
		} catch {
			candidate = "";
		}
	}

	if (!candidate || !constantTimeEquals(candidate, expected)) {
		return { ok: false, statusCode: 401, error: "Unauthorized" };
	}
	return { ok: true };
}
