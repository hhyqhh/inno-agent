import type { CheckInStatus } from "../../../src/shared/checkin-contract.js";

export type TaskType =
	| "daily_review"
	| "weekly_summary"
	| "graphify_update"
	| "learner_profile_reflection"
	| "spaced_review"
	| "check_in_reminder"
	| "push_reminder"
	| "custom_prompt";

/** Keep the UI grouping aligned with the server-side learning plan. */
export function requiresCheckIn(taskType: TaskType): boolean {
	return taskType !== "push_reminder" && taskType !== "check_in_reminder";
}

type InAppReminderTaskType = "check_in_reminder" | "push_reminder";

export interface InAppReminder {
	id: string;
	jobId: string;
	jobName: string;
	taskType: InAppReminderTaskType;
	body: string;
	createdAt: string;
}

type JobRunStatus = "running" | "success" | "error" | "skipped";

export interface JobRunRecord {
	id: string;
	jobId: string;
	jobName: string;
	occurrenceId?: string;
	scheduledAt?: string;
	status: JobRunStatus;
	startedAt: string;
	finishedAt?: string;
	durationMs?: number;
	outputPreview?: string;
	error?: string;
	pushedToChannel?: string;
	pushSkippedReason?: string;
	trigger: "scheduled" | "manual" | "api";
}

export interface ScheduledJob {
	id: string;
	name: string;
	cron: string;
	/** Absolute instant for an explicitly dated one-time reminder. */
	runAt?: string | null;
	delivery?: "in_app";
	workspaceId?: string | null;
	timezone: string;
	enabled: boolean;
	channel?: string;
	target?: unknown;
	taskType: TaskType;
	prompt: string;
	lastRunAt?: string;
	nextRunAt?: string;
	lastStatus?: JobRunStatus;
	lastError?: string;
	createdAt: string;
	updatedAt: string;
}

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

export interface ReminderCompleteSnapshot {
	previousEnabled: boolean;
	previousNextRunAt: string | null;
	previousLastRunAt: string | null;
}

export interface CompleteReminderResult {
	job: ScheduledJob;
	snapshot: ReminderCompleteSnapshot;
}

export type CreateJobInput = Omit<ScheduledJob, "id" | "createdAt" | "updatedAt" | "lastRunAt" | "nextRunAt" | "runAt"> & { scheduledDate?: string };
export type UpdateJobInput = Partial<Omit<ScheduledJob, "runAt">> & { scheduledDate?: string | null };
