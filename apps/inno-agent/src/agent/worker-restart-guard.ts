import { cpus } from "node:os";
import { logger } from "../logger.js";

/**
 * Safety ceiling applied when `maxWorkers` is configured as `"unlimited"`
 * (`Infinity`). Keeps API/UI semantics as `"unlimited"` while preventing a
 * burst of concurrent sessions from forking unbounded Electron-Node workers.
 */
export const HARD_MAX_WORKERS = Math.max(8, Math.min(16, cpus().length * 2));

export function resolveEffectiveMaxWorkers(maxWorkers: number, hardMax = HARD_MAX_WORKERS): number {
	return maxWorkers === Number.POSITIVE_INFINITY ? hardMax : maxWorkers;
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
