import { create } from "zustand";
import { abortChat, getChatStatus } from "../api/chat.js";
import { listJobs, createJob, updateJob, deleteJob, completeReminder, undoCompleteReminder } from "../api/jobs.js";
import type { CompleteReminderResult, CreateJobInput, ReminderCompleteSnapshot, ScheduledJob, UpdateJobInput } from "../types/jobs.js";

export interface JobsState {
	jobs: ScheduledJob[];
	isLoading: boolean;
	hasLoaded: boolean;
	runningJobId: string | null;
	runningJobSessionId: string | null;
	load: () => Promise<void>;
	create: (input: CreateJobInput) => Promise<ScheduledJob>;
	update: (id: string, patch: UpdateJobInput) => Promise<ScheduledJob>;
	completeReminder: (id: string) => Promise<CompleteReminderResult>;
	undoCompleteReminder: (id: string, snapshot: ReminderCompleteSnapshot) => Promise<ScheduledJob>;
	remove: (id: string) => Promise<void>;
	setRunningJob: (jobId: string | null, sessionId?: string | null) => void;
	abortJobSession: (sessionId: string) => Promise<void>;
}

export const useJobsStore = create<JobsState>()((set, get) => ({
	jobs: [],
	isLoading: false,
	hasLoaded: false,
	runningJobId: null,
	runningJobSessionId: null,

	async load(): Promise<void> {
		if (get().isLoading) return;
		set({ isLoading: true });
		try {
			const jobs = await listJobs();
			set({ jobs });
		} catch {
			// Retain the last successful list during transient failures.
		} finally {
			set({ isLoading: false, hasLoaded: true });
		}
	},

	async create(input: CreateJobInput): Promise<ScheduledJob> {
		const job = await createJob(input);
		set((state) => ({ jobs: [...state.jobs, job] }));
		return job;
	},

	async update(id: string, patch: UpdateJobInput): Promise<ScheduledJob> {
		const updated = await updateJob(id, patch);
		set((state) => ({ jobs: state.jobs.map((j) => (j.id === id ? updated : j)) }));
		return updated;
	},

	async completeReminder(id: string): Promise<CompleteReminderResult> {
		const result = await completeReminder(id);
		set((state) => ({ jobs: state.jobs.map((j) => (j.id === id ? result.job : j)) }));
		return result;
	},

	async undoCompleteReminder(id: string, snapshot: ReminderCompleteSnapshot): Promise<ScheduledJob> {
		const { job } = await undoCompleteReminder(id, snapshot);
		set((state) => ({ jobs: state.jobs.map((j) => (j.id === id ? job : j)) }));
		return job;
	},

	async remove(id: string): Promise<void> {
		await deleteJob(id);
		set((state) => ({ jobs: state.jobs.filter((j) => j.id !== id) }));
	},

	setRunningJob(jobId: string | null, sessionId: string | null = null): void {
		set({ runningJobId: jobId, runningJobSessionId: jobId ? sessionId : null });
	},

	async abortJobSession(sessionId: string): Promise<void> {
		if (!sessionId) return;
		const status = await getChatStatus(sessionId);
		if (status.stream?.turnId && (status.stream.status === "queued" || status.stream.status === "running")) {
			await abortChat(sessionId, status.stream.turnId);
		}
	},
}));
