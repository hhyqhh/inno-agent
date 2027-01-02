import { afterEach, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it("returns out-of-order worker results to the right font without detaching cached bytes", async () => {
	const send = vi.fn();
	let receive!: (event: { data: unknown }) => void;
	vi.stubGlobal("Worker", class {
		postMessage = send;
		set onmessage(fn: typeof receive) { receive = fn; }
	});
	const { prepareWordFont } = await import("./word-font-source.js");
	const bytes = new Uint8Array(1024 * 1024);
	const request = { family: "SimSun", weight: 400, style: "normal" } as const;
	const first = prepareWordFont(bytes, request, "a");
	const second = prepareWordFont(bytes, request, "b");
	expect(send.mock.calls[0][1][0]).not.toBe(bytes.buffer);
	for (const [job] of [...send.mock.calls].reverse()) receive({ data: { id: job.id, result: { source: { id: job.sourceId } } } });
	expect(await first).toEqual({ source: { id: "a" } });
	expect(await second).toEqual({ source: { id: "b" } });
});

it("uses the same local validator when a worker cannot start", async () => {
	vi.stubGlobal("Worker", class { constructor() { throw new Error("worker blocked"); } });
	const { prepareWordFont } = await import("./word-font-source.js");
	const result = await prepareWordFont(new Uint8Array(1024 * 1024), { family: "", weight: 400, style: "normal" }, "bad");
	expect(result).toHaveProperty("failure");
});
