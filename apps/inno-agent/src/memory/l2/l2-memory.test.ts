import { beforeEach, describe, expect, it, vi } from "vitest";
import { L2Memory } from "./l2-memory.js";

const mocks = vi.hoisted(() => ({ open: vi.fn(), index: vi.fn() }));
vi.mock("./l2-index-store.js", () => ({ openL2IndexStore: mocks.open }));
vi.mock("./l2-indexer.js", () => ({ indexPage: mocks.index }));

describe("L2 index shutdown", () => {
	beforeEach(() => { vi.resetAllMocks(); });

	it("disposes an open that completes after close without replacing a newer handle", async () => {
		const memory = new L2Memory("/l2");
		const stale = { close: vi.fn() };
		const fresh = { close: vi.fn() };
		let resolveOpen!: (store: typeof stale) => void;
		mocks.open.mockReturnValueOnce(new Promise((resolve) => { resolveOpen = resolve; })).mockResolvedValueOnce(fresh);
		const first = memory.getStore();
		memory.close();
		expect(await memory.getStore()).toBe(fresh);
		resolveOpen(stale);
		expect(await first).toBeNull();
		expect(stale.close).toHaveBeenCalledOnce();
		expect(await memory.getStore()).toBe(fresh);
		memory.close();
		expect(fresh.close).toHaveBeenCalledOnce();
	});

	it("drains writes already in progress before closing SQLite", async () => {
		const memory = new L2Memory("/l2");
		const store = { close: vi.fn() };
		let finish!: () => void;
		mocks.open.mockResolvedValue(store);
		mocks.index.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
		const write = memory.indexPageByPath("wiki/example.md");
		await vi.waitFor(() => expect(mocks.index).toHaveBeenCalledOnce());
		const closing = memory.closeAsync();
		expect(store.close).not.toHaveBeenCalled();
		finish();
		await Promise.all([write, closing]);
		expect(store.close).toHaveBeenCalledOnce();
	});
});
