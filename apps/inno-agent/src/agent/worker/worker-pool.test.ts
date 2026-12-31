import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkerPool } from "./worker-pool.js";
import { fakeWorker } from "./worker-test-helpers.js";

function createPool(maxWorkers = 1, warmWorkers = 0, waitTimeoutMs = 120_000) {
	const stopped: string[] = [];
	const pool = new WorkerPool({
		getConfig: () => ({ providers: {}, defaultProvider: "test", defaultModel: "test" }),
		maxWorkers,
		warmWorkers,
		waitTimeoutMs,
		idleTtlMs: 1_000,
	}, (id) => fakeWorker(id, {
		// Deliberately keep the process registered until after the assertions.
		terminate: async () => { stopped.push(id); },
	}));
	return { pool, stopped };
}

describe("background aging", () => {
	afterEach(() => { vi.useRealTimers(); });

	function enqueue(pool: WorkerPool, order: string[], id: string, lane: "interactive" | "background") {
		return pool.acquire(id, { lane, turnId: id }).then((lease) => {
			order.push(id);
			lease.release();
		});
	}

	it.each([
		{ timeout: 180_000, threshold: 60_000 },
		{ timeout: 4_000, threshold: 2_000 },
	])("keeps chat first until the aging threshold with a $timeout ms timeout", async ({ timeout, threshold }) => {
		vi.useFakeTimers();
		const { pool } = createPool(2, 0, timeout);
		try {
			const occupied = await pool.acquire("occupied");
			const first = await pool.acquire("bg");
			const order: string[] = [];
			const background = enqueue(pool, order, "bg", "background");
			vi.advanceTimersByTime(threshold - 1);
			const chat = pool.acquire("chat");
			first.release();
			const current = await chat;
			expect(order).toEqual([]);
			vi.advanceTimersByTime(1);
			// A new chat even has affinity with the worker that is about to be released.
			const next = enqueue(pool, order, "chat", "interactive");
			current.release();
			await Promise.all([background, next]);
			expect(order).toEqual(["bg", "chat"]);
			occupied.release();
		} finally {
			await pool.shutdown();
		}
	});

	it.each([1, 2, 3])("alternates aged background and chat when only one of %i workers frees up", async (cap) => {
		vi.useFakeTimers();
		const { pool } = createPool(cap);
		try {
			const busy = await Promise.all(Array.from({ length: cap - 1 }, (_, i) => pool.acquire(`busy-${i}`)));
			const held = await pool.acquire("newer");
			const order: string[] = [];
			const tasks = [
				enqueue(pool, order, "chat1", "interactive"),
				enqueue(pool, order, "oldest", "background"),
				enqueue(pool, order, "newer", "background"),
				enqueue(pool, order, "chat2", "interactive"),
			];
			vi.advanceTimersByTime(60_000);
			held.release();
			await Promise.all(tasks);
			expect(order).toEqual(["oldest", "chat1", "newer", "chat2"]);
			for (const lease of busy) lease.release();
		} finally {
			await pool.shutdown();
		}
	});

	it("keeps serving the oldest aged job when only background work is queued and timeout is disabled", async () => {
		vi.useFakeTimers();
		const { pool } = createPool(1, 0, 0);
		try {
			const held = await pool.acquire("newer", { lane: "background" });
			const order: string[] = [];
			const oldest = enqueue(pool, order, "oldest", "background");
			const newer = enqueue(pool, order, "newer", "background");
			vi.advanceTimersByTime(60_000);
			held.release();
			await Promise.all([oldest, newer]);
			expect(order).toEqual(["oldest", "newer"]);
		} finally {
			await pool.shutdown();
		}
	});

	it("boosts only one aged job when the pool gains several slots at once", async () => {
		vi.useFakeTimers();
		const { pool } = createPool();
		try {
			const held = await pool.acquire("active");
			const order: string[] = [];
			const tasks = [
				enqueue(pool, order, "bg1", "background"),
				enqueue(pool, order, "bg2", "background"),
				enqueue(pool, order, "chat1", "interactive"),
				enqueue(pool, order, "chat2", "interactive"),
			];
			vi.advanceTimersByTime(60_000);
			pool.setMaxWorkers(3);
			expect(pool.isTurnQueued("bg1")).toBe(false);
			expect(pool.isTurnQueued("bg2")).toBe(true);
			expect(pool.isTurnQueued("chat1")).toBe(false);
			expect(pool.isTurnQueued("chat2")).toBe(true);
			await Promise.all(tasks);
			held.release();
		} finally {
			await pool.shutdown();
		}
	});

	it.each([2, 3])("never boosts a second background job while one is running at capacity %i", async (cap) => {
		vi.useFakeTimers();
		const { pool } = createPool(cap);
		try {
			const active = await pool.acquire("running", { lane: "background" });
			const chats = await Promise.all(Array.from({ length: cap - 1 }, (_, i) => pool.acquire(`chat-${i}`)));
			const order: string[] = [];
			const background = enqueue(pool, order, "waiting", "background");
			vi.advanceTimersByTime(60_000);
			const next = enqueue(pool, order, "chat", "interactive");
			chats[0].release();
			await next;
			expect(order[0]).toBe("chat");
			if (cap === 2) expect(pool.stats().queuedWaiters).toBe(1);
			active.release();
			await background;
			for (const chat of chats.slice(1)) chat.release();
			expect(order).toEqual(["chat", "waiting"]);
		} finally {
			await pool.shutdown();
		}
	});

	it.each([
		{ lane: "background", elapsed: 128 },
		{ lane: "interactive", elapsed: 100 },
	] as const)("rejects an expired $lane waiter before its timer runs at $elapsed ms", async ({ lane, elapsed }) => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const clock = vi.spyOn(performance, "now").mockReturnValue(0);
		const { pool } = createPool(2, 0, 100);
		try {
			const busy = await pool.acquire("busy");
			const held = await pool.acquire("expired");
			const order: string[] = [];
			const expired = enqueue(pool, order, "expired", lane);
			clock.mockReturnValue(70);
			const chat = enqueue(pool, order, "chat", "interactive");
			// Simulate the event loop reaching release before overdue timeout callbacks.
			clock.mockReturnValue(elapsed);
			held.release();
			await expect(expired).rejects.toMatchObject({ reason: "wait_timeout" });
			await chat;
			expect(order).toEqual(["chat"]);
			expect(pool.stats().queuedWaiters).toBe(0);
			expect(vi.getTimerCount()).toBe(1); // Only the idle worker's eviction timer.
			busy.release();
		} finally {
			clock.mockRestore();
			await pool.shutdown();
		}
	});

	it("drops cancelled and timed-out aged waiters without reserving capacity", async () => {
		vi.useFakeTimers();
		const { pool } = createPool(1, 0, 1_000);
		try {
			const held = await pool.acquire("active");
			const controller = new AbortController();
			const cancelled = pool.acquire("cancel", { lane: "background", signal: controller.signal });
			const expired = pool.acquire("expire", { lane: "background" });
			vi.advanceTimersByTime(500);
			controller.abort();
			await expect(cancelled).rejects.toMatchObject({ name: "QueueTaskCancelledError" });
			vi.advanceTimersByTime(500);
			await expect(expired).rejects.toMatchObject({ reason: "wait_timeout" });
			expect(pool.stats().queuedWaiters).toBe(0);
			held.release();
			expect(pool.stats().available).toBe(1);
		} finally {
			await pool.shutdown();
		}
	});
});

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
