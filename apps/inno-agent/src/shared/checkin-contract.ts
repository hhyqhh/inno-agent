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
	resolveOccurrence(jobId: string, occurrenceId?: string, now?: Date): CheckInOccurrence | undefined;
	isOccurrenceClaimed(occurrenceId: string): boolean;
	claimOccurrence(occurrenceId: string): boolean;
	releaseOccurrenceClaim(occurrenceId: string): void;
	isCheckedInToday(now?: Date): boolean;
	isCheckedInTodayAsync?(now?: Date): Promise<boolean>;
	recordOccurrence(input: RecordCheckInOccurrenceInput): CheckInOccurrenceResult;
	recordOccurrenceAsync?(input: RecordCheckInOccurrenceInput): Promise<CheckInOccurrenceResult>;
}

/** Stable identity for one job's planned execution slot. */
export function occurrenceIdFor(jobId: string, scheduledAt: string): string {
	return `${jobId}:${scheduledAt}`;
}

/** Whether a scheduled job represents learning work rather than a reminder. */
export function isLearningJob(job: { taskType: string }): boolean {
	return !LEARNING_TASK_EXCLUSIONS.has(job.taskType);
}
