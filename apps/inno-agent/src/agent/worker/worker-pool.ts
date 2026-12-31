import { resolveMaxWorkersLimit } from "../../config.js";
import { logger } from "../../logger.js";
import type { AgentExecutorStats } from "../executor.js";
import { QueueTaskCancelledError, type ExecutionLane } from "../prompt-queue.js";
import {
	DEFAULT_MAX_WAITERS,
	DEFAULT_WAIT_TIMEOUT_MS,
	parseMaxWorkersEnv,
	parsePositiveInt,
	type WorkerLease,
	type WorkerPoolOptions,
	type WorkerRecord,
} from "./worker-types.js";
import { computeMemoryMaxWorkers, resolveEffectiveMaxWorkers, WorkerRestartGuard } from "../worker-restart-guard.js";
import {
	canDispatchLane,
	dispatchWorkerWaiters,
	pickIdleWorker,
	waitForAvailableWorker,
	WorkerSlot,
	type WorkerWaiter,
} from "./worker-dispatch.js";
import type { WorkerExitHost } from "./worker-process.js";

type PoolOptions = Pick<WorkerPoolOptions, "getConfig" | "maxWorkers" | "warmWorkers" | "idleTtlMs" | "maxWaiters" | "waitTimeoutMs">;
type SpawnWorker = (id: string, exitHost: WorkerExitHost, onHealthyTurn: () => void) => WorkerRecord;

interface AcquireOptions {
	turnId?: string;
	signal?: AbortSignal;
	lane?: ExecutionLane;
	exemptFromQueueLimit?: boolean;
}

/** One pool per executor. The only writer of slot occupancy, affinity and idle deadlines. */
export class WorkerPool {
	private readonly slots = new Map<string, WorkerSlot>();
	private readonly waiters: WorkerWaiter[] = [];
	private lastAssignedLane?: ExecutionLane;
	private readonly restartGuard = new WorkerRestartGuard();
	private readonly configuredWarmWorkers: number;
	private readonly idleTtlMs: number;
	private readonly maxWaiters: number;
	private readonly waitTimeoutMs: number;
	private maxWorkers: number;
	private warmWorkers: number;
	private workerSeq = 0;
	private unexpectedExits = 0;
	private shuttingDown = false;

	constructor(options: PoolOptions, private readonly spawn: SpawnWorker) {
		this.maxWorkers = options.maxWorkers
			?? parseMaxWorkersEnv(process.env.INNO_MAX_WORKERS)
			?? resolveMaxWorkersLimit(options.getConfig().maxConcurrentSessions);
		this.configuredWarmWorkers = options.warmWorkers ?? parsePositiveInt(process.env.INNO_WARM_WORKERS, 1, 0);
		this.warmWorkers = Math.min(this.configuredWarmWorkers, this.maxWorkers);
		this.idleTtlMs = options.idleTtlMs ?? parsePositiveInt(process.env.INNO_WORKER_IDLE_TTL_MS, 300_000, 1_000);
		this.maxWaiters = options.maxWaiters
			?? parsePositiveInt(process.env.INNO_WORKER_MAX_WAITERS, DEFAULT_MAX_WAITERS, 1);
		this.waitTimeoutMs = options.waitTimeoutMs
			?? parsePositiveInt(process.env.INNO_WORKER_WAIT_TIMEOUT_MS, DEFAULT_WAIT_TIMEOUT_MS, 1);
		this.warnIfMaxWorkersExceedsMemory(this.maxWorkers);
	}

	get closed(): boolean {
		return this.shuttingDown;
	}

	resetRestartGuard(): void {
		this.restartGuard.reset();
	}

	warmUp(): void {
		this.ensureWarmPool();
	}

	stats(): AgentExecutorStats {
		let busy = 0;
		let available = 0;
		let retiring = 0;
		for (const slot of this.slots.values()) {
			if (slot.busy) busy += 1;
			if (slot.available) available += 1;
			if (slot.retiring) retiring += 1;
		}
		return {
			total: this.slots.size,
			busy,
			idle: this.slots.size - busy,
			available,
			retiring,
			queuedWaiters: this.waiters.length,
			maxWorkers: this.maxWorkers,
			warmWorkers: this.warmWorkers,
			unexpectedExits: this.unexpectedExits,
		};
	}

	/** True only when the turn is actively waiting in the pool queue behind saturated workers. */
	isTurnQueued(token: string): boolean {
		return this.waiters.some((waiter) => waiter.turnId === token);
	}

	/** Dynamically update max concurrent workers at runtime without interrupting in-flight turns. */
	setMaxWorkers(limit: number): void {
		const nextMax = limit === Number.POSITIVE_INFINITY
			? Number.POSITIVE_INFINITY
			: Math.max(1, Math.floor(limit));
		if (!Number.isFinite(nextMax) && nextMax !== Number.POSITIVE_INFINITY) return;
		const prevMax = this.maxWorkers;
		if (nextMax === prevMax) return;
		this.maxWorkers = nextMax;
		this.warmWorkers = Math.min(this.configuredWarmWorkers, nextMax);
		this.warnIfMaxWorkersExceedsMemory(nextMax);
		logger.info({ prevMax, nextMax }, "worker pool maxWorkers updated");
		if (nextMax > prevMax) {
			this.dispatchWaiters();
			this.ensureWarmPool();
		} else {
			let excess = this.liveCount() - nextMax;
			for (const slot of this.slots.values()) {
				if (excess <= 0) break;
				if (slot.available) {
					this.retire(slot, "max_workers_reduced");
					excess -= 1;
				}
			}
		}
	}

	// A worker already sent shutdown cannot be assigned again. Count it against
	// spawn capacity until exit, but do not retire a second worker in its place.
	private liveCount(): number {
		let count = 0;
		for (const slot of this.slots.values()) {
			if (!slot.retiring && !slot.worker.exited) count += 1;
		}
		return count;
	}

	private warnIfMaxWorkersExceedsMemory(limit: number): void {
		if (!Number.isFinite(limit)) return;
		const recommended = computeMemoryMaxWorkers();
		if (limit > recommended) {
			logger.warn(
				{ configuredMaxWorkers: limit, recommendedMemoryMaxWorkers: recommended },
				"configured maxWorkers exceeds memory-based recommendation; consider lowering maxConcurrentSessions to avoid OOM",
			);
		}
	}

	private effectiveMaxWorkers(): number {
		return resolveEffectiveMaxWorkers(this.maxWorkers);
	}

	private spawnWorker(): WorkerSlot {
		const id = `worker-${++this.workerSeq}`;
		const slot = new WorkerSlot(this.spawn(id, {
			isShuttingDown: () => this.shuttingDown,
			removeWorker: (workerId) => {
				const removed = this.slots.get(workerId);
				if (removed?.idleTimer) clearTimeout(removed.idleTimer);
				this.slots.delete(workerId);
			},
			recordUnexpectedExit: () => { this.unexpectedExits += 1; },
			onAfterUnexpectedExit: (ready, uptimeMs, isUnexpected, wasStale) => {
				this.dispatchWaiters();
				if (!wasStale && (!ready || (isUnexpected && this.restartGuard.isRapidFailure(ready, uptimeMs)))) {
					this.restartGuard.scheduleFailureRetry(() => this.ensureWarmPool());
				} else {
					this.restartGuard.reset();
					this.ensureWarmPool();
				}
			},
		}, () => this.restartGuard.reset()));
		this.slots.set(id, slot);
		return slot;
	}

	/** Reserve immediately or return null. An inspection must never wait in the turn queue. */
	tryAcquire(sessionId: string, allowSpawn = true, lane: ExecutionLane = "interactive"): WorkerLease | null {
		const cap = this.effectiveMaxWorkers();
		if (this.closed || !canDispatchLane(this.slots.values(), lane, cap)) return null;
		const slot = pickIdleWorker(this.slots.values(), sessionId)
			?? (allowSpawn && this.slots.size < cap ? this.spawnWorker() : null);
		return slot ? this.reserve(slot, sessionId, lane) : null;
	}

	async acquire(sessionId: string, options: AcquireOptions = {}): Promise<WorkerLease> {
		const { signal, turnId, lane = "interactive", exemptFromQueueLimit } = options;
		if (this.closed) throw new Error("WorkerPoolExecutor is shutting down");
		if (signal?.aborted) throw new QueueTaskCancelledError("Worker acquisition cancelled");
		const lease = this.tryAcquire(sessionId, true, lane)
			?? await waitForAvailableWorker(this.waiters, sessionId, turnId, signal, {
				lane, maxWaiters: this.maxWaiters, waitTimeoutMs: this.waitTimeoutMs, exemptFromQueueLimit,
			});
		try {
			await lease.worker.waitForReady(signal);
			return lease;
		} catch (err) {
			lease.release();
			throw err;
		}
	}

	hasResident(sessionId?: string): boolean {
		for (const { worker, lastSessionId } of this.slots.values()) {
			if ((!sessionId || lastSessionId === sessionId) && worker.connected && !worker.exited) return true;
		}
		return false;
	}

	/** Pathless rescue can only use the worker already holding the requested session. */
	tryAcquireResident(sessionId?: string): WorkerLease | null {
		if (this.closed) return null;
		for (const slot of this.slots.values()) {
			if (sessionId && sessionId !== slot.lastSessionId) continue;
			if (slot.available && slot.worker.connected) return this.reserve(slot, sessionId);
		}
		return null;
	}

	private reserve(slot: WorkerSlot, sessionId?: string, lane: ExecutionLane = "interactive"): WorkerLease {
		if (slot.idleTimer) {
			clearTimeout(slot.idleTimer);
			slot.idleTimer = null;
		}
		slot.activeLane = lane;
		this.lastAssignedLane = lane;
		if (sessionId !== undefined) slot.lastSessionId = sessionId;
		let released = false;
		return {
			worker: slot.worker,
			release: () => {
				// A waiter may have taken this slot synchronously during the first release.
				if (released) return;
				released = true;
				this.release(slot);
			},
		};
	}

	private release(slot: WorkerSlot): void {
		slot.activeLane = null;
		if (slot.worker.exited || this.closed) return;
		if (slot.worker.stale || !slot.worker.connected || this.liveCount() > this.effectiveMaxWorkers()) {
			const broken = !slot.worker.connected;
			const reason = broken ? "ipc_disconnected" : (slot.worker.stale ? "stale_config" : "max_workers_reduced");
			this.retire(slot, reason);
			this.dispatchWaiters();
			if (slot.worker.stale || broken) this.ensureWarmPool();
			return;
		}
		this.dispatchWaiters();
		if (slot.available) this.scheduleIdleEviction(slot);
	}

	private dispatchWaiters(): void {
		dispatchWorkerWaiters({
			workers: this.slots,
			waiters: this.waiters,
			cap: this.effectiveMaxWorkers(),
			lastAssignedLane: this.lastAssignedLane,
			isShuttingDown: () => this.closed,
			spawnWorker: () => this.spawnWorker(),
			reserve: (slot, sessionId, lane) => this.reserve(slot, sessionId, lane),
		});
	}

	private idleCount(): number {
		let count = 0;
		for (const slot of this.slots.values()) {
			if (slot.available) count += 1;
		}
		return count;
	}

	private scheduleIdleEviction(slot: WorkerSlot): void {
		if (slot.idleTimer) clearTimeout(slot.idleTimer);
		slot.idleTimer = setTimeout(() => {
			slot.idleTimer = null;
			if (this.closed || !slot.available || this.idleCount() <= this.warmWorkers) return;
			this.retire(slot, "idle_ttl");
		}, this.idleTtlMs);
		slot.idleTimer.unref?.();
	}

	private ensureWarmPool(): void {
		if (this.closed || this.restartGuard.isBlocked()) return;
		const cap = this.effectiveMaxWorkers();
		let idle = this.idleCount();
		while (idle < this.warmWorkers && this.slots.size < cap) {
			this.scheduleIdleEviction(this.spawnWorker());
			idle += 1;
		}
	}

	private retire(slot: WorkerSlot, reason: string): void {
		slot.retiring = true;
		if (slot.idleTimer) clearTimeout(slot.idleTimer);
		slot.idleTimer = null;
		void slot.worker.terminate(reason);
	}

	markWorkersStale(): void {
		for (const slot of this.slots.values()) {
			if (slot.retiring || slot.worker.exited) continue;
			slot.worker.stale = true;
			if (!slot.busy) this.retire(slot, "stale_tools");
		}
		this.ensureWarmPool();
	}

	async maintain(label: string, run: (worker: WorkerRecord) => Promise<unknown>): Promise<void> {
		if (this.closed) return;
		await Promise.all([...this.slots.values()].map(async (slot) => {
			const { worker } = slot;
			if (slot.retiring || worker.exited) return;
			if (slot.busy || !worker.ready || worker.stale) {
				worker.stale = true;
				if (!slot.busy) this.retire(slot, "stale_config");
				return;
			}
			const lease = this.reserve(slot);
			try {
				await run(worker);
			} catch (err) {
				logger.warn({ err, workerId: worker.id }, `worker ${label} failed; marking stale`);
				worker.stale = true;
			} finally {
				lease.release();
			}
		}));
	}

	async shutdown(): Promise<void> {
		if (this.shuttingDown) return;
		this.shuttingDown = true;
		this.restartGuard.dispose();

		while (this.waiters.length > 0) {
			this.waiters.shift()!.reject(new Error("WorkerPoolExecutor shut down"));
		}

		await Promise.all([...this.slots.values()].map((slot) => {
			if (slot.idleTimer) clearTimeout(slot.idleTimer);
			return slot.worker.terminate("master_shutdown");
		}));
	}
}
