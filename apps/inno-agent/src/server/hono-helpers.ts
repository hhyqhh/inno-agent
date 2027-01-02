import type { HttpBindings } from "@hono/node-server";
import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import { Readable } from "node:stream";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Schema } from "@earendil-works/pi-schema";
import { createLogger } from "../logger.js";
import { ContainedFileEscapeError } from "../utils/path-safety.js";
import { HttpError, InvalidJsonBodyError, readBody, readValidatedBody, validateBody, rejectBinaryUpload, type RequestBodyStream } from "./http-helpers.js";
import { JsonObjectSchema } from "./route-schemas.js";

const log = createLogger("http");
type HttpEnv = {
	Bindings: HttpBindings;
	Variables: {
		decodedPath: string;
		ensureAgentReady?: () => Promise<void>;
		apiTokenConfigured?: boolean;
		bodyConsumed?: boolean;
	};
};
export type HttpApp = Hono<HttpEnv>;
export type HttpContext = Context<HttpEnv>;
export type HttpMiddleware = MiddlewareHandler<HttpEnv>;

/**
 * Route-level middleware that waits for Agent runtime initialization before
 * dispatching. Attaching it directly to each route definition eliminates the
 * separate prefix/regex table that could drift from Hono registrations.
 *
 * Missing `ensureAgentReady` fails closed with 500 so production miswiring
 * surfaces immediately; unit tests inject a stub via `routeTestApp()`.
 */
export const requireAgent: HttpMiddleware = async (c, next) => {
	const ensureAgentReady = c.get("ensureAgentReady");
	if (!ensureAgentReady) {
		log.error("requireAgent missing bootstrap dependency");
		throw new HttpError(500, "Internal server error");
	}
	await ensureAgentReady();
	if (c.env?.outgoing.destroyed) {
		return RESPONSE_ALREADY_SENT;
	}
	await next();
};

export function honoJson(c: HttpContext, status: number, data: unknown) {
	// Fetch forbids non-null bodies for 204 No Content responses.
	if (status === 204) {
		return c.body(null, 204, {
			"X-Content-Type-Options": "nosniff",
			"Cache-Control": "no-store",
		});
	}
	const body = data === null ? "" : JSON.stringify(data);
	return c.body(body, status as ContentfulStatusCode, {
		"Content-Type": "application/json; charset=utf-8",
		"Content-Length": String(Buffer.byteLength(body)),
		"X-Content-Type-Options": "nosniff",
		"Cache-Control": "no-store",
	});
}

/**
 * Single adapter from Hono Context to a Node `RequestBodyStream`.
 *
 * - Production (Node server): returns `c.env.incoming` directly so native
 *   backpressure, `pause()`, and `aborted` semantics remain intact.
 * - Tests (Fetch `app.request()`): adapts `c.req.raw.body` once via `Readable.fromWeb`.
 * - Guarded against duplicate consumption within the same request context.
 */
export function requestBodyStream(c: HttpContext): RequestBodyStream {
	if (c.get("bodyConsumed")) {
		throw new Error("Request body stream has already been consumed");
	}
	c.set("bodyConsumed", true);
	if (c.env?.incoming) {
		return c.env.incoming;
	}
	const readable = c.req.raw.body
		? Readable.fromWeb(c.req.raw.body as unknown as NodeWebReadableStream)
		: Readable.from([]);
	return Object.assign(readable, {
		headers: { "content-length": c.req.header("content-length") },
	});
}

export function isBinaryUpload(c: HttpContext): boolean {
	const contentType = c.req.header("content-type");
	if (!contentType) return false;
	return contentType.split(";")[0].trim().toLowerCase() === "application/octet-stream";
}

export function rejectEarlyUpload(c: HttpContext, status: number, data: unknown) {
	if (c.env?.incoming && c.env?.outgoing) {
		rejectBinaryUpload(c.env.incoming, c.env.outgoing, status, data);
		return RESPONSE_ALREADY_SENT;
	}
	c.header("Connection", "close");
	return honoJson(c, status, data);
}

export function parseHonoJsonBody(c: HttpContext, options?: { maxBytes?: number }) {
	return readBody(requestBodyStream(c), options);
}

/** These legacy endpoints accept missing or malformed JSON as empty options.
 * Validate the parsed value separately so an explicit null never takes that path. */
export async function parseOptionalObjectBody(c: HttpContext) {
	const raw = await parseHonoJsonBody(c).catch((err: unknown) => {
		if (err instanceof InvalidJsonBodyError) return {};
		throw err;
	});
	return validateBody(raw, JsonObjectSchema);
}

export function parseHonoValidatedBody<T extends Schema>(c: HttpContext, schema: T, options?: { maxBytes?: number }) {
	return readValidatedBody(requestBodyStream(c), schema, options);
}

function honoError(err: Error, c: HttpContext) {
	const res = c.env?.outgoing;
	if (res?.headersSent || res?.destroyed) {
		if (!res.destroyed && !res.writableEnded) res.end();
		return RESPONSE_ALREADY_SENT;
	}
	if (err instanceof ContainedFileEscapeError) {
		log.warn({ err }, "blocked TOCTOU path containment escape");
		return honoJson(c, 403, { error: "Path outside allowed directory" });
	}
	if (err instanceof HttpError) {
		if (err.statusCode === 413) {
			c.env?.incoming.pause();
			c.header("Connection", "close");
		}
		return honoJson(c, err.statusCode, { error: err.message });
	}
	log.error({ err }, "unhandled error in HTTP handler");
	return honoJson(c, 500, { error: "Internal server error" });
}

export function createRouter(): HttpApp {
	// Match encoded segments exactly like the legacy dispatcher. Hono otherwise
	// decodes literals before matching and silently tolerates malformed escapes.
	const app = new Hono<HttpEnv>({ getPath: (request) => new URL(request.url).pathname });
	app.onError(honoError);
	app.use("*", async (c, next) => {
		const path = c.req.path;
		const rawPath = c.env?.incoming.url?.split("?", 1)[0] ?? path;
		let decoded: string;
		try {
			decoded = decodeURIComponent(path);
		} catch {
			throw new HttpError(400, "Malformed URL encoding");
		}
		// Reject aliases before probes, auth or dispatch can interpret them differently.
		if (rawPath !== path || decoded.startsWith("//") || decoded.includes("\\") ||
			(decoded.startsWith("/api/") && !path.startsWith("/api/"))) {
			throw new HttpError(400, "Invalid request path");
		}
		c.set("decodedPath", decoded);
		await next();
	});
	return app;
}
