import { routeTestApp, requestJson } from "../http-test-helpers.js";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createIdleAgentExecutor, getAgentExecutor, setAgentExecutor, type AgentExecutor } from "../../agent/executor.js";
import { createEmptySessionFile } from "../../agent/pi-runner.js";
import { streamRegistry, type SessionStreamState } from "../../chat/stream-registry.js";
import { closeStateDb, openStateDb } from "../../storage/state-db.js";
import { readText } from "../../storage/file-store.js";
import { TEMP_WORKSPACE_ID } from "../../workspace/workspace-registry.js";
import { mergeCancelledSessionQuestions, type SessionChannelMetadata, type SessionQuestionMetadata } from "../../shared/session-model.js";
import { parseSessionContent } from "../../shared/session-parser.js";
import { registerChatRoutes, type ChatRouteContext } from "./chat.js";
import { registerChatStreamRoutes } from "./chat-stream.js";
import { registerSessionsRoutes, type SessionsRouteContext } from "./sessions.js";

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
	const app = routeTestApp((router) => registerChatRoutes(router, ctx));
	const cancel = {
		sessionId: pending.sessionId, turnId: pending.turnId, questionId: pending.questionId,
		result: { answers: [], cancelled: true }, anchorEntryId: "old-reply",
	};
	const cancelled = { ...pending, anchorEntryId: "old-reply" };
	for (let attempt = 0; attempt < 2; attempt++) {
		const response = await requestJson(app, "POST", "/api/chat/question-response", cancel);
		expect(response.status).toBe(200);
		expect(response.body).toMatchObject({ accepted: true, expired: true, cancelledQuestion: cancelled });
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
	streamRegistry.publishStreamEvent(parked, {
		type: "question",
		turnId: parked.turnId,
		questionId: "q-parked",
		params: { questions: [{ question: "Proceed?" }] },
	});
	let releaseQueuedRequests!: (result: string) => void;
	const queueGate = new Promise<string>((resolve) => { releaseQueuedRequests = resolve; });
	const callOrder: string[] = [];
	const runner = vi.fn().mockImplementation(() => {
		callOrder.push("runPromptStreamingInSession");
		return queueGate;
	});
	const recordCurrentSessionChannel = vi.fn((channel: string, sid?: string, options?: { setOriginIfEmpty?: boolean }) => {
		callOrder.push(`recordOrigin:${channel}:${sid}:${Boolean(options?.setOriginIfEmpty)}`);
	});
	const prevExecutor = getAgentExecutor();
	setAgentExecutor({
		...createIdleAgentExecutor(),
		getStats: () => ({ total: 1, busy: 1, idle: 0, available: 0, retiring: 0, queuedWaiters: 2, maxWorkers: 1, warmWorkers: 0, unexpectedExits: 0 }),
		runPromptStreamingInSession: runner,
	});
	const channelMetadata: SessionChannelMetadata = {
		[parkedSessionId]: { channels: ["web"], origin: "web", updatedAt: parked.createdAt },
	};
	const queuedSessionIds: string[] = [];
	const ctx = {
		workspaceRegistry: {
			getSessionWorkspaceIdAsync: async () => TEMP_WORKSPACE_ID,
			isSessionBoundAsync: async () => false,
			getSessionMapSnapshotAsync: async () => ({}),
			resolveWorkspaceDirByIdAsync: async () => dir,
		},
		dataDir: dir,
		sessionFileFromId: (_dir: string, id: string) => join(sessionDir, id),
		parseSessionFile: (file: string) => parseSessionContent(file, readText(file), new Date().toISOString(), (messages) => messages),
		sessionRevision: () => "initial",
		readSessionChannelMetadata: () => channelMetadata,
		recordCurrentSessionChannel,
		readSessionTopicMetadata: () => ({}),
		readSessionQuestionMetadata: async () => ({}),
	} as unknown as ChatRouteContext & SessionsRouteContext;
	const streamApp = routeTestApp((router) => registerChatStreamRoutes(router, ctx));
	try {
		for (const prompt of ["请你", "另一个会话"]) {
			const sessionId = await createEmptySessionFile({ cwd: dir, sessionDir });
			queuedSessionIds.push(sessionId);
			channelMetadata[sessionId] = { channels: ["web"], origin: "web", updatedAt: new Date().toISOString() };
			const response = await streamApp.request("/api/chat/stream", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ sessionId, prompt, clientRequestId: sessionId }),
			});
			expect(response.status).toBe(200);
			const reader = response.body!.getReader();
			const first = new TextDecoder().decode((await reader.read()).value);
			expect(first).toContain('"status":"queued"');
			await reader.cancel();
		}

		expect(streamRegistry.getActiveForSession(parked.sessionId)?.status).toBe("running");
		await vi.waitFor(() => expect(runner.mock.calls.map(([file, prompt]) => [basename(file), prompt])).toEqual([
			[queuedSessionIds[0], "请你"],
			[queuedSessionIds[1], "另一个会话"],
		]));
		expect(recordCurrentSessionChannel).toHaveBeenNthCalledWith(1, "web", queuedSessionIds[0], { setOriginIfEmpty: true });
		expect(recordCurrentSessionChannel).toHaveBeenNthCalledWith(2, "web", queuedSessionIds[1], { setOriginIfEmpty: true });
		expect(callOrder.indexOf(`recordOrigin:web:${queuedSessionIds[0]}:true`)).toBeLessThan(callOrder.indexOf("runPromptStreamingInSession"));
		const app = routeTestApp((router) => {
			registerChatRoutes(router, ctx);
			registerSessionsRoutes(router, ctx);
		});
		const queueRes = await app.request("/api/chat/queue");
		expect(await queueRes.json()).toMatchObject({
			active: [
				expect.objectContaining({ sessionId: parkedSessionId, status: "running", questionPending: true }),
				...queuedSessionIds.map((sessionId) => expect.objectContaining({ sessionId, status: "queued" })),
			],
		});
		const listing = await requestJson(app, "GET", "/api/sessions");
		expect(listing.status).toBe(200);
		expect(listing.body).toEqual(expect.arrayContaining([
			expect.objectContaining({ id: parkedSessionId }),
			expect.objectContaining({ id: queuedSessionIds[0], name: "请你", preview: "请你" }),
			expect.objectContaining({ id: queuedSessionIds[1], name: "另一个会话", preview: "另一个会话" }),
		]));
	} finally {
		setAgentExecutor(prevExecutor);
		releaseQueuedRequests("");
		await Promise.resolve();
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
		const app = routeTestApp((router) => registerChatRoutes(router, {} as ChatRouteContext));
		const response = await app.request("/api/chat/queue");
		const payload = await response.json() as { active: Array<{ sessionId: string; status: string }>; maxConcurrentSessions: number };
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

it("surfaces unfinished turns on /api/chat/queue and /api/sessions while excluding user stops", async () => {
	const dir = await mkdtemp(join(tmpdir(), "inno-unfinished-route-"));
	const sessionDir = join(dir, "sessions");
	await mkdir(sessionDir);
	const crashedId = await createEmptySessionFile({ cwd: dir, sessionDir });
	const liveErrId = await createEmptySessionFile({ cwd: dir, sessionDir });
	const userStopId = await createEmptySessionFile({ cwd: dir, sessionDir });
	const db = await openStateDb(dir);
	expect(db).not.toBeNull();
	db!.upsertTurnCreated({
		turnId: "t-crashed",
		sessionId: crashedId,
		clientRequestId: "r-crashed",
		workspaceId: TEMP_WORKSPACE_ID,
		createdAt: "2026-01-01T00:00:00.000Z",
		promptPreview: "crashed",
	});
	db!.markTurnRunning("t-crashed", "2026-01-01T00:00:01.000Z");
	db!.recoverInterruptedTurns();

	const errTurn = streamRegistry.createTurn({
		sessionId: liveErrId,
		clientRequestId: "r-err",
		workspaceId: TEMP_WORKSPACE_ID,
		workspaceRoot: dir,
		inputSnapshot: { prompt: "err", submittedAt: new Date().toISOString(), images: [] },
		baselineMessageCount: 0,
		baselineSessionRevision: "initial",
	});
	streamRegistry.publishStreamEvent(errTurn, { type: "stream_state", status: "running" });
	streamRegistry.finishTurn(errTurn, "error", { type: "error", message: "boom" }, { persisted: false });

	const stopTurn = streamRegistry.createTurn({
		sessionId: userStopId,
		clientRequestId: "r-stop",
		workspaceId: TEMP_WORKSPACE_ID,
		workspaceRoot: dir,
		inputSnapshot: { prompt: "stop", submittedAt: new Date().toISOString(), images: [] },
		baselineMessageCount: 0,
		baselineSessionRevision: "initial",
	});
	streamRegistry.publishStreamEvent(stopTurn, { type: "stream_state", status: "running" });
	streamRegistry.requestCancel(stopTurn);
	streamRegistry.finishTurn(stopTurn, "aborted", { type: "aborted", message: "Stopped by user" }, { persisted: false });

	const ctx = {
		workspaceRegistry: {
			getSessionWorkspaceIdAsync: async () => TEMP_WORKSPACE_ID,
			isSessionBoundAsync: async () => false,
			getSessionMapSnapshotAsync: async () => ({}),
			resolveWorkspaceDirByIdAsync: async () => dir,
		},
		dataDir: dir,
		sessionFileFromId: (_dir: string, id: string) => join(sessionDir, id),
		parseSessionFile: (file: string) => ({
			summary: {
				id: basename(file),
				name: basename(file),
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
				messageCount: 2,
				preview: "hello",
				channels: ["web" as const],
				origin: "web" as const,
			},
			messages: [],
		}),
		sessionRevision: () => "initial",
		readSessionChannelMetadata: () => ({}),
		readSessionTopicMetadata: () => ({}),
		readSessionQuestionMetadata: async () => ({}),
	} as unknown as ChatRouteContext & SessionsRouteContext;
	const app = routeTestApp((router) => {
		registerChatRoutes(router, ctx);
		registerSessionsRoutes(router, ctx);
	});
	try {
		const queueRes = await app.request("/api/chat/queue");
		const queueBody = await queueRes.json() as { unfinished?: Array<{ sessionId: string; turnId: string; status: string }> };
		expect(queueBody.unfinished).toEqual(expect.arrayContaining([
			{ sessionId: liveErrId, turnId: errTurn.turnId, status: "error" },
		]));
		expect(queueBody.unfinished?.some((item) => item.sessionId === userStopId)).toBe(false);

		const listRes = await requestJson(app, "GET", "/api/sessions");
		expect(listRes.status).toBe(200);
		const sessions = listRes.body as Array<{ id: string; lastUnfinishedTurn?: { turnId: string; status: string } }>;
		expect(sessions.find((s) => s.id === crashedId)?.lastUnfinishedTurn).toEqual({
			turnId: "t-crashed",
			status: "interrupted",
		});
		expect(sessions.find((s) => s.id === liveErrId)?.lastUnfinishedTurn).toEqual({
			turnId: errTurn.turnId,
			status: "error",
		});
		expect(sessions.find((s) => s.id === userStopId)?.lastUnfinishedTurn).toBeUndefined();
	} finally {
		closeStateDb(dir);
		await rm(dir, { recursive: true, force: true });
	}
});

it("aborts an active turn and starts the replacement when POST /api/chat/stream receives takeover: true", async () => {
	const dir = await mkdtemp(join(tmpdir(), "inno-chat-takeover-"));
	const sessionDir = join(dir, "sessions");
	await mkdir(sessionDir);
	const sessionId = await createEmptySessionFile({ cwd: dir, sessionDir });
	const activeTurns: Array<() => Promise<void>> = [];
	const turnPrompts: string[] = [];
	const prevExecutor = getAgentExecutor();
	setAgentExecutor({
		...createIdleAgentExecutor(),
		runPromptStreamingInSession: (_file, prompt, _onEvent, _images, lifecycle) => {
			turnPrompts.push(prompt);
			return new Promise<string>((resolve) => {
				const started = Promise.resolve(lifecycle?.onStart?.()).catch(() => undefined);
				activeTurns.push(async () => {
					await started;
					try {
						await lifecycle?.onFinish?.({ type: "aborted", reason: "cancelled" });
					} finally {
						resolve("");
					}
				});
			});
		},
		abortPromptForTurnToken: async () => {
			const stop = activeTurns.shift();
			if (stop) void stop();
			return true;
		},
		persistPendingUserTurn: async () => false,
		persistCancelledQueuedTurn: async () => false,
	});
	const ctx = {
		workspaceRegistry: {
			getSessionWorkspaceIdAsync: async () => TEMP_WORKSPACE_ID,
			isSessionBoundAsync: async () => false,
			getSessionMapSnapshotAsync: async () => ({}),
			resolveWorkspaceDirByIdAsync: async () => dir,
		},
		dataDir: dir,
		sessionFileFromId: (_dir: string, id: string) => join(sessionDir, id),
		parseSessionFile: (file: string) => parseSessionContent(file, readText(file), new Date().toISOString(), (messages) => messages),
		sessionRevision: () => "initial",
		readSessionChannelMetadata: () => ({}),
		recordCurrentSessionChannel: vi.fn(),
		readSessionTopicMetadata: () => ({}),
		readSessionQuestionMetadata: async () => ({}),
	} as unknown as ChatRouteContext;
	const streamApp = routeTestApp((router) => registerChatStreamRoutes(router, ctx));
	try {
		const first = await streamApp.request("/api/chat/stream", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ sessionId, prompt: "first", clientRequestId: "req-1" }),
		});
		expect(first.status).toBe(200);
		await first.body?.cancel();
		await vi.waitFor(() => expect(turnPrompts).toEqual(["first"]));

		const conflict = await streamApp.request("/api/chat/stream", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ sessionId, prompt: "blocked", clientRequestId: "req-2" }),
		});
		expect(conflict.status).toBe(409);

		const takeover = await streamApp.request("/api/chat/stream", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ sessionId, prompt: "second", clientRequestId: "req-3", takeover: true }),
		});
		expect(takeover.status).toBe(200);
		await takeover.body?.cancel();
		await vi.waitFor(() => expect(turnPrompts).toEqual(["first", "second"]));
	} finally {
		await Promise.all(activeTurns.splice(0).map((stop) => stop()));
		setAgentExecutor(prevExecutor);
		const active = streamRegistry.getActiveForSession(sessionId);
		if (active) {
			streamRegistry.finishTurn(active, "aborted", { type: "aborted", message: "Test cleanup" }, { persisted: false });
		}
		await rm(dir, { recursive: true, force: true });
	}
});
