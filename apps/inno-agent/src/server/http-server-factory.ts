import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { getRequestListener } from "@hono/node-server";
import type { WebSocketServer } from "ws";
import { getLogContext, logger, runWithLogContext } from "../logger.js";
import { incCounter, observeMs, telemetry } from "../telemetry/local-telemetry.js";
import type { HttpApp } from "./hono-helpers.js";

const WEBSOCKET_DRAIN_TIMEOUT_MS = 250;

export async function closeWebSocketServer(wss: WebSocketServer): Promise<void> {
	for (const client of wss.clients) {
		// server.close() does not converge upgraded WebSockets; send a Going Away
		// frame with a short drain window, then terminate remaining sockets.
		try {
			client.close(1001, "Server shutting down");
		} catch { /* best effort */ }
	}
	const deadline = Date.now() + WEBSOCKET_DRAIN_TIMEOUT_MS;
	while (wss.clients.size > 0 && Date.now() < deadline) {
		await new Promise<void>((resolve) => setTimeout(resolve, 10));
	}
	for (const client of wss.clients) {
		try {
			client.terminate();
		} catch { /* best effort */ }
	}
	await new Promise<void>((resolve) => wss.close(() => resolve()));
}

/**
 * Wrap the Hono `HttpApp` in a Node HTTP server with correlation `x-request-id`,
 * OpenTelemetry API spans, structured access logs, and hardened socket timeouts.
 */
export function createInstrumentedHttpServer(httpApp: HttpApp): Server {
	// The adapter defaults to patching global fetch constructors, also used by the Agent SDK.
	const listener = getRequestListener(httpApp.fetch, { overrideGlobalObjects: false });
	const server = createServer((req, res) => {
		const startedAt = performance.now();
		const requestId = randomUUID();
		return runWithLogContext({ requestId }, () => {
			res.setHeader("x-request-id", requestId);
			const url = req.url ?? "/";
			const method = req.method ?? "GET";
			const path = url.split("?", 1)[0];
			const isProbe = path === "/health" || path === "/healthz" || path === "/readyz" || path === "/api/health";
			const isApi = path.startsWith("/api/") && !isProbe;
			const logLevel = isApi ? "info" : "debug";

			const handleRequest = async (setSpanStatus?: (statusCode: number) => void) => {
				// Capture active context (including traceId/spanId) so response finish/close
				// listeners inherit the same correlation fields despite EventEmitter detachment.
				const activeCtx = getLogContext() ?? { requestId };
				res.once("error", (err) => {
					runWithLogContext(activeCtx, () => logger.debug({ err, requestId }, "HTTP response stream error"));
				});
				let accessLogged = false;
				const logAccess = () => {
					if (accessLogged) return;
					accessLogged = true;
					const durationMs = performance.now() - startedAt;
					setSpanStatus?.(res.statusCode);
					if (isApi) {
						incCounter("inno_http_api_requests_total");
						observeMs("inno_http_api_duration_ms", durationMs);
						if (res.statusCode >= 500) {
							incCounter("inno_http_api_errors_total");
						}
					}
					runWithLogContext(activeCtx, () => {
						logger[logLevel]({
							method,
							path,
							statusCode: res.statusCode,
							durationMs: Math.round(durationMs),
							requestId,
							outcome: res.writableFinished ? "finished" : "disconnected",
						}, "HTTP request");
					});
				};
				res.once("finish", logAccess);
				res.once("close", logAccess);

				await listener(req, res);
				setSpanStatus?.(res.statusCode);
			};

			if (!isApi) {
				return handleRequest();
			}
			return telemetry.startSpan(
				{ name: "http.request", attributes: { method, path } },
				(span) => handleRequest((statusCode) => {
					span.setAttributes({ status: statusCode });
					if (statusCode >= 500) {
						span.setStatus({ status: "error", error: { name: "HttpError", message: `HTTP ${statusCode}` } });
					}
				}),
			);
		});
	});

	server.headersTimeout = 30_000;
	server.keepAliveTimeout = 65_000;
	return server;
}
