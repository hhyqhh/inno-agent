import type { ChannelName, PushTarget } from "../channels/types.js";

type TaskType =
	| "daily_review"
	| "weekly_summary"
	| "graphify_update"
	| "learner_profile_reflection"
	| "spaced_review"
	| "check_in_reminder"
	| "push_reminder"
	| "custom_prompt";

export type InAppReminderTaskType = "check_in_reminder" | "push_reminder";

export interface InAppReminder {
	id: string;
	jobId: string;
	jobName: string;
	taskType: InAppReminderTaskType;
	body: string;
	createdAt: string;
}

type JobRunStatus = "running" | "success" | "error" | "skipped";

export interface ScheduledJob {
	id: string;
	name: string;
	cron: string;
	/** Absolute instant for an explicitly dated one-time reminder. */
	runAt?: string | null;
	delivery?: "in_app";
	/** Optional workspace ID where this job's execution session should run. */
	workspaceId?: string | null;
	timezone: string;
	enabled: boolean;
	channel?: ChannelName;
	target?: PushTarget;
	taskType: TaskType;
	prompt: string;
	lastRunAt?: string;
	/** Start of the most recently delivered learning reminder cycle, independent of execution. */
	reminderCycle?: { scheduledAt: string; startedAt: string };
	nextRunAt?: string;
	lastStatus?: JobRunStatus;
	lastError?: string;
	runCount: number;
	failureCount: number;
	createdAt: string;
	updatedAt: string;
}

export interface JobRunRecord {
	id: string;
	jobId: string;
	jobName: string;
	/** Stable daily check-in slot this run fulfilled, when applicable. */
	occurrenceId?: string;
	/** Scheduled instant for the check-in slot, when applicable. */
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
