/**
 * Shared check-in types for the scheduler, store, and web client.
 * Keeping pure types, helpers, and the structural `CheckInStorePort` here
 * keeps the module graph strictly unidirectional (`checkins -> scheduler`,
 * never `scheduler -> checkins`).
 */

const LEARNING_TASK_EXCLUSIONS = new Set(["check_in_reminder", "push_reminder"]);

export type CheckInDayStatus = "no_tasks" | "pending" | "completed";
export type CheckInOccurrenceStatus = "pending" | "success" | "error" | "skipped";

export interface CheckInOccurrence {
	occurrenceId: string;
	jobId: string;
	jobName: string;
	taskType: string;
	scheduledAt: string;
	status: CheckInOccurrenceStatus;
	error?: string;
}

export interface CheckInJobStatus {
	jobId: string;
	jobName: string;
	taskType: string;
	occurrences: CheckInOccurrence[];
}

export interface CheckInHistoryItem {
	occurrenceId: string;
	jobId: string;
	jobName: string;
	scheduledAt: string;
	status: CheckInOccurrenceStatus;
	error?: string;
}

export interface CheckInHistoryDay {
	date: string;
	checkedIn: boolean;
	checkedInAt?: string;
	completedCount: number;
	totalCount: number;
	items: CheckInHistoryItem[];
}

export interface TodayLearningPlan {
	today: string;
	timezone: string;
	jobs: CheckInJobStatus[];
}

export interface CheckInStatus {
	today: string;
	timezone: string;
	dayStatus: CheckInDayStatus;
	todayCheckedIn: boolean;
	checkedInAt?: string;
	requiredCount: number;
	completedCount: number;
	remainingCount: number;
	failedCount: number;
	skippedCount: number;
	currentStreak: number;
	longestStreak: number;
	totalCount: number;
	jobs: CheckInJobStatus[];
}

export interface CheckInOccurrenceResult {
	status: CheckInStatus;
	justCompleted: boolean;
}

export interface RecordCheckInOccurrenceInput {
	occurrenceId: string;
	jobId: string;
	scheduledAt: string;
	status: "success" | "error" | "skipped";
	runId: string;
	finishedAt: string;
	error?: string;
}

/** Structural port implemented by `CheckInStore` for `scheduler/` consumers. */
export interface CheckInStorePort {
	getOccurrence(jobId: string, occurrenceId: string, now?: Date): CheckInOccurrence | undefined;
	getOccurrenceAsync?(jobId: string, occurrenceId: string, now?: Date): Promise<CheckInOccurrence | undefined>;
	resolveOccurrence(jobId: string, occurrenceId?: string, now?: Date): CheckInOccurrence | undefined;
	resolveOccurrenceAsync?(jobId: string, occurrenceId?: string, now?: Date): Promise<CheckInOccurrence | undefined>;
	isOccurrenceClaimed(occurrenceId: string): boolean;
	isOccurrenceClaimedAsync?(occurrenceId: string): Promise<boolean>;
	reserveOccurrenceAsync?(occurrenceId: string, ttlMs?: number): Promise<boolean>;
	claimOccurrence(occurrenceId: string): boolean;
	claimOccurrenceAsync?(occurrenceId: string): Promise<boolean>;
	releaseOccurrenceClaim(occurrenceId: string): void;
	releaseOccurrenceClaimAsync?(occurrenceId: string): Promise<void>;
	isCheckedInToday(now?: Date): boolean;
	isCheckedInTodayAsync?(now?: Date): Promise<boolean>;
	recordOccurrence(input: RecordCheckInOccurrenceInput): CheckInOccurrenceResult;
	recordOccurrenceAsync?(input: RecordCheckInOccurrenceInput): Promise<CheckInOccurrenceResult>;
}

/** Stable identity for one job's planned execution slot. */
export function occurrenceIdFor(jobId: string, scheduledAt: string): string {
	return `${jobId}:${scheduledAt}`;
}

const OCCURRENCE_ISO_SUFFIX_RE = /:(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))$/;
const OCCURRENCE_GRACE_WINDOW_MS = 24 * 60 * 60_000;

/** Parse the scheduled ISO instant embedded in an `occurrenceId`, if present. */
export function scheduledAtFromOccurrenceId(occurrenceId: string): Date | undefined {
	const match = OCCURRENCE_ISO_SUFFIX_RE.exec(occurrenceId);
	if (!match) return undefined;
	const ms = Date.parse(match[1]);
	return Number.isFinite(ms) ? new Date(ms) : undefined;
}

/**
 * Return the slot's own date when it is still within ±24h of `now`, so
 * post-midnight follow-up reminders resolve against the original day's plan
 * without allowing arbitrary historical occurrence IDs to match old dates.
 */
export function resolveSlotReferenceDate(occurrenceId: string, now: Date = new Date()): Date | undefined {
	const parsed = scheduledAtFromOccurrenceId(occurrenceId);
	if (!parsed) return undefined;
	return Math.abs(now.getTime() - parsed.getTime()) <= OCCURRENCE_GRACE_WINDOW_MS ? parsed : undefined;
}

/** Whether a scheduled job represents learning work rather than a reminder. */
export function isLearningJob(job: { taskType: string }): boolean {
	return !LEARNING_TASK_EXCLUSIONS.has(job.taskType);
}
