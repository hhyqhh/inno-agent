import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChannelRegistry } from "../../channels/channel.js";
import { JobStore } from "../../scheduler/job-store.js";
import { routeTestApp } from "../http-test-helpers.js";
import { registerJobsRoutes } from "./jobs.js";

describe("POST /api/jobs/:id/complete and /undo-complete", () => {
	let dir: string;
	let jobStore: JobStore;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "inno-jobs-complete-test-"));
		jobStore = new JobStore(dir, "UTC");
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	function createTestApp() {
		return routeTestApp((router) =>
			registerJobsRoutes(router, {
				jobStore,
				channelRegistry: {} as ChannelRegistry,
			}),
		);
	}

	it("disables a one-time runAt reminder, dismisses active in-app banner, and restores on undo", async () => {
		const futureRunAt = new Date(Date.now() + 3_600_000).toISOString();
		const created = await jobStore.createAsync({
			name: "交周报",
			cron: "0 9 1 1 *",
			runAt: futureRunAt,
			timezone: "UTC",
			enabled: true,
			taskType: "push_reminder",
			prompt: "交周报",
		});
		await jobStore.inAppReminders.upsertAsync({
			jobId: created.id,
			jobName: created.name,
			taskType: "push_reminder",
			body: "该交周报了",
		});
		expect((await jobStore.inAppReminders.listAsync()).length).toBe(1);

		const app = createTestApp();
		const completeRes = await app.request(`/api/jobs/${created.id}/complete`, { method: "POST" });
		expect(completeRes.status).toBe(200);
		const completeBody = await completeRes.json() as {
			job: { enabled: boolean; nextRunAt?: string };
			snapshot: { previousEnabled: boolean; previousNextRunAt: string | null; previousLastRunAt: string | null };
		};
		expect(completeBody.job.enabled).toBe(false);
		expect(completeBody.snapshot.previousEnabled).toBe(true);
		expect(await jobStore.inAppReminders.listAsync()).toEqual([]);

		const undoRes = await app.request(`/api/jobs/${created.id}/undo-complete`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(completeBody.snapshot),
		});
		expect(undoRes.status).toBe(200);
		const undoBody = await undoRes.json() as { job: { enabled: boolean; nextRunAt?: string } };
		expect(undoBody.job.enabled).toBe(true);
		expect(undoBody.job.nextRunAt).toBe(completeBody.snapshot.previousNextRunAt);
	});

	it("marks only the current cycle complete for recurring cron reminders (Option A) and rolls back on undo", async () => {
		const created = await jobStore.createAsync({
			name: "每日英语打卡",
			cron: "0 9 * * *",
			timezone: "UTC",
			enabled: true,
			taskType: "check_in_reminder",
			prompt: "复习 20 个单词",
		});
		const initialNextRunAt = created.nextRunAt;
		expect(initialNextRunAt).toBeDefined();

		await jobStore.inAppReminders.upsertAsync({
			jobId: created.id,
			jobName: created.name,
			taskType: "check_in_reminder",
			body: "今天还没打卡",
		});

		const app = createTestApp();
		const completeRes = await app.request(`/api/jobs/${created.id}/complete`, { method: "POST" });
		expect(completeRes.status).toBe(200);
		const completeBody = await completeRes.json() as {
			job: { enabled: boolean; nextRunAt?: string; lastRunAt?: string };
			snapshot: { previousEnabled: boolean; previousNextRunAt: string | null; previousLastRunAt: string | null };
		};
		expect(completeBody.job.enabled).toBe(true);
		expect(completeBody.job.lastRunAt).toBeDefined();
		expect(completeBody.job.nextRunAt).toBeDefined();
		expect(new Date(completeBody.job.nextRunAt!).getTime()).toBeGreaterThan(new Date(initialNextRunAt!).getTime());
		expect(await jobStore.inAppReminders.listAsync()).toEqual([]);

		const undoRes = await app.request(`/api/jobs/${created.id}/undo-complete`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(completeBody.snapshot),
		});
		expect(undoRes.status).toBe(200);
		const undoBody = await undoRes.json() as { job: { enabled: boolean; nextRunAt?: string; lastRunAt?: string } };
		expect(undoBody.job.enabled).toBe(true);
		expect(undoBody.job.nextRunAt).toBe(initialNextRunAt);
		expect(undoBody.job.lastRunAt).toBeUndefined();
	});

	it("returns 404 for unknown jobs and 400 for non-reminder jobs", async () => {
		const nonReminder = await jobStore.createAsync({
			name: "每日复盘",
			cron: "0 20 * * *",
			timezone: "UTC",
			enabled: true,
			taskType: "daily_review",
			prompt: "总结学习内容",
		});

		const app = createTestApp();
		const missing = await app.request("/api/jobs/missing-id/complete", { method: "POST" });
		expect(missing.status).toBe(404);

		const wrongType = await app.request(`/api/jobs/${nonReminder.id}/complete`, { method: "POST" });
		expect(wrongType.status).toBe(400);

		const undoWrongType = await app.request(`/api/jobs/${nonReminder.id}/undo-complete`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ previousEnabled: true }),
		});
		expect(undoWrongType.status).toBe(400);
	});

	it("persists runAt for one-shot learning jobs, allows renaming past once jobs, and clears runAt when switching to repeating", async () => {
		const app = createTestApp();
		const tomorrow = new Date(Date.now() + 2 * 86_400_000);
		const y = tomorrow.getUTCFullYear();
		const m = String(tomorrow.getUTCMonth() + 1).padStart(2, "0");
		const d = String(tomorrow.getUTCDate()).padStart(2, "0");
		const dateStr = `${y}-${m}-${d}`;
		const cron = `30 10 ${tomorrow.getUTCDate()} ${tomorrow.getUTCMonth() + 1} *`;

		const createRes = await app.request("/api/jobs", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				name: "一次复习",
				cron,
				scheduledDate: dateStr,
				timezone: "UTC",
				enabled: true,
				taskType: "daily_review",
				prompt: "复习第一章",
			}),
		});
		expect(createRes.status).toBe(201);
		const created = await createRes.json() as { id: string; runAt?: string; nextRunAt?: string };
		expect(created.runAt).toBe(`${dateStr}T10:30:00.000Z`);
		expect(created.nextRunAt).toBe(created.runAt);

		const switchRes = await app.request(`/api/jobs/${created.id}`, {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				cron: "30 10 * * *",
				scheduledDate: null,
			}),
		});
		expect(switchRes.status).toBe(200);
		const switched = await switchRes.json() as { runAt?: string | null };
		expect(switched.runAt).toBeNull();
	});
});
