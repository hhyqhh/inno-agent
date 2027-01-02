import { open, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { streamRangeFile } from "./file-response.js";

describe("streamRangeFile", () => {
	let dir: string;
	let server: Server;
	let baseUrl: string;
	const payload = "0123456789abcdef";

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "inno-file-response-"));
		await writeFile(join(dir, "sample.txt"), payload);
		await writeFile(join(dir, "empty.txt"), "");
	});

	afterEach(async () => {
		if (server) {
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
		await rm(dir, { recursive: true, force: true });
	});

	async function startServer(fileName: string, opts?: { ignoreIfNoneMatch?: boolean; onOpen?: () => void }) {
		const filePath = join(dir, fileName);
		const size = fileName === "empty.txt" ? 0 : payload.length;
		server = createServer((req, res) => {
			void streamRangeFile(req, res, {
				size,
				etag: '"etag-v1"',
				headers: {
					"Content-Type": "text/plain; charset=utf-8",
					"Cache-Control": "no-cache",
				},
				ignoreIfNoneMatch: opts?.ignoreIfNoneMatch,
				head: req.method === "HEAD",
				createReadStream: async ({ start, end }) => {
					opts?.onOpen?.();
					const handle = await open(filePath, "r");
					return handle.createReadStream({ start, end, autoClose: true });
				},
			});
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
	}

	it("handles full GET, HEAD without reading disk, ETag 304, and ignoreIfNoneMatch", async () => {
		const onOpen = vi.fn();
		await startServer("sample.txt", { onOpen });

		const head = await fetch(baseUrl, { method: "HEAD" });
		expect(head.status).toBe(200);
		expect(head.headers.get("content-length")).toBe(String(payload.length));
		expect(head.headers.get("accept-ranges")).toBe("bytes");
		expect(await head.text()).toBe("");
		expect(onOpen).not.toHaveBeenCalled();

		const notModified = await fetch(baseUrl, { headers: { "If-None-Match": 'W/"other", W/"etag-v1"' } });
		expect(notModified.status).toBe(304);
		expect(onOpen).not.toHaveBeenCalled();

		const full = await fetch(baseUrl);
		expect(full.status).toBe(200);
		expect(await full.text()).toBe(payload);
		expect(onOpen).toHaveBeenCalledTimes(1);
	});

	it("serves 206 partial ranges, honours If-Range, and resets Content-Length to 0 on 416", async () => {
		await startServer("sample.txt");

		const matchingIfRange = await fetch(baseUrl, {
			headers: { Range: "bytes=2-5", "If-Range": '"etag-v1"' },
		});
		expect(matchingIfRange.status).toBe(206);
		expect(matchingIfRange.headers.get("content-range")).toBe(`bytes 2-5/${payload.length}`);
		expect(matchingIfRange.headers.get("content-length")).toBe("4");
		expect(await matchingIfRange.text()).toBe("2345");

		const staleIfRange = await fetch(baseUrl, {
			headers: { Range: "bytes=2-5", "If-Range": '"etag-v0"' },
		});
		expect(staleIfRange.status).toBe(200);
		expect(await staleIfRange.text()).toBe(payload);

		const badRange = await fetch(baseUrl, { headers: { Range: "bytes=999-" } });
		expect(badRange.status).toBe(416);
		expect(badRange.headers.get("content-length")).toBe("0");
		expect(badRange.headers.get("content-range")).toBe(`bytes */${payload.length}`);
		expect(await badRange.text()).toBe("");
	});

	it("serves empty files cleanly for GET (200) and Range (416) without opening a stream", async () => {
		const onOpen = vi.fn();
		await startServer("empty.txt", { onOpen });

		const full = await fetch(baseUrl);
		expect(full.status).toBe(200);
		expect(full.headers.get("content-length")).toBe("0");
		expect(await full.text()).toBe("");

		const ranged = await fetch(baseUrl, { headers: { Range: "bytes=0-0" } });
		expect(ranged.status).toBe(416);
		expect(ranged.headers.get("content-length")).toBe("0");
		expect(ranged.headers.get("content-range")).toBe("bytes */0");
		expect(onOpen).not.toHaveBeenCalled();
	});
});
