import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiFetch, streamSSEGet } from "./client.js";

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("api/client", () => {
	it("merges caller headers with default Content-Type instead of overwriting it", async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } }),
		);
		vi.stubGlobal("fetch", fetchMock);

		await apiFetch("/api/test", {
			method: "POST",
			headers: { "X-Custom": "1" },
			body: JSON.stringify({ a: 1 }),
		});

		const init = fetchMock.mock.calls[0]![1] as RequestInit;
		const headers = new Headers(init.headers);
		expect(headers.get("Content-Type")).toBe("application/json");
		expect(headers.get("X-Custom")).toBe("1");
	});

	it("preserves plain-text error messages and handles empty 200 bodies", async () => {
		vi.stubGlobal("fetch", vi.fn().mockImplementation(() => Promise.resolve(new Response("Bad Gateway Upstream", { status: 502 }))));
		await expect(apiFetch("/api/fail")).rejects.toThrow(ApiError);
		await expect(apiFetch("/api/fail")).rejects.toThrow(/Bad Gateway Upstream/);

		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 200 })));
		await expect(apiFetch("/api/empty")).resolves.toBeUndefined();
	});

	it("handles pre-aborted signals, no-space data: frames, and trailing line without newline in SSE", async () => {
		const encoder = new TextEncoder();
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode('data:{"a":1}\n'));
				controller.enqueue(encoder.encode('data: {"a":2}'));
				controller.close();
			},
		});
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream, { status: 200 })));

		const events: Array<{ a: number }> = [];
		for await (const ev of streamSSEGet<{ a: number }>("/api/stream")) {
			events.push(ev);
		}
		expect(events).toEqual([{ a: 1 }, { a: 2 }]);

		// Pre-aborted signal returns immediately without hanging.
		const ac = new AbortController();
		ac.abort();
		const preAborted: unknown[] = [];
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(new ReadableStream({ start() {} }), { status: 200 })));
		for await (const ev of streamSSEGet("/api/stream", ac.signal)) {
			preAborted.push(ev);
		}
		expect(preAborted).toEqual([]);
	});
});
