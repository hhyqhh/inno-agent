import { describe, expect, it } from "vitest";
import { estimatePptxResultBytes, PptxSvgCache, type PptxConvertResult } from "./pptx-svg.js";

function makeDeck(svgSize: number): PptxConvertResult {
	return {
		slides: [{ index: 1, svg: `<svg>${"x".repeat(svgSize)}</svg>` }],
	};
}

describe("PptxSvgCache", () => {
	it("evicts least-recently-used entries when exceeding byte budget", () => {
		const deck = makeDeck(100);
		const deckBytes = estimatePptxResultBytes(deck);
		const cache = new PptxSvgCache(16, deckBytes * 2);

		expect(cache.set("/a.pptx", "1:1", deck)).toBe(true);
		expect(cache.set("/b.pptx", "1:1", deck)).toBe(true);
		// Touch /a.pptx so /b.pptx becomes LRU.
		expect(cache.get("/a.pptx", "1:1")).toBe(deck);
		expect(cache.set("/c.pptx", "1:1", deck)).toBe(true);

		expect(cache.stats().keys).toEqual(["/a.pptx", "/c.pptx"]);
		expect(cache.stats().bytes).toBe(deckBytes * 2);
	});

	it("skips caching single decks larger than budget and clears stale revision bytes", () => {
		const small = makeDeck(50);
		const huge = makeDeck(1_000);
		const smallBytes = estimatePptxResultBytes(small);
		const cache = new PptxSvgCache(16, smallBytes * 2);

		expect(cache.set("/a.pptx", "1:1", small)).toBe(true);
		expect(cache.stats().bytes).toBe(smallBytes);
		// Replacing with an oversized revision must drop the old entry and keep byte accounting exact.
		expect(cache.set("/a.pptx", "2:2", huge)).toBe(false);
		expect(cache.stats()).toEqual({ entries: 0, bytes: 0, keys: [] });
	});

	it("enforces entry count cap as an upper bound", () => {
		const tiny = makeDeck(10);
		const cache = new PptxSvgCache(2, 1024 * 1024);
		cache.set("/1.pptx", "1:1", tiny);
		cache.set("/2.pptx", "1:1", tiny);
		cache.set("/3.pptx", "1:1", tiny);
		expect(cache.stats().keys).toEqual(["/2.pptx", "/3.pptx"]);
	});
});
