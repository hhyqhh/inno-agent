import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChannelRegistry } from "../channels/channel.js";
import type { JobStore } from "./job-store.js";
import type { ScheduledJob } from "./types.js";
import { CronScheduler } from "./cron-scheduler.js";

const executeJobMock = vi.fn();

vi.mock("./job-runner.js", () => ({
	executeJob: (...args: unknown[]) => executeJobMock(...args),
}));

describe("CronScheduler lifecycle", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		executeJobMock.mockReset();
	});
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

	it("does not overlap ticks when jobStore.listAsync takes longer than the 5s interval", async () => {
		let releaseFirst!: () => void;
		const listAsync = vi.fn(
			() => new Promise<ScheduledJob[]>((resolve) => {
				if (!releaseFirst) {
					releaseFirst = () => resolve([]);
				} else {
					resolve([]);
				}
			}),
		);
		const jobStore = { listAsync } as unknown as JobStore;
		const scheduler = new CronScheduler(jobStore, new ChannelRegistry());

		scheduler.start();
		await vi.advanceTimersByTimeAsync(2_000);
		expect(listAsync).toHaveBeenCalledTimes(1);

		// Two more 5s intervals pass while the first tick is still awaiting I/O.
		await vi.advanceTimersByTimeAsync(10_000);
		expect(listAsync).toHaveBeenCalledTimes(1);

		releaseFirst();
		await vi.advanceTimersByTimeAsync(5_000);
		expect(listAsync).toHaveBeenCalledTimes(2);
		scheduler.stop();
	});

	it("enforces maxConcurrentJobs and dispatches deferred due jobs on subsequent ticks", async () => {
		const pastIso = new Date(Date.now() - 60_000).toISOString();
		const jobs: ScheduledJob[] = ["job-1", "job-2", "job-3", "job-4"].map((id) => ({
			id,
			name: id,
			cron: "0 9 * * *",
			timezone: "UTC",
			taskType: "custom_prompt",
			prompt: "ping",
			enabled: true,
			runAt: pastIso,
			createdAt: pastIso,
			updatedAt: pastIso,
			runCount: 0,
			failureCount: 0,
		}));

		const resolvers = new Map<string, () => void>();
		const completed = new Set<string>();
		executeJobMock.mockImplementation((job: ScheduledJob) => new Promise((resolve) => {
			resolvers.set(job.id, () => {
				completed.add(job.id);
				resolve({ success: true });
			});
		}));

		const jobStore = {
			listAsync: vi.fn(async () => jobs.filter((job) => !completed.has(job.id))),
		} as unknown as JobStore;
		const scheduler = new CronScheduler(jobStore, new ChannelRegistry(), undefined, { maxConcurrentJobs: 2 });

		scheduler.start();
		await vi.advanceTimersByTimeAsync(2_000);
		expect(executeJobMock).toHaveBeenCalledTimes(2);

		// Complete first two jobs; next tick should pick up the remaining two.
		resolvers.get("job-1")?.();
		resolvers.get("job-2")?.();
		await Promise.resolve();
		await vi.advanceTimersByTimeAsync(5_000);
		expect(executeJobMock).toHaveBeenCalledTimes(4);

		resolvers.get("job-3")?.();
		resolvers.get("job-4")?.();
		scheduler.stop();
	});

	it("disables a settled one-shot learning job on tick instead of scheduling next year", async () => {
		const now = new Date("2026-09-10T02:00:30.000Z");
		vi.setSystemTime(now);
		const scheduledAt = "2026-09-10T02:00:00.000Z";
		const job: ScheduledJob = {
			id: "job-once",
			name: "once learning",
			cron: "0 2 10 9 *",
			runAt: scheduledAt,
			timezone: "UTC",
			taskType: "daily_review",
			prompt: "review",
			enabled: true,
			createdAt: scheduledAt,
			updatedAt: scheduledAt,
			runCount: 0,
			failureCount: 0,
		};
		const mutate = vi.fn(async (_id: string, fn: (current: ScheduledJob) => Partial<ScheduledJob>) => fn(job));
		const jobStore = {
			listAsync: vi.fn(async () => [job]),
			mutate,
		} as unknown as JobStore;
		const checkInStore = {
			getOccurrence: vi.fn(() => ({
				occurrenceId: `${job.id}:${scheduledAt}`,
				jobId: job.id,
				jobName: job.name,
				taskType: job.taskType,
				scheduledAt,
				status: "success" as const,
			})),
			isOccurrenceClaimed: vi.fn(() => false),
			isOccurrenceClaimedAsync: vi.fn(async () => false),
			claimOccurrence: vi.fn(() => true),
			releaseOccurrenceClaim: vi.fn(),
			isCheckedInToday: vi.fn(() => true),
			resolveOccurrence: vi.fn(),
			recordOccurrence: vi.fn(),
		};

		const scheduler = new CronScheduler(jobStore, new ChannelRegistry(), checkInStore);
		scheduler.start();
		await vi.advanceTimersByTimeAsync(2_000);
		expect(mutate).toHaveBeenCalledTimes(1);
		await expect(mutate.mock.results[0].value).resolves.toMatchObject({ enabled: false });
		scheduler.stop();
	});
});
