import { describe, expect, it } from "vitest";
import {
	addBoundedSet,
	createByteBudgetLruCache,
	pruneLruMap,
	setLruMap,
	touchLruMap,
} from "./bounded-cache.js";

describe("bounded-cache utilities", () => {
	it("touches and evicts LRU entries while respecting canEvict guards", () => {
		const map = new Map<string, number>();
		setLruMap(map, "a", 1, 3);
		setLruMap(map, "b", 2, 3);
		setLruMap(map, "c", 3, 3);
		expect(touchLruMap(map, "a")).toBe(1);
		// Order is now b, c, a -> adding d evicts b.
		expect(setLruMap(map, "d", 4, 3)).toEqual(["b"]);
		expect([...map.keys()]).toEqual(["c", "a", "d"]);

		// Guard protects "c" so "a" is evicted instead.
		expect(setLruMap(map, "e", 5, 3, (key) => key !== "c")).toEqual(["a"]);
		expect([...map.keys()]).toEqual(["c", "d", "e"]);

		expect(pruneLruMap(map, 1, (key) => key === "e")).toEqual(["e"]);
		expect([...map.keys()]).toEqual(["c", "d"]);
		expect(touchLruMap(map, "missing")).toBeUndefined();
	});

	it("keeps bounded Set within maxEntries in MRU order", () => {
		const set = new Set<string>();
		addBoundedSet(set, "1", 3);
		addBoundedSet(set, "2", 3);
		addBoundedSet(set, "3", 3);
		addBoundedSet(set, "1", 3); // refresh MRU
		addBoundedSet(set, "4", 3);
		expect([...set]).toEqual(["3", "1", "4"]);

		addBoundedSet(set, "5", 0);
		expect(set.size).toBe(0);
	});

	it("enforces entry count and byte budgets and handles deferred updateBytes", () => {
		const cache = createByteBudgetLruCache<Promise<number>>({ maxBytes: 10, maxEntries: 3 });
		const p1 = Promise.resolve(1);
		const p2 = Promise.resolve(2);
		const p3 = Promise.resolve(3);
		const p4 = Promise.resolve(4);
		const pHuge = Promise.resolve(99);

		expect(cache.set("a", p1, 0)).toBe(true);
		expect(cache.set("b", p2, 0)).toBe(true);
		expect(cache.updateBytes("a", p1, 6)).toBe(true);
		expect(cache.totalBytes).toBe(6);

		// Touch b so a is oldest when c resolves and exceeds maxBytes.
		expect(cache.get("b")).toBe(p2);
		expect(cache.updateBytes("b", p2, 5)).toBe(true);
		expect(cache.totalBytes).toBe(5);
		expect(cache.has("a")).toBe(false);

		expect(cache.set("c", p3, 4)).toBe(true);
		expect(cache.totalBytes).toBe(9);
		// Adding d pushes totalBytes to 11 -> evicts oldest b (5 bytes).
		expect(cache.set("d", p4, 2)).toBe(true);
		expect(cache.has("b")).toBe(false);
		expect(cache.totalBytes).toBe(6);

		// Oversized single entry is rejected/evicted.
		expect(cache.set("huge", pHuge, 11)).toBe(false);
		expect(cache.has("huge")).toBe(false);
		expect(cache.set("pending-huge", pHuge, 0)).toBe(true);
		expect(cache.updateBytes("pending-huge", pHuge, 11)).toBe(false);
		expect(cache.has("pending-huge")).toBe(false);

		// deleteValue does not remove a replaced entry.
		expect(cache.deleteValue("c", p1)).toBe(false);
		expect(cache.has("c")).toBe(true);
		expect(cache.deleteValue("c", p3)).toBe(true);
		expect(cache.has("c")).toBe(false);
	});
});
