import type { IncomingMessage, ServerResponse } from "node:http";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ifNoneMatchMatches } from "./http-helpers.js";

export interface StreamRangeFileOptions {
	size: number;
	etag: string;
	headers: Record<string, string | number>;
	/** Optional headers for 304 Not Modified responses (defaults to `headers`). */
	notModifiedHeaders?: Record<string, string | number>;
	/** Skip `If-None-Match` -> 304 checks (e.g. explicit attachment downloads). */
	ignoreIfNoneMatch?: boolean;
	head?: boolean;
	/** Create a readable stream for the inclusive byte range `[start, end]`. */
	createReadStream: (range: { start: number; end: number }) => Promise<Readable> | Readable;
	/**
	 * Optional handler for stream errors while the response socket is still open.
	 * When omitted, non-disconnect errors are rethrown to the caller.
	 */
	onStreamError?: (err: unknown) => void;
}

function normalizeHeader(raw: string | string[] | undefined): string {
	return (Array.isArray(raw) ? raw.join(", ") : raw ?? "").trim();
}

type ParsedRange =
	| { kind: "full" }
	| { kind: "partial"; start: number; end: number }
	| { kind: "unsatisfiable" };

function parseByteRange(rangeHeader: string, ifRangeHeader: string, etag: string, size: number): ParsedRange {
	if (!rangeHeader) return { kind: "full" };
	// RFC 9110 §13.1.5: if If-Range does not match the current ETag, ignore Range
	// and fall back to serving the complete representation (200) instead of a torn 206.
	if (ifRangeHeader && ifRangeHeader !== etag) {
		return { kind: "full" };
	}
	if (size <= 0) {
		return { kind: "unsatisfiable" };
	}
	const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
	if (!match || (!match[1] && !match[2])) {
		return { kind: "unsatisfiable" };
	}
	const hasStart = Boolean(match[1]);
	const hasEnd = Boolean(match[2]);
	const start = hasStart
		? Number.parseInt(match[1], 10)
		: Math.max(0, size - Number.parseInt(match[2], 10));
	const end = hasStart && hasEnd
		? Math.min(size - 1, Number.parseInt(match[2], 10))
		: size - 1;
	const validSuffix = hasStart || Number.parseInt(match[2], 10) > 0;
	if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= size || !validSuffix) {
		return { kind: "unsatisfiable" };
	}
	return { kind: "partial", start, end };
}

/**
 * Shared Node HTTP streaming file responder supporting RFC 9110 ETag/304,
 * `Range`/`If-Range` (206/416), `HEAD`, and backpressure-aware `pipeline()`.
 */
export async function streamRangeFile(
	req: Pick<IncomingMessage, "headers">,
	res: ServerResponse,
	options: StreamRangeFileOptions,
): Promise<void> {
	const baseHeaders: Record<string, string | number> = {
		...options.headers,
		ETag: options.etag,
		"Accept-Ranges": "bytes",
	};

	const ifNoneMatch = normalizeHeader(req.headers?.["if-none-match"]);
	if (!options.ignoreIfNoneMatch && ifNoneMatchMatches(ifNoneMatch, options.etag)) {
		res.writeHead(304, options.notModifiedHeaders ?? baseHeaders);
		res.end();
		return;
	}

	const rangeHeader = normalizeHeader(req.headers?.range);
	const ifRangeHeader = normalizeHeader(req.headers?.["if-range"]);
	const parsed = parseByteRange(rangeHeader, ifRangeHeader, options.etag, options.size);

	if (parsed.kind === "unsatisfiable") {
		// Always override Content-Length to 0 so keep-alive clients never hang waiting for a body.
		res.writeHead(416, {
			...baseHeaders,
			"Content-Length": 0,
			"Content-Range": `bytes */${options.size}`,
		});
		res.end();
		return;
	}

	let status = 200;
	let start = 0;
	let end = Math.max(0, options.size - 1);
	const responseHeaders: Record<string, string | number> = { ...baseHeaders };

	if (parsed.kind === "partial") {
		status = 206;
		start = parsed.start;
		end = parsed.end;
		responseHeaders["Content-Range"] = `bytes ${start}-${end}/${options.size}`;
		responseHeaders["Content-Length"] = end - start + 1;
	} else {
		responseHeaders["Content-Length"] = options.size;
	}

	if (options.head || options.size === 0) {
		res.writeHead(status, responseHeaders);
		res.end();
		return;
	}

	const stream = await options.createReadStream({ start, end });
	res.writeHead(status, responseHeaders);
	// pipeline closes the source stream when a viewer disconnects mid-transfer.
	await pipeline(stream, res).catch((err) => {
		if (res.destroyed) return;
		if (options.onStreamError) {
			options.onStreamError(err);
			return;
		}
		throw err;
	});
}
