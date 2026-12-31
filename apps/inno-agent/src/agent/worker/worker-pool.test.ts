import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkerPool } from "./worker-pool.js";
import { fakeWorker } from "./worker-test-helpers.js";

function createPool(maxWorkers = 1, warmWorkers = 0) {
	const stopped: string[] = [];
	const pool = new WorkerPool({
		getConfig: () => ({ providers: {}, defaultProvider: "test", defaultModel: "test" }),
		maxWorkers,
		warmWorkers,
		idleTtlMs: 1_000,
	}, (id) => fakeWorker(id, {
		// Deliberately keep the process registered until after the assertions.
		terminate: async () => { stopped.push(id); },
	}));
	return { pool, stopped };
}

describe("WorkerPool leases", () => {
	afterEach(() => { vi.useRealTimers(); });

	it("ignores a second release after a waiter has already taken the same worker", async () => {
		const { pool } = createPool();
		try {
			const first = await pool.acquire("a");
			const waiting = pool.acquire("b", { turnId: "b1" });
			expect(pool.isTurnQueued("b1")).toBe(true);
			first.release();
			const second = await waiting;
			expect(second.worker).toBe(first.worker);
			first.release();
			expect(pool.stats()).toMatchObject({ busy: 1, idle: 0, queuedWaiters: 0 });
			expect(pool.tryAcquire("c")).toBeNull();
			second.release();
			expect(pool.stats()).toMatchObject({ busy: 0, idle: 1 });
		} finally {
			await pool.shutdown();
		}
	});

	it("excludes a retiring worker from reassignment without retiring the remaining worker on shrink", async () => {
		const { pool, stopped } = createPool(2);
		try {
			const a = await pool.acquire("a");
			const b = await pool.acquire("b");
			pool.setMaxWorkers(1);
			expect(stopped).toEqual([]);
			a.release();
			expect(stopped).toEqual([a.worker.id]);
			b.release();
			const next = await pool.acquire("a");
			expect(next.worker).toBe(b.worker);
			next.release();
			expect(stopped).toEqual([a.worker.id]);
		} finally {
			await pool.shutdown();
		}
	});

	it("cancels idle eviction on checkout and retains the warm reserve when multiple timers fire", async () => {
		vi.useFakeTimers();
		const { pool, stopped } = createPool(2, 1);
		try {
			pool.warmUp();
			const a = await pool.acquire("a");
			const b = await pool.acquire("b");
			a.release();
			b.release();
			vi.advanceTimersByTime(500);
			const reused = pool.tryAcquireResident("a");
			expect(reused?.worker).toBe(a.worker);
			vi.advanceTimersByTime(500);
			expect(stopped).toEqual([]);
			reused!.release();
			vi.advanceTimersByTime(1_000);
			expect(stopped).toEqual([a.worker.id]);
			expect(pool.tryAcquireResident("a")).toBeNull();
			expect(pool.tryAcquireResident("missing")).toBeNull();
		} finally {
			await pool.shutdown();
		}
	});

	it("gives the next waiter the worker after startup rejection without leaking a lease", async () => {
		const ready = vi.fn<() => Promise<void>>()
			.mockRejectedValueOnce(new Error("cancelled during startup"))
			.mockResolvedValue(undefined);
		const pool = new WorkerPool({
			getConfig: () => ({ providers: {}, defaultProvider: "test", defaultModel: "test" }),
			maxWorkers: 1, warmWorkers: 0,
		}, (id) => fakeWorker(id, { waitForReady: ready, terminate: async () => {} }));
		try {
			const failed = pool.acquire("a");
			const waiting = pool.acquire("b");
			await expect(failed).rejects.toThrow("cancelled during startup");
			const next = await waiting;
			expect(ready).toHaveBeenCalledTimes(2);
			expect(pool.stats()).toMatchObject({ busy: 1, queuedWaiters: 0 });
			next.release();
			expect(pool.stats().busy).toBe(0);
		} finally {
			await pool.shutdown();
		}
	});

	it("rejects outstanding and new acquisitions on shutdown even after a late release", async () => {
		const { pool } = createPool();
		const lease = await pool.acquire("active");
		const queued = pool.acquire("queued");
		await Promise.all([
			expect(queued).rejects.toThrow(/shut down/),
			pool.shutdown(),
		]);
		lease.release();
		expect(pool.tryAcquire("late")).toBeNull();
		expect(pool.stats().queuedWaiters).toBe(0);
		await expect(pool.acquire("late")).rejects.toThrow(/shutting down/);
	});

	it("retires a disconnected worker on release and reports retiring vs available stats accurately", async () => {
		const reasons: Array<{ id: string; reason: string }> = [];
		let connected = true;
		const pool = new WorkerPool({
			getConfig: () => ({ providers: {}, defaultProvider: "test", defaultModel: "test" }),
			maxWorkers: 2,
			warmWorkers: 0,
		}, (id) => {
			const worker = fakeWorker(id, {
				terminate: async (reason) => { reasons.push({ id, reason }); },
			});
			if (id === "worker-1") {
				Object.defineProperty(worker, "connected", { get: () => connected });
			}
			return worker;
		});
		try {
			const first = await pool.acquire("s1");
			const second = await pool.acquire("s2");
			expect(pool.stats()).toMatchObject({ total: 2, busy: 2, idle: 0, available: 0, retiring: 0 });

			// Simulate IPC channel disconnect before process exit.
			connected = false;
			first.release();
			expect(reasons).toEqual([{ id: "worker-1", reason: "ipc_disconnected" }]);
			expect(pool.stats()).toMatchObject({ total: 2, busy: 1, idle: 1, available: 0, retiring: 1 });
			expect(pool.tryAcquire("s3", false)).toBeNull();

			second.release();
			expect(pool.stats()).toMatchObject({ total: 2, busy: 0, idle: 2, available: 1, retiring: 1 });
		} finally {
			await pool.shutdown();
		}
	});
});
