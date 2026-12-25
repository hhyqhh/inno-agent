import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import { flushAllLoggers } from "../logger.js";
import { renderPrometheus } from "../utils/metrics.js";
import type { ServerApp } from "../server-app.js";
import type { ConfigStore } from "./config-store.js";
import { buildDiagnosticsBundle } from "./diagnostics-bundle.js";
import { createRouter, honoJson, parseHonoJsonBody, type HttpApp } from "./hono-helpers.js";
import { HttpError } from "./http-helpers.js";
import { validateApiToken, validateHttpRequestSecurity } from "./http-security.js";
import { requiresAgent } from "./route-dispatch.js";
import { serveWeb } from "./static-serve.js";

interface HttpAppOptions extends Pick<ServerApp, "getReadiness" | "getDiagnostics" | "ensureBootstrapped" | "ensureAgentReady" | "loopbackOnly"> {
	apiToken?: string;
	logDir: string;
	webDistDir: string;
	getConfig: ConfigStore["get"];
	registerRoutes: (app: HttpApp) => void;
}

const HEAD_API_PATHS = new Set([
	"/api/workspace/raw",
	"/api/workspace/download-folder",
	"/api/workspace/word-preview",
]);

export function createHttpApp(options: HttpAppOptions): HttpApp {
	const app = createRouter();

	app.use("*", async (c, next) => {
		const { method, path } = c.req;
		if (method === "GET" && (path === "/health" || path === "/healthz")) {
			return honoJson(c, 200, { status: "ok" });
		}
		const req = c.env?.incoming ?? {
			url: c.req.url,
			headers: { ...c.req.header(), host: c.req.header("host") ?? new URL(c.req.url).host },
		};
		const security = validateHttpRequestSecurity(req, options);
		if (!security.ok) return honoJson(c, security.statusCode ?? 403, { error: security.error ?? "Forbidden" });

		if (method === "GET" && path === "/readyz") {
			const snapshot = options.getReadiness(c.req.query("strict") === "1");
			return honoJson(c, snapshot.ready ? 200 : 503, snapshot);
		}
		if (method === "GET" && path === "/api/health") return honoJson(c, 200, { status: "ok" });
		if (path.startsWith("/api/")) {
			const auth = validateApiToken(req, options.apiToken);
			if (!auth.ok) return honoJson(c, auth.statusCode ?? 401, { error: auth.error ?? "Unauthorized" });

			if (method === "GET" && path === "/api/diagnostics") {
				if (c.req.query("format") === "prometheus") {
					return c.body(renderPrometheus(), 200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" });
				}
				return honoJson(c, 200, options.getDiagnostics());
			}
			if ((method === "GET" || method === "POST") && path === "/api/diagnostics/bundle") {
				const days = Number.parseInt(c.req.query("days") ?? "", 10);
				let clientLogs: unknown[] | undefined;
				if (method === "POST") {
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
					logDir: options.logDir, diagnostics: options.getDiagnostics(), config: options.getConfig(),
					clientLogs, days: Number.isFinite(days) ? days : undefined,
				});
				return c.body(jsonText, 200, {
					"Content-Type": "application/json; charset=utf-8",
					"Content-Disposition": `attachment; filename="${fileName}"`,
					"Cache-Control": "no-store",
				});
			}
			await options.ensureBootstrapped();
			if (c.env?.outgoing.destroyed) return RESPONSE_ALREADY_SENT;
			if (requiresAgent(method, path)) await options.ensureAgentReady();
			if (c.env?.outgoing.destroyed) return RESPONSE_ALREADY_SENT;
		}
		// Hono automatically matches HEAD against GET. Only explicit preview routes
		// and static files opt into HEAD; never execute business GET handlers on HEAD.
		if (method === "HEAD" && path.startsWith("/api/") && !HEAD_API_PATHS.has(path)) {
			return honoJson(c, 404, { error: "Not found" });
		}
		await next();
	});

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
