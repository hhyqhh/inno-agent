import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HARD_MAX_WORKERS, resolveEffectiveMaxWorkers, WorkerRestartGuard } from "./worker-restart-guard.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
});

describe("worker-restart-guard", () => {
	it("caps Infinity at HARD_MAX_WORKERS while preserving finite limits", () => {
		expect(HARD_MAX_WORKERS).toBeGreaterThanOrEqual(8);
		expect(HARD_MAX_WORKERS).toBeLessThanOrEqual(16);
		expect(resolveEffectiveMaxWorkers(Number.POSITIVE_INFINITY)).toBe(HARD_MAX_WORKERS);
		expect(resolveEffectiveMaxWorkers(3)).toBe(3);
		expect(resolveEffectiveMaxWorkers(1)).toBe(1);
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
