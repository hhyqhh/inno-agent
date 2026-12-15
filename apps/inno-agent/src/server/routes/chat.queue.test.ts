import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import { expect, it, vi } from "vitest";
import { getAgentExecutor, setAgentExecutor, type AgentExecutor } from "../../agent/executor.js";
import { createEmptySessionFile, runPromptStreamingInSession } from "../../agent/pi-runner.js";
import { streamRegistry, type SessionStreamState } from "../../chat/stream-registry.js";
import { readText } from "../../storage/file-store.js";
import { TEMP_WORKSPACE_ID } from "../../workspace/workspace-registry.js";
import { mergeCancelledSessionQuestions, type SessionChannelMetadata, type SessionQuestionMetadata } from "../../shared/session-model.js";
import { parseSessionContent } from "../../shared/session-parser.js";
import { handleChatRoutes, type ChatRouteContext } from "./chat.js";
import { handleSessionsRoutes, type SessionsRouteContext } from "./sessions.js";

vi.mock("../../agent/pi-runner.js", async (importOriginal) => ({
	...await importOriginal<typeof import("../../agent/pi-runner.js")>(),
	runPromptStreamingInSession: vi.fn(),
}));

class TestResponse extends EventEmitter {
	statusCode = 0;
	body = "";
	writeHead(statusCode: number) { this.statusCode = statusCode; }
	write(chunk: string) { this.body += chunk; }
	end(chunk = "") { this.write(chunk); }
}

function request(body?: unknown): IncomingMessage {
	const stream = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
	return Object.assign(stream, { headers: {} }) as unknown as IncomingMessage;
}

it("archives a cold question once and attaches it only to its original history entry", async () => {
	const pending = {
		sessionId: "old.jsonl", turnId: "cold-turn", questionId: "cold-question",
		params: { questions: [{ question: "Choose an option" }] },
		createdAt: "2026-11-29T11:33:00.000Z",
	};
	let metadata: SessionQuestionMetadata = { [pending.sessionId]: { pending } };
	const ctx = {
		updateSessionQuestionMetadata: async (update: (current: SessionQuestionMetadata) => SessionQuestionMetadata) => {
			metadata = update(metadata);
		},
	} as ChatRouteContext;
	const cancel = {
		sessionId: pending.sessionId, turnId: pending.turnId, questionId: pending.questionId,
		result: { answers: [], cancelled: true }, anchorEntryId: "old-reply",
	};
	const cancelled = { ...pending, anchorEntryId: "old-reply" };
	for (let attempt = 0; attempt < 2; attempt++) {
		const response = new TestResponse();
		await handleChatRoutes(request(cancel), response as unknown as ServerResponse, "POST", "/api/chat/question-response", ctx);
		expect(response.statusCode).toBe(200);
		expect(JSON.parse(response.body)).toMatchObject({ accepted: true, expired: true, cancelledQuestion: cancelled });
	}
	expect(metadata[pending.sessionId]).toEqual({ cancelled: [cancelled] });
	const original = { role: "assistant" as const, content: "", timestamp: 1, entryId: "old-reply" };
	const next = { ...original, entryId: "new-reply" };
	expect(mergeCancelledSessionQuestions([original, next], metadata[pending.sessionId]?.cancelled)).toEqual([
		{ ...original, cancelledQuestions: [cancelled] }, next,
	]);
	expect(mergeCancelledSessionQuestions([next], metadata[pending.sessionId]?.cancelled)).toEqual([next]);
});

it("keeps separate queued sessions in the listing while an older session waits for an answer", async () => {
	const dir = await mkdtemp(join(tmpdir(), "inno-chat-queue-"));
	const sessionDir = join(dir, "sessions");
	await mkdir(sessionDir);
	const parkedSessionId = await createEmptySessionFile({ cwd: dir, sessionDir });
	const parked = streamRegistry.createTurn({
		sessionId: parkedSessionId,
		clientRequestId: "question-request",
		workspaceId: TEMP_WORKSPACE_ID,
		workspaceRoot: dir,
		inputSnapshot: { prompt: "Ask me a question", submittedAt: new Date().toISOString(), images: [] },
		baselineMessageCount: 0,
		baselineSessionRevision: "initial",
	});
	streamRegistry.publishStreamEvent(parked, { type: "stream_state", status: "running" });
	let releaseQueuedRequests!: (result: string) => void;
	const queueGate = new Promise<string>((resolve) => { releaseQueuedRequests = resolve; });
	const runner = vi.mocked(runPromptStreamingInSession).mockReturnValue(queueGate);
	const channelMetadata: SessionChannelMetadata = {
		[parkedSessionId]: { channels: ["web"], origin: "web", updatedAt: parked.createdAt },
	};
	const submissions: Promise<boolean>[] = [];
	const queuedSessionIds: string[] = [];
	const releaseQueueFromQuestionBlockedTurn = vi.fn();
	const ctx = {
		workspaceRegistry: { getSessionWorkspaceId: () => TEMP_WORKSPACE_ID, isSessionBound: () => false, resolveWorkspaceDir: () => dir },
		dataDir: dir,
		sessionFileFromId: (_dir: string, id: string) => join(sessionDir, id),
		parseSessionFile: (file: string) => parseSessionContent(file, readText(file), new Date().toISOString(), (messages) => messages),
		sessionRevision: () => "initial",
		readSessionChannelMetadata: () => channelMetadata,
		readSessionTopicMetadata: () => ({}),
		readSessionQuestionMetadata: async () => ({}),
		getQueueBlocker: () => ({ sessionId: parked.sessionId, turnId: parked.turnId, questionPending: true }),
		releaseQueueFromQuestionBlockedTurn,
	} as unknown as ChatRouteContext & SessionsRouteContext;
	try {
		for (const prompt of ["请你", "另一个会话"]) {
			const sessionId = await createEmptySessionFile({ cwd: dir, sessionDir });
			queuedSessionIds.push(sessionId);
			channelMetadata[sessionId] = { channels: ["web"], origin: "web", updatedAt: new Date().toISOString() };
			const response = new TestResponse();
			submissions.push(handleChatRoutes(
				request({ sessionId, prompt, clientRequestId: sessionId }),
				response as unknown as ServerResponse,
				"POST",
				"/api/chat/stream",
				ctx,
			));
			await vi.waitFor(() => expect(response.statusCode).not.toBe(0));
			expect(response.statusCode).toBe(200);
			expect(response.body).toContain('"status":"queued"');
			response.emit("close");
		}

		expect(releaseQueueFromQuestionBlockedTurn).not.toHaveBeenCalled();
		expect(streamRegistry.getActiveForSession(parked.sessionId)?.status).toBe("running");
		expect(runner.mock.calls.map(([file, prompt]) => [basename(file), prompt])).toEqual([
			[queuedSessionIds[0], "请你"],
			[queuedSessionIds[1], "另一个会话"],
		]);
		const queue = new TestResponse();
		await handleChatRoutes(request(), queue as unknown as ServerResponse, "GET", "/api/chat/queue", ctx);
		expect(JSON.parse(queue.body).active).toEqual([
			expect.objectContaining({ sessionId: parkedSessionId, status: "running", questionPending: true }),
			...queuedSessionIds.map((sessionId) => expect.objectContaining({ sessionId, status: "queued" })),
		]);
		const listing = new TestResponse();
		await handleSessionsRoutes(request(), listing as unknown as ServerResponse, "GET", "/api/sessions", ctx);
		expect(JSON.parse(listing.body)).toEqual(expect.arrayContaining([
			expect.objectContaining({ id: parkedSessionId }),
			expect.objectContaining({ id: queuedSessionIds[0], name: "请你", preview: "请你" }),
			expect.objectContaining({ id: queuedSessionIds[1], name: "另一个会话", preview: "另一个会话" }),
		]));
	} finally {
		releaseQueuedRequests("");
		await Promise.all(submissions);
		const turns = queuedSessionIds.map((id) => streamRegistry.getActiveForSession(id)).filter((state): state is SessionStreamState => Boolean(state));
		for (const state of [parked, ...turns]) {
			streamRegistry.finishTurn(state, "aborted", { type: "aborted", message: "Test cleanup" }, { persisted: false });
		}
		await rm(dir, { recursive: true, force: true });
	}
});

it("reports turns within worker-pool concurrency cap as running while booting, and only marks overflow turns as queued", async () => {
	const prevExecutor = getAgentExecutor();
	const created: SessionStreamState[] = [];
	const mockPoolExecutor = {
		mode: "worker-pool" as const,
		getStats: () => ({ total: 3, busy: 3, idle: 0, queuedWaiters: 1, maxWorkers: 3, warmWorkers: 1, unexpectedExits: 0 }),
		isTurnQueued: (token: string) => created[3]?.turnId === token,
	} as unknown as AgentExecutor;
	setAgentExecutor(mockPoolExecutor);
	try {
		for (let i = 0; i < 4; i++) {
			created.push(streamRegistry.createTurn({
				sessionId: `boot-session-${i}.jsonl`,
				clientRequestId: `req-${i}`,
				workspaceId: TEMP_WORKSPACE_ID,
				workspaceRoot: "/tmp",
				inputSnapshot: { prompt: `msg ${i}`, submittedAt: new Date(Date.now() + i).toISOString(), images: [] },
				baselineMessageCount: 0,
				baselineSessionRevision: "initial",
			}));
		}
		const response = new TestResponse();
		await handleChatRoutes(request(), response as unknown as ServerResponse, "GET", "/api/chat/queue", {} as ChatRouteContext);
		const payload = JSON.parse(response.body) as { active: Array<{ sessionId: string; status: string }>; maxConcurrentSessions: number };
		expect(payload.maxConcurrentSessions).toBe(3);
		expect(payload.active.map((item) => [item.sessionId, item.status])).toEqual([
			["boot-session-0.jsonl", "running"],
			["boot-session-1.jsonl", "running"],
			["boot-session-2.jsonl", "running"],
			["boot-session-3.jsonl", "queued"],
		]);
	} finally {
		for (const state of created) {
			streamRegistry.finishTurn(state, "aborted", { type: "aborted", message: "Test cleanup" }, { persisted: false });
		}
		setAgentExecutor(prevExecutor);
	}
});
