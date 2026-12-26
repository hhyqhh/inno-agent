import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelRegistry, ChatChannel } from "../channels/channel.js";
import type { CheckInStorePort } from "../shared/checkin-contract.js";
import { routeTestApp, requestJson } from "../server/http-test-helpers.js";
import { registerJobsRoutes } from "../server/routes/jobs.js";
import { InAppReminderStore } from "./in-app-reminder-store.js";
import { JobStore } from "./job-store.js";

const piRunnerMocks = vi.hoisted(() => ({
	createEmptySessionFile: vi.fn(),
	getCurrentSessionChannelHint: vi.fn(() => "unknown"),
	getSessionIfInitialized: vi.fn(() => null),
	runPromptSerialized: vi.fn(),
}));

vi.mock("../agent/pi-runner.js", () => piRunnerMocks);

const { executeJob } = await import("./job-runner.js");

function makeChannelRegistry(channels: Record<string, Partial<ChatChannel>> = {}): ChannelRegistry {
	return {
		get: (name: string) => channels[name] as ChatChannel | undefined,
		getDefaultTarget: (name: string) => (channels[name] ? { channel: name, chatId: "chat_default" } : undefined),
		all: () => Object.values(channels) as ChatChannel[],
	} as unknown as ChannelRegistry;
}

describe("InAppReminderStore & reminder delivery", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "inno-in-app-reminders-"));
		vi.clearAllMocks();
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("persists undismissed reminders across reloads, deduplicates per job, and dismisses cleanly", async () => {
		const store = new InAppReminderStore(dir);
		expect(await store.listAsync()).toEqual([]);

		const first = await store.upsertAsync({
			jobId: "job_1",
			jobName: "晚间未打卡提醒",
			taskType: "check_in_reminder",
			body: "今日学习打卡尚未完成，记得抽空完成学习计划。",
			createdAt: "2026-12-26T13:30:00.000Z",
		});
		const second = await store.upsertAsync({
			jobId: "job_2",
			jobName: "喝水提醒",
			taskType: "push_reminder",
			body: "记得喝水",
			createdAt: "2026-12-26T14:00:00.000Z",
		});

		// Reloading from disk preserves undismissed reminders sorted newest-first.
		const reloaded = new InAppReminderStore(dir);
		const listed = await reloaded.listAsync();
		expect(listed.map((item) => item.id)).toEqual([second.id, first.id]);

		// Re-firing the same job refreshes its undismissed entry instead of piling duplicates.
		const refreshed = await reloaded.upsertAsync({
			jobId: "job_1",
			jobName: "晚间未打卡提醒",
			taskType: "check_in_reminder",
			body: "更新后的提醒",
			createdAt: "2026-12-26T15:00:00.000Z",
		});
		const afterRefresh = await reloaded.listAsync();
		expect(afterRefresh.map((item) => item.id)).toEqual([refreshed.id, second.id]);

		expect(await reloaded.dismissAsync(refreshed.id)).toBe(true);
		expect(await reloaded.dismissAsync(refreshed.id)).toBe(false);
		expect((await new InAppReminderStore(dir).listAsync()).map((item) => item.id)).toEqual([second.id]);
	});

	it("routes check_in_reminder to persistent in-app banner without touching chat sessions and maps legacy prompt", async () => {
		const jobStore = new JobStore(dir, "Asia/Shanghai");
		const job = await jobStore.createAsync({
			name: "晚间未打卡提醒",
			cron: "30 21 * * *",
			timezone: "Asia/Shanghai",
			enabled: true,
			taskType: "check_in_reminder",
			prompt: "检查今日学习打卡状态，若未完成则发送温和提醒。",
		});
		const checkInStore = {
			isCheckedInToday: () => false,
			isCheckedInTodayAsync: async () => false,
		} as unknown as CheckInStorePort;

		const result = await executeJob(job, jobStore, makeChannelRegistry(), "scheduled", checkInStore);

		expect(result.success).toBe(true);
		expect(result.output).toBe("今日学习打卡尚未完成，记得抽空完成学习计划。");
		expect(piRunnerMocks.createEmptySessionFile).not.toHaveBeenCalled();
		expect(piRunnerMocks.runPromptSerialized).not.toHaveBeenCalled();

		const reminders = await jobStore.inAppReminders.listAsync();
		expect(reminders).toHaveLength(1);
		expect(reminders[0]).toMatchObject({
			jobId: job.id,
			jobName: "晚间未打卡提醒",
			taskType: "check_in_reminder",
			body: "今日学习打卡尚未完成，记得抽空完成学习计划。",
		});

		// Deleting the job also cleans up any undismissed in-app reminder for it.
		expect(await jobStore.deleteAsync(job.id)).toBe(true);
		expect(await jobStore.inAppReminders.listAsync()).toEqual([]);
	});

	it("skips check_in_reminder without creating an in-app banner when already checked in today", async () => {
		const jobStore = new JobStore(dir, "Asia/Shanghai");
		const job = await jobStore.createAsync({
			name: "晚间未打卡提醒",
			cron: "30 21 * * *",
			timezone: "Asia/Shanghai",
			enabled: true,
			taskType: "check_in_reminder",
			prompt: "记得打卡",
		});
		const checkInStore = {
			isCheckedInToday: () => true,
			isCheckedInTodayAsync: async () => true,
		} as unknown as CheckInStorePort;

		const result = await executeJob(job, jobStore, makeChannelRegistry(), "scheduled", checkInStore);
		expect(result.success).toBe(true);
		expect(await jobStore.inAppReminders.listAsync()).toEqual([]);
	});

	it("does not duplicate an in-app banner when an external channel push succeeds", async () => {
		const jobStore = new JobStore(dir, "Asia/Shanghai");
		const pushNotification = vi.fn(async () => {});
		const job = await jobStore.createAsync({
			name: "飞书打卡提醒",
			cron: "30 21 * * *",
			timezone: "Asia/Shanghai",
			enabled: true,
			taskType: "check_in_reminder",
			channel: "feishu",
			prompt: "记得完成今日学习计划",
		});
		const checkInStore = {
			isCheckedInToday: () => false,
			isCheckedInTodayAsync: async () => false,
		} as unknown as CheckInStorePort;

		const result = await executeJob(
			job,
			jobStore,
			makeChannelRegistry({ feishu: { name: "feishu", pushNotification } }),
			"scheduled",
			checkInStore,
		);
		expect(result.success).toBe(true);
		expect(result.pushedToChannel).toBe("feishu");
		expect(pushNotification).toHaveBeenCalledTimes(1);
		expect(await jobStore.inAppReminders.listAsync()).toEqual([]);
	});

	it("exposes GET /api/jobs/in-app-reminders and POST /api/jobs/in-app-reminders/:id/dismiss", async () => {
		const jobStore = new JobStore(dir, "Asia/Shanghai");
		const saved = await jobStore.inAppReminders.upsertAsync({
			jobId: "job_route",
			jobName: "站内提醒",
			taskType: "push_reminder",
			body: "开会前准备资料",
		});
		const app = routeTestApp((router) => registerJobsRoutes(router, {
			jobStore,
			channelRegistry: makeChannelRegistry(),
		}));

		const listed = await requestJson(app, "GET", "/api/jobs/in-app-reminders");
		expect(listed.status).toBe(200);
		expect(listed.body).toEqual([saved]);

		const dismissed = await requestJson(app, "POST", `/api/jobs/in-app-reminders/${saved.id}/dismiss`);
		expect(dismissed.status).toBe(200);
		expect(dismissed.body).toEqual({ dismissed: true });

		const after = await requestJson(app, "GET", "/api/jobs/in-app-reminders");
		expect(after.status).toBe(200);
		expect(after.body).toEqual([]);
	});
});
