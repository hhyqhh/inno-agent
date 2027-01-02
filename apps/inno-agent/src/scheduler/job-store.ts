import { join } from "node:path";
import { stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { appendJsonl, readJson, readJsonAsync, readJsonlTail, readJsonlTailAsync, updateJsonLockedAsync, writeJson, ensureDir } from "../storage/file-store.js";
import type { JobRunRecord, ScheduledJob } from "./types.js";
import { computeNextRunAt, DEFAULT_SCHEDULER_TIMEZONE } from "./cron-utils.js";
import { InAppReminderStore } from "./in-app-reminder-store.js";

const JOBS_FILE = "jobs.json";
const RUNS_FILE = "runs.jsonl";

/** runs.jsonl is rolled to a timestamped archive once it exceeds this size. */
const RUNS_MAX_BYTES = 10 * 1024 * 1024;
/** listRuns only needs recent history, so it reads just the tail of the file. */
const LIST_RUNS_TAIL_BYTES = 1024 * 1024;

export type ScheduledJobCreateInput =
	Omit<ScheduledJob, "id" | "createdAt" | "updatedAt" | "runCount" | "failureCount" | "lastStatus" | "lastError">
	& Partial<Pick<ScheduledJob, "runCount" | "failureCount" | "lastStatus" | "lastError">>;

export class JobStore {
	private filePath: string;
	private runsFilePath: string;
	/** Fallback timezone for jobs that don't pin their own. */
	readonly defaultTimezone: string;
	/** Persistent store for undismissed in-app reminder banners. */
	readonly inAppReminders: InAppReminderStore;
	/**
	 * Per-job serialization chains for `mutate`: each mutation re-reads the
	 * current state inside the chain, so concurrent runs (cron + manual + the
	 * agent's run_scheduled_job tool) can't lose counter increments by writing
	 * back values computed from a stale snapshot.
	 */
	private mutationChains = new Map<string, Promise<void>>();
	private asyncListCache: { revision: string; jobs: ScheduledJob[] } | null = null;

	constructor(jobsDir: string, defaultTimezone: string = DEFAULT_SCHEDULER_TIMEZONE) {
		ensureDir(jobsDir);
		this.filePath = join(jobsDir, JOBS_FILE);
		this.runsFilePath = join(jobsDir, RUNS_FILE);
		this.defaultTimezone = defaultTimezone;
		this.inAppReminders = new InAppReminderStore(jobsDir);
	}

	list(): ScheduledJob[] {
		return readJson<Partial<ScheduledJob>[]>(this.filePath, []).map((job) => this.normalizeJob(job));
	}

	/**
	 * Non-blocking mtime+size cached list for periodic scheduler ticks so polling
	 * every 5s does not synchronously read and parse `jobs.json` when unchanged.
	 */
	async listAsync(): Promise<ScheduledJob[]> {
		let revision = "missing";
		try {
			const info = await stat(this.filePath);
			revision = `${info.size}:${info.mtimeMs}`;
		} catch {
			this.asyncListCache = { revision: "missing", jobs: [] };
			return [];
		}
		if (this.asyncListCache && this.asyncListCache.revision === revision) {
			return this.asyncListCache.jobs.map((job) => ({ ...job }));
		}
		const raw = await readJsonAsync<Partial<ScheduledJob>[]>(this.filePath, []);
		const normalized = raw.map((job) => this.normalizeJob(job));
		this.asyncListCache = { revision, jobs: normalized };
		return normalized.map((job) => ({ ...job }));
	}

	private clearStaleRunningStatus(job: ScheduledJob): ScheduledJob {
		if (job.lastStatus !== "running") return job;
		return {
			...job,
			lastStatus: "error",
			lastError: job.lastError ?? "Interrupted by server restart",
		};
	}

	normalizePersistedJobs(): ScheduledJob[] {
		const jobs = this.list().map((job) => this.clearStaleRunningStatus(job));
		writeJson(this.filePath, jobs);
		this.asyncListCache = null;
		return jobs;
	}

	async normalizePersistedJobsAsync(): Promise<ScheduledJob[]> {
		const normalized = await updateJsonLockedAsync<Partial<ScheduledJob>[]>(this.filePath, [], (rawJobs) =>
			rawJobs.map((job) => this.clearStaleRunningStatus(this.normalizeJob(job))),
		);
		const jobs = normalized.map((job) => this.normalizeJob(job));
		this.asyncListCache = null;
		return jobs;
	}

	get(id: string): ScheduledJob | undefined {
		return this.list().find((j) => j.id === id);
	}

	async getAsync(id: string): Promise<ScheduledJob | undefined> {
		const jobs = await this.listAsync();
		return jobs.find((j) => j.id === id);
	}

	private buildNewJob(input: ScheduledJobCreateInput): ScheduledJob {
		const now = new Date().toISOString();
		const timezone = input.timezone || this.defaultTimezone;
		return {
			...input,
			id: `job_${randomUUID().slice(0, 8)}`,
			timezone,
			runCount: input.runCount ?? 0,
			failureCount: input.failureCount ?? 0,
			nextRunAt: input.enabled ? (input.runAt ?? input.nextRunAt ?? computeNextRunAt(input.cron, timezone)) : undefined,
			createdAt: now,
			updatedAt: now,
		};
	}

	create(input: ScheduledJobCreateInput): ScheduledJob {
		const jobs = this.list();
		const job = this.buildNewJob(input);
		jobs.push(job);
		writeJson(this.filePath, jobs);
		this.asyncListCache = null;
		return job;
	}

	async createAsync(input: ScheduledJobCreateInput): Promise<ScheduledJob> {
		const job = this.buildNewJob(input);
		await updateJsonLockedAsync<Partial<ScheduledJob>[]>(this.filePath, [], (rawJobs) => {
			const jobs = rawJobs.map((entry) => this.normalizeJob(entry));
			jobs.push(job);
			return jobs;
		});
		this.asyncListCache = null;
		return job;
	}

	update(id: string, patch: Partial<ScheduledJob>): ScheduledJob | undefined {
		const jobs = this.list();
		const idx = jobs.findIndex((j) => j.id === id);
		if (idx < 0) return undefined;
		const current = jobs[idx];
		const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
		if (patch.cron || patch.timezone || patch.lastRunAt || patch.enabled !== undefined || "runAt" in patch) {
			next.nextRunAt = next.enabled ? (next.runAt ?? computeNextRunAt(next.cron, next.timezone)) : undefined;
		}
		jobs[idx] = next;
		writeJson(this.filePath, jobs);
		this.asyncListCache = null;
		return jobs[idx];
	}

	/**
	 * Serialized in-process and cross-process locked read-modify-write for one job.
	 * The mutator receives the job's *fresh* state re-read under file lock, so
	 * concurrent runs (cron + manual + CLI) can't lose counter increments.
	 */
	mutate(id: string, mutator: (current: ScheduledJob) => Partial<ScheduledJob>): Promise<ScheduledJob | undefined> {
		const prev = this.mutationChains.get(id) ?? Promise.resolve();
		const next = prev.then(async (): Promise<ScheduledJob | undefined> => {
			let updatedJob: ScheduledJob | undefined;
			await updateJsonLockedAsync<Partial<ScheduledJob>[]>(this.filePath, [], (rawJobs) => {
				const jobs = rawJobs.map((job) => this.normalizeJob(job));
				const idx = jobs.findIndex((j) => j.id === id);
				if (idx < 0) {
					updatedJob = undefined;
					return jobs;
				}
				const current = jobs[idx];
				const patch = mutator(current);
				const merged = { ...current, ...patch, updatedAt: new Date().toISOString() };
				if (merged.cron !== current.cron || merged.runAt !== current.runAt || merged.timezone !== current.timezone) {
					merged.reminderCycle = undefined;
				}
				if (patch.enabled === false) {
					merged.nextRunAt = undefined;
				} else if ("nextRunAt" in patch) {
					// A run tied to a concrete planned slot may provide the next slot
					// explicitly. Preserve it even though lastRunAt also changes.
					merged.nextRunAt = patch.nextRunAt;
				} else if (patch.cron || patch.timezone || patch.lastRunAt || patch.enabled !== undefined || "runAt" in patch) {
					merged.nextRunAt = merged.enabled ? (merged.runAt ?? computeNextRunAt(merged.cron, merged.timezone)) : undefined;
				}
				jobs[idx] = merged;
				updatedJob = merged;
				return jobs;
			});
			this.asyncListCache = null;
			return updatedJob;
		});
		// Keep the chain alive even if this mutation rejects; swallow in the
		// stored link so later mutations still run. Drop settled tail entries
		// only if no newer mutation replaced this tail.
		const tail = next.then(() => undefined, () => undefined);
		this.mutationChains.set(id, tail);
		void tail.finally(() => {
			if (this.mutationChains.get(id) === tail) {
				this.mutationChains.delete(id);
			}
		});
		return next;
	}

	delete(id: string): boolean {
		const jobs = this.list();
		const filtered = jobs.filter((j) => j.id !== id);
		if (filtered.length === jobs.length) return false;
		writeJson(this.filePath, filtered);
		this.asyncListCache = null;
		return true;
	}

	async deleteAsync(id: string): Promise<boolean> {
		let removed = false;
		await updateJsonLockedAsync<Partial<ScheduledJob>[]>(this.filePath, [], (rawJobs) => {
			const jobs = rawJobs.map((entry) => this.normalizeJob(entry));
			const filtered = jobs.filter((j) => j.id !== id);
			removed = filtered.length !== jobs.length;
			return removed ? filtered : rawJobs;
		});
		if (removed) {
			this.asyncListCache = null;
			await this.inAppReminders.dismissForJobAsync(id);
		}
		return removed;
	}

	appendRun(record: JobRunRecord): void {
		appendJsonl(this.runsFilePath, record, { maxBytes: RUNS_MAX_BYTES });
	}

	listRuns(jobId?: string, limit = 50): JobRunRecord[] {
		const runs = readJsonlTail<JobRunRecord>(this.runsFilePath, LIST_RUNS_TAIL_BYTES);
		const filtered = jobId ? runs.filter((run) => run.jobId === jobId) : runs;
		return filtered.slice(-limit).reverse();
	}

	async listRunsAsync(jobId?: string, limit = 50): Promise<JobRunRecord[]> {
		const runs = await readJsonlTailAsync<JobRunRecord>(this.runsFilePath, LIST_RUNS_TAIL_BYTES);
		const filtered = jobId ? runs.filter((run) => run.jobId === jobId) : runs;
		return filtered.slice(-limit).reverse();
	}

	private computeStatus(jobs: ScheduledJob[]): {
		total: number;
		enabled: number;
		disabled: number;
		running: number;
		failed: number;
		nextRunAt?: string;
	} {
		const enabledJobs = jobs.filter((job) => job.enabled);
		const nextRunAt = enabledJobs
			.map((job) => job.nextRunAt)
			.filter((value): value is string => Boolean(value))
			.sort()[0];
		return {
			total: jobs.length,
			enabled: enabledJobs.length,
			disabled: jobs.length - enabledJobs.length,
			running: jobs.filter((job) => job.lastStatus === "running").length,
			failed: jobs.filter((job) => job.lastStatus === "error").length,
			nextRunAt,
		};
	}

	getStatus(): {
		total: number;
		enabled: number;
		disabled: number;
		running: number;
		failed: number;
		nextRunAt?: string;
	} {
		return this.computeStatus(this.list());
	}

	async getStatusAsync(): Promise<{
		total: number;
		enabled: number;
		disabled: number;
		running: number;
		failed: number;
		nextRunAt?: string;
	}> {
		return this.computeStatus(await this.listAsync());
	}

	private normalizeJob(job: Partial<ScheduledJob>): ScheduledJob {
		const now = new Date().toISOString();
		const timezone = job.timezone || this.defaultTimezone;
		const enabled = job.enabled ?? true;
		return {
			id: job.id ?? `job_${randomUUID().slice(0, 8)}`,
			name: job.name ?? "Untitled job",
			cron: job.cron ?? "0 9 * * *",
			runAt: job.runAt,
			delivery: job.delivery,
			workspaceId: job.workspaceId ?? undefined,
			timezone,
			enabled,
			channel: job.channel,
			target: job.target,
			taskType: job.taskType ?? "custom_prompt",
			prompt: job.prompt ?? "",
			lastRunAt: job.lastRunAt,
			reminderCycle: job.reminderCycle,
			nextRunAt: enabled ? (job.runAt ?? job.nextRunAt ?? computeNextRunAt(job.cron ?? "0 9 * * *", timezone)) : undefined,
			lastStatus: job.lastStatus,
			lastError: job.lastError,
			runCount: job.runCount ?? 0,
			failureCount: job.failureCount ?? 0,
			createdAt: job.createdAt ?? now,
			updatedAt: job.updatedAt ?? now,
		};
	}
}
