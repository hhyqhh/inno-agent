import type { HttpBindings } from "@hono/node-server";
import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { TSchema } from "typebox";
import { createLogger } from "../logger.js";
import { ContainedFileEscapeError } from "../utils/path-safety.js";
import { HttpError, readBody, readValidatedBody, rejectBinaryUpload } from "./http-helpers.js";

const log = createLogger("http");
type HttpEnv = { Bindings: HttpBindings; Variables: { decodedPath: string } };
export type HttpApp = Hono<HttpEnv>;
export type HttpContext = Context<HttpEnv>;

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

function bodyStream(c: HttpContext) {
	// Only called by the matched endpoint. Never disturb the legacy upload stream.
	return c.env?.incoming ?? Object.assign(Readable.from(c.req.raw.body ?? []), {
		headers: { "content-length": c.req.header("content-length") },
	});
}

export function isBinaryUpload(c: HttpContext): boolean {
	const contentType = c.req.header("content-type");
	if (!contentType) return false;
	return contentType.split(";")[0].trim().toLowerCase() === "application/octet-stream";
}

export function binaryBodyStream(c: HttpContext): IncomingMessage {
	// Keep the real IncomingMessage in production so pause/backpressure stay intact.
	return bodyStream(c) as unknown as IncomingMessage;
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
	return readBody(bodyStream(c), options);
}

export function parseHonoValidatedBody<T extends TSchema>(c: HttpContext, schema: T, options?: { maxBytes?: number }) {
	return readValidatedBody(bodyStream(c), schema, options);
}

export function honoError(err: Error, c: HttpContext) {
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
