import { create } from "zustand";
import { listJobs, createJob, updateJob, deleteJob, streamJobRun } from "../api/jobs.js";
import type { CreateJobInput, JobRunResult, JobRunStreamEvent, ScheduledJob, UpdateJobInput } from "../types/jobs.js";

export interface JobsState {
	jobs: ScheduledJob[];
	isLoading: boolean;
	hasLoaded: boolean;
	runningJobId: string | null;
	requestReminderEditor: (id?: string | null) => void;
	takeReminderEditor: () => { id: string | null } | undefined;
	load: () => Promise<void>;
	create: (input: CreateJobInput) => Promise<ScheduledJob>;
	update: (id: string, patch: UpdateJobInput) => Promise<void>;
	remove: (id: string) => Promise<void>;
	runStreaming: (
		id: string,
		sessionId: string,
		onEvent: (event: JobRunStreamEvent) => void,
		signal?: AbortSignal,
		occurrenceId?: string,
	) => Promise<JobRunResult>;
}

let reminderEditor: { id: string | null } | undefined;

export const useJobsStore = create<JobsState>()((set, get) => ({
	jobs: [],
	isLoading: false,
	hasLoaded: false,
	runningJobId: null,

	requestReminderEditor(id?: string | null) {
		reminderEditor = id === undefined ? undefined : { id };
	},

	takeReminderEditor() {
		const intent = reminderEditor;
		reminderEditor = undefined;
		return intent;
	},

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

	async update(id: string, patch: UpdateJobInput): Promise<void> {
		const updated = await updateJob(id, patch);
		set((state) => ({ jobs: state.jobs.map((j) => (j.id === id ? updated : j)) }));
	},

	async remove(id: string): Promise<void> {
		await deleteJob(id);
		set((state) => ({ jobs: state.jobs.filter((j) => j.id !== id) }));
	},

	async runStreaming(
		id: string,
		sessionId: string,
		onEvent: (event: JobRunStreamEvent) => void,
		signal?: AbortSignal,
		occurrenceId?: string,
	): Promise<JobRunResult> {
		set({ runningJobId: id });
		try {
			let result: JobRunResult | null = null;
			for await (const event of streamJobRun(id, sessionId, signal, occurrenceId)) {
				if (event.type === "job_result") result = event.result;
				else onEvent(event);
			}
			if (!result) {
				if (signal?.aborted) {
					const stopped = new Error("任务已手动停止");
					stopped.name = "AbortError";
					throw stopped;
				}
				throw new Error("任务流提前结束，未收到执行结果");
			}
			await get().load();
			return result;
		} finally {
			set({ runningJobId: null });
		}
	},
}));
