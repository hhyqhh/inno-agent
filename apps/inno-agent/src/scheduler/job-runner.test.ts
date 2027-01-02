import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TurnController } from "../agent/execution/turn-controller.js";
import { TurnExecutor } from "../agent/execution/turn-executor.js";
import { createIdleAgentExecutor, getAgentExecutor, setAgentExecutor, type AgentExecutor } from "../agent/executor.js";
import { fakeWorker } from "../agent/worker/worker-test-helpers.js";
import type { ChannelRegistry, ChatChannel } from "../channels/channel.js";
import type { CheckInStorePort, RecordCheckInOccurrenceInput } from "../shared/checkin-contract.js";
import { openStateDb, closeStateDb } from "../storage/state-db.js";
import { JobStore } from "./job-store.js";
import { configureJobSessionCreator, executeJob } from "./job-runner.js";
import { createSchedulerTools } from "./scheduler-tools.js";

function makeRegistry(channels: Record<string, Partial<ChatChannel>> = {}): ChannelRegistry {
	return {
		get: (name: string) => channels[name] as ChatChannel | undefined,
		getDefaultTarget: (name: string) => (channels[name] ? { channel: name, chatId: `${name}_default` } : undefined),
		isAuthorizedTarget: (name: string, chatId: string) => Boolean(channels[name] && chatId === `${name}_default`),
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

	it("blocks create_scheduled_job with an unverified explicit chatId unless approved", async () => {
		const jobsDir = join(dir, "jobs");
		await mkdir(jobsDir, { recursive: true });
		const jobStore = new JobStore(jobsDir, "Asia/Shanghai");
		const channelRegistry = makeRegistry({
			feishu: { name: "feishu", pushNotification: vi.fn(async () => {}), push: vi.fn(async () => {}) },
		});
		const authorizer = vi.fn()
			.mockResolvedValueOnce({ allowed: false, reason: "未授权目标群" })
			.mockResolvedValueOnce({ allowed: true });
		const tools = createSchedulerTools(jobStore, channelRegistry, undefined, { authorizeOutboundTarget: authorizer });
		const createTool = tools.find((tool) => tool.name === "create_scheduled_job")!;

		const denied = await createTool.execute("tc-deny", {
			name: "外发提醒",
			cron: "0 15 * * *",
			taskType: "push_reminder",
			prompt: "ping",
			channel: "feishu",
			chatId: "oc_unknown",
		}, undefined, undefined, undefined as never);
		expect(denied.details).toMatchObject({ error: "unauthorized_target", chatId: "oc_unknown" });
		expect(await jobStore.listAsync()).toHaveLength(0);

		const allowed = await createTool.execute("tc-allow", {
			name: "外发提醒",
			cron: "0 15 * * *",
			taskType: "push_reminder",
			prompt: "ping",
			channel: "feishu",
			chatId: "oc_unknown",
		}, undefined, undefined, undefined as never);
		const saved = await jobStore.getAsync((allowed.details as { jobId: string }).jobId);
		expect(saved?.target).toEqual({ channel: "feishu", chatId: "oc_unknown" });
		expect(authorizer).toHaveBeenCalledWith({ toolName: "create_scheduled_job", channel: "feishu", chatId: "oc_unknown" });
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

	it("records an aborted TurnExecutor worker run as failed instead of check-in success", async () => {
		const jobsDir = join(dir, "jobs");
		const sessionsDir = join(dir, "sessions");
		await mkdir(jobsDir, { recursive: true });
		await mkdir(sessionsDir, { recursive: true });

		const jobStore = new JobStore(jobsDir, "Asia/Shanghai");
		const job = await jobStore.createAsync({
			name: "一次性学习任务",
			cron: "0 21 * * *",
			runAt: "2099-01-01T13:00:00.000Z",
			timezone: "Asia/Shanghai",
			enabled: true,
			taskType: "daily_review",
			prompt: "复盘今日笔记",
		});

		const recordedCheckIns: RecordCheckInOccurrenceInput[] = [];
		const occurrenceId = `${job.id}:2099-01-01T13:00:00.000Z`;
		const checkInStore: CheckInStorePort = {
			getOccurrence: () => ({
				occurrenceId,
				jobId: job.id,
				jobName: job.name,
				taskType: job.taskType,
				scheduledAt: "2099-01-01T13:00:00.000Z",
				status: "pending",
			}),
			resolveOccurrence: () => ({
				occurrenceId,
				jobId: job.id,
				jobName: job.name,
				taskType: job.taskType,
				scheduledAt: "2099-01-01T13:00:00.000Z",
				status: "pending",
			}),
			isOccurrenceClaimed: () => false,
			claimOccurrence: () => true,
			releaseOccurrenceClaim: () => {},
			isCheckedInToday: () => false,
			recordOccurrence: (input) => {
				recordedCheckIns.push(input);
				return {
					justCompleted: false,
					status: {
						today: "2099-01-01",
						timezone: "Asia/Shanghai",
						dayStatus: "pending",
						todayCheckedIn: false,
						requiredCount: 1,
						completedCount: 0,
						remainingCount: 1,
						failedCount: 1,
						skippedCount: 0,
						currentStreak: 0,
						longestStreak: 0,
						totalCount: 1,
						jobs: [],
					},
				};
			},
		};

		const turns = new TurnController();
		const worker = fakeWorker("aborted-worker", {
			runTurn: async () => ({ status: "aborted" as const, reason: "job_aborted", fullText: "partial notes" }),
		});
		const turnExecutor = new TurnExecutor({
			turns,
			acquireWorker: async () => ({ worker, release: () => {} }),
			resolveTargetModel: () => undefined,
		});
		const baseExecutor = createIdleAgentExecutor();
		setAgentExecutor(Object.assign(baseExecutor, {
			runPromptStreamingInSession: (
				sessionPath: string,
				prompt: string,
				onEvent: AgentExecutor["runPromptStreamingInSession"] extends (...args: infer A) => unknown ? A[2] : never,
				images: Parameters<AgentExecutor["runPromptStreamingInSession"]>[3],
				lifecycle: Parameters<AgentExecutor["runPromptStreamingInSession"]>[4],
				cwdOverride: Parameters<AgentExecutor["runPromptStreamingInSession"]>[5],
				imageFallbackPrompt: Parameters<AgentExecutor["runPromptStreamingInSession"]>[6],
				attachmentContext: Parameters<AgentExecutor["runPromptStreamingInSession"]>[7],
			) =>
				turnExecutor.run({
					mode: "prompt",
					sessionId: basename(sessionPath),
					sessionPath,
					prompt,
					onEvent,
					images,
					lifecycle,
					cwdOverride,
					imageFallbackPrompt,
					attachmentContext,
				}),
		}));

		const push = vi.fn(async () => {});
		const result = await executeJob(
			job,
			jobStore,
			makeRegistry({ feishu: { name: "feishu", push } }),
			"api",
			checkInStore,
			{ sessionPath: resolve(join(sessionsDir, "manual-job.jsonl")), occurrenceId, lane: "interactive", interactiveUi: true, conflictPolicy: "reject" },
		);

		expect(result.success).toBe(false);
		expect(result.aborted).toBe(true);
		expect(result.error).toBe("Stopped by user");
		expect(result.output).toBe("partial notes");
		expect(push).not.toHaveBeenCalled();

		expect(recordedCheckIns).toHaveLength(1);
		expect(recordedCheckIns[0]?.status).toBe("error");
		expect(recordedCheckIns[0]?.error).toBe("Stopped by user");

		const runs = await jobStore.listRunsAsync(job.id);
		expect(runs[0]?.status).toBe("error");
		expect(runs[0]?.outputPreview).toBe("partial notes");

		const updatedJob = await jobStore.getAsync(job.id);
		expect(updatedJob?.lastStatus).toBe("error");
		expect(updatedJob?.lastError).toBe("Stopped by user");
		expect(updatedJob?.enabled).toBe(true);
		expect(updatedJob?.runCount).toBe(1);
		expect(updatedJob?.failureCount).toBe(1);
	});

	it("still clears lastStatus from running to error when appendRun throws in the failure path", async () => {
		const jobsDir = join(dir, "jobs");
		const sessionsDir = join(dir, "sessions");
		await mkdir(jobsDir, { recursive: true });
		await mkdir(sessionsDir, { recursive: true });

		const jobStore = new JobStore(jobsDir, "Asia/Shanghai");
		const job = await jobStore.createAsync({
			name: "appendRun failure test",
			cron: "0 21 * * *",
			timezone: "Asia/Shanghai",
			enabled: true,
			taskType: "daily_review",
			prompt: "fail hard",
		});
		await jobStore.mutate(job.id, () => ({ lastStatus: "running" }));
		vi.spyOn(jobStore, "appendRun").mockImplementation(() => {
			throw new Error("disk full");
		});

		const turns = new TurnController();
		const worker = fakeWorker("err-worker", {
			runTurn: async () => ({ status: "error" as const, errorMessage: "model boom", fullText: "" }),
		});
		const turnExecutor = new TurnExecutor({
			turns,
			acquireWorker: async () => ({ worker, release: () => {} }),
			resolveTargetModel: () => undefined,
		});
		setAgentExecutor(Object.assign(createIdleAgentExecutor(), {
			runPromptStreamingInSession: (
				sessionPath: string,
				prompt: string,
				onEvent: Parameters<AgentExecutor["runPromptStreamingInSession"]>[2],
				images: Parameters<AgentExecutor["runPromptStreamingInSession"]>[3],
				lifecycle: Parameters<AgentExecutor["runPromptStreamingInSession"]>[4],
				cwdOverride: Parameters<AgentExecutor["runPromptStreamingInSession"]>[5],
				imageFallbackPrompt: Parameters<AgentExecutor["runPromptStreamingInSession"]>[6],
				attachmentContext: Parameters<AgentExecutor["runPromptStreamingInSession"]>[7],
			) =>
				turnExecutor.run({
					mode: "prompt",
					sessionId: basename(sessionPath),
					sessionPath,
					prompt,
					onEvent,
					images,
					lifecycle,
					cwdOverride,
					imageFallbackPrompt,
					attachmentContext,
				}),
		}));

		await expect(
			executeJob(job, jobStore, makeRegistry({}), "api", undefined, {
				sessionPath: resolve(join(sessionsDir, "err-job.jsonl")),
				lane: "interactive",
				conflictPolicy: "reject",
			}),
		).rejects.toThrow("disk full");

		const updatedJob = await jobStore.getAsync(job.id);
		expect(updatedJob?.lastStatus).toBe("error");
		expect(updatedJob?.lastError).toBe("model boom");
		expect(updatedJob?.failureCount).toBe(1);
	});
});
