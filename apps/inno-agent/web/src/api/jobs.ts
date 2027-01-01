import { apiFetch, streamSSE } from "./client.js";
import type { CompleteReminderResult, CreateJobInput, InAppReminder, JobRunRecord, JobRunResult, JobRunStreamEvent, ReminderCompleteSnapshot, ScheduledJob, UpdateJobInput } from "../types/jobs.js";

export async function listJobs(): Promise<ScheduledJob[]> {
	return apiFetch<ScheduledJob[]>("/api/jobs");
}

export async function listJobRuns(): Promise<JobRunRecord[]> {
	return apiFetch<JobRunRecord[]>("/api/jobs/runs");
}

export async function createJob(data: CreateJobInput): Promise<ScheduledJob> {
	return apiFetch<ScheduledJob>("/api/jobs", {
		method: "POST",
		body: JSON.stringify(data),
	});
}

export async function updateJob(id: string, patch: UpdateJobInput): Promise<ScheduledJob> {
	return apiFetch<ScheduledJob>(`/api/jobs/${encodeURIComponent(id)}`, {
		method: "PATCH",
		body: JSON.stringify(patch),
	});
}

export async function completeReminder(id: string): Promise<CompleteReminderResult> {
	return apiFetch<CompleteReminderResult>(`/api/jobs/${encodeURIComponent(id)}/complete`, {
		method: "POST",
		body: JSON.stringify({}),
	});
}

export async function undoCompleteReminder(id: string, snapshot: ReminderCompleteSnapshot): Promise<{ job: ScheduledJob }> {
	return apiFetch<{ job: ScheduledJob }>(`/api/jobs/${encodeURIComponent(id)}/undo-complete`, {
		method: "POST",
		body: JSON.stringify(snapshot),
	});
}

export async function deleteJob(id: string): Promise<void> {
	await apiFetch(`/api/jobs/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** Run a non-conversational job (such as a reminder) directly without opening a chat session. */
export async function runJob(id: string): Promise<JobRunResult> {
	return apiFetch<JobRunResult>(`/api/jobs/${encodeURIComponent(id)}/run`, {
		method: "POST",
		body: JSON.stringify({}),
	});
}

export async function listInAppReminders(): Promise<InAppReminder[]> {
	return apiFetch<InAppReminder[]>("/api/jobs/in-app-reminders");
}

export async function dismissInAppReminder(id: string): Promise<void> {
	await apiFetch(`/api/jobs/in-app-reminders/${encodeURIComponent(id)}/dismiss`, {
		method: "POST",
	});
}

export function streamJobRun(id: string, sessionId: string, signal?: AbortSignal, occurrenceId?: string): AsyncGenerator<JobRunStreamEvent> {
	return streamSSE<JobRunStreamEvent>(
		`/api/jobs/${encodeURIComponent(id)}/run/stream`,
		{ sessionId, occurrenceId: occurrenceId || undefined },
		signal,
	);
}

/** Ask the server to abort the in-flight manual job run for a session. */
export async function stopJobRun(sessionId: string): Promise<{ stopped: boolean }> {
	return apiFetch<{ stopped: boolean }>(`/api/jobs/run/stop`, {
		method: "POST",
		body: JSON.stringify({ sessionId }),
	});
}
