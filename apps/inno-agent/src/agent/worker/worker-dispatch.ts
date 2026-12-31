import { QueueTaskCancelledError, type ExecutionLane } from "../prompt-queue.js";
import { WorkerPoolBackpressureError, type WorkerLease, type WorkerRecord } from "./worker-types.js";
import { resolveBackgroundMaxWorkers } from "../worker-restart-guard.js";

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
	resolve: (lease: WorkerLease) => void;
	reject: (err: Error) => void;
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

function matchLaneWaiter(
	lane: ExecutionLane,
	occupancy: { busy: number; busyBackground: number },
	workers: Map<string, WorkerSlot>,
	waiters: readonly WorkerWaiter[],
	cap: number,
	spawnWorker: () => WorkerSlot,
): { worker: WorkerSlot; waiterIndex: number } | null {
	if (!canDispatchOccupancy(occupancy, lane, cap)) return null;
	const matchesLane = (waiter: WorkerWaiter) => (waiter.lane ?? "interactive") === lane;
	for (const slot of workers.values()) {
		if (!slot.available || !slot.lastSessionId) continue;
		const idx = waiters.findIndex((waiter) => matchesLane(waiter) && waiter.sessionId === slot.lastSessionId);
		if (idx !== -1) return { worker: slot, waiterIndex: idx };
	}
	const candidateIdx = waiters.findIndex(matchesLane);
	if (candidateIdx === -1) return null;
	for (const slot of workers.values()) {
		if (slot.available) return { worker: slot, waiterIndex: candidateIdx };
	}
	if (workers.size < cap) {
		return { worker: spawnWorker(), waiterIndex: candidateIdx };
	}
	return null;
}

/**
 * Pair idle/newly-spawned workers with eligible waiters:
 * 1. Interactive + session affinity
 * 2. Interactive + any available (or newly spawned) worker
 * 3. Background + session affinity
 * 4. Background + any available (or newly spawned) worker
 */
export function dispatchWorkerWaiters(params: {
	workers: Map<string, WorkerSlot>;
	waiters: WorkerWaiter[];
	cap: number;
	isShuttingDown: () => boolean;
	spawnWorker: () => WorkerSlot;
	reserve: (slot: WorkerSlot, sessionId: string, lane: ExecutionLane) => WorkerLease;
}): boolean {
	let dispatched = false;
	while (params.waiters.length > 0 && !params.isShuttingDown()) {
		const occupancy = countLaneOccupancy(params.workers.values());
		if (occupancy.busy >= params.cap) break;
		const match = matchLaneWaiter("interactive", occupancy, params.workers, params.waiters, params.cap, params.spawnWorker)
			?? matchLaneWaiter("background", occupancy, params.workers, params.waiters, params.cap, params.spawnWorker);
		if (!match) break;
		const [next] = params.waiters.splice(match.waiterIndex, 1);
		next.resolve(params.reserve(match.worker, next.sessionId, next.lane ?? "interactive"));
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
		const entry: WorkerWaiter = {
			sessionId,
			turnId,
			lane: options?.lane ?? "interactive",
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
		if (
			typeof options?.waitTimeoutMs === "number"
			&& Number.isFinite(options.waitTimeoutMs)
			&& options.waitTimeoutMs > 0
		) {
			waitTimer = setTimeout(() => {
				waitTimer = null;
				const idx = waiters.indexOf(entry);
				if (idx !== -1) waiters.splice(idx, 1);
				entry.reject(
					new WorkerPoolBackpressureError(
						"wait_timeout",
						`Timed out waiting for an available agent worker after ${options.waitTimeoutMs}ms`,
					),
				);
			}, options.waitTimeoutMs);
			waitTimer.unref?.();
		}
		signal?.addEventListener("abort", onAbort, { once: true });
		waiters.push(entry);
	});
}
