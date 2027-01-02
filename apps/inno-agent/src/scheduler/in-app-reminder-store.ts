import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { ensureDir, readJsonAsync, updateJsonLockedAsync } from "../storage/file-store.js";
import type { InAppReminder, InAppReminderTaskType } from "./types.js";

const IN_APP_REMINDERS_FILE = "in-app-reminders.json";
const MAX_ACTIVE_REMINDERS = 50;

export interface CreateInAppReminderInput {
	jobId: string;
	jobName: string;
	taskType: InAppReminderTaskType;
	body: string;
	createdAt?: string;
}

/**
 * Sole owner of `<jobsDir>/in-app-reminders.json`.
 *
 * Persists undismissed in-app reminders (`check_in_reminder` / `push_reminder`)
 * so they remain visible in the global top-center `NoticeHost` across reloads
 * and restarts until the user explicitly dismisses them.
 */
export class InAppReminderStore {
	private readonly filePath: string;
	private asyncListCache: { revision: string; reminders: InAppReminder[] } | null = null;

	constructor(jobsDir: string) {
		ensureDir(jobsDir);
		this.filePath = join(jobsDir, IN_APP_REMINDERS_FILE);
	}

	async listAsync(): Promise<InAppReminder[]> {
		let revision = "missing";
		try {
			const info = await stat(this.filePath);
			revision = `${info.size}:${info.mtimeMs}`;
		} catch {
			this.asyncListCache = { revision: "missing", reminders: [] };
			return [];
		}
		if (this.asyncListCache && this.asyncListCache.revision === revision) {
			return this.asyncListCache.reminders.map((entry) => ({ ...entry }));
		}
		const raw = await readJsonAsync<unknown[]>(this.filePath, []);
		const normalized = this.normalizeList(raw);
		this.asyncListCache = { revision, reminders: normalized };
		return normalized.map((entry) => ({ ...entry }));
	}

	async upsertAsync(input: CreateInAppReminderInput): Promise<InAppReminder> {
		const record: InAppReminder = {
			id: `rem_${randomUUID().slice(0, 10)}`,
			jobId: input.jobId,
			jobName: input.jobName.trim() || "定时提醒",
			taskType: input.taskType,
			body: input.body.trim(),
			createdAt: input.createdAt ?? new Date().toISOString(),
		};
		await updateJsonLockedAsync<unknown[]>(this.filePath, [], (raw) => {
			// Keep at most one active undismissed banner per job so repeated fires
			// while unattended refresh the timestamp/body instead of piling duplicates.
			const existing = this.normalizeList(raw).filter((entry) => entry.jobId !== record.jobId);
			return [record, ...existing].slice(0, MAX_ACTIVE_REMINDERS);
		});
		this.asyncListCache = null;
		return record;
	}

	async dismissAsync(id: string): Promise<boolean> {
		const trimmed = id.trim();
		if (!trimmed) return false;
		let removed = false;
		await updateJsonLockedAsync<unknown[]>(this.filePath, [], (raw) => {
			const existing = this.normalizeList(raw);
			const next = existing.filter((entry) => entry.id !== trimmed);
			removed = next.length !== existing.length;
			return removed ? next : existing;
		});
		if (removed) {
			this.asyncListCache = null;
		}
		return removed;
	}

	async dismissForJobAsync(jobId: string): Promise<number> {
		const trimmed = jobId.trim();
		if (!trimmed) return 0;
		let removedCount = 0;
		await updateJsonLockedAsync<unknown[]>(this.filePath, [], (raw) => {
			const existing = this.normalizeList(raw);
			const next = existing.filter((entry) => entry.jobId !== trimmed);
			removedCount = existing.length - next.length;
			return removedCount > 0 ? next : existing;
		});
		if (removedCount > 0) {
			this.asyncListCache = null;
		}
		return removedCount;
	}

	private normalizeList(raw: unknown[]): InAppReminder[] {
		if (!Array.isArray(raw)) return [];
		const normalized: InAppReminder[] = [];
		for (const item of raw) {
			if (!item || typeof item !== "object") continue;
			const record = item as Partial<InAppReminder>;
			if (typeof record.id !== "string" || !record.id.trim()) continue;
			if (typeof record.jobId !== "string" || !record.jobId.trim()) continue;
			if (record.taskType !== "check_in_reminder" && record.taskType !== "push_reminder") continue;
			if (typeof record.body !== "string" || !record.body.trim()) continue;
			normalized.push({
				id: record.id,
				jobId: record.jobId,
				jobName: typeof record.jobName === "string" && record.jobName.trim() ? record.jobName : "定时提醒",
				taskType: record.taskType,
				body: record.body,
				createdAt: typeof record.createdAt === "string" && record.createdAt.trim()
					? record.createdAt
					: new Date(0).toISOString(),
			});
		}
		normalized.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
		return normalized;
	}
}
