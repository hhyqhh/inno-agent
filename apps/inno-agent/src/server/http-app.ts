import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import { flushAllLoggers } from "../logger.js";
import { renderPrometheus } from "../telemetry/local-telemetry.js";
import type { ServerApp } from "../server-app.js";
import type { ConfigStore } from "./config-store.js";
import { buildDiagnosticsBundle } from "./diagnostics-bundle.js";
import {
	createRouter,
	honoJson,
	parseHonoJsonBody,
	type HttpApp,
	type HttpContext,
	type HttpMiddleware,
} from "./hono-helpers.js";
import { HttpError } from "./http-helpers.js";
import { validateApiToken, validateHttpRequestSecurity } from "./http-security.js";
import { serveWeb } from "./static-serve.js";

export interface HttpAppOptions extends Pick<ServerApp, "getReadiness" | "getDiagnostics" | "ensureBootstrapped" | "ensureAgentReady" | "loopbackOnly"> {
	apiToken?: string;
	bootNonce?: string;
	logDir: string;
	webDistDir: string;
	getConfig: ConfigStore["get"] | ConfigStore["load"];
	registerRoutes: (app: HttpApp) => void;
}

const ROOT_PROBE_PATHS = new Set([
	"/health",
	"/healthz",
	"/readyz",
]);

const HEAD_API_PATHS = new Set([
	"/api/workspace/raw",
	"/api/workspace/download-folder",
	"/api/workspace/word-preview",
]);

function toSecurityRequest(c: HttpContext) {
	return c.env?.incoming ?? {
		url: c.req.url,
		method: c.req.method,
		headers: { ...c.req.header(), host: c.req.header("host") ?? new URL(c.req.url).host },
	};
}

/** Rejects Host/Origin/DNS-rebinding violations before readiness or API routes run. */
export function createSecurityGuard(options: Pick<HttpAppOptions, "loopbackOnly">): HttpMiddleware {
	return async (c, next) => {
		const security = validateHttpRequestSecurity(toSecurityRequest(c), options);
		if (!security.ok) return honoJson(c, security.statusCode ?? 403, { error: security.error ?? "Forbidden" });
		await next();
	};
}

/** Enforces API bearer/query token auth on authenticated `/api/*` endpoints. */
export function createApiTokenGuard(apiToken?: string): HttpMiddleware {
	const apiTokenConfigured = Boolean(apiToken?.trim());
	return async (c, next) => {
		c.set("apiTokenConfigured", apiTokenConfigured);
		const auth = validateApiToken(toSecurityRequest(c), apiToken);
		if (!auth.ok) return honoJson(c, auth.statusCode ?? 401, { error: auth.error ?? "Unauthorized" });
		await next();
	};
}

/**
 * Hono automatically matches HEAD against GET routes. Reject disallowed HEAD
 * requests on `/api/*` before diagnostics or bootstrap so they never trigger side effects.
 */
export const apiHeadMethodGuard: HttpMiddleware = async (c, next) => {
	if (c.req.method === "HEAD" && !HEAD_API_PATHS.has(c.req.path)) {
		return honoJson(c, 404, { error: "Not found" });
	}
	await next();
};

/**
 * Ensures core server stores are bootstrapped before business API routes run,
 * and exposes `ensureAgentReady` to routes that attach `requireAgent`.
 */
export function createBootstrapGuard(
	options: Pick<HttpAppOptions, "ensureBootstrapped" | "ensureAgentReady">,
): HttpMiddleware {
	return async (c, next) => {
		await options.ensureBootstrapped();
		if (c.env?.outgoing.destroyed) return RESPONSE_ALREADY_SENT;
		c.set("ensureAgentReady", options.ensureAgentReady);
		await next();
	};
}

export function createHttpApp(options: HttpAppOptions): HttpApp {
	const app = createRouter();

	// 1. Unauthenticated liveness probes (bypass Host/Origin security checks).
	// Restrict to GET so Hono's HEAD->GET fallback continues through normal guards.
	// When Electron presents a valid Bearer token, echo the per-launch `bootNonce`
	// so the desktop shell can verify it is talking to its own child server rather
	// than a local port-squatter.
	const livenessProbe: HttpMiddleware = async (c, next) => {
		if (c.req.method !== "GET") return await next();
		const includeNonce = Boolean(
			options.bootNonce
			&& options.apiToken?.trim()
			&& /^bearer\s+/i.test(c.req.header("authorization") ?? "")
			&& validateApiToken(toSecurityRequest(c), options.apiToken).ok,
		);
		return honoJson(c, 200, includeNonce ? { status: "ok", bootNonce: options.bootNonce } : { status: "ok" });
	};
	app.get("/health", livenessProbe);
	app.get("/healthz", livenessProbe);

	// 2. Host/Origin security guard for every remaining route.
	app.use("*", createSecurityGuard(options));

	// 3. Token-free readiness and API health probes (protected by security guard).
	// Hono dispatches HEAD via GET route matching, so reject HEAD on root probes
	// in middleware after security validation before they can fall through to SPA index.html.
	app.use("*", async (c, next) => {
		if (c.req.method === "HEAD" && ROOT_PROBE_PATHS.has(c.req.path)) {
			return honoJson(c, 404, { error: "Not found" });
		}
		await next();
	});
	app.get("/readyz", (c, next) => {
		if (c.req.method !== "GET") return next();
		const snapshot = options.getReadiness(c.req.query("strict") === "1");
		return honoJson(c, snapshot.ready ? 200 : 503, snapshot);
	});
	app.get("/api/health", livenessProbe);

	// 4. Authenticated `/api/*` middleware chain: token auth -> HEAD whitelist.
	const apiPreBootstrapGuards: readonly HttpMiddleware[] = [
		createApiTokenGuard(options.apiToken),
		apiHeadMethodGuard,
	];
	app.use("/api/*", ...apiPreBootstrapGuards);

	// 5. Diagnostics endpoints stay reachable even if bootstrap or Agent startup stalls.
	app.get("/api/diagnostics", (c) => {
		if (c.req.query("format") === "prometheus") {
			return c.body(renderPrometheus(), 200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" });
		}
		return honoJson(c, 200, options.getDiagnostics());
	});
	app.on(["GET", "POST"], "/api/diagnostics/bundle", async (c) => {
		const days = Number.parseInt(c.req.query("days") ?? "", 10);
		let clientLogs: unknown[] | undefined;
		if (c.req.method === "POST") {
			// Client logs are optional, but an oversized body must still close the connection.
			const body = await parseHonoJsonBody(c).catch((err) => {
				if (err instanceof HttpError && err.statusCode === 400) return null;
				throw err;
			});
			if (body && typeof body === "object" && "clientLogs" in body && Array.isArray(body.clientLogs)) {
				clientLogs = body.clientLogs;
			}
		}
		await flushAllLoggers();
		const { fileName, jsonText } = await buildDiagnosticsBundle({
			logDir: options.logDir,
			diagnostics: options.getDiagnostics(),
			config: await options.getConfig(),
			clientLogs,
			days: Number.isFinite(days) ? days : undefined,
		});
		return c.body(jsonText, 200, {
			"Content-Type": "application/json; charset=utf-8",
			"Content-Disposition": `attachment; filename="${fileName}"`,
			"Cache-Control": "no-store",
		});
	});

	// 6. Core bootstrap middleware for all remaining `/api/*` domain routes.
	app.use("/api/*", createBootstrapGuard(options));

	// 7. Domain routes (routes needing the Agent runtime attach `requireAgent`).
	options.registerRoutes(app);
	app.notFound(async (c) => {
		const { incoming, outgoing } = c.env ?? {};
		if (incoming && (c.req.method === "GET" || c.req.method === "HEAD") &&
			await serveWeb(incoming, outgoing, options.webDistDir, c.get("decodedPath"))) {
			return RESPONSE_ALREADY_SENT;
		}
		return honoJson(c, 404, { error: "Not found" });
	});
	return app;
}
