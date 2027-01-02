import { join, resolve } from "node:path";
import type { ScheduledJob } from "./types.js";
import type { JobStore } from "./job-store.js";
import type { ChannelNotificationCard, ChannelRegistry } from "../channels/channel.js";
import type { ExecutionLane } from "../agent/prompt-queue.js";
import { getTurnOrchestrator, type TrackedTurnHooks } from "../agent/turn-orchestrator.js";
import {
	createEmptySessionFile,
	getSessionDir,
} from "../agent/pi-runner.js";
import type { SessionStreamState } from "../chat/stream-registry.js";
import { computeNextRunAt, isOneShotCron } from "./cron-utils.js";
import { randomUUID } from "node:crypto";
import { logger, runWithLogContext } from "../logger.js";
import { telemetry } from "../telemetry/local-telemetry.js";
import { occurrenceIdFor, resolveSlotReferenceDate, type CheckInOccurrence, type CheckInStatus, type CheckInStorePort } from "../shared/checkin-contract.js";
import { registerJobExecutor } from "./scheduler-tools.js";

export interface JobRunResult {
	jobId: string;
	success: boolean;
	aborted?: boolean;
	output?: string;
	error?: string;
	pushedToChannel?: string;
	runId: string;
	checkInStatus?: CheckInStatus;
}

export type JobRunTrigger = "scheduled" | "manual" | "api";

export interface JobExecutionOptions {
	/** Explicit session target for a manual run initiated from the Web UI. */
	sessionPath?: string;
	/** Explicit daily plan slot selected by the check-in UI. */
	occurrenceId?: string;
	/** Scheduled instant used to derive a daily plan slot. */
	scheduledAt?: string;
	/** Explicit execution lane (manual runs use `"interactive"`, cron uses `"background"`). */
	lane?: ExecutionLane;
	/** Whether interactive question/permission bridges should bind for this turn. */
	interactiveUi?: boolean;
	/** Conflict handling when targeting a session (`"wait"` for cron, `"reject"` for manual API runs). */
	conflictPolicy?: "reject" | "wait";
	/** Pre-prepared `StreamRegistry` state owned by an HTTP SSE route before streaming starts. */
	preparedState?: SessionStreamState;
	/** Optional lifecycle hooks (e.g. shared chat baseline, trace, and workspace monitor hooks). */
	hooks?: TrackedTurnHooks;
}

export type JobSessionCreator = (job: ScheduledJob) => Promise<string>;
let configuredJobSessionCreator: JobSessionCreator | null = null;

/**
 * Register the server-owned session allocator for non-reminder scheduled runs
 * so newly created sessions inherit workspace bindings and `"scheduler"` origin
 * without coupling `scheduler/` to `server/` or `workspace/`.
 */
export function configureJobSessionCreator(creator: JobSessionCreator | null): void {
	configuredJobSessionCreator = creator;
}

/**
 * Execute a scheduled job:
 * 1. Run the job's prompt through the agent session
 * 2. If channel + target configured, push result to channel
 * 3. Update lastRunAt
 */
export async function executeJob(
	job: ScheduledJob,
	jobStore: JobStore,
	channelRegistry: ChannelRegistry,
	trigger: JobRunTrigger = "manual",
	checkInStore?: CheckInStorePort,
	options?: JobExecutionOptions,
): Promise<JobRunResult> {
	const runId = `run_${randomUUID().slice(0, 8)}`;
	return runWithLogContext(
		{ runId, ...(job.channel ? { channel: job.channel } : {}) },
		() => telemetry.startSpan(
			{ name: "scheduler.job", attributes: { jobId: job.id, trigger } },
			async () => {
	const startedAt = new Date();
	const isCheckInReminder = job.taskType === "check_in_reminder";
	const isReminderJob = job.taskType === "push_reminder" || isCheckInReminder;
	// One-shot semantics cover both reminders and learning tasks; failed learning
	// jobs stay enabled so the user can retry today, while settled runs disable.
	const oneShot = Boolean(job.runAt) || isOneShotCron(job.cron);
	const disableOnFailure = oneShot && isReminderJob;
	const requestedOccurrenceId = options?.occurrenceId
		?? (options?.scheduledAt ? occurrenceIdFor(job.id, options.scheduledAt) : undefined);
	// Post-midnight follow-up reminders execute under the original day's slot ID;
	// resolve against that slot's date (within ±24h) rather than `startedAt`.
	const explicitScheduledDate = options?.scheduledAt ? new Date(options.scheduledAt) : undefined;
	const slotReferenceDate = (explicitScheduledDate && Number.isFinite(explicitScheduledDate.getTime())
		? explicitScheduledDate
		: (requestedOccurrenceId ? resolveSlotReferenceDate(requestedOccurrenceId, startedAt) : undefined))
		?? startedAt;
	const requestedOccurrence = !isReminderJob && checkInStore && requestedOccurrenceId
		? checkInStore.getOccurrence(job.id, requestedOccurrenceId, slotReferenceDate)
		: undefined;
	const checkInOccurrence = !isReminderJob && checkInStore
		? checkInStore.resolveOccurrence(job.id, requestedOccurrenceId, slotReferenceDate)
		: undefined;
	// A selected slot must still belong to today's live plan. The route also
	// validates this before execution, but keeping the guard here prevents an
	// arbitrary client from attaching a run to a different job/date.
	if (!isReminderJob && checkInStore && requestedOccurrenceId && !checkInOccurrence) {
		if (trigger === "scheduled" && requestedOccurrence && (requestedOccurrence.status === "success" || requestedOccurrence.status === "skipped")) {
			return skipCompletedScheduledOccurrence(job, jobStore, runId, requestedOccurrence);
		}
		// A scheduled occurrence can be from the previous global day when the
		// process wakes up just after midnight. It still needs to run normally;
		// it simply cannot contribute to today's live check-in plan.
		if (trigger !== "scheduled" || requestedOccurrence) {
			return {
			jobId: job.id,
			runId,
			success: false,
			error: "Selected learning schedule slot is no longer available.",
			};
		}
		// Continue without attaching this run to a current-day occurrence.
	}

	const inferredChannel = !job.channel ? inferChannel(job, channelRegistry) : undefined;
	if (inferredChannel) {
		job.channel = inferredChannel;
	}

	await jobStore.mutate(job.id, () => ({
		...(inferredChannel ? { channel: inferredChannel } : {}),
		lastStatus: "running",
		lastError: undefined,
	}));

	try {
		const alreadyCheckedInToday = checkInStore
			? (checkInStore.isCheckedInTodayAsync
				? await checkInStore.isCheckedInTodayAsync()
				: checkInStore.isCheckedInToday())
			: false;
		if (isCheckInReminder && alreadyCheckedInToday) {
			const finishedAt = new Date();
			const output = "今天已经完成学习打卡，跳过提醒。";
			jobStore.appendRun({
				id: runId,
				jobId: job.id,
				jobName: job.name,
				status: "skipped",
				startedAt: startedAt.toISOString(),
				finishedAt: finishedAt.toISOString(),
				durationMs: finishedAt.getTime() - startedAt.getTime(),
				outputPreview: output,
				trigger,
			});
			await jobStore.mutate(job.id, (current) => ({
				lastRunAt: finishedAt.toISOString(),
				lastStatus: "skipped",
				lastError: undefined,
				enabled: oneShot && current.runAt === job.runAt && current.cron === job.cron ? false : current.enabled,
				runCount: current.runCount + 1,
			}));
		logger.info({ jobId: job.id, runId, trigger, occurrenceId: requestedOccurrenceId }, "Job run skipped: already checked in today");
		return { jobId: job.id, runId, success: true, output };
	}

	// Reminder jobs never write to chat sessions (they deliver via external
	// channels or the persistent in-app banner store), so only resolve a session
	// path for agent-executed tasks.
	const resolveScheduledSessionPath = async (): Promise<string> => {
		if (options?.sessionPath) return options.sessionPath;
		if (configuredJobSessionCreator) return configuredJobSessionCreator(job);
		const sessionId = await createEmptySessionFile();
		const sessionDir = typeof getSessionDir === "function" ? getSessionDir() : "";
		return sessionDir ? resolve(join(sessionDir, sessionId)) : sessionId;
	};

	const targetSessionPath = isReminderJob ? undefined : await resolveScheduledSessionPath();

	let output = "";
	let abortedReason: string | undefined;
	if (job.taskType === "push_reminder") {
		output = formatReminderOutput(job.prompt);
	} else if (isCheckInReminder) {
		output = formatCheckInReminderOutput(job.prompt);
	} else {
		const turnResult = await getTurnOrchestrator().runManagedTurnResult({
			source: "scheduler",
			lane: options?.lane,
			sessionPath: targetSessionPath!,
			prompt: job.prompt,
			workspaceId: job.workspaceId ?? undefined,
			interactiveUi: options?.interactiveUi,
			conflictPolicy: options?.conflictPolicy,
			preparedState: options?.preparedState,
			hooks: options?.hooks,
		});
		output = turnResult.output;
		if (turnResult.status === "aborted") {
			abortedReason = turnResult.reason || "cancelled";
		} else if (turnResult.status === "error") {
			throw turnResult.error instanceof Error
				? turnResult.error
				: new Error(String(turnResult.error || "Job turn failed"));
		}
	}

	if (abortedReason !== undefined) {
		const finishedAt = new Date();
		const isUserStop = abortedReason === "cancelled"
			|| abortedReason === "job_aborted"
			|| abortedReason === "cancelled_before_start"
			|| abortedReason === "turn_aborted";
		const error = isUserStop ? "Stopped by user" : `Job aborted: ${abortedReason}`;
		logger.info({ jobId: job.id, runId, trigger, reason: abortedReason }, "Job run aborted");
		jobStore.appendRun({
			id: runId,
			jobId: job.id,
			jobName: job.name,
			...checkInRunFields(checkInOccurrence),
			status: "error",
			startedAt: startedAt.toISOString(),
			finishedAt: finishedAt.toISOString(),
			durationMs: finishedAt.getTime() - startedAt.getTime(),
			...(output ? { outputPreview: output.slice(0, 1000) } : {}),
			error,
			trigger,
		});
		const checkInStatus = await reconcileCheckIn(
			checkInStore,
			checkInOccurrence,
			runId,
			"error",
			finishedAt,
			error,
		);
		await jobStore.mutate(job.id, (current) => ({
			lastRunAt: finishedAt.toISOString(),
			lastStatus: "error",
			lastError: error,
			// Keep interrupted non-reminder one-shot jobs enabled so users can retry.
			enabled: disableOnFailure && current.runAt === job.runAt && current.cron === job.cron ? false : current.enabled,
			runCount: current.runCount + 1,
			failureCount: current.failureCount + 1,
		}));
		return {
			jobId: job.id,
			runId,
			success: false,
			aborted: true,
			output,
			error,
			checkInStatus,
		};
	}

		let pushedToChannel: string | undefined;
		let pushSkippedReason: string | undefined;
		const target = job.channel ? (job.target ?? channelRegistry.getDefaultTarget(job.channel)) : undefined;
		if (job.delivery === "in_app") {
			// Delivered via the persistent in-app reminder banner below.
		} else if (job.channel && target) {
			const channel = channelRegistry.get(job.channel);
			if (channel) {
				if (isReminderJob && channel.pushNotification) {
					const card: ChannelNotificationCard = isCheckInReminder
						? {
							tone: "warning",
							title: `⏰ ${job.name || "今日学习打卡提醒"}`,
							body: output,
							footerLeft: "学习打卡提醒",
							footerRight: "完成今日计划后自动打卡",
						}
						: {
							tone: "accent",
							title: `🔔 ${job.name || "定时提醒"}`,
							body: output,
							footerLeft: "定时提醒",
						};
					await channel.pushNotification(target, card, output);
				} else {
					await channel.push(target, output);
				}
				pushedToChannel = job.channel;
				if (!job.target) {
					await jobStore.mutate(job.id, () => ({ target }));
				}
			} else {
				pushSkippedReason = `Channel not registered: ${job.channel}`;
			}
		} else if (job.channel && !target) {
			pushSkippedReason = `No push target for channel: ${job.channel}`;
		} else if (!job.channel) {
			pushSkippedReason = "No channel configured";
		}

		// Scheduled learning runs are headless — without a notice the user has
		// no signal at all that the task fired. Best-effort ping through the
		// first registered default channel; never fails the run.
		if (trigger === "scheduled" && !isReminderJob && !pushedToChannel) {
			const excerpt = output.slice(0, 300);
			const durationSec = ((Date.now() - startedAt.getTime()) / 1000).toFixed(1);
			const notified = await pushThroughDefaultChannel(
				channelRegistry,
				`✅ 定时任务已完成\n\n任务：${job.name}（耗时 ${durationSec}s）\n\n${excerpt}`,
				{ jobId: job.id, runId },
				{
					tone: "success",
					title: `✅ 定时任务「${job.name}」已完成`,
					body: excerpt || "任务已顺利完成。",
					footerLeft: `耗时：${durationSec}s`,
					footerRight: "完整记录已存入对话",
				},
			);
			if (notified) pushedToChannel = notified;
		}

		// Persist an in-app banner for pure in-app reminders (or reminders without
		// a configured external channel). External pushes that succeeded do not
		// duplicate into the in-app banner.
		if (isReminderJob && (job.delivery === "in_app" || (!pushedToChannel && !job.channel))) {
			const reminderTaskType = isCheckInReminder ? "check_in_reminder" : "push_reminder";
			await jobStore.inAppReminders.upsertAsync({
				jobId: job.id,
				jobName: job.name || (isCheckInReminder ? "今日学习打卡提醒" : "定时提醒"),
				taskType: reminderTaskType,
				body: output,
			});
			logger.info({ jobId: job.id, runId, taskType: reminderTaskType }, "In-app reminder persisted");
		}

		// For reminder jobs with an explicitly configured channel, delivery is
		// the entire point of the job —
		// if it could not be delivered, treat the run as a failure so the
		// user sees an alert in the UI instead of a silent skip.
		const reminderDeliveryFailed = isReminderJob && job.delivery !== "in_app" && Boolean(job.channel) && !pushedToChannel;

		const finishedAt = new Date();

		if (reminderDeliveryFailed) {
			const error = pushSkippedReason ?? "Reminder could not be delivered";
			logger.warn({ jobId: job.id, runId, trigger, channel: job.channel, pushSkippedReason }, "Reminder delivery failed");
			jobStore.appendRun({
				id: runId,
				jobId: job.id,
				jobName: job.name,
				status: "error",
				startedAt: startedAt.toISOString(),
				finishedAt: finishedAt.toISOString(),
				durationMs: finishedAt.getTime() - startedAt.getTime(),
				outputPreview: output.slice(0, 1000),
				error,
				pushSkippedReason,
				trigger,
			});
			// mutate() re-reads fresh state inside a per-job chain — counters are
			// incremented from the latest persisted values, not this run's stale
			// `job` snapshot (overlapping runs would otherwise lose increments).
			// nextRunAt is intentionally omitted: mutate() recomputes it from
			// cron/timezone/enabled, so any value passed here would be dead code.
			await jobStore.mutate(job.id, (current) => ({
				lastRunAt: finishedAt.toISOString(),
				lastStatus: "error",
				lastError: error,
				enabled: oneShot && current.runAt === job.runAt && current.cron === job.cron ? false : current.enabled,
				runCount: current.runCount + 1,
				failureCount: current.failureCount + 1,
			}));
			return { jobId: job.id, runId, success: false, error };
		}

		jobStore.appendRun({
			id: runId,
			jobId: job.id,
			jobName: job.name,
			...checkInRunFields(checkInOccurrence),
			status: "success",
			startedAt: startedAt.toISOString(),
			finishedAt: finishedAt.toISOString(),
			durationMs: finishedAt.getTime() - startedAt.getTime(),
			outputPreview: output.slice(0, 1000),
			pushedToChannel,
			pushSkippedReason,
			trigger,
		});
		const checkInStatus = await reconcileCheckIn(
			checkInStore,
			checkInOccurrence,
			runId,
			"success",
			finishedAt,
			undefined,
		);
		// When a user completes a planned slot early, calculate the next run
		// after that slot rather than after the wall-clock completion time.
		// This keeps a daily 21:00 task from showing 21:00 today after an
		// early manual completion at (for example) 16:52.
		const nextRunAt = !oneShot && checkInOccurrence
			? computeNextRunAt(job.cron, job.timezone, new Date(checkInOccurrence.scheduledAt))
			: undefined;
		await jobStore.mutate(job.id, (current) => ({
			lastRunAt: finishedAt.toISOString(),
			lastStatus: "success",
			lastError: undefined,
			enabled: oneShot && current.runAt === job.runAt && current.cron === job.cron ? false : current.enabled,
			runCount: current.runCount + 1,
			...(nextRunAt ? { nextRunAt } : {}),
		}));

		logger.info({
			jobId: job.id,
			runId,
			trigger,
			taskType: job.taskType,
			durationMs: finishedAt.getTime() - startedAt.getTime(),
			pushedToChannel,
			checkInStatus,
		}, "Job run finished");
		return { jobId: job.id, runId, success: true, output, pushedToChannel, checkInStatus };
	} catch (err) {
		const error = err instanceof Error ? err.message : String(err);
		logger.error({ err, jobId: job.id, jobName: job.name, taskType: job.taskType, trigger }, "Job execution failed");
		if (trigger === "scheduled" && job.delivery !== "in_app") {
			// A scheduled failure has no one watching — mirror the error to the
			// user's default channel so it does not pass unnoticed.
			await pushThroughDefaultChannel(
				channelRegistry,
				`❌ 定时任务执行失败\n\n任务：${job.name}\n原因：${error}`,
				{ jobId: job.id, runId },
				{
					tone: "danger",
					title: `❌ 定时任务「${job.name}」执行失败`,
					body: `原因：\`${error}\``,
					footerLeft: "触发方式：定时计划",
					footerRight: "可在应用内手动重试",
				},
			);
		}
		const finishedAt = new Date();
		let finalizedJobStatus = false;
		let checkInStatus: Awaited<ReturnType<typeof reconcileCheckIn>> | undefined;
		try {
			jobStore.appendRun({
				id: runId,
				jobId: job.id,
				jobName: job.name,
				...checkInRunFields(checkInOccurrence),
				status: "error",
				startedAt: startedAt.toISOString(),
				finishedAt: finishedAt.toISOString(),
				durationMs: finishedAt.getTime() - startedAt.getTime(),
				error,
				trigger,
			});
			checkInStatus = await reconcileCheckIn(
				checkInStore,
				checkInOccurrence,
				runId,
				"error",
				finishedAt,
				error,
			);
		} finally {
			try {
				await jobStore.mutate(job.id, (current) => ({
					lastRunAt: finishedAt.toISOString(),
					lastStatus: "error",
					lastError: error,
					enabled: disableOnFailure && current.runAt === job.runAt && current.cron === job.cron ? false : current.enabled,
					runCount: current.runCount + 1,
					failureCount: current.failureCount + 1,
				}));
				finalizedJobStatus = true;
			} catch (mutateErr) {
				logger.warn({ err: mutateErr, jobId: job.id, runId }, "Failed to clear running job status after error");
			}
		}
		if (!finalizedJobStatus) {
			logger.warn({ jobId: job.id, runId }, "Job status mutation did not complete cleanly after error");
		}
		return { jobId: job.id, runId, success: false, error, checkInStatus };
	}
		}),
	);
}

function checkInRunFields(occurrence: CheckInOccurrence | undefined): Pick<JobRunResult, never> & { occurrenceId?: string; scheduledAt?: string } {
	return occurrence
		? { occurrenceId: occurrence.occurrenceId, scheduledAt: occurrence.scheduledAt }
		: {};
}

async function skipCompletedScheduledOccurrence(
	job: ScheduledJob,
	jobStore: JobStore,
	runId: string,
	occurrence: CheckInOccurrence,
): Promise<JobRunResult> {
	const startedAt = new Date();
	const finishedAt = new Date();
	const output = "计划时段已完成，跳过重复执行。";
	const oneShot = Boolean(job.runAt) || isOneShotCron(job.cron);
	const nextRunAt = oneShot ? undefined : computeNextRunAt(job.cron, job.timezone, new Date(occurrence.scheduledAt));
	jobStore.appendRun({
		id: runId,
		jobId: job.id,
		jobName: job.name,
		...checkInRunFields(occurrence),
		status: "skipped",
		startedAt: startedAt.toISOString(),
		finishedAt: finishedAt.toISOString(),
		durationMs: 0,
		outputPreview: output,
		trigger: "scheduled",
	});
	await jobStore.mutate(job.id, (current) => ({
		lastRunAt: finishedAt.toISOString(),
		lastStatus: "skipped",
		lastError: undefined,
		enabled: oneShot && current.runAt === job.runAt && current.cron === job.cron ? false : current.enabled,
		runCount: current.runCount + 1,
		...(nextRunAt ? { nextRunAt } : {}),
	}));
	logger.info({ jobId: job.id, runId, occurrenceId: occurrence.occurrenceId }, "Job run skipped: planned slot already completed");
	return {
		jobId: job.id,
		runId,
		success: true,
		output,
	};
}

async function reconcileCheckIn(
	checkInStore: CheckInStorePort | undefined,
	occurrence: CheckInOccurrence | undefined,
	runId: string,
	status: "success" | "error" | "skipped",
	finishedAt: Date,
	error: string | undefined,
): Promise<CheckInStatus | undefined> {
	if (!checkInStore || !occurrence) return undefined;
	const input = {
		occurrenceId: occurrence.occurrenceId,
		jobId: occurrence.jobId,
		scheduledAt: occurrence.scheduledAt,
		status,
		runId,
		finishedAt: finishedAt.toISOString(),
		error,
	};
	const result = checkInStore.recordOccurrenceAsync
		? await checkInStore.recordOccurrenceAsync(input)
		: checkInStore.recordOccurrence(input);
	return result.status;
}

function formatReminderOutput(prompt: string): string {
	const trimmed = prompt.trim();
	if (!trimmed) return "提醒时间到了。";
	return trimmed
		.replace(/^提醒学习者[：:]\s*/, "")
		.replace(/^提醒我[：:]\s*/, "")
		.trim() || trimmed;
}

const LEGACY_CHECK_IN_REMINDER_PROMPTS = new Set([
	"检查今日学习打卡状态，若未完成则发送温和提醒。",
	"Check today's study check-in status and send a gentle reminder if incomplete.",
]);

function formatCheckInReminderOutput(prompt: string): string {
	const trimmed = prompt.trim();
	// Map legacy instruction-style preset prompts to user-facing reminder text
	// because check_in_reminder delivers directly without invoking the LLM.
	if (!trimmed || LEGACY_CHECK_IN_REMINDER_PROMPTS.has(trimmed)) {
		return "今日学习打卡尚未完成，记得抽空完成学习计划。";
	}
	return trimmed;
}

function inferChannel(job: ScheduledJob, channelRegistry: ChannelRegistry): ScheduledJob["channel"] | undefined {
	if (job.delivery === "in_app") return undefined;
	if (job.channel) return job.channel;
	if (job.taskType === "push_reminder") {
		// Fallback: any channel with a default target
		for (const name of ["feishu", "wechat", "qq", "wecom"] as const) {
			if (channelRegistry.getDefaultTarget(name)) return name;
		}
	}
	return undefined;
}


/**
 * Best-effort delivery of a short notice through the first registered channel
 * that has a default target (same preference order as reminder pushes). Used
 * so scheduled runs leave a visible trace for the user; failures are logged
 * and swallowed — a notification problem must never fail the job.
 */
export async function pushThroughDefaultChannel(
	channelRegistry: ChannelRegistry,
	text: string,
	scope: { jobId: string; runId: string },
	card?: ChannelNotificationCard,
): Promise<string | undefined> {
	for (const name of ["feishu", "wechat", "qq", "wecom"] as const) {
		const channel = channelRegistry.get(name);
		const target = channelRegistry.getDefaultTarget(name);
		if (!channel || !target) continue;
		try {
			if (card && channel.pushNotification) {
				await channel.pushNotification(target, card, text);
			} else {
				await channel.push(target, text);
			}
			logger.info({ jobId: scope.jobId, runId: scope.runId, channel: name }, "Scheduled run notice pushed");
			return name;
		} catch (err) {
			logger.warn({ err, jobId: scope.jobId, runId: scope.runId, channel: name }, "Scheduled run notice push failed");
			return undefined;
		}
	}
	return undefined;
}

registerJobExecutor(executeJob);