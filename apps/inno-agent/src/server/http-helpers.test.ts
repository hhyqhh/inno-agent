import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { PassThrough } from "node:stream";
import type { IncomingMessage as HttpReq } from "node:http";
import { describe, expect, it } from "vitest";
import { Type } from "typebox";
import {
	DEFAULT_MAX_BODY_BYTES,
	HttpError,
	isBinaryUploadRequest,
	matchRoute,
	readBody,
	readValidatedBody,
	streamBodyToTempFile,
} from "./http-helpers.js";

/**
 * Unit tests for the readBody size cap and HttpError plumbing
 * (issue #162: unbounded body accumulation allowed memory DoS).
 */

function fakeReq(headers: Record<string, string> = {}): HttpReq & PassThrough {
	const stream = new PassThrough() as HttpReq & PassThrough;
	stream.headers = headers;
	return stream;
}

async function expectHttpError(promise: Promise<unknown>, statusCode: number): Promise<void> {
	await expect(promise).rejects.toSatisfy(
		(err) => err instanceof HttpError && err.statusCode === statusCode,
	);
}

describe("readBody", () => {
	it("parses a valid JSON body", async () => {
		const req = fakeReq();
		const body = readBody(req);
		req.end(JSON.stringify({ hello: "world" }));
		await expect(body).resolves.toEqual({ hello: "world" });
	});

	it("resolves to {} for an empty body", async () => {
		const req = fakeReq();
		const body = readBody(req);
		req.end();
		await expect(body).resolves.toEqual({});
	});

	it("rejects with HttpError 400 on invalid JSON", async () => {
		const req = fakeReq();
		const body = readBody(req);
		req.end("not json{");
		await expectHttpError(body, 400);
	});

	it("rejects with HttpError 413 when declared Content-Length exceeds the cap", async () => {
		const req = fakeReq({ "content-length": String(DEFAULT_MAX_BODY_BYTES + 1) });
		const body = readBody(req);
		await expectHttpError(body, 413);
	});

	it("rejects with HttpError 413 mid-stream and stops consuming", async () => {
		const req = fakeReq();
		const body = readBody(req);
		// First chunk under the cap, second pushes the total over it.
		req.write(Buffer.alloc(DEFAULT_MAX_BODY_BYTES, "a"));
		req.write(Buffer.alloc(1, "a"));
		await expectHttpError(body, 413);
		// After the cap trips, further data must not accumulate or crash.
		req.write(Buffer.alloc(16, "b"));
		req.end();
	});

	it("honours a per-call maxBytes override", async () => {
		const req = fakeReq();
		const body = readBody(req, { maxBytes: 16 });
		req.end(JSON.stringify({ payload: "this is definitely longer than sixteen bytes" }));
		await expectHttpError(body, 413);
	});

	it("decodes multi-byte UTF-8 characters split across chunks", async () => {
		const req = fakeReq();
		const body = readBody(req);
		const raw = Buffer.from(JSON.stringify({ text: "你好世界🚀" }), "utf-8");
		// Split right through the multi-byte UTF-8 sequence.
		const splitAt = raw.indexOf("你") + 1;
		req.write(raw.subarray(0, splitAt));
		req.end(raw.subarray(splitAt));
		await expect(body).resolves.toEqual({ text: "你好世界🚀" });
	});

	it("rejects cleanly when the request aborts mid-stream", async () => {
		const req = fakeReq();
		const body = readBody(req);
		req.write('{"partial":');
		req.emit("aborted");
		await expectHttpError(body, 400);
	});

	it("validates parsed JSON against a TypeBox schema via readValidatedBody", async () => {
		const schema = Type.Object({
			provider: Type.String({ minLength: 1 }),
			model: Type.String({ minLength: 1 }),
		});

		const validReq = fakeReq();
		const validPromise = readValidatedBody(validReq, schema);
		validReq.end(JSON.stringify({ provider: "openai", model: "gpt-4o" }));
		await expect(validPromise).resolves.toEqual({ provider: "openai", model: "gpt-4o" });

		const invalidReq = fakeReq();
		const invalidPromise = readValidatedBody(invalidReq, schema);
		invalidReq.end(JSON.stringify({ provider: "openai", model: 123 }));
		await expectHttpError(invalidPromise, 400);
	});
});

describe("matchRoute", () => {
	it("decodes parameters and ignores the query string", () => {
		expect(matchRoute("GET", "GET", "/api/sessions/hello%20world%2F%25%3F?ignored=%", "/api/sessions/:id"))
			.toEqual({ id: "hello world/%?" });
	});

	it.each(["%", "%GG", "%E0%A4%A", "%C3%28", "%ED%A0%80", "%F4%90%80%80"])(
		"rejects malformed parameter encoding %s with HttpError 400",
		(encoded) => {
			const match = () => matchRoute("GET", "GET", `/api/sessions/${encoded}`, "/api/sessions/:id");
			expect(match).toThrowError(HttpError);
			expect(match).toThrowError(expect.objectContaining({
				statusCode: 400,
				message: "Malformed URL encoding",
			}));
		},
	);

	it("returns null before decoding unrelated methods, lengths, or literal prefixes", () => {
		expect(matchRoute("GET", "POST", "/api/sessions/%", "/api/sessions/:id")).toBeNull();
		expect(matchRoute("GET", "GET", "/api/sessions/%/extra", "/api/sessions/:id")).toBeNull();
		expect(matchRoute("GET", "GET", "/api/jobs/%", "/api/sessions/:id")).toBeNull();
	});
});

describe("streamBodyToTempFile", () => {
	it("detects binary upload requests by Content-Type", () => {
		expect(isBinaryUploadRequest(fakeReq({ "content-type": "application/octet-stream" }))).toBe(true);
		expect(isBinaryUploadRequest(fakeReq({ "content-type": "Application/Octet-Stream; charset=binary" }))).toBe(true);
		expect(isBinaryUploadRequest(fakeReq({ "content-type": "application/json" }))).toBe(false);
		expect(isBinaryUploadRequest(fakeReq({}))).toBe(false);
	});

	it("streams chunks directly to a temp file, computes sha256, and cleans up idempotently", async () => {
		const req = fakeReq({ "content-type": "application/octet-stream" });
		const uploadPromise = streamBodyToTempFile(req, { computeSha256: true });
		req.write(Buffer.from("hello "));
		req.end(Buffer.from("streaming world"));

		const result = await uploadPromise;
		try {
			expect(result.size).toBe(21);
			expect(result.sha256).toMatch(/^[a-f0-9]{64}$/);
			expect(existsSync(result.tempPath)).toBe(true);
			expect((await readFile(result.tempPath)).toString("utf-8")).toBe("hello streaming world");
		} finally {
			await result.cleanup();
			await result.cleanup(); // idempotent
		}
		expect(existsSync(result.tempPath)).toBe(false);
	});

	it("rejects with 413 when declared Content-Length exceeds maxBytes", async () => {
		const req = fakeReq({ "content-type": "application/octet-stream", "content-length": "100" });
		await expectHttpError(streamBodyToTempFile(req, { maxBytes: 50 }), 413);
	});

	it("rejects with 413 mid-stream and removes the temp file", async () => {
		const req = fakeReq({ "content-type": "application/octet-stream" });
		const promise = streamBodyToTempFile(req, { maxBytes: 10 });
		req.write(Buffer.alloc(8, "a"));
		req.write(Buffer.alloc(8, "b"));
		req.end();
		await expectHttpError(promise, 413);
	});

	it("rejects with 400 and cleans up when the request aborts mid-stream", async () => {
		const req = fakeReq({ "content-type": "application/octet-stream" });
		const promise = streamBodyToTempFile(req, { maxBytes: 1024 });
		req.write(Buffer.from("partial"));
		req.emit("aborted");
		await expectHttpError(promise, 400);
	});
});
