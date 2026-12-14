import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import type { Static, TSchema } from "typebox";
import { Value } from "typebox/value";

/**
 * Shared HTTP helpers for the server route domains.
 * Extracted verbatim from server.ts during the P2 route split — behavior
 * unchanged. Route modules under server/routes/ import from here instead of
 * re-defining their own copies.
 */

/**
 * Error carrying a client-facing HTTP status code. The server catch-all
 * honours `statusCode`/`message` instead of collapsing to a bare 500.
 */
export class HttpError extends Error {
	readonly statusCode: number;
	constructor(statusCode: number, message: string) {
		super(message);
		this.name = "HttpError";
		this.statusCode = statusCode;
	}
}

/**
 * Default request body cap (32 MB). Chat messages carry base64-encoded
 * images and skill/L2 uploads carry base64-encoded archives, so the limit
 * must be generous — but unbounded accumulation lets any client exhaust
 * server memory with a single oversized POST.
 */
export const DEFAULT_MAX_BODY_BYTES = 32 * 1024 * 1024;

/**
 * Raised cap for the base64 upload endpoints (skill zip upload, L2 raw
 * document upload). Base64 inflates the payload by 4/3, so 192 MB on the
 * wire covers source files up to ~128 MB — large PDFs/Office docs are
 * legitimate inputs there, unlike on the chat/CRUD endpoints.
 */
export const UPLOAD_MAX_BODY_BYTES = 192 * 1024 * 1024;

export function readBody(req: HttpReq, options?: { maxBytes?: number }): Promise<unknown> {
	const maxBytes = options?.maxBytes ?? DEFAULT_MAX_BODY_BYTES;
	return new Promise((resolve, reject) => {
		let settled = false;
		const chunks: Buffer[] = [];
		let received = 0;

		const cleanup = (): void => {
			req.removeListener("data", onData);
			req.removeListener("end", onEnd);
			req.removeListener("error", onError);
			req.removeListener("aborted", onAborted);
		};

		// Stop consuming without destroying the socket: the catch-all still
		// needs to write the 413 response on this connection. The response is
		// sent with `Connection: close` and the socket is torn down after the
		// response flushes (an unconsumed body makes keep-alive unsafe).
		const tooLarge = (): void => {
			if (settled) return;
			settled = true;
			cleanup();
			req.pause();
			reject(new HttpError(413, `Request body too large (limit ${maxBytes} bytes)`));
		};

		const onData = (chunk: Buffer): void => {
			received += chunk.length;
			if (received > maxBytes) {
				tooLarge();
				return;
			}
			chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
		};

		const onEnd = (): void => {
			if (settled) return;
			settled = true;
			cleanup();
			try {
				const data = chunks.length > 0 ? Buffer.concat(chunks).toString("utf-8") : "";
				resolve(data ? JSON.parse(data) : {});
			} catch {
				reject(new HttpError(400, "Invalid JSON body"));
			}
		};

		const onError = (err: unknown): void => {
			if (settled) return;
			settled = true;
			cleanup();
			reject(err);
		};

		const onAborted = (): void => {
			if (settled) return;
			settled = true;
			cleanup();
			reject(new HttpError(400, "Request aborted"));
		};

		// Reject early when the declared size already exceeds the cap.
		const declared = Number.parseInt(req.headers["content-length"] ?? "", 10);
		if (Number.isFinite(declared) && declared > maxBytes) {
			tooLarge();
			return;
		}

		req.on("data", onData);
		req.on("end", onEnd);
		req.on("error", onError);
		req.on("aborted", onAborted);
	});
}

/**
 * Parse a JSON request body and validate it against a TypeBox schema.
 * Throws `HttpError(400)` with a readable field pointer when validation fails.
 */
export async function readValidatedBody<T extends TSchema>(
	req: HttpReq,
	schema: T,
	options?: { maxBytes?: number },
): Promise<Static<T>> {
	const raw = await readBody(req, options);
	if (!Value.Check(schema, raw)) {
		const errors = [...Value.Errors(schema, raw)];
		const first = errors[0];
		const path = first?.instancePath ? ` (${first.instancePath})` : "";
		const detail = first?.message ?? "Request body failed schema validation";
		throw new HttpError(400, `Invalid request body${path}: ${detail}`);
	}
	return raw as Static<T>;
}

export function json(res: ServerResponse, status: number, data: unknown): void {
	const body = data !== null ? JSON.stringify(data) : "";
	res.writeHead(status, {
		"Content-Type": "application/json; charset=utf-8",
		"Content-Length": Buffer.byteLength(body),
		"X-Content-Type-Options": "nosniff",
		"Cache-Control": "no-store",
	});
	res.end(body);
}

/**
 * Simple route matching with :param support.
 * Returns params object or null if no match.
 */
export function matchRoute(
	method: string,
	reqMethod: string,
	reqUrl: string,
	pattern: string,
): Record<string, string> | null {
	if (reqMethod !== method) return null;
	const url = reqUrl.split("?")[0];
	const patternParts = pattern.split("/");
	const urlParts = url.split("/");
	if (patternParts.length !== urlParts.length) return null;

	const params: Record<string, string> = {};
	for (let i = 0; i < patternParts.length; i++) {
		if (patternParts[i].startsWith(":")) {
			try {
				params[patternParts[i].slice(1)] = decodeURIComponent(urlParts[i]);
			} catch {
				throw new HttpError(400, "Malformed URL encoding");
			}
		} else if (patternParts[i] !== urlParts[i]) {
			return null;
		}
	}
	return params;
}
