import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, unlink } from "node:fs/promises";
import type { IncomingHttpHeaders, IncomingMessage as HttpReq, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { compile, type Schema, type Static, type Validator } from "@earendil-works/pi-schema";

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

export class InvalidJsonBodyError extends HttpError {
	constructor() {
		super(400, "Invalid JSON body");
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

/**
 * Raw binary upload cap (144 MiB, matching the decoded capacity of
 * `UPLOAD_MAX_BODY_BYTES` without Base64 inflation).
 */
export const UPLOAD_MAX_BINARY_BYTES = 144 * 1024 * 1024;

/**
 * Tighter upload caps for skill packages that are read into memory before
 * extraction/frontmatter parsing (separate from streaming generic file uploads).
 */
export const MAX_SKILL_MARKDOWN_BYTES = 2 * 1024 * 1024;
export const MAX_SKILL_ZIP_BYTES = 32 * 1024 * 1024;
export const MAX_SKILL_ZIP_BODY_BYTES = Math.ceil((MAX_SKILL_ZIP_BYTES * 4) / 3) + 1024 * 1024;

export function skillUploadMaxBytes(fileName: string): number {
	return fileName.trim().toLowerCase().endsWith(".zip") ? MAX_SKILL_ZIP_BYTES : MAX_SKILL_MARKDOWN_BYTES;
}

/**
 * Validate a Base64 payload without grouped regex repetition (which overflows
 * V8's stack on multi-megabyte Office exports).
 */
export function isValidBase64(value: string): boolean {
	if (value.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(value)) return false;
	const paddingStart = value.indexOf("=");
	return paddingStart === -1
		|| paddingStart === value.length - 1
		|| (paddingStart === value.length - 2 && value.endsWith("=="));
}

/**
 * RFC 9110 weak comparison for `If-None-Match` supporting comma-separated lists
 * and `*`.
 */
export function ifNoneMatchMatches(header: string | undefined, etag: string): boolean {
	if (!header) return false;
	const normalized = etag.startsWith("W/") ? etag.slice(2) : etag;
	return header.split(",").some((raw) => {
		const tag = raw.trim();
		if (!tag) return false;
		if (tag === "*") return true;
		return (tag.startsWith("W/") ? tag.slice(2) : tag) === normalized;
	});
}

/**
 * Minimal readable stream contract shared by Node `IncomingMessage` (production)
 * and Web-to-Node adapted streams (Fetch tests).
 */
export type RequestBodyStream = Readable & {
	headers: Pick<IncomingHttpHeaders, "content-length"> & Record<string, string | string[] | undefined>;
};

export interface StreamedTempFile {
	tempPath: string;
	size: number;
	sha256?: string;
	/** Idempotent cleanup that removes the temp file if it still exists. */
	cleanup: () => Promise<void>;
}

/**
 * Stream a raw HTTP request body directly to a temporary file on disk without
 * buffering the payload in V8/Node memory. Enforces `maxBytes` (rejecting with
 * `HttpError(413)`), optionally computes SHA-256 on the fly, and guarantees
 * temp-file cleanup on any error or client abort.
 */
export async function streamBodyToTempFile(
	req: RequestBodyStream,
	options?: {
		maxBytes?: number;
		computeSha256?: boolean;
		dir?: string;
		prefix?: string;
	},
): Promise<StreamedTempFile> {
	const maxBytes = options?.maxBytes ?? UPLOAD_MAX_BINARY_BYTES;
	const rawLength = req.headers["content-length"];
	const declared = Number.parseInt(Array.isArray(rawLength) ? rawLength[0] ?? "" : rawLength ?? "", 10);
	if (Number.isFinite(declared) && declared > maxBytes) {
		req.pause();
		throw new HttpError(413, `Request body too large (limit ${maxBytes} bytes)`);
	}

	const targetDir = options?.dir ?? tmpdir();
	if (options?.dir) {
		await mkdir(targetDir, { recursive: true });
	}
	const tempPath = join(targetDir, `${options?.prefix ?? "inno-upload-"}${randomUUID()}.tmp`);
	let cleaned = false;
	const cleanup = async (): Promise<void> => {
		if (cleaned) return;
		cleaned = true;
		try {
			await unlink(tempPath);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
				// Best-effort temp cleanup.
			}
		}
	};

	const hash = options?.computeSha256 ? createHash("sha256") : null;
	let received = 0;
	let aborted = false;

	const onAborted = () => {
		aborted = true;
		limiter.destroy(new HttpError(400, "Request aborted"));
	};
	req.once("aborted", onAborted);

	const limiter = new Transform({
		transform(chunk: Buffer, _encoding, callback) {
			const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			received += buf.length;
			if (received > maxBytes) {
				req.pause();
				callback(new HttpError(413, `Request body too large (limit ${maxBytes} bytes)`));
				return;
			}
			hash?.update(buf);
			callback(null, buf);
		},
	});

	const out = createWriteStream(tempPath, { flags: "wx", mode: 0o600 });
	try {
		await pipeline(req, limiter, out);
		if (aborted) {
			throw new HttpError(400, "Request aborted");
		}
		return {
			tempPath,
			size: received,
			...(hash ? { sha256: hash.digest("hex") } : {}),
			cleanup,
		};
	} catch (err) {
		await cleanup();
		if (err instanceof HttpError) throw err;
		if (aborted) throw new HttpError(400, "Request aborted");
		throw err;
	} finally {
		req.removeListener("aborted", onAborted);
	}
}

// Both Node IncomingMessage and Fetch-adapted streams satisfy this minimal surface.
type BodyStream = Pick<RequestBodyStream, "headers" | "on" | "removeListener" | "pause">;

export function readBody(req: BodyStream, options?: { maxBytes?: number }): Promise<unknown> {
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
				reject(new InvalidJsonBodyError());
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
		const rawLength = req.headers["content-length"];
		const declared = Number.parseInt(Array.isArray(rawLength) ? rawLength[0] ?? "" : rawLength ?? "", 10);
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

const compiledValidators = new WeakMap<object, Validator<unknown>>();

function getValidator<T extends Schema>(schema: T): Validator<Static<T>> {
	let validator = compiledValidators.get(schema);
	if (!validator) {
		validator = compile(schema);
		compiledValidators.set(schema, validator);
	}
	return validator as Validator<Static<T>>;
}

/**
 * Parse a JSON request body and validate it against a `@earendil-works/pi-schema` schema.
 * Compiled validators are cached per schema object and throw `HttpError(400)` with a
 * readable field pointer when validation fails.
 */
export async function readValidatedBody<T extends Schema>(
	req: BodyStream,
	schema: T,
	options?: { maxBytes?: number },
): Promise<Static<T>> {
	return validateBody(await readBody(req, options), schema);
}

export function validateBody<T extends Schema>(raw: unknown, schema: T): Static<T> {
	const result = getValidator(schema).validate(raw);
	if (!result.ok) {
		const first = result.errors[0];
		const path = first?.path ? ` (${first.path})` : "";
		const detail = first?.message ?? "Request body failed schema validation";
		throw new HttpError(400, `Invalid request body${path}: ${detail}`);
	}
	return result.value;
}

function json(res: ServerResponse, status: number, data: unknown): void {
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
 * Send a JSON error response when rejecting a raw binary upload *before*
 * draining its request stream. Pauses `req` and signals `Connection: close`
 * when the body has not been fully consumed so unread bytes cannot corrupt
 * HTTP/1.1 keep-alive connection reuse.
 */
export function rejectBinaryUpload(
	req: HttpReq,
	res: ServerResponse,
	status: number,
	data: unknown,
): void {
	if (!req.complete) {
		req.pause();
		res.setHeader?.("Connection", "close");
	}
	json(res, status, data);
}
