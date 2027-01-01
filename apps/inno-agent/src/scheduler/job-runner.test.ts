import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createIdleAgentExecutor, getAgentExecutor, setAgentExecutor, type AgentExecutor } from "../agent/executor.js";
import type { ChannelRegistry, ChatChannel } from "../channels/channel.js";
import { openStateDb, closeStateDb } from "../storage/state-db.js";
import { JobStore } from "./job-store.js";
import { configureJobSessionCreator, executeJob } from "./job-runner.js";
import { createSchedulerTools } from "./scheduler-tools.js";

function makeRegistry(channels: Record<string, Partial<ChatChannel>> = {}): ChannelRegistry {
	return {
		get: (name: string) => channels[name] as ChatChannel | undefined,
		getDefaultTarget: (name: string) => (channels[name] ? { channel: name, chatId: `${name}_default` } : undefined),
		all: () => Object.values(channels) as ChatChannel[],
	} as unknown as ChannelRegistry;
}

describe("job-runner & scheduler-tools standalone session/channel wiring", () => {
	let dir: string;
	const prevExecutor = getAgentExecutor();

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "inno-job-runner-"));
	});

	afterEach(async () => {
		configureJobSessionCreator(null);
		setAgentExecutor(prevExecutor);
		closeStateDb(dir);
		await rm(dir, { recursive: true, force: true }).catch(() => {
			rmSync(dir, { recursive: true, force: true });
		});
	});

	it("allocates a full session path via configureJobSessionCreator and runs via AgentExecutor without Master AgentSession", async () => {
		const jobsDir = join(dir, "jobs");
		const sessionsDir = join(dir, "sessions");
		await mkdir(jobsDir, { recursive: true });
		await mkdir(sessionsDir, { recursive: true });

		const jobStore = new JobStore(jobsDir, "Asia/Shanghai");
		const job = await jobStore.createAsync({
			name: "每日复盘",
			cron: "0 21 * * *",
			timezone: "Asia/Shanghai",
			enabled: true,
			taskType: "daily_review",
			workspaceId: "ws-study",
			prompt: "总结今日错题",
		});

		const runStreamingMock = vi.fn<AgentExecutor["runPromptStreamingInSession"]>(async (_sessionPath, prompt, _onEvent, _images, lifecycle) => {
			await lifecycle?.onStart?.();
			await lifecycle?.onFinish?.({ type: "completed", fullText: `done:${prompt}` });
			return `done:${prompt}`;
		});
		setAgentExecutor({
			...createIdleAgentExecutor(),
			runPromptStreamingInSession: runStreamingMock,
		});

		const createdForJobs: string[] = [];
		configureJobSessionCreator(async (targetJob) => {
			createdForJobs.push(targetJob.id);
			return resolve(join(sessionsDir, "scheduled-1.jsonl"));
		});

		const result = await executeJob(job, jobStore, makeRegistry(), "scheduled");
		expect(result.success).toBe(true);
		expect(result.output).toBe("done:总结今日错题");
		expect(createdForJobs).toEqual([job.id]);
		expect(runStreamingMock).toHaveBeenCalledTimes(1);
		expect(runStreamingMock.mock.calls[0]?.[0]).toBe(resolve(join(sessionsDir, "scheduled-1.jsonl")));
	});

	it("resolves push_reminder channel preference from StateDb session_channels when creating a job", async () => {
		const jobsDir = join(dir, "jobs");
		await mkdir(jobsDir, { recursive: true });
		const db = await openStateDb(dir);
		expect(db).not.toBeNull();
		db!.upsertSessionChannel("sess-wechat.jsonl", {
			origin: "wechat",
			channels: ["wechat"],
			updatedAt: new Date().toISOString(),
		});

		const jobStore = new JobStore(jobsDir, "Asia/Shanghai");
		const channelRegistry = makeRegistry({
			wechat: { name: "wechat", pushNotification: vi.fn(async () => {}), push: vi.fn(async () => {}) },
		});
		const tools = createSchedulerTools(jobStore, channelRegistry, undefined, {
			resolveSessionChannel: () => {
				const row = db!.getSessionChannel("sess-wechat.jsonl");
				const ch = row?.channels.at(-1) ?? row?.origin;
				return ch === "feishu" || ch === "wechat" || ch === "qq" || ch === "wecom" ? ch : undefined;
			},
		});
		const createTool = tools.find((tool) => tool.name === "create_scheduled_job")!;
		const toolResult = await createTool.execute("tc-1", {
			name: "喝水提醒",
			cron: "0 15 * * *",
			taskType: "push_reminder",
			prompt: "提醒我喝水",
		}, undefined, undefined, undefined as never);

		const createdJobId = (toolResult.details as { jobId: string }).jobId;
		const saved = await jobStore.getAsync(createdJobId);
		expect(saved?.channel).toBe("wechat");
		expect(saved?.target).toEqual({ channel: "wechat", chatId: "wechat_default" });
	});

	it("falls back to registered channel default target for push_reminder without global session hint", async () => {
		const jobsDir = join(dir, "jobs");
		await mkdir(jobsDir, { recursive: true });
		const jobStore = new JobStore(jobsDir, "Asia/Shanghai");
		const pushNotification = vi.fn(async () => {});
		const job = await jobStore.createAsync({
			name: "企微提醒",
			cron: "0 10 * * *",
			timezone: "Asia/Shanghai",
			enabled: true,
			taskType: "push_reminder",
			prompt: "提醒我整理笔记",
		});

		const result = await executeJob(
			job,
			jobStore,
			makeRegistry({ wecom: { name: "wecom", pushNotification } }),
			"scheduled",
		);
		expect(result.success).toBe(true);
		expect(result.pushedToChannel).toBe("wecom");
		expect(pushNotification).toHaveBeenCalledTimes(1);
	});
});
