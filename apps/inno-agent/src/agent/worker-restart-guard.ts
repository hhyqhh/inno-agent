import { readFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { logger } from "../logger.js";

/** Memory reserved for Master, HTTP/SSE, SQLite, and OS overhead when capping workers. */
export const DEFAULT_HOST_MEMORY_RESERVE_MB = 1_024;
/** Estimated peak working set per Node worker (V8 heap limit is 1024 MB). */
export const DEFAULT_WORKER_MEMORY_ESTIMATE_MB = 768;

/**
 * Parse a Linux cgroup memory limit file (`memory.max` for v2,
 * `memory.limit_in_bytes` for v1). Returns `undefined` for `"max"`,
 * invalid strings, or kernel sentinel values indicating no limit.
 */
export function parseCgroupMemoryLimitBytes(raw: string | null | undefined): number | undefined {
	if (!raw) return undefined;
	const trimmed = raw.trim().toLowerCase();
	if (!trimmed || trimmed === "max") return undefined;
	if (!/^\d+$/.test(trimmed)) return undefined;
	const bytes = Number(trimmed);
	// Ignore kernel "unlimited" sentinels (e.g. 2^63 - 4096 on cgroup v1).
	if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes >= 1e15) return undefined;
	return bytes;
}

/**
 * Detect effective total memory bytes, honoring Linux cgroup v2/v1 container
 * limits so Docker/K8s deployments do not size worker pools against host RAM.
 */
export function readTotalMemoryBytes(): number {
	const hostTotal = totalmem();
	if (process.platform !== "linux") return hostTotal;
	for (const path of ["/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"]) {
		try {
			const limit = parseCgroupMemoryLimitBytes(readFileSync(path, "utf-8"));
			if (limit !== undefined) return Math.min(hostTotal, limit);
		} catch {
			// Fall through to the next cgroup path or host totalmem().
		}
	}
	return hostTotal;
}

/** Compute the safe worker count supported by total system/container RAM. */
export function computeMemoryMaxWorkers(
	totalMemoryBytes = readTotalMemoryBytes(),
	options?: { reserveMb?: number; perWorkerMb?: number },
): number {
	const totalMb = totalMemoryBytes / (1024 * 1024);
	const reserveMb = options?.reserveMb ?? DEFAULT_HOST_MEMORY_RESERVE_MB;
	const perWorkerMb = options?.perWorkerMb ?? DEFAULT_WORKER_MEMORY_ESTIMATE_MB;
	return Math.max(1, Math.floor((totalMb - reserveMb) / perWorkerMb));
}

/** Resolve the safety ceiling applied when `maxWorkers` is `"unlimited"`. */
export function resolveHardMaxWorkers(cpuCount = cpus().length, totalMemoryBytes = readTotalMemoryBytes()): number {
	const cpuCap = Math.max(8, Math.min(16, cpuCount * 2));
	const memCap = computeMemoryMaxWorkers(totalMemoryBytes);
	return Math.max(1, Math.min(cpuCap, memCap));
}

/**
 * Safety ceiling applied when `maxWorkers` is configured as `"unlimited"`
 * (`Infinity`). Bounded by both CPU count and host/container memory so a
 * burst of concurrent sessions cannot OOM the server or Electron host.
 */
export const HARD_MAX_WORKERS = resolveHardMaxWorkers();

export function resolveEffectiveMaxWorkers(maxWorkers: number, hardMax = HARD_MAX_WORKERS): number {
	return maxWorkers === Number.POSITIVE_INFINITY ? hardMax : maxWorkers;
}

/**
 * Reserve at least one slot for interactive Web/IM turns whenever pool capacity
 * is >= 2 so background Cron jobs cannot starve real-time chat. When capacity
 * is 1, both lanes share the single slot to avoid starving scheduled work.
 */
export function resolveBackgroundMaxWorkers(effectiveCap: number): number {
	return effectiveCap >= 2 ? effectiveCap - 1 : 1;
}

export interface WorkerRestartGuardOptions {
	baseDelayMs?: number;
	maxDelayMs?: number;
	healthyAfterMs?: number;
	maxConsecutiveFailures?: number;
}

/**
 * Backoff and circuit breaker for warm-worker auto-respawn.
 *
 * Prevents an infinite tight `fork()` loop when `worker-entry.js` fails during
 * initialization (`worker:fatal`) or crashes repeatedly immediately after boot.
 */
export class WorkerRestartGuard {
	private readonly baseDelayMs: number;
	private readonly maxDelayMs: number;
	private readonly healthyAfterMs: number;
	private readonly maxConsecutiveFailures: number;

	private consecutiveFailures = 0;
	private circuitOpen = false;
	private retryTimer: ReturnType<typeof setTimeout> | null = null;
	private disposed = false;

	constructor(options: WorkerRestartGuardOptions = {}) {
		this.baseDelayMs = options.baseDelayMs ?? 500;
		this.maxDelayMs = options.maxDelayMs ?? 30_000;
		this.healthyAfterMs = options.healthyAfterMs ?? 5_000;
		this.maxConsecutiveFailures = options.maxConsecutiveFailures ?? 5;
	}

	isBlocked(): boolean {
		return this.circuitOpen || this.retryTimer !== null || this.disposed;
	}

	isCircuitOpen(): boolean {
		return this.circuitOpen;
	}

	getFailureCount(): number {
		return this.consecutiveFailures;
	}

	isRapidFailure(ready: boolean, uptimeMs: number): boolean {
		return !ready || uptimeMs < this.healthyAfterMs;
	}

	/**
	 * Record a startup or rapid post-spawn failure and schedule `onRetry` with
	 * exponential backoff unless the circuit breaker trips.
	 */
	scheduleFailureRetry(onRetry: () => void): { scheduled: boolean; tripped: boolean; delayMs?: number } {
		if (this.disposed) return { scheduled: false, tripped: false };
		this.consecutiveFailures += 1;
		if (this.consecutiveFailures >= this.maxConsecutiveFailures) {
			this.clearTimer();
			if (!this.circuitOpen) {
				this.circuitOpen = true;
				logger.warn(
					{ consecutiveFailures: this.consecutiveFailures },
					"worker pool restart circuit breaker opened after repeated startup failures",
				);
			}
			return { scheduled: false, tripped: true };
		}
		if (this.retryTimer !== null) {
			return { scheduled: false, tripped: false };
		}
		const delayMs = Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** (this.consecutiveFailures - 1));
		logger.warn(
			{ consecutiveFailures: this.consecutiveFailures, delayMs },
			"delaying warm worker respawn after startup failure",
		);
		this.retryTimer = setTimeout(() => {
			this.retryTimer = null;
			if (!this.disposed && !this.circuitOpen) {
				onRetry();
			}
		}, delayMs);
		this.retryTimer.unref?.();
		return { scheduled: true, tripped: false, delayMs };
	}

	/** Reset backoff and reopen the circuit (e.g. after healthy turn or config/reload). */
	reset(): void {
		this.consecutiveFailures = 0;
		this.circuitOpen = false;
		this.clearTimer();
	}

	dispose(): void {
		this.disposed = true;
		this.clearTimer();
	}

	private clearTimer(): void {
		if (this.retryTimer !== null) {
			clearTimeout(this.retryTimer);
			this.retryTimer = null;
		}
	}
}
