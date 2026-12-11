import type { ChannelRegistry } from "../channels/channel.js";
import type { CheckInStorePort } from "../shared/checkin-contract.js";
import { logger } from "../logger.js";
import { executeJob, pushThroughDefaultChannel } from "./job-runner.js";
import { registerDeferredRunHooks } from "./scheduler-tools.js";
import type { JobStore } from "./job-store.js";
import type { ScheduledJob } from "./types.js";

/** Grace period between the scheduled fire time and auto-execution. */
const AUTO_EXECUTE_DELAY_MS = 15_000;

export interface DeferredRun {
	jobId: string;
	jobName: string;
	occurrenceId: string;
	scheduledAt: string;
	/** ISO instant after which the run auto-executes in a new conversation. */
	deadline: string;
}

export interface DeferredRunWiring {
	jobStore: JobStore;
	channelRegistry: ChannelRegistry;
	checkInStore?: CheckInStorePort;
	/** Create the conversation the auto-executed run will live in. */
	createSession: (job: ScheduledJob) => Promise<string | null>;
}

const wiring: { current: DeferredRunWiring | null } = { current: null };
const pending = new Map<string, DeferredRun & { timer: ReturnType<typeof setTimeout> }>();
const executing = new Set<string>();

export function configureDeferredRuns(next: DeferredRunWiring): void {
	wiring.current = next;
}

export function listDeferredRuns(): DeferredRun[] {
	return [...pending.values()].map(({ timer: _timer, ...run }) => run);
}

/** True while the auto-execution for this slot is already running. */
export function isDeferredExecuting(occurrenceId: string): boolean {
	return executing.has(occurrenceId);
}

export function cancelDeferredRun(occurrenceId: string): DeferredRun | undefined {
	const run = pending.get(occurrenceId);
	if (!run) return undefined;
	pending.delete(occurrenceId);
	clearTimeout(run.timer);
	logger.info({ jobId: run.jobId, occurrenceId }, "Deferred scheduled run cancelled");
	return run;
}

/** Cancel every pending deferred run belonging to a deleted/disabled/rescheduled job. */
export function cancelDeferredRunsForJob(jobId: string): number {
	let count = 0;
	for (const [occurrenceId, run] of [...pending.entries()]) {
		if (run.jobId !== jobId) continue;
		pending.delete(occurrenceId);
		clearTimeout(run.timer);
		count++;
	}
	if (count > 0) {
		logger.info({ jobId, count }, "Cancelled deferred scheduled runs for job");
	}
	return count;
}

/** Cancel every armed deferred run timer (used during graceful server shutdown). */
export function cancelAllDeferredRuns(): number {
	let count = 0;
	for (const [occurrenceId, run] of [...pending.entries()]) {
		pending.delete(occurrenceId);
		clearTimeout(run.timer);
		count++;
	}
	return count;
}

/**
 * Interactive scheduled learning jobs do not execute headless: firing arms a
 * short grace period (notify + in-app banner), then auto-executes in a fresh
 * conversation unless the user started it early or skipped the slot.
 */
export function deferScheduledRun(job: ScheduledJob, scheduledAt: string, occurrenceId: string): void {
	const cfg = wiring.current;
	if (!cfg) return;
	// A client takeover claims the slot for its streamed run — never re-arm
	// while it is being handled or already fulfilled.
	if (cfg.checkInStore?.isOccurrenceClaimed(occurrenceId)) return;
	if (pending.has(occurrenceId) || executing.has(occurrenceId)) return;
	const delaySec = AUTO_EXECUTE_DELAY_MS / 1000;
	void pushThroughDefaultChannel(
		cfg.channelRegistry,
		`🔔 定时任务就绪\n\n「${job.name}」将在 ${delaySec} 秒后自动开始执行。\n\n💡 打开 Inno Agent 可立即执行或跳过本次时段。`,
		{ jobId: job.id, runId: occurrenceId },
		{
			tone: "accent",
			title: `🔔 定时任务「${job.name}」已就绪`,
			body: `任务将在 **${delaySec} 秒**后自动在新对话中开始执行。`,
			footerLeft: "触发方式：定时计划",
			footerRight: "打开应用可立即执行或跳过",
		},
	);
	const timer = setTimeout(() => {
		pending.delete(occurrenceId);
		void autoExecute(job, scheduledAt, occurrenceId);
	}, AUTO_EXECUTE_DELAY_MS);
	pending.set(occurrenceId, {
		jobId: job.id,
		jobName: job.name,
		occurrenceId,
		scheduledAt,
		deadline: new Date(Date.now() + AUTO_EXECUTE_DELAY_MS).toISOString(),
		timer,
	});
	logger.info({ jobId: job.id, occurrenceId, deadline: new Date(Date.now() + AUTO_EXECUTE_DELAY_MS).toISOString() }, "Deferred scheduled run armed");
}

async function autoExecute(job: ScheduledJob, scheduledAt: string, occurrenceId: string): Promise<void> {
	const cfg = wiring.current;
	if (!cfg) return;
	// Re-read the live job so a job deleted or disabled during the grace period
	// never executes from a stale snapshot.
	const liveJob = cfg.jobStore.get(job.id);
	if (!liveJob || !liveJob.enabled) {
		logger.info({ jobId: job.id, occurrenceId }, "Deferred run aborted: job deleted or disabled");
		return;
	}
	// The user may have settled the slot manually while the timer ran.
	if (cfg.checkInStore) {
		const occurrence = cfg.checkInStore.getOccurrence(liveJob.id, occurrenceId);
		if (occurrence && (occurrence.status === "success" || occurrence.status === "skipped")) {
			logger.info({ jobId: liveJob.id, occurrenceId, status: occurrence.status }, "Deferred run obsolete: slot already settled");
			return;
		}
		// Claim the slot before executing so a concurrent manual run cannot
		// double-execute the same occurrence while headless auto-execution is in flight.
		if (!cfg.checkInStore.claimOccurrence(occurrenceId)) {
			logger.info({ jobId: liveJob.id, occurrenceId }, "Deferred run aborted: slot already claimed");
			return;
		}
	}
	executing.add(occurrenceId);
	try {
		let sessionPath: string | null = null;
		try {
			sessionPath = await cfg.createSession(liveJob);
		} catch (sessionErr) {
			const error = sessionErr instanceof Error ? sessionErr.message : String(sessionErr);
			logger.error({ err: sessionErr, jobId: liveJob.id, occurrenceId }, "Deferred run aborted: session creation failed");
			const finishedAt = new Date().toISOString();
			const runId = `run_ws_${Date.now().toString(36)}`;
			cfg.jobStore.appendRun({
				id: runId,
				jobId: liveJob.id,
				jobName: liveJob.name,
				occurrenceId,
				scheduledAt,
				status: "error",
				startedAt: finishedAt,
				finishedAt,
				durationMs: 0,
				error,
				trigger: "scheduled",
			});
			const occInput = {
				occurrenceId,
				jobId: liveJob.id,
				scheduledAt,
				status: "error" as const,
				runId,
				finishedAt,
				error,
			};
			if (cfg.checkInStore?.recordOccurrenceAsync) {
				await cfg.checkInStore.recordOccurrenceAsync(occInput);
			} else {
				cfg.checkInStore?.recordOccurrence(occInput);
			}
			await cfg.jobStore.mutate(liveJob.id, (current) => ({
				lastRunAt: finishedAt,
				lastStatus: "error",
				lastError: error,
				runCount: current.runCount + 1,
				failureCount: current.failureCount + 1,
			}));
			if (liveJob.delivery !== "in_app") {
				await pushThroughDefaultChannel(
					cfg.channelRegistry,
					`❌ 定时任务执行失败\n\n任务：${liveJob.name}\n原因：${error}`,
					{ jobId: liveJob.id, runId },
					{
						tone: "danger",
						title: `❌ 定时任务「${liveJob.name}」执行失败`,
						body: `原因：${error}`,
						footerLeft: "触发方式：定时计划",
						footerRight: "请检查工作区配置后重试",
					},
				);
			}
			cfg.checkInStore?.releaseOccurrenceClaim(occurrenceId);
			return;
		}
		if (!sessionPath) {
			logger.error({ jobId: liveJob.id, occurrenceId }, "Deferred run aborted: could not create session");
			cfg.checkInStore?.releaseOccurrenceClaim(occurrenceId);
			return;
		}
		const result = await executeJob(liveJob, cfg.jobStore, cfg.channelRegistry, "scheduled", cfg.checkInStore, {
			sessionPath,
			scheduledAt,
			occurrenceId,
		});
		logger.info({ jobId: liveJob.id, occurrenceId, runId: result.runId, success: result.success }, "Deferred scheduled run auto-executed");
		// A fulfilled slot stays claimed; a failed one is released so the
		// check-in card can retry it.
		if (!result.success) cfg.checkInStore?.releaseOccurrenceClaim(occurrenceId);
	} catch (err) {
		logger.error({ err, jobId: liveJob.id, occurrenceId }, "Deferred scheduled run failed");
		cfg.checkInStore?.releaseOccurrenceClaim(occurrenceId);
	} finally {
		executing.delete(occurrenceId);
	}
}

registerDeferredRunHooks({
	cancelDeferredRun,
	cancelDeferredRunsForJob,
	isDeferredExecuting,
});
