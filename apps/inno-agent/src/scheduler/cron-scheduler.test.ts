import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChannelRegistry } from "../channels/channel.js";
import type { JobStore } from "./job-store.js";
import { CronScheduler } from "./cron-scheduler.js";

describe("CronScheduler lifecycle", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => {
		vi.clearAllTimers();
		vi.useRealTimers();
	});

	it("clears both the initial 2s check and recurring 5s interval on stop()", async () => {
		const listAsync = vi.fn(async () => []);
		const jobStore = { listAsync } as unknown as JobStore;
		const scheduler = new CronScheduler(jobStore, new ChannelRegistry());

		scheduler.start();
		scheduler.stop();

		await vi.advanceTimersByTimeAsync(15_000);
		expect(listAsync).not.toHaveBeenCalled();
	});

	it("runs ticks while started and stops further ticks once stop() is called", async () => {
		const listAsync = vi.fn(async () => []);
		const jobStore = { listAsync } as unknown as JobStore;
		const scheduler = new CronScheduler(jobStore, new ChannelRegistry());

		scheduler.start();
		await vi.advanceTimersByTimeAsync(2_000);
		expect(listAsync).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(5_000);
		expect(listAsync).toHaveBeenCalledTimes(2);

		scheduler.stop();
		await vi.advanceTimersByTimeAsync(15_000);
		expect(listAsync).toHaveBeenCalledTimes(2);
	});
});
