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
