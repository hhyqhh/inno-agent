import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	computeMemoryMaxWorkers,
	HARD_MAX_WORKERS,
	parseCgroupMemoryLimitBytes,
	resolveBackgroundMaxWorkers,
	resolveEffectiveMaxWorkers,
	resolveHardMaxWorkers,
	WorkerRestartGuard,
} from "./worker-restart-guard.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
});

describe("worker-restart-guard", () => {
	it("caps Infinity at HARD_MAX_WORKERS while preserving finite limits", () => {
		expect(HARD_MAX_WORKERS).toBeGreaterThanOrEqual(1);
		expect(HARD_MAX_WORKERS).toBeLessThanOrEqual(16);
		expect(resolveEffectiveMaxWorkers(Number.POSITIVE_INFINITY)).toBe(HARD_MAX_WORKERS);
		expect(resolveEffectiveMaxWorkers(3)).toBe(3);
		expect(resolveEffectiveMaxWorkers(1)).toBe(1);
	});

	it("parses cgroup memory limits and bounds hard max workers by CPU and RAM", () => {
		const GiB = 1024 * 1024 * 1024;
		expect(parseCgroupMemoryLimitBytes("max\n")).toBeUndefined();
		expect(parseCgroupMemoryLimitBytes("9223372036854771712\n")).toBeUndefined();
		expect(parseCgroupMemoryLimitBytes("not-a-number")).toBeUndefined();
		expect(parseCgroupMemoryLimitBytes(String(4 * GiB))).toBe(4 * GiB);

		expect(computeMemoryMaxWorkers(2 * GiB)).toBe(1);
		expect(computeMemoryMaxWorkers(4 * GiB)).toBe(4);
		expect(computeMemoryMaxWorkers(8 * GiB)).toBe(9);
		expect(resolveHardMaxWorkers(8, 4 * GiB)).toBe(4);
		expect(resolveHardMaxWorkers(2, 64 * GiB)).toBe(8);
		expect(resolveHardMaxWorkers(16, 64 * GiB)).toBe(16);
	});

	it("reserves one interactive slot only when effective capacity >= 2", () => {
		expect(resolveBackgroundMaxWorkers(1)).toBe(1);
		expect(resolveBackgroundMaxWorkers(2)).toBe(1);
		expect(resolveBackgroundMaxWorkers(3)).toBe(2);
		expect(resolveBackgroundMaxWorkers(5)).toBe(4);
	});

	it("applies exponential backoff and trips circuit breaker after max consecutive failures", async () => {
		const guard = new WorkerRestartGuard({
			baseDelayMs: 500,
			maxDelayMs: 4_000,
			maxConsecutiveFailures: 4,
			healthyAfterMs: 5_000,
		});
		const retry = vi.fn();

		expect(guard.isRapidFailure(false, 100)).toBe(true);
		expect(guard.isRapidFailure(true, 1_000)).toBe(true);
		expect(guard.isRapidFailure(true, 5_000)).toBe(false);

		expect(guard.scheduleFailureRetry(retry)).toEqual({ scheduled: true, tripped: false, delayMs: 500 });
		expect(guard.isBlocked()).toBe(true);
		await vi.advanceTimersByTimeAsync(499);
		expect(retry).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(retry).toHaveBeenCalledTimes(1);

		expect(guard.scheduleFailureRetry(retry)).toEqual({ scheduled: true, tripped: false, delayMs: 1_000 });
		await vi.advanceTimersByTimeAsync(1_000);
		expect(retry).toHaveBeenCalledTimes(2);

		expect(guard.scheduleFailureRetry(retry)).toEqual({ scheduled: true, tripped: false, delayMs: 2_000 });
		await vi.advanceTimersByTimeAsync(2_000);
		expect(retry).toHaveBeenCalledTimes(3);

		// 4th consecutive failure opens the circuit breaker and stops scheduling retries.
		expect(guard.scheduleFailureRetry(retry)).toEqual({ scheduled: false, tripped: true });
		expect(guard.isCircuitOpen()).toBe(true);
		expect(guard.isBlocked()).toBe(true);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(retry).toHaveBeenCalledTimes(3);

		// Explicit reset clears the failure streak and reopens recovery.
		guard.reset();
		expect(guard.isCircuitOpen()).toBe(false);
		expect(guard.isBlocked()).toBe(false);
		expect(guard.getFailureCount()).toBe(0);
	});

	it("cancels pending backoff timer on dispose", async () => {
		const guard = new WorkerRestartGuard({ baseDelayMs: 500 });
		const retry = vi.fn();
		guard.scheduleFailureRetry(retry);
		guard.dispose();
		await vi.advanceTimersByTimeAsync(5_000);
		expect(retry).not.toHaveBeenCalled();
		expect(guard.scheduleFailureRetry(retry)).toEqual({ scheduled: false, tripped: false });
	});
});
