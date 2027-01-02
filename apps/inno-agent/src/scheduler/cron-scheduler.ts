import type { JobStore } from "./job-store.js";
import type { ChannelRegistry } from "../channels/channel.js";
import { executeJob } from "./job-runner.js";
import { computeNextRunAt, getCronDueAt, isOneShotCron } from "./cron-utils.js";
import { deferScheduledRun } from "./deferred-runs.js";
import { isLearningJob, occurrenceIdFor, type CheckInStorePort } from "../shared/checkin-contract.js";
import { logger } from "../logger.js";

export interface CronSchedulerOptions {
	/** Maximum number of scheduled jobs executing concurrently (default: 3). */
	maxConcurrentJobs?: number;
}

const DEFAULT_MAX_CONCURRENT_JOBS = 3;

/**
 * In-process cron scheduler.
 * Checks all enabled jobs every 5 seconds and executes any that are due —
 * the cadence bounds how late a reminder can appear after the fire time.
 */
export class CronScheduler {
	private initialTimer: ReturnType<typeof setTimeout> | null = null;
	private interval: ReturnType<typeof setInterval> | null = null;
	private stopped = false;
	private tickInFlight = false;
	private running = new Set<string>(); // prevent overlapping runs
	private readonly maxConcurrentJobs: number;

	constructor(
		private jobStore: JobStore,
		private channelRegistry: ChannelRegistry,
		private checkInStore?: CheckInStorePort,
		options?: CronSchedulerOptions,
	) {
		const limit = options?.maxConcurrentJobs;
		this.maxConcurrentJobs = typeof limit === "number" && Number.isFinite(limit) && limit >= 1
			? Math.floor(limit)
			: DEFAULT_MAX_CONCURRENT_JOBS;
	}

	/**
	 * Start the scheduler. Checks every 5 seconds.
	 */
	start(): void {
		this.stopped = false;
		// Run an initial check after a short delay
		this.initialTimer = setTimeout(() => {
			this.initialTimer = null;
			void this.tick();
		}, 2_000);

		// Then check every 5 seconds
		this.interval = setInterval(() => void this.tick(), 5_000);
		logger.info("[scheduler] started, checking jobs every 5s");
	}

	stop(): void {
		this.stopped = true;
		if (this.initialTimer) {
			clearTimeout(this.initialTimer);
			this.initialTimer = null;
		}
		if (this.interval) {
			clearInterval(this.interval);
			this.interval = null;
		}
	}

	private async tick(): Promise<void> {
		// Prevent overlapping ticks if jobStore I/O exceeds the 5s poll interval.
		if (this.stopped || this.tickInFlight) return;
		this.tickInFlight = true;
		try {
			const jobs = await this.jobStore.listAsync();
			if (this.stopped) return;
			const now = new Date();

			for (const job of jobs) {
				if (!job.enabled) continue;
				if (this.running.has(job.id)) continue; // already running

				const scheduledAt = job.runAt
					? (+new Date(job.runAt) <= +now ? job.runAt : undefined)
					: getCronDueAt(job.cron, job.timezone, job.lastRunAt, now)
						?? (isLearningJob(job) && !job.lastRunAt ? job.reminderCycle?.scheduledAt : undefined);
				if (scheduledAt) {
					// Interactive (learning) jobs never execute automatically: notify + start
					// the reminder countdown, repeating every 15m until midnight (or 3 follow-ups).
					// The reminder bookkeeping also suppresses re-firing every tick.
					if (this.checkInStore && isLearningJob(job)) {
						const occurrenceId = occurrenceIdFor(job.id, scheduledAt);
						// Slot already settled today (completed early or skipped)? Advance
						// schedule bookkeeping silently without overwriting lastStatus or
						// appending a duplicate "skipped" run record.
						const slotDate = new Date(scheduledAt);
						const slot = this.checkInStore.getOccurrenceAsync
							? await this.checkInStore.getOccurrenceAsync(job.id, occurrenceId, slotDate)
							: this.checkInStore.getOccurrence(job.id, occurrenceId, slotDate);
						if (slot && (slot.status === "success" || slot.status === "skipped")) {
							const oneShot = Boolean(job.runAt) || isOneShotCron(job.cron);
							const nextRunAt = oneShot ? undefined : computeNextRunAt(job.cron, job.timezone, new Date(scheduledAt));
							await this.jobStore.mutate(job.id, (current) => {
								const currentLast = current.lastRunAt ? +new Date(current.lastRunAt) : 0;
								const slotTime = +new Date(scheduledAt);
								return {
									lastRunAt: currentLast >= slotTime ? current.lastRunAt : scheduledAt,
									...(oneShot && current.runAt === job.runAt && current.cron === job.cron ? { enabled: false } : {}),
									...(nextRunAt ? { nextRunAt } : {}),
								};
							});
							continue;
						}
						const claimed = this.checkInStore.isOccurrenceClaimedAsync
							? await this.checkInStore.isOccurrenceClaimedAsync(occurrenceId)
							: this.checkInStore.isOccurrenceClaimed(occurrenceId);
						if (claimed) {
							logger.debug({ jobId: job.id, occurrenceId }, "scheduler skipping learning reminder: slot claimed");
							continue;
						}
						if (this.stopped) return;
						if (job.reminderCycle?.scheduledAt === scheduledAt) {
							deferScheduledRun(job, scheduledAt, occurrenceId, Date.parse(job.reminderCycle.startedAt));
							continue;
						}
						// Persist the delivery claim before queuing any external notification.
						let claimedHere = false;
						const updated = await this.jobStore.mutate(job.id, (current) => {
							if (!current.enabled || current.cron !== job.cron || current.runAt !== job.runAt
								|| current.timezone !== job.timezone || current.reminderCycle?.scheduledAt === scheduledAt) return {};
							claimedHere = true;
							return { reminderCycle: { scheduledAt, startedAt: now.toISOString() } };
						});
						if (claimedHere && updated && !this.stopped) deferScheduledRun(updated, scheduledAt, occurrenceId);
						continue;
					}
					if (this.running.size >= this.maxConcurrentJobs) {
						logger.debug(
							{ jobId: job.id, running: this.running.size, maxConcurrentJobs: this.maxConcurrentJobs },
							"scheduler concurrency cap reached; deferring due job to next tick",
						);
						continue;
					}
					this.running.add(job.id);
					logger.info({ jobId: job.id, jobName: job.name }, "scheduler executing job");

					executeJob(job, this.jobStore, this.channelRegistry, "scheduled", this.checkInStore, {
						scheduledAt,
						occurrenceId: this.checkInStore ? occurrenceIdFor(job.id, scheduledAt) : undefined,
					})
						.then((result) => {
							if (result.success) {
								logger.info({ jobId: job.id, pushedToChannel: result.pushedToChannel }, "scheduler job completed");
							} else {
								logger.error({ jobId: job.id, error: result.error }, "scheduler job failed");
							}
						})
						.catch((err) => {
							logger.error({ err, jobId: job.id }, "scheduler job error");
						})
						.finally(() => {
							this.running.delete(job.id);
						});
				}
			}
		} finally {
			this.tickInFlight = false;
		}
	}
}
