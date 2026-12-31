import { QueueTaskCancelledError, type ExecutionLane } from "../prompt-queue.js";
import { WorkerPoolBackpressureError, type WorkerLease, type WorkerRecord } from "./worker-types.js";
import { resolveBackgroundMaxWorkers } from "../worker-restart-guard.js";

const BACKGROUND_AGING_MS = 60_000;

/** Scheduling metadata is owned by the pool and never exposed to a lease holder. */
export class WorkerSlot {
	activeLane: ExecutionLane | null = null;
	lastSessionId: string | null = null;
	idleTimer: ReturnType<typeof setTimeout> | null = null;
	retiring = false;

	constructor(readonly worker: WorkerRecord) {}

	get busy(): boolean {
		return this.activeLane !== null;
	}

	get available(): boolean {
		return !this.busy && !this.retiring && !this.worker.exited && !this.worker.stale && this.worker.connected;
	}
}

export interface WorkerWaiter {
	sessionId: string;
	turnId?: string;
	lane?: ExecutionLane;
	readonly backgroundPriorityAt?: number;
	readonly timeout?: { expiresAt: number; durationMs: number };
	resolve: (lease: WorkerLease) => void;
	reject: (err: Error) => void;
}

function expireWaiter(waiters: WorkerWaiter[], index: number): void {
	const waiter = waiters[index];
	if (!waiter?.timeout) return;
	waiters.splice(index, 1);
	waiter.reject(new WorkerPoolBackpressureError(
		"wait_timeout",
		`Timed out waiting for an available agent worker after ${waiter.timeout.durationMs}ms`,
	));
}

// A worker release can run before overdue timer callbacks after an event-loop stall.
function removeExpiredWaiters(waiters: WorkerWaiter[], now: number): void {
	for (let i = waiters.length - 1; i >= 0; i--) {
		const { timeout } = waiters[i];
		if (timeout && timeout.expiresAt <= now) expireWaiter(waiters, i);
	}
}

function countLaneOccupancy(workers: Iterable<WorkerSlot>): { busy: number; busyBackground: number } {
	let busy = 0;
	let busyBackground = 0;
	for (const w of workers) {
		if (!w.busy || w.worker.exited) continue;
		busy += 1;
		if (w.activeLane === "background") busyBackground += 1;
	}
	return { busy, busyBackground };
}

function canDispatchOccupancy(
	occupancy: { busy: number; busyBackground: number },
	lane: ExecutionLane | undefined,
	cap: number,
): boolean {
	if (occupancy.busy >= cap) return false;
	if ((lane ?? "interactive") !== "background") return true;
	return occupancy.busyBackground < resolveBackgroundMaxWorkers(cap);
}

export function canDispatchLane(
	workers: Iterable<WorkerSlot>,
	lane: ExecutionLane | undefined,
	cap: number,
): boolean {
	return canDispatchOccupancy(countLaneOccupancy(workers), lane, cap);
}

function findLaneWaiterIndex(
	lane: ExecutionLane,
	workers: Map<string, WorkerSlot>,
	waiters: readonly WorkerWaiter[],
): number {
	const matchesLane = (waiter: WorkerWaiter) => (waiter.lane ?? "interactive") === lane;
	for (const slot of workers.values()) {
		if (!slot.available || !slot.lastSessionId) continue;
		const idx = waiters.findIndex((waiter) => matchesLane(waiter) && waiter.sessionId === slot.lastSessionId);
		if (idx !== -1) return idx;
	}
	return waiters.findIndex(matchesLane);
}

/** Interactive first, with session affinity within each lane and one exception for aged work. */
export function dispatchWorkerWaiters(params: {
	workers: Map<string, WorkerSlot>;
	waiters: WorkerWaiter[];
	cap: number;
	lastAssignedLane?: ExecutionLane;
	isShuttingDown: () => boolean;
	spawnWorker: () => WorkerSlot;
	reserve: (slot: WorkerSlot, sessionId: string, lane: ExecutionLane) => WorkerLease;
}): boolean {
	let dispatched = false;
	let lastAssignedLane = params.lastAssignedLane;
	while (params.waiters.length > 0 && !params.isShuttingDown()) {
		const now = performance.now();
		removeExpiredWaiters(params.waiters, now);
		if (!params.waiters.length) break;
		const occupancy = countLaneOccupancy(params.workers.values());
		if (occupancy.busy >= params.cap) break;
		const backgroundAllowed = canDispatchOccupancy(occupancy, "background", params.cap);
		// Even in a larger pool, one worker may be the only slot that keeps freeing up.
		const chatFirst = lastAssignedLane === "background"
			&& params.waiters.some((w) => w.lane !== "background");
		let index = -1;
		if (backgroundAllowed && occupancy.busyBackground === 0 && !chatFirst) {
			index = params.waiters.findIndex((w) => w.backgroundPriorityAt !== undefined && w.backgroundPriorityAt <= now);
		}
		if (index === -1) index = findLaneWaiterIndex("interactive", params.workers, params.waiters);
		if (index === -1 && backgroundAllowed) index = findLaneWaiterIndex("background", params.workers, params.waiters);
		if (index === -1) break;
		const worker = pickIdleWorker(params.workers.values(), params.waiters[index].sessionId)
			?? (params.workers.size < params.cap ? params.spawnWorker() : null);
		if (!worker) break;
		const [next] = params.waiters.splice(index, 1);
		lastAssignedLane = next.lane ?? "interactive";
		next.resolve(params.reserve(worker, next.sessionId, lastAssignedLane));
		dispatched = true;
	}
	return dispatched;
}

/** Pick an idle non-stale worker, preferring one with session affinity. */
export function pickIdleWorker(workers: Iterable<WorkerSlot>, sessionId: string): WorkerSlot | null {
	let fallback: WorkerSlot | null = null;
	for (const w of workers) {
		if (!w.available) continue;
		if (w.lastSessionId === sessionId) return w;
		if (!fallback) fallback = w;
	}
	return fallback;
}

export interface WaitForWorkerOptions {
	lane?: ExecutionLane;
	maxWaiters?: number;
	waitTimeoutMs?: number;
	/** Skip queue-size cap for crash-rescue persistence writes. */
	exemptFromQueueLimit?: boolean;
}

/**
 * Enqueue a worker pool waiter with optional bounded queue capacity, wait TTL,
 * and immediate AbortSignal removal.
 */
export function waitForAvailableWorker(
	waiters: WorkerWaiter[],
	sessionId: string,
	turnId?: string,
	signal?: AbortSignal,
	options?: WaitForWorkerOptions,
): Promise<WorkerLease> {
	if (signal?.aborted) {
		return Promise.reject(new QueueTaskCancelledError("Worker acquisition cancelled"));
	}
	if (
		!options?.exemptFromQueueLimit
		&& typeof options?.maxWaiters === "number"
		&& options.maxWaiters > 0
		&& waiters.length >= options.maxWaiters
	) {
		return Promise.reject(
			new WorkerPoolBackpressureError(
				"queue_full",
				`Agent worker pool queue is full (limit=${options.maxWaiters})`,
			),
		);
	}
	return new Promise<WorkerLease>((resolve, reject) => {
		let settled = false;
		let waitTimer: ReturnType<typeof setTimeout> | null = null;
		const cleanup = () => {
			if (waitTimer !== null) {
				clearTimeout(waitTimer);
				waitTimer = null;
			}
			signal?.removeEventListener("abort", onAbort);
		};
		const timeout = options?.waitTimeoutMs;
		const waitTimeoutMs = timeout !== undefined && Number.isFinite(timeout) && timeout > 0 ? timeout : undefined;
		const now = performance.now();
		const entry: WorkerWaiter = {
			sessionId,
			turnId,
			lane: options?.lane ?? "interactive",
			timeout: waitTimeoutMs === undefined ? undefined : { expiresAt: now + waitTimeoutMs, durationMs: waitTimeoutMs },
			backgroundPriorityAt: options?.lane === "background"
				? now + Math.min(BACKGROUND_AGING_MS, (waitTimeoutMs ?? Infinity) / 2)
				: undefined,
			resolve: (lease) => {
				if (settled) return;
				settled = true;
				cleanup();
				resolve(lease);
			},
			reject: (err) => {
				if (settled) return;
				settled = true;
				cleanup();
				reject(err);
			},
		};
		const onAbort = () => {
			const idx = waiters.indexOf(entry);
			if (idx !== -1) waiters.splice(idx, 1);
			entry.reject(new QueueTaskCancelledError("Worker acquisition cancelled"));
		};
		if (entry.timeout) {
			waitTimer = setTimeout(() => expireWaiter(waiters, waiters.indexOf(entry)), entry.timeout.durationMs);
			waitTimer.unref?.();
		}
		signal?.addEventListener("abort", onAbort, { once: true });
		waiters.push(entry);
	});
}
