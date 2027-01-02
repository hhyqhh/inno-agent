import type { ChannelRegistry } from "../channels/channel.js";
import type { CheckInStorePort } from "../shared/checkin-contract.js";
import { logger } from "../logger.js";
import { DEFAULT_SCHEDULER_TIMEZONE, endOfDayForTimeZone } from "./cron-utils.js";
import { pushThroughDefaultChannel } from "./job-runner.js";
import { registerDeferredRunHooks } from "./scheduler-tools.js";
import type { JobStore } from "./job-store.js";
import type { ScheduledJob } from "./types.js";

/** Countdown window shown for each reminder prompt (banner + notification). */
export const REMINDER_COUNTDOWN_MS = 60_000;
/** Delay between the end of one countdown window and the next follow-up reminder. */
export const REMINDER_REPEAT_INTERVAL_MS = 15 * 60_000;
/**
 * Minimum follow-up reminders after the initial fire alert when midnight arrives
 * before 3 repeats have been sent. Before 24:00 there is no repeat count cap.
 */
export const MIN_FOLLOW_UP_REMINDERS = 3;

export interface DeferredRun {
	jobId: string;
	jobName: string;
	occurrenceId: string;
	scheduledAt: string;
	/** ISO instant when the current reminder countdown ends (never auto-executes). */
	deadline: string;
	/** Number of follow-up reminders sent after the initial alert (0 = initial alert). */
	followUpCount?: number;
	/** True when no further follow-up reminder will fire after this countdown ends. */
	isFinalReminder?: boolean;
}

export interface DeferredRunWiring {
	jobStore: JobStore;
	channelRegistry: ChannelRegistry;
	checkInStore?: CheckInStorePort;
	/** Kept optional for caller compatibility; interactive jobs no longer auto-execute. */
	createSession?: (job: ScheduledJob) => Promise<string | null>;
}

type ReminderPhase = "active" | "waiting" | "stopped";

const MAX_STOPPED_REMINDERS = 64;
const STOPPED_RETENTION_AFTER_EOD_MS = 24 * 60 * 60_000;

interface ReminderEntry {
	jobId: string;
	jobName: string;
	occurrenceId: string;
	scheduledAt: string;
	endOfDayMs: number;
	followUpCount: number;
	phase: ReminderPhase;
	deadline: string;
	isFinalReminder: boolean;
	stoppedAtMs?: number;
	timer: ReturnType<typeof setTimeout> | null;
}

const wiring: { current: DeferredRunWiring | null } = { current: null };
// Keep entries across "active" -> "waiting" -> "stopped" so CronScheduler's 5s
// tick never re-fires the same occurrenceId after a reminder ends unanswered.
const reminders = new Map<string, ReminderEntry>();

function pruneStoppedReminders(nowMs: number = Date.now()): void {
	const stopped: Array<[string, number]> = [];
	for (const [id, entry] of [...reminders.entries()]) {
		if (entry.phase !== "stopped") continue;
		const expiresAt = Math.max(entry.endOfDayMs, entry.stoppedAtMs ?? 0) + STOPPED_RETENTION_AFTER_EOD_MS;
		if (nowMs >= expiresAt) {
			reminders.delete(id);
			continue;
		}
		stopped.push([id, entry.stoppedAtMs ?? entry.endOfDayMs]);
	}
	if (stopped.length <= MAX_STOPPED_REMINDERS) return;
	stopped.sort((a, b) => a[1] - b[1]);
	for (let i = 0; i < stopped.length - MAX_STOPPED_REMINDERS; i++) {
		reminders.delete(stopped[i]![0]);
	}
}

export function configureDeferredRuns(next: DeferredRunWiring): void {
	wiring.current = next;
}

export function listDeferredRuns(): DeferredRun[] {
	return [...reminders.values()]
		.filter((entry) => entry.phase === "active")
		.map((entry) => ({
			jobId: entry.jobId,
			jobName: entry.jobName,
			occurrenceId: entry.occurrenceId,
			scheduledAt: entry.scheduledAt,
			deadline: entry.deadline,
			followUpCount: entry.followUpCount,
			isFinalReminder: entry.isFinalReminder,
		}));
}

/** Interactive jobs no longer auto-execute; retained for route/tool hook compatibility. */
export function isDeferredExecuting(_occurrenceId: string): boolean {
	return false;
}

export function cancelDeferredRun(occurrenceId: string): DeferredRun | undefined {
	const entry = reminders.get(occurrenceId);
	if (!entry) return undefined;
	reminders.delete(occurrenceId);
	if (entry.timer) clearTimeout(entry.timer);
	logger.info({ jobId: entry.jobId, occurrenceId, phase: entry.phase }, "Deferred scheduled reminder cancelled");
	return {
		jobId: entry.jobId,
		jobName: entry.jobName,
		occurrenceId: entry.occurrenceId,
		scheduledAt: entry.scheduledAt,
		deadline: entry.deadline,
		followUpCount: entry.followUpCount,
		isFinalReminder: entry.isFinalReminder,
	};
}

/** Cancel every reminder belonging to a deleted/disabled/rescheduled job. */
export function cancelDeferredRunsForJob(jobId: string): number {
	let count = 0;
	for (const [occurrenceId, entry] of [...reminders.entries()]) {
		if (entry.jobId !== jobId) continue;
		reminders.delete(occurrenceId);
		if (entry.timer) clearTimeout(entry.timer);
		count++;
	}
	if (count > 0) {
		logger.info({ jobId, count }, "Cancelled deferred scheduled reminders for job");
	}
	return count;
}

/** Cancel every armed reminder timer (used during graceful server shutdown). */
export function cancelAllDeferredRuns(): number {
	let count = 0;
	for (const [occurrenceId, entry] of [...reminders.entries()]) {
		reminders.delete(occurrenceId);
		if (entry.timer) clearTimeout(entry.timer);
		count++;
	}
	return count;
}

function shouldStopAfterCountdown(entry: ReminderEntry, countdownEndMs: number): boolean {
	return countdownEndMs + REMINDER_REPEAT_INTERVAL_MS >= entry.endOfDayMs
		&& entry.followUpCount >= MIN_FOLLOW_UP_REMINDERS;
}

function pushReminderNotice(cfg: DeferredRunWiring, entry: ReminderEntry): void {
	const countdownSec = Math.round(REMINDER_COUNTDOWN_MS / 1000);
	const intervalMin = Math.round(REMINDER_REPEAT_INTERVAL_MS / 60_000);
	const tailText = entry.isFinalReminder
		? "这是本次最后一次提醒，未处理将记为未完成。"
		: `未响应将每隔 ${intervalMin} 分钟再次提醒，不会自动执行。`;
	const title = entry.followUpCount === 0
		? `🔔 定时任务「${entry.jobName}」已到时间`
		: `🔔 再次提醒：「${entry.jobName}」待开始（第 ${entry.followUpCount} 次）`;
	const text = entry.followUpCount === 0
		? `🔔 定时任务提醒\n\n「${entry.jobName}」已到时间，不会自动执行。\n\n请在 ${countdownSec} 秒内打开 Inno Agent 选择「立即执行」或「跳过」。${tailText}`
		: `🔔 定时任务再次提醒（第 ${entry.followUpCount} 次）\n\n「${entry.jobName}」仍待处理，不会自动执行。\n\n打开 Inno Agent 可立即执行或跳过。${tailText}`;
	void pushThroughDefaultChannel(
		cfg.channelRegistry,
		text,
		{ jobId: entry.jobId, runId: entry.occurrenceId },
		{
			tone: "accent",
			title,
			body: `任务不会自动执行，请在 **${countdownSec} 秒**内打开应用处理。${tailText}`,
			footerLeft: "触发方式：定时计划",
			footerRight: "未处理将记为未完成",
		},
	);
}

async function isEntryStillActionableAsync(cfg: DeferredRunWiring, entry: ReminderEntry): Promise<ScheduledJob | null> {
	const liveJob = cfg.jobStore.get(entry.jobId);
	if (!liveJob || !liveJob.enabled) return null;
	const claimed = cfg.checkInStore?.isOccurrenceClaimedAsync
		? await cfg.checkInStore.isOccurrenceClaimedAsync(entry.occurrenceId)
		: cfg.checkInStore?.isOccurrenceClaimed(entry.occurrenceId);
	if (claimed) return null;
	// Pass scheduledAt so follow-up checks after midnight still inspect the original day's slot.
	const slotDate = new Date(entry.scheduledAt);
	const occurrence = cfg.checkInStore?.getOccurrenceAsync
		? await cfg.checkInStore.getOccurrenceAsync(liveJob.id, entry.occurrenceId, slotDate)
		: cfg.checkInStore?.getOccurrence(liveJob.id, entry.occurrenceId, slotDate);
	if (occurrence && (occurrence.status === "success" || occurrence.status === "skipped")) return null;
	return liveJob;
}

function beginActiveWindow(cfg: DeferredRunWiring, entry: ReminderEntry): void {
	const countdownEndMs = Date.now() + REMINDER_COUNTDOWN_MS;
	entry.phase = "active";
	entry.deadline = new Date(countdownEndMs).toISOString();
	entry.isFinalReminder = shouldStopAfterCountdown(entry, countdownEndMs);
	pushReminderNotice(cfg, entry);
	entry.timer = setTimeout(() => {
		entry.timer = null;
		void handleCountdownEnd(entry);
	}, REMINDER_COUNTDOWN_MS);
	logger.info(
		{
			jobId: entry.jobId,
			occurrenceId: entry.occurrenceId,
			followUpCount: entry.followUpCount,
			deadline: entry.deadline,
			isFinalReminder: entry.isFinalReminder,
		},
		"Deferred scheduled reminder window started",
	);
}

async function handleCountdownEnd(entry: ReminderEntry): Promise<void> {
	if (reminders.get(entry.occurrenceId) !== entry) return;
	const cfg = wiring.current;
	if (!cfg) {
		reminders.delete(entry.occurrenceId);
		return;
	}
	const liveJob = await isEntryStillActionableAsync(cfg, entry);
	if (reminders.get(entry.occurrenceId) !== entry) return;
	if (!liveJob) {
		reminders.delete(entry.occurrenceId);
		logger.info({ jobId: entry.jobId, occurrenceId: entry.occurrenceId }, "Scheduled reminder stopped: slot settled or job unavailable");
		return;
	}
	const nowMs = Date.now();
	if (shouldStopAfterCountdown(entry, nowMs)) {
		// Leave the slot status as "pending" (incomplete) without writing "skipped",
		// and retain the stopped entry to prevent CronScheduler's 5s tick from re-firing.
		entry.phase = "stopped";
		entry.stoppedAtMs = nowMs;
		entry.timer = null;
		pruneStoppedReminders(nowMs);
		logger.info(
			{ jobId: entry.jobId, occurrenceId: entry.occurrenceId, followUpCount: entry.followUpCount },
			"Scheduled reminder stopped unanswered; slot remains incomplete",
		);
		return;
	}
	entry.phase = "waiting";
	entry.timer = setTimeout(() => {
		entry.timer = null;
		void handleRepeatTick(entry);
	}, REMINDER_REPEAT_INTERVAL_MS);
	logger.info(
		{
			jobId: entry.jobId,
			occurrenceId: entry.occurrenceId,
			followUpCount: entry.followUpCount,
			nextRemindAt: new Date(nowMs + REMINDER_REPEAT_INTERVAL_MS).toISOString(),
		},
		"Scheduled reminder countdown ended; waiting for next repeat",
	);
}

async function handleRepeatTick(entry: ReminderEntry): Promise<void> {
	if (reminders.get(entry.occurrenceId) !== entry) return;
	const cfg = wiring.current;
	if (!cfg) {
		reminders.delete(entry.occurrenceId);
		return;
	}
	const liveJob = await isEntryStillActionableAsync(cfg, entry);
	if (reminders.get(entry.occurrenceId) !== entry) return;
	if (!liveJob) {
		reminders.delete(entry.occurrenceId);
		logger.info({ jobId: entry.jobId, occurrenceId: entry.occurrenceId }, "Scheduled repeat reminder aborted: slot settled or job unavailable");
		return;
	}
	entry.jobName = liveJob.name;
	entry.followUpCount += 1;
	beginActiveWindow(cfg, entry);
}

/**
 * Interactive scheduled learning jobs never execute automatically: firing starts
 * a 60s reminder window (channel push + in-app banner), then repeats every 15m
 * after each unanswered countdown until midnight (24:00) — or until 3 follow-up
 * reminders have been sent if midnight arrives earlier. Unanswered slots stay
 * "pending" so check-in status treats them as incomplete.
 */
export function deferScheduledRun(job: ScheduledJob, scheduledAt: string, occurrenceId: string, startedAt?: number): void {
	const cfg = wiring.current;
	if (!cfg) return;
	// Expire/cap stopped entries before checking `reminders.has(...)` so
	// stale stopped one-off `job.runAt` entries are reclaimed promptly.
	pruneStoppedReminders();
	if (cfg.checkInStore?.isOccurrenceClaimed(occurrenceId)) return;
	if (reminders.has(occurrenceId)) return;

	// Bound memory across days for recurring jobs once a newer slot becomes due.
	if (!job.runAt) {
		const newSlotMs = Date.parse(scheduledAt);
		for (const [id, existing] of [...reminders.entries()]) {
			if (existing.jobId === job.id && existing.phase === "stopped" && Date.parse(existing.scheduledAt) < newSlotMs) {
				reminders.delete(id);
			}
		}
	}

	const endOfDayMs = endOfDayForTimeZone(new Date(scheduledAt), job.timezone || DEFAULT_SCHEDULER_TIMEZONE).getTime();
	const entry: ReminderEntry = {
		jobId: job.id,
		jobName: job.name,
		occurrenceId,
		scheduledAt,
		endOfDayMs,
		followUpCount: 0,
		phase: "active",
		deadline: new Date(Date.now() + REMINDER_COUNTDOWN_MS).toISOString(),
		isFinalReminder: false,
		timer: null,
	};
	reminders.set(occurrenceId, entry);
	if (startedAt === undefined || !Number.isFinite(startedAt)) {
		beginActiveWindow(cfg, entry);
		return;
	}

	// Reconstruct the original cadence. Restoring a window must never re-send its notification.
	const now = Date.now();
	const period = REMINDER_COUNTDOWN_MS + REMINDER_REPEAT_INTERVAL_MS;
	const cycle = Math.max(0, Math.floor((now - startedAt) / period));
	const deadline = startedAt + cycle * period + REMINDER_COUNTDOWN_MS;
	const lastCycle = Math.max(MIN_FOLLOW_UP_REMINDERS, Math.ceil((endOfDayMs - startedAt) / period) - 1);
	entry.followUpCount = cycle;
	entry.deadline = new Date(deadline).toISOString();
	entry.isFinalReminder = cycle >= lastCycle;
	if (cycle > lastCycle || (entry.isFinalReminder && now >= deadline)) {
		entry.phase = "stopped";
		entry.stoppedAtMs = now;
	} else if (now < deadline) {
		entry.timer = setTimeout(() => void handleCountdownEnd(entry), deadline - now);
	} else {
		entry.phase = "waiting";
		entry.timer = setTimeout(() => void handleRepeatTick(entry), deadline + REMINDER_REPEAT_INTERVAL_MS - now);
	}
}

registerDeferredRunHooks({
	cancelDeferredRun,
	cancelDeferredRunsForJob,
	isDeferredExecuting,
});
