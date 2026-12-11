import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { questionBridge } from "../../agent/question-bridge.js";
import { permissionBridge } from "../../agent/permission-bridge.js";
import { streamRegistry } from "../../chat/stream-registry.js";
import type { ChannelRegistry } from "../../channels/channel.js";
import type { JobStore } from "../../scheduler/job-store.js";
import { executeJob, type JobExecutionOptions, type JobRunResult } from "../../scheduler/job-runner.js";
import { handleJobsRoutes, jobStreamEventFromAgent } from "./jobs.js";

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

class MockSseResponse extends EventEmitter {
	statusCode = 0;
	body = "";
	writableEnded = false;
	destroyed = false;

	writeHead(status: number): void {
		this.statusCode = status;
	}

	write(chunk: string): boolean {
		this.body += chunk;
		return true;
	}

	end(chunk?: string): void {
		if (chunk) this.body += chunk;
		this.writableEnded = true;
	}
}

function makeReq(body: unknown): IncomingMessage {
	const req = Readable.from([Buffer.from(JSON.stringify(body))]) as IncomingMessage;
	req.headers = {};
	return req;
}

describe("POST /api/jobs/:id/run/stream lifecycle & bridge safety", () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	it("returns 409 when the target session already has an active turn", async () => {
		const sessionId = "busy-job-session.jsonl";
		const acquired = streamRegistry.acquireSessionRun(sessionId, "existing-run");
		expect(acquired).toBe(true);
		try {
			const res = new MockSseResponse();
			const handled = await handleJobsRoutes(
				makeReq({ sessionId }),
				res as unknown as ServerResponse,
				"POST",
				"/api/jobs/job-1/run/stream",
				{
					jobStore: { get: () => ({ id: "job-1", name: "Daily", cron: "0 9 * * *", prompt: "hi", enabled: true }) } as unknown as JobStore,
					channelRegistry: {} as ChannelRegistry,
					resolveSessionPath: () => `/tmp/${sessionId}`,
				},
			);
			expect(handled).toBe(true);
			expect(res.statusCode).toBe(409);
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

		const res = new MockSseResponse();
		const routePromise = handleJobsRoutes(
			makeReq({ sessionId: jobSessionId }),
			res as unknown as ServerResponse,
			"POST",
			"/api/jobs/job-2/run/stream",
			{
				jobStore: { get: () => ({ id: "job-2", name: "Report", cron: "0 9 * * *", prompt: "run", enabled: true }) } as unknown as JobStore,
				channelRegistry: {} as ChannelRegistry,
				resolveSessionPath: () => `/tmp/${jobSessionId}`,
			},
		);

		await vi.waitFor(() => expect(capturedOpts).toBeDefined());

		// While the job is queued (before onStart), the active chat question must NOT be superseded.
		await Promise.resolve();
		expect(chatQuestionSettled).toBe(false);
		expect(streamRegistry.hasActiveSessionWork(jobSessionId)).toBe(true);
		expect(res.body).toContain('"status":"queued"');
		expect(res.body).not.toContain('"status":"running"');

		// Chat turn completes cleanly before the job acquires the pi-runner queue slot.
		questionBridge.unbindTurn({ sessionId: chatSessionId, turnId: chatTurnId, reason: "finished" });
		const chatRes = await pendingChatQuestion;
		expect(chatRes.error).toBe("finished");

		// Now pi-runner starts the job turn.
		capturedOpts!.onStart?.();
		expect(res.body).toContain('"status":"running"');

		// Questions raised during the running job must stream onto the job SSE response with turnToken.
		const jobQuestion = questionBridge.ask({ title: "Approve job step?" });
		expect(res.body).toContain('"type":"question"');
		expect(res.body).toContain(capturedOpts!.turnToken!);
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

		expect(await routePromise).toBe(true);
		expect(streamRegistry.hasActiveSessionWork(jobSessionId)).toBe(false);
		expect(res.body).toContain('"type":"job_result"');
		expect(res.body).toContain("data: [DONE]");
	});
});
