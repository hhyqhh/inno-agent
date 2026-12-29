import type { ScheduledJob } from "../scheduler/types.js";
import { dateKeyForTimeZone, getCronOccurrencesForDate } from "../scheduler/cron-utils.js";
import { isLearningJob, occurrenceIdFor, type CheckInOccurrenceStatus } from "../shared/checkin-contract.js";

export interface StreakOccurrenceRecord {
	occurrenceId: string;
	date: string;
	status: Exclude<CheckInOccurrenceStatus, "pending">;
}

const MAX_NEUTRAL_GAP_DAYS = 366;

/** Enumerate a job's scheduled instants on one calendar day, respecting `runAt` for one-shot jobs. */
export function scheduledOccurrencesForDate(job: ScheduledJob, dateKey: string, dayTimezone: string): string[] {
	if (job.runAt) {
		const ms = Date.parse(job.runAt);
		if (!Number.isFinite(ms)) return [];
		return dateKeyForTimeZone(new Date(ms), dayTimezone) === dateKey ? [job.runAt] : [];
	}
	return getCronOccurrencesForDate(job.cron, job.timezone, dateKey, dayTimezone);
}

function nextDateKey(date: string): string {
	const [year, month, day] = date.split("-").map(Number);
	const next = new Date(Date.UTC(year, month - 1, day + 1));
	return [next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate()]
		.map((part) => String(part).padStart(2, "0"))
		.join("-");
}

function previousDateKey(date: string): string {
	const [year, month, day] = date.split("-").map(Number);
	const previous = new Date(Date.UTC(year, month - 1, day - 1));
	return [previous.getUTCFullYear(), previous.getUTCMonth() + 1, previous.getUTCDate()]
		.map((part) => String(part).padStart(2, "0"))
		.join("-");
}

/**
 * Determine whether an uncompleted calendar day had no required learning tasks
 * (e.g. weekend for weekday-only jobs or all-skipped day) so it neither increments
 * nor breaks the user's check-in streak. Falls back to strict consecutive days
 * when no active learning job existed on that date.
 */
export function createNeutralGapDayChecker(
	allJobs: ScheduledJob[],
	occurrenceRecordsList: readonly StreakOccurrenceRecord[],
	timezone: string,
): (dateKey: string) => boolean {
	const recordsByDate = new Map<string, StreakOccurrenceRecord[]>();
	for (const rec of occurrenceRecordsList) {
		const bucket = recordsByDate.get(rec.date);
		if (bucket) bucket.push(rec);
		else recordsByDate.set(rec.date, [rec]);
	}
	const enabledLearningJobs = allJobs
		.filter((job) => job.enabled && isLearningJob(job))
		.map((job) => ({
			job,
			createdDate: Number.isFinite(Date.parse(job.createdAt))
				? dateKeyForTimeZone(new Date(job.createdAt), timezone)
				: "9999-12-31",
		}));
	const cache = new Map<string, boolean>();

	return (dateKey: string): boolean => {
		const cached = cache.get(dateKey);
		if (cached !== undefined) return cached;

		const records = recordsByDate.get(dateKey);
		const activeJobs = enabledLearningJobs.filter((entry) => entry.createdDate <= dateKey);
		let neutral = false;

		if (records && records.length > 0) {
			const allSkipped = records.every((rec) => rec.status === "skipped");
			if (allSkipped) {
				const skippedIds = new Set(records.map((rec) => rec.occurrenceId));
				const hasUnskippedActiveSlot = activeJobs.some((entry) =>
					scheduledOccurrencesForDate(entry.job, dateKey, timezone).some(
						(at) => !skippedIds.has(occurrenceIdFor(entry.job.id, at)),
					),
				);
				neutral = !hasUnskippedActiveSlot;
			}
		} else if (activeJobs.length > 0) {
			neutral = !activeJobs.some((entry) => scheduledOccurrencesForDate(entry.job, dateKey, timezone).length > 0);
		}

		cache.set(dateKey, neutral);
		return neutral;
	};
}

export function calculateCurrentStreak(
	datesDescending: string[],
	today: string,
	isNeutralGapDay: (dateKey: string) => boolean,
): number {
	if (datesDescending.length === 0) return 0;
	const checkedSet = new Set(datesDescending);
	const oldest = datesDescending[datesDescending.length - 1];

	let streak = 0;
	let neutralRun = 0;
	let cursor = today;
	while (cursor >= oldest) {
		if (checkedSet.has(cursor)) {
			streak++;
			neutralRun = 0;
		} else if (cursor === today) {
			// Today may still be in progress without breaking the streak.
		} else if (neutralRun < MAX_NEUTRAL_GAP_DAYS && isNeutralGapDay(cursor)) {
			neutralRun++;
		} else {
			break;
		}
		cursor = previousDateKey(cursor);
	}
	return streak;
}

export function calculateLongestStreak(
	datesDescending: string[],
	isNeutralGapDay: (dateKey: string) => boolean,
): number {
	if (datesDescending.length === 0) return 0;
	const dates = [...datesDescending].reverse();
	let longest = 1;
	let current = 1;
	for (let i = 1; i < dates.length; i++) {
		let gap = nextDateKey(dates[i - 1]);
		let broken = false;
		let neutralSteps = 0;
		while (gap < dates[i]) {
			if (neutralSteps >= MAX_NEUTRAL_GAP_DAYS || !isNeutralGapDay(gap)) {
				broken = true;
				break;
			}
			neutralSteps++;
			gap = nextDateKey(gap);
		}
		if (!broken) {
			current++;
			longest = Math.max(longest, current);
		} else {
			current = 1;
		}
	}
	return longest;
}
