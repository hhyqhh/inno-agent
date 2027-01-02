import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ open: vi.fn(), backfill: vi.fn(), index: vi.fn() }));
vi.mock("./sqlite-store.js", () => ({ openL3Store: mocks.open }));
vi.mock("./indexer.js", () => ({ indexAllSessions: mocks.backfill, indexSession: mocks.index }));
vi.mock("../../utils/path-safety.js", () => ({ resolveContainedPathAsync: async (_root: string, id: string) => `/sessions/${id}` }));
import { L3Memory } from "./l3-memory.js";

describe("L3 concurrent indexing", () => {
	beforeEach(() => { vi.resetAllMocks(); });

	it("does not reopen SQLite when a pending search resumes after shutdown", async () => {
		const store = { close: vi.fn(), searchLexical: vi.fn() };
		mocks.open.mockResolvedValue(store);
		let finish!: () => void;
		mocks.backfill.mockReturnValue(new Promise((resolve) => {
			finish = () => resolve({ sessions: 0, chunks: 0 });
		}));
		const memory = new L3Memory("/l3", "/sessions");
		const search = memory.searchLexical("term");
		await vi.waitFor(() => expect(mocks.backfill).toHaveBeenCalledOnce());
		const closing = memory.closeAsync();
		finish();
		await Promise.all([search, closing]);
		expect(store.searchLexical).not.toHaveBeenCalled();
		expect(mocks.open).toHaveBeenCalledOnce();
		expect(store.close).toHaveBeenCalledOnce();
	});

	it("shares store initialization and a single backfill across simultaneous searches", async () => {
		const hits = [{ text: "needle" }];
		const store = { searchLexical: vi.fn(() => hits), close: vi.fn() };
		let finishOpen!: (value: typeof store) => void;
		mocks.open.mockReturnValue(new Promise((resolve) => { finishOpen = resolve; }));
		mocks.backfill.mockResolvedValue({ sessions: 1, chunks: 1 });
		const memory = new L3Memory("/l3", "/sessions");
		const searches = [memory.searchLexical("needle"), memory.searchLexical("needle")];
		finishOpen(store);
		expect(await Promise.all(searches)).toEqual([hits, hits]);
		expect(mocks.open).toHaveBeenCalledOnce();
		expect(mocks.backfill).toHaveBeenCalledOnce();
		memory.close();
	});

	it("finishes an older backfill before writing an incremental session update", async () => {
		mocks.open.mockResolvedValue({ close: vi.fn() });
		let finishBackfill!: (value: { sessions: number; chunks: number }) => void;
		mocks.backfill.mockReturnValue(new Promise((resolve) => { finishBackfill = resolve; }));
		mocks.index.mockResolvedValue(1);
		const memory = new L3Memory("/l3", "/sessions");
		const backfill = memory.backfill();
		await vi.waitFor(() => expect(mocks.backfill).toHaveBeenCalled());
		const update = memory.indexById("latest.jsonl");
		await Promise.resolve();
		expect(mocks.index).not.toHaveBeenCalled();
		finishBackfill({ sessions: 1, chunks: 1 });
		await Promise.all([backfill, update]);
		expect(mocks.index).toHaveBeenCalledOnce();
		memory.close();
	});

	it("serializes deleteSession behind an active backfill and drains pending writes in closeAsync", async () => {
		const order: string[] = [];
		const store = {
			deleteSession: vi.fn((id: string) => order.push(`delete:${id}`)),
			close: vi.fn(() => order.push("close")),
		};
		mocks.open.mockResolvedValue(store);
		let finishBackfill!: (value: { sessions: number; chunks: number }) => void;
		mocks.backfill.mockImplementation(() => new Promise((resolve) => {
			finishBackfill = (value) => {
				order.push("backfill:done");
				resolve(value);
			};
		}));

		const memory = new L3Memory("/l3", "/sessions");
		const backfill = memory.backfill();
		await vi.waitFor(() => expect(mocks.backfill).toHaveBeenCalled());

		const deletion = memory.deleteSession("victim.jsonl");
		await Promise.resolve();
		expect(store.deleteSession).not.toHaveBeenCalled();

		const closing = memory.closeAsync();
		await Promise.resolve();
		expect(store.close).not.toHaveBeenCalled();

		finishBackfill({ sessions: 1, chunks: 2 });
		await Promise.all([backfill, deletion, closing]);
		// closeAsync bumped lifecycleGen before deleteSession ran, so deleteSession
		// became a safe no-op and store.close only ran after backfill settled.
		expect(order).toEqual(["backfill:done", "close"]);
	});

	it("runs deleteSession after an in-flight backfill when not closing", async () => {
		const order: string[] = [];
		const store = {
			deleteSession: vi.fn((id: string) => order.push(`delete:${id}`)),
			close: vi.fn(() => order.push("close")),
		};
		mocks.open.mockResolvedValue(store);
		let finishBackfill!: (value: { sessions: number; chunks: number }) => void;
		mocks.backfill.mockImplementation(() => new Promise((resolve) => {
			finishBackfill = (value) => {
				order.push("backfill:done");
				resolve(value);
			};
		}));

		const memory = new L3Memory("/l3", "/sessions");
		const backfill = memory.backfill();
		await vi.waitFor(() => expect(mocks.backfill).toHaveBeenCalled());

		const deletion = memory.deleteSession("victim.jsonl");
		await Promise.resolve();
		expect(store.deleteSession).not.toHaveBeenCalled();

		finishBackfill({ sessions: 1, chunks: 2 });
		await Promise.all([backfill, deletion]);
		expect(order).toEqual(["backfill:done", "delete:victim.jsonl"]);
		memory.close();
	});
});
