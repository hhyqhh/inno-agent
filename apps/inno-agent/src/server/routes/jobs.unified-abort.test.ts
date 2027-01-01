import { mkdirSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TurnController } from "../../agent/execution/turn-controller.js";
import { TurnExecutor } from "../../agent/execution/turn-executor.js";
import { createIdleAgentExecutor, getAgentExecutor, setAgentExecutor, type AgentExecutor } from "../../agent/executor.js";
import type { WorkerRecord } from "../../agent/worker/worker-types.js";
import { fakeWorker } from "../../agent/worker/worker-test-helpers.js";
import type { ChannelRegistry } from "../../channels/channel.js";
import type { CheckInStore } from "../../checkins/check-in-store.js";
import { streamRegistry } from "../../chat/stream-registry.js";
import { JobStore } from "../../scheduler/job-store.js";
import type { RecordCheckInOccurrenceInput } from "../../shared/checkin-contract.js";
import type { SessionMessageSummary, SessionSummary } from "../../shared/session-model.js";
import { routeTestApp } from "../http-test-helpers.js";
import { readSessionTracesAsync, resetTraceStoreForTests } from "../trace-store.js";
import { registerChatRoutes, type ChatRouteContext } from "./chat.js";
import { registerJobsRoutes } from "./jobs.js";

function makeSummary(id: string, messageCount: number): SessionSummary {
	return {
		id,
		name: id,
		createdAt: "2026-12-25T00:00:00.000Z",
		updatedAt: "2026-12-25T00:00:00.000Z",
		messageCount,
		preview: "",
		channels: ["scheduler"],
		origin: "scheduler",
		hasTopic: false,
	};
}

describe("POST /api/jobs/:id/run/stream unified hooks & /api/chat/:sessionId/:turnId/abort", () => {
	let dir: string;
	const prevExecutor = getAgentExecutor();

	beforeEach(() => {
		dir = join(tmpdir(), `inno-job-unified-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
		mkdirSync(join(dir, "jobs"), { recursive: true });
		mkdirSync(join(dir, "sessions"), { recursive: true });
		mkdirSync(join(dir, "workspace"), { recursive: true });
		resetTraceStoreForTests();
	});

	afterEach(async () => {
		setAgentExecutor(prevExecutor);
		resetTraceStoreForTests();
		await rm(dir, { recursive: true, force: true }).catch(() => {
			rmSync(dir, { recursive: true, force: true });
		});
	});

	it("aborts a live manual job run via POST /api/chat/:sessionId/:turnId/abort and settles error/check-in state", async () => {
		const jobStore = new JobStore(join(dir, "jobs"), "Asia/Shanghai");
		const job = await jobStore.createAsync({
			name: "可中断学习任务",
			cron: "0 21 * * *",
			runAt: "2099-01-01T13:00:00.000Z",
			timezone: "Asia/Shanghai",
			enabled: true,
			taskType: "daily_review",
			prompt: "生成今日复盘",
		});
		const occurrenceId = `${job.id}:2099-01-01T13:00:00.000Z`;
		const recordedCheckIns: RecordCheckInOccurrenceInput[] = [];
		const releaseOccurrenceClaim = vi.fn();

		const checkInStore = {
			getOccurrence: () => ({
				occurrenceId,
				jobId: job.id,
				jobName: job.name,
				taskType: job.taskType,
				scheduledAt: "2099-01-01T13:00:00.000Z",
				status: "pending" as const,
			}),
			resolveOccurrence: () => ({
				occurrenceId,
				jobId: job.id,
				jobName: job.name,
				taskType: job.taskType,
				scheduledAt: "2099-01-01T13:00:00.000Z",
				status: "pending" as const,
			}),
			isOccurrenceClaimed: () => false,
			claimOccurrence: () => true,
			releaseOccurrenceClaim,
			isCheckedInToday: () => false,
			recordOccurrence: (input: RecordCheckInOccurrenceInput) => {
				recordedCheckIns.push(input);
				return {
					justCompleted: false,
					status: {
						today: "2099-01-01",
						timezone: "Asia/Shanghai",
						dayStatus: "pending" as const,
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
		} as unknown as CheckInStore;

		const turns = new TurnController();
		let finishAborted!: () => void;
		let startedWorker = false;
		const worker = fakeWorker("live-abort-worker", {
			runTurn: async (req, onEvent) => {
				(worker as { activeTurn: WorkerRecord["activeTurn"] }).activeTurn = {
					turnId: req.turnId,
					sessionId: req.sessionId,
				};
				startedWorker = true;
				try {
					onEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "正在整理" } } as never);
					await new Promise<void>((resolveStop) => {
						finishAborted = resolveStop;
					});
					return { status: "aborted" as const, reason: "cancelled", fullText: req.prompt ? "正在整理" : "" };
				} finally {
					(worker as { activeTurn: WorkerRecord["activeTurn"] }).activeTurn = null;
				}
			},
			abort: (turnId) => {
				if (worker.activeTurn?.turnId !== turnId) return false;
				finishAborted();
				return true;
			},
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
			abortPromptForTurnToken: async (token: string) => turns.abort(token),
		}));

		const sessionId = "manual-abort-real.jsonl";
		const sessionPath = resolve(join(dir, "sessions", sessionId));
		const sessionMessages: SessionMessageSummary[] = [];
		const maybeAutoGenerateTopic = vi.fn();

		const app = routeTestApp((router) => {
			registerJobsRoutes(router, {
				jobStore,
				channelRegistry: { get: () => undefined, getDefaultTarget: () => undefined, all: () => [] } as unknown as ChannelRegistry,
				checkInStore,
				resolveSessionPath: () => sessionPath,
				turnSessionDeps: {
					dataDir: dir,
					maybeAutoGenerateTopic,
					parseSessionFile: () => ({ summary: makeSummary(sessionId, sessionMessages.length), messages: sessionMessages }),
					sessionRevision: () => `rev:${sessionMessages.length}`,
					workspaceRegistry: {
						getSessionWorkspaceIdAsync: async () => "ws-1",
						resolveWorkspaceDirByIdAsync: async () => join(dir, "workspace"),
					},
				},
			});
			registerChatRoutes(router, { dataDir: dir } as unknown as ChatRouteContext);
		});

		const streamRes = await app.request(`/api/jobs/${job.id}/run/stream`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ sessionId, occurrenceId, clientRequestId: "cid-real-abort" }),
		});
		expect(streamRes.status).toBe(200);

		const reader = streamRes.body!.getReader();
		const decoder = new TextDecoder();
		let sseText = "";
		const drain = (async () => {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				sseText += decoder.decode(value, { stream: true });
			}
			sseText += decoder.decode();
		})();

		await vi.waitFor(() => expect(startedWorker).toBe(true));
		const statusRes = await app.request(`/api/chat/status/${sessionId}`);
		expect(statusRes.status).toBe(200);
		const statusBody = await statusRes.json() as { found: boolean; stream?: { turnId: string; status: string } };
		expect(statusBody.found).toBe(true);
		const turnId = statusBody.stream!.turnId;

		const abortRes = await app.request(`/api/chat/${sessionId}/${turnId}/abort`, { method: "POST" });
		expect(abortRes.status).toBe(202);
		expect(await abortRes.json()).toEqual({ status: statusBody.stream!.status, cancelRequested: true });

		await drain;
		expect(sseText).toContain('"type":"stream_state"');
		expect(sseText).toContain('"type":"aborted"');
		expect(sseText).toContain("data: [DONE]");
		expect(streamRegistry.hasActiveSessionWork(sessionId)).toBe(false);

		const updatedJob = await jobStore.getAsync(job.id);
		expect(updatedJob?.lastStatus).toBe("error");
		expect(updatedJob?.lastError).toBe("Stopped by user");
		expect(updatedJob?.enabled).toBe(true);

		const runs = await jobStore.listRunsAsync(job.id);
		expect(runs).toHaveLength(1);
		expect(runs[0]?.status).toBe("error");
		expect(runs[0]?.error).toBe("Stopped by user");

		expect(recordedCheckIns).toHaveLength(1);
		expect(recordedCheckIns[0]?.status).toBe("error");
		expect(releaseOccurrenceClaim).toHaveBeenCalledWith(occurrenceId);
		expect(maybeAutoGenerateTopic).not.toHaveBeenCalled();
	});

	it("persists trace sidecar and triggers topic generation via shared turnSessionDeps hooks on completion", async () => {
		const jobStore = new JobStore(join(dir, "jobs"), "Asia/Shanghai");
		const job = await jobStore.createAsync({
			name: "共享钩子学习任务",
			cron: "0 21 * * *",
			timezone: "Asia/Shanghai",
			enabled: true,
			taskType: "daily_review",
			prompt: "总结学习内容",
		});

		const sessionId = "manual-complete-hooks.jsonl";
		const sessionPath = resolve(join(dir, "sessions", sessionId));
		const sessionMessages: SessionMessageSummary[] = [];

		const turns = new TurnController();
		const worker = fakeWorker("complete-hooks-worker", {
			runTurn: async (_req, onEvent) => {
				onEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "已完成总结" } } as never);
				sessionMessages.push(
					{ role: "user", content: job.prompt, timestamp: 1700000001000, entryId: "entry-u1" },
					{ role: "assistant", content: "已完成总结", timestamp: 1700000002000, entryId: "entry-a1" },
				);
				return { status: "completed" as const, fullText: "已完成总结" };
			},
		});
		const turnExecutor = new TurnExecutor({
			turns,
			acquireWorker: async () => ({ worker, release: () => {} }),
			resolveTargetModel: () => undefined,
		});
		const baseExecutor = createIdleAgentExecutor();
		setAgentExecutor(Object.assign(baseExecutor, {
			runPromptStreamingInSession: (
				sessionPathArg: string,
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
					sessionId: basename(sessionPathArg),
					sessionPath: sessionPathArg,
					prompt,
					onEvent,
					images,
					lifecycle,
					cwdOverride,
					imageFallbackPrompt,
					attachmentContext,
				}),
		}));

		const maybeAutoGenerateTopic = vi.fn();
		const app = routeTestApp((router) => {
			registerJobsRoutes(router, {
				jobStore,
				channelRegistry: { get: () => undefined, getDefaultTarget: () => undefined, all: () => [] } as unknown as ChannelRegistry,
				resolveSessionPath: () => sessionPath,
				turnSessionDeps: {
					dataDir: dir,
					maybeAutoGenerateTopic,
					parseSessionFile: () => ({ summary: makeSummary(sessionId, sessionMessages.length), messages: sessionMessages }),
					sessionRevision: () => `rev:${sessionMessages.length}`,
					workspaceRegistry: {
						getSessionWorkspaceIdAsync: async () => "ws-hook",
						resolveWorkspaceDirByIdAsync: async () => join(dir, "workspace"),
					},
				},
			});
		});

		const res = await app.request(`/api/jobs/${job.id}/run/stream`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ sessionId, clientRequestId: "cid-hooks-ok" }),
		});
		expect(res.status).toBe(200);
		const body = await res.text();
		expect(body).toContain('"type":"done"');
		expect(body).toContain('"persisted":true');
		expect(body).toContain("data: [DONE]");

		expect(maybeAutoGenerateTopic).toHaveBeenCalledExactlyOnceWith(sessionId);
		await vi.waitFor(async () => {
			const traces = await readSessionTracesAsync(dir, sessionId);
			expect(traces).toHaveLength(1);
			expect(traces[0]?.assistantIndex).toBe(1);
			expect(traces[0]?.assistantMessageId).toBe("entry-a1");
		});
		const updatedJob = await jobStore.getAsync(job.id);
		expect(updatedJob?.lastStatus).toBe("success");
	});
});
