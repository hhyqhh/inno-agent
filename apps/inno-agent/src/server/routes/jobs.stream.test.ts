import { afterEach, describe, expect, it, vi } from "vitest";
import { getTurnOrchestrator, TurnOrchestrator } from "../../agent/turn-orchestrator.js";
import { streamRegistry } from "../../chat/stream-registry.js";
import type { ChannelRegistry } from "../../channels/channel.js";
import type { CheckInStore } from "../../checkins/check-in-store.js";
import { executeJob, type JobExecutionOptions, type JobRunResult } from "../../scheduler/job-runner.js";
import type { JobStore } from "../../scheduler/job-store.js";
import { routeTestApp } from "../http-test-helpers.js";
import { registerJobsRoutes } from "./jobs.js";

vi.mock("../../scheduler/job-runner.js", () => ({
	executeJob: vi.fn(),
}));

describe("POST /api/jobs/:id/run/stream unified TurnOrchestrator SSE lifecycle", () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	it("rejects reminder jobs from the conversational streaming endpoint", async () => {
		const app = routeTestApp((router) => registerJobsRoutes(router, {
			jobStore: {
				getAsync: async () => ({ id: "job-rem", name: "Reminder", cron: "0 9 * * *", taskType: "push_reminder", prompt: "drink water", enabled: true }),
			} as unknown as JobStore,
			channelRegistry: {} as ChannelRegistry,
			resolveSessionPath: () => "/tmp/rem.jsonl",
		}));
		const res = await app.request("/api/jobs/job-rem/run/stream", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ sessionId: "rem.jsonl" }),
		});
		expect(res.status).toBe(400);
		expect(executeJob).not.toHaveBeenCalled();
	});

	it("returns 409 when the target session already has an active StreamRegistry turn", async () => {
		const sessionId = "busy-job-session.jsonl";
		const existing = streamRegistry.createTurn({
			sessionId,
			clientRequestId: "existing-req",
			workspaceId: "",
			workspaceRoot: "",
			inputSnapshot: { prompt: "hi", submittedAt: new Date().toISOString(), images: [] },
			baselineMessageCount: 0,
			baselineSessionRevision: "0:0",
		});
		try {
			const app = routeTestApp((router) => registerJobsRoutes(router, {
				jobStore: { getAsync: async () => ({ id: "job-1", name: "Daily", cron: "0 9 * * *", taskType: "daily_review", prompt: "hi", enabled: true }) } as unknown as JobStore,
				channelRegistry: {} as ChannelRegistry,
				resolveSessionPath: () => `/tmp/${sessionId}`,
			}));
			const res = await app.request("/api/jobs/job-1/run/stream", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ sessionId }),
			});
			expect(res.status).toBe(409);
			expect(executeJob).not.toHaveBeenCalled();
		} finally {
			streamRegistry.finishTurn(existing, "aborted", { type: "aborted", message: "cleanup" }, { persisted: false });
		}
	});

	it("creates a StreamRegistry turn, streams StreamEventEnvelopes with turnId, and holds [DONE] until executeJob settles", async () => {
		const sessionId = "job-unified.jsonl";
		let capturedOpts: JobExecutionOptions | undefined;
		let finishJob!: (result: JobRunResult) => void;
		vi.mocked(executeJob).mockImplementation((_job, _store, _channels, _trigger, _checkIn, opts) => {
			capturedOpts = opts;
			return new Promise<JobRunResult>((resolve) => {
				finishJob = resolve;
			});
		});

		const app = routeTestApp((router) => registerJobsRoutes(router, {
			jobStore: { getAsync: async () => ({ id: "job-2", name: "Report", cron: "0 9 * * *", taskType: "daily_review", prompt: "run", enabled: true }) } as unknown as JobStore,
			channelRegistry: {} as ChannelRegistry,
			resolveSessionPath: () => `/tmp/${sessionId}`,
		}));
		const res = await app.request("/api/jobs/job-2/run/stream", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ sessionId, clientRequestId: "job-req-1" }),
		});
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("text/event-stream");

		const reader = res.body!.getReader();
		const decoder = new TextDecoder();
		let output = "";
		const drain = (async () => {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				output += decoder.decode(value, { stream: true });
			}
			output += decoder.decode();
		})();

		await vi.waitFor(() => expect(capturedOpts?.preparedState).toBeDefined());
		expect(capturedOpts?.lane).toBe("interactive");
		expect(capturedOpts?.interactiveUi).toBe(true);
		expect(capturedOpts?.conflictPolicy).toBe("reject");

		const preparedState = capturedOpts!.preparedState!;
		await vi.waitFor(() => expect(output).toContain(`"turnId":"${preparedState.turnId}"`));
		expect(output).toContain('"clientRequestId":"job-req-1"');
		expect(output).toContain('"status":"queued"');
		expect(streamRegistry.hasActiveSessionWork(sessionId)).toBe(true);

		streamRegistry.publishStreamEvent(preparedState, { type: "stream_state", status: "running" });
		streamRegistry.publishStreamEvent(preparedState, { type: "text_delta", delta: "summary" });
		streamRegistry.finishTurn(preparedState, "completed", { type: "done", fullText: "summary" }, { persisted: true });

		await vi.waitFor(() => expect(output).toContain('"type":"done"'));
		// SSE `[DONE]` stays open until `executeJob()` finishes settling JobStore/CheckIn.
		expect(output).not.toContain("data: [DONE]");

		finishJob({
			runId: "run-1",
			jobId: "job-2",
			success: true,
			output: "summary",
		});

		await drain;
		expect(streamRegistry.hasActiveSessionWork(sessionId)).toBe(false);
		expect(output).toContain("data: [DONE]");
		expect(getTurnOrchestrator()).toBeInstanceOf(TurnOrchestrator);
	});

	it("aborts prepared turn and releases occurrence claim if executeJob throws unexpectedly", async () => {
		const sessionId = "job-throw.jsonl";
		const releaseOccurrenceClaim = vi.fn();
		const checkInStore = {
			getOccurrence: () => ({
				occurrenceId: "job-err:2026-12-25T13:00:00.000Z",
				jobId: "job-err",
				jobName: "ErrJob",
				taskType: "daily_review",
				scheduledAt: "2026-12-25T13:00:00.000Z",
				status: "pending" as const,
			}),
			resolveOccurrence: () => ({
				occurrenceId: "job-err:2026-12-25T13:00:00.000Z",
				jobId: "job-err",
				jobName: "ErrJob",
				taskType: "daily_review",
				scheduledAt: "2026-12-25T13:00:00.000Z",
				status: "pending" as const,
			}),
			isOccurrenceClaimed: () => false,
			claimOccurrence: () => true,
			releaseOccurrenceClaim,
			isCheckedInToday: () => false,
			recordOccurrence: vi.fn(),
		} as unknown as CheckInStore;

		vi.mocked(executeJob).mockRejectedValueOnce(new Error("boom before worker"));

		const app = routeTestApp((router) => registerJobsRoutes(router, {
			jobStore: { getAsync: async () => ({ id: "job-err", name: "ErrJob", cron: "0 9 * * *", taskType: "daily_review", prompt: "run", enabled: true }) } as unknown as JobStore,
			channelRegistry: {} as ChannelRegistry,
			checkInStore,
			resolveSessionPath: () => `/tmp/${sessionId}`,
		}));

		const res = await app.request("/api/jobs/job-err/run/stream", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				sessionId,
				occurrenceId: "job-err:2026-12-25T13:00:00.000Z",
			}),
		});
		expect(res.status).toBe(200);
		const bodyText = await res.text();
		expect(bodyText).toContain('"type":"aborted"');
		expect(bodyText).toContain("boom before worker");
		expect(bodyText).toContain("data: [DONE]");
		expect(releaseOccurrenceClaim).toHaveBeenCalledWith("job-err:2026-12-25T13:00:00.000Z");
		expect(streamRegistry.hasActiveSessionWork(sessionId)).toBe(false);
	});

	it("aborts preparedState if executeJob returns { success: false } before entering TurnOrchestrator", async () => {
		const sessionId = "job-early-false.jsonl";
		const releaseOccurrenceClaim = vi.fn();
		const checkInStore = {
			getOccurrence: () => ({
				occurrenceId: "job-early:2026-12-25T13:00:00.000Z",
				jobId: "job-early",
				jobName: "EarlyFalse",
				taskType: "daily_review",
				scheduledAt: "2026-12-25T13:00:00.000Z",
				status: "pending" as const,
			}),
			resolveOccurrence: () => ({
				occurrenceId: "job-early:2026-12-25T13:00:00.000Z",
				jobId: "job-early",
				jobName: "EarlyFalse",
				taskType: "daily_review",
				scheduledAt: "2026-12-25T13:00:00.000Z",
				status: "pending" as const,
			}),
			isOccurrenceClaimed: () => false,
			claimOccurrence: () => true,
			releaseOccurrenceClaim,
			isCheckedInToday: () => false,
			recordOccurrence: vi.fn(),
		} as unknown as CheckInStore;

		vi.mocked(executeJob).mockResolvedValueOnce({
			jobId: "job-early",
			runId: "run-early",
			success: false,
			error: "Selected learning schedule slot is no longer available.",
		});

		const app = routeTestApp((router) => registerJobsRoutes(router, {
			jobStore: { getAsync: async () => ({ id: "job-early", name: "EarlyFalse", cron: "0 9 * * *", taskType: "daily_review", prompt: "run", enabled: true }) } as unknown as JobStore,
			channelRegistry: {} as ChannelRegistry,
			checkInStore,
			resolveSessionPath: () => `/tmp/${sessionId}`,
		}));

		const res = await app.request("/api/jobs/job-early/run/stream", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				sessionId,
				occurrenceId: "job-early:2026-12-25T13:00:00.000Z",
			}),
		});
		expect(res.status).toBe(200);
		const bodyText = await res.text();
		expect(bodyText).toContain('"type":"aborted"');
		expect(bodyText).toContain("Selected learning schedule slot is no longer available.");
		expect(bodyText).toContain("data: [DONE]");
		expect(releaseOccurrenceClaim).toHaveBeenCalledWith("job-early:2026-12-25T13:00:00.000Z");
		expect(streamRegistry.hasActiveSessionWork(sessionId)).toBe(false);
	});

	it("guards POST /api/jobs/:id/run against premature channel tagging and cleans up early-false preparedState", async () => {
		const sessionId = "job-sync-run.jsonl";
		const recordJobRunSession = vi.fn();
		const active = streamRegistry.createTurn({
			sessionId,
			clientRequestId: "busy-req",
			workspaceId: "",
			workspaceRoot: "",
			inputSnapshot: { prompt: "busy", submittedAt: new Date().toISOString(), images: [] },
			baselineMessageCount: 0,
			baselineSessionRevision: "0:0",
		});

		const app = routeTestApp((router) => registerJobsRoutes(router, {
			jobStore: { getAsync: async () => ({ id: "job-sync", name: "SyncRun", cron: "0 9 * * *", taskType: "daily_review", prompt: "run", enabled: true }) } as unknown as JobStore,
			channelRegistry: {} as ChannelRegistry,
			recordJobRunSession,
			resolveSessionPath: () => `/tmp/${sessionId}`,
		}));

		try {
			const busyRes = await app.request("/api/jobs/job-sync/run", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ sessionId }),
			});
			expect(busyRes.status).toBe(409);
			expect(recordJobRunSession).not.toHaveBeenCalled();
		} finally {
			streamRegistry.finishTurn(active, "aborted", { type: "aborted", message: "done" }, { persisted: false });
		}

		vi.mocked(executeJob).mockResolvedValueOnce({
			jobId: "job-sync",
			runId: "run-sync-early",
			success: false,
			error: "slot unavailable",
		});
		const freeRes = await app.request("/api/jobs/job-sync/run", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ sessionId }),
		});
		expect(freeRes.status).toBe(200);
		expect(recordJobRunSession).toHaveBeenCalledWith(sessionId);
		expect(streamRegistry.hasActiveSessionWork(sessionId)).toBe(false);
	});
});
