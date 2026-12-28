import { afterEach, describe, expect, it, vi } from "vitest";
import { getAgentExecutor, setAgentExecutor } from "../../agent/executor.js";
import { questionBridge } from "../../agent/question-bridge.js";
import { permissionBridge } from "../../agent/permission-bridge.js";
import { streamRegistry } from "../../chat/stream-registry.js";
import type { ChannelRegistry } from "../../channels/channel.js";
import type { JobStore } from "../../scheduler/job-store.js";
import { executeJob, type JobExecutionOptions, type JobRunResult } from "../../scheduler/job-runner.js";
import { routeTestApp } from "../http-test-helpers.js";
import { jobStreamEventFromAgent, registerJobsRoutes } from "./jobs.js";

vi.mock("../../scheduler/job-runner.js", () => ({
	executeJob: vi.fn(),
}));

/** The manual job run must forward every live agent event the chat bubble
 * renders — text, thinking and the tool lifecycle — otherwise the run looks
 * frozen until the final result arrives. */
describe("jobStreamEventFromAgent", () => {
	it("maps text and thinking deltas", () => {
		expect(jobStreamEventFromAgent({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", delta: "你好", contentIndex: 0 },
		})).toEqual({ type: "text_delta", delta: "你好", contentIndex: 0 });
		expect(jobStreamEventFromAgent({
			type: "message_update",
			assistantMessageEvent: { type: "thinking_delta", delta: "思考" },
		})).toEqual({ type: "thinking_delta", delta: "思考" });
		expect(jobStreamEventFromAgent({
			type: "message_update",
			assistantMessageEvent: { type: "text_start", contentIndex: 1 },
		})).toEqual({ type: "text_start", contentIndex: 1 });
	});

	it("maps the tool execution lifecycle", () => {
		expect(jobStreamEventFromAgent({
			type: "tool_execution_start",
			toolCallId: "t1",
			toolName: "read_file",
			args: { path: "a.md" },
		})).toEqual({ type: "tool_start", toolCallId: "t1", toolName: "read_file", args: { path: "a.md" } });
		expect(jobStreamEventFromAgent({
			type: "tool_execution_update",
			toolCallId: "t1",
			toolName: "read_file",
			partialResult: "chunk",
		})).toEqual({ type: "tool_update", toolCallId: "t1", toolName: "read_file", partialResult: "chunk" });
		expect(jobStreamEventFromAgent({
			type: "tool_execution_end",
			toolCallId: "t1",
			toolName: "read_file",
			result: "ok",
			isError: true,
		})).toEqual({ type: "tool_end", toolCallId: "t1", toolName: "read_file", result: "ok", isError: true });
	});

	it("ignores events the job bubble does not render", () => {
		expect(jobStreamEventFromAgent({ type: "auto_retry_start", attempt: 1 })).toBeNull();
		expect(jobStreamEventFromAgent({ type: "message_update" })).toBeNull();
		expect(jobStreamEventFromAgent(null)).toBeNull();
	});

	it("truncates oversized tool payloads so SSE frames stay small", () => {
		const event = jobStreamEventFromAgent({
			type: "tool_execution_end",
			toolCallId: "t2",
			toolName: "bash",
			result: "x".repeat(20_000),
			isError: false,
		}) as { result: string };
		expect(event.result.length).toBeLessThan(10_000);
		expect(event.result.endsWith("…[truncated]")).toBe(true);
	});
});

describe("POST /api/jobs/:id/run/stream lifecycle & bridge safety", () => {
	const originalExecutor = getAgentExecutor();

	afterEach(() => {
		setAgentExecutor(originalExecutor);
		vi.clearAllMocks();
	});

	it("returns 409 when the target session already has an active turn", async () => {
		const sessionId = "busy-job-session.jsonl";
		const acquired = streamRegistry.acquireSessionRun(sessionId, "existing-run");
		expect(acquired).toBe(true);
		try {
			const app = routeTestApp((router) => registerJobsRoutes(router, {
				jobStore: { getAsync: async () => ({ id: "job-1", name: "Daily", cron: "0 9 * * *", prompt: "hi", enabled: true }) } as unknown as JobStore,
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
			streamRegistry.releaseSessionRun(sessionId, "existing-run");
		}
	});

	it("defers bridge binding until executeJob onStart so queued jobs do not supersede an active chat question", async () => {
		const chatSessionId = "active-chat.jsonl";
		const jobSessionId = "job-target.jsonl";
		const chatTurnId = "chat-turn-1";
		const chatEvents: Array<Record<string, unknown>> = [];
		questionBridge.bindTurn({
			sessionId: chatSessionId,
			turnId: chatTurnId,
			timeoutMs: 60_000,
			emit: (ev) => chatEvents.push(ev),
		});
		let chatQuestionSettled = false;
		const pendingChatQuestion = questionBridge.ask({ title: "Still waiting" }).then((r) => {
			chatQuestionSettled = true;
			return r;
		});

		let capturedOpts: JobExecutionOptions | undefined;
		let finishJob!: (result: JobRunResult) => void;
		vi.mocked(executeJob).mockImplementation((_job, _store, _channels, _trigger, _checkIn, opts) => {
			capturedOpts = opts;
			return new Promise<JobRunResult>((resolve) => {
				finishJob = resolve;
			});
		});

		const app = routeTestApp((router) => registerJobsRoutes(router, {
			jobStore: { getAsync: async () => ({ id: "job-2", name: "Report", cron: "0 9 * * *", prompt: "run", enabled: true }) } as unknown as JobStore,
			channelRegistry: {} as ChannelRegistry,
			resolveSessionPath: () => `/tmp/${jobSessionId}`,
		}));
		const res = await app.request("/api/jobs/job-2/run/stream", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ sessionId: jobSessionId }),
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

		await vi.waitFor(() => expect(capturedOpts).toBeDefined());

		// While the job is queued (before onStart), the active chat question must NOT be superseded.
		await vi.waitFor(() => expect(output).toContain('"status":"queued"'));
		expect(chatQuestionSettled).toBe(false);
		expect(streamRegistry.hasActiveSessionWork(jobSessionId)).toBe(true);
		expect(output).not.toContain('"status":"running"');

		// Chat turn completes cleanly before the job acquires the pi-runner queue slot.
		questionBridge.unbindTurn({ sessionId: chatSessionId, turnId: chatTurnId, reason: "finished" });
		const chatRes = await pendingChatQuestion;
		expect(chatRes.error).toBe("finished");

		// Now pi-runner starts the job turn.
		capturedOpts!.onStart?.();
		await vi.waitFor(() => expect(output).toContain('"status":"running"'));

		// Questions raised during the running job must stream onto the job SSE response with turnToken.
		const jobQuestion = questionBridge.ask({ title: "Approve job step?" });
		await vi.waitFor(() => expect(output).toContain('"type":"question"'));
		expect(output).toContain(capturedOpts!.turnToken!);
		expect(permissionBridge).toBeDefined();

		capturedOpts!.onFinish?.();
		const jobQuestionResult = await jobQuestion;
		expect(jobQuestionResult.cancelled).toBe(true);

		finishJob({
			runId: "run-1",
			jobId: "job-2",
			success: true,
			output: "done",
		});

		await drain;
		expect(streamRegistry.hasActiveSessionWork(jobSessionId)).toBe(false);
		expect(output).toContain('"type":"job_result"');
		expect(output).toContain("data: [DONE]");
	});

	it("binds question and permission bridges concurrently in worker-pool mode without superseding active chat turns", async () => {
		setAgentExecutor({ ...originalExecutor, mode: "worker-pool" });
		const chatSessionId = "active-chat-worker.jsonl";
		const jobSessionId = "job-worker.jsonl";
		const chatTurnId = "chat-turn-worker";

		questionBridge.bindTurn({
			sessionId: chatSessionId,
			turnId: chatTurnId,
			timeoutMs: 60_000,
			emit: () => {},
		}, { concurrent: true });
		permissionBridge.bindTurn({
			sessionId: chatSessionId,
			turnId: chatTurnId,
			timeoutMs: 60_000,
			emit: () => {},
		}, { concurrent: true });

		let chatQuestionSettled = false;
		let chatPermissionSettled = false;
		const pendingChatQuestion = questionBridge.askForTurn(
			{ sessionId: chatSessionId, turnId: chatTurnId },
			{ title: "Chat still open?" },
		).then((r) => {
			chatQuestionSettled = true;
			return r;
		});
		const pendingChatPermission = permissionBridge.authorizeForTurn(
			{ sessionId: chatSessionId, turnId: chatTurnId },
			{ toolName: "bash", command: "ls", surface: "bash", value: "ls" },
		).then((r) => {
			chatPermissionSettled = true;
			return r;
		});

		let capturedOpts: JobExecutionOptions | undefined;
		let finishJob!: (result: JobRunResult) => void;
		vi.mocked(executeJob).mockImplementation((_job, _store, _channels, _trigger, _checkIn, opts) => {
			capturedOpts = opts;
			return new Promise<JobRunResult>((resolve) => {
				finishJob = resolve;
			});
		});

		const app = routeTestApp((router) => registerJobsRoutes(router, {
			jobStore: { getAsync: async () => ({ id: "job-worker", name: "Worker", cron: "0 9 * * *", prompt: "run", enabled: true }) } as unknown as JobStore,
			channelRegistry: {} as ChannelRegistry,
			resolveSessionPath: () => `/tmp/${jobSessionId}`,
		}));
		const res = await app.request("/api/jobs/job-worker/run/stream", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ sessionId: jobSessionId }),
		});
		expect(res.status).toBe(200);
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

		await vi.waitFor(() => expect(capturedOpts).toBeDefined());
		capturedOpts!.onStart?.();
		await vi.waitFor(() => expect(output).toContain('"status":"running"'));

		// Active chat question & permission cards must remain bound concurrently.
		expect(chatQuestionSettled).toBe(false);
		expect(chatPermissionSettled).toBe(false);

		const jobQuestion = questionBridge.askForTurn(
			{ sessionId: jobSessionId, turnId: capturedOpts!.turnToken! },
			{ title: "Job concurrent question?" },
		);
		const jobPermission = permissionBridge.authorizeForTurn(
			{ sessionId: jobSessionId, turnId: capturedOpts!.turnToken! },
			{ toolName: "bash", command: "pwd", surface: "bash", value: "pwd" },
		);
		await vi.waitFor(() => {
			expect(output).toContain('"type":"question"');
			expect(output).toContain('"type":"permission_request"');
		});

		capturedOpts!.onFinish?.();
		expect((await jobQuestion).cancelled).toBe(true);
		expect((await jobPermission).kind).toBe("deny");

		// Clean up the still-live chat turn after the job finished.
		expect(chatQuestionSettled).toBe(false);
		expect(chatPermissionSettled).toBe(false);
		questionBridge.unbindTurn({ sessionId: chatSessionId, turnId: chatTurnId, reason: "finished" });
		permissionBridge.unbindTurn({ sessionId: chatSessionId, turnId: chatTurnId, reason: "finished" });
		expect((await pendingChatQuestion).error).toBe("finished");
		expect((await pendingChatPermission).kind).toBe("deny");

		finishJob({ runId: "run-worker", jobId: "job-worker", success: true, output: "done" });
		await drain;
		expect(output).toContain("data: [DONE]");
	});
});
