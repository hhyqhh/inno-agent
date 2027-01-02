import { getRequestListener } from "@hono/node-server";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InnoConfig } from "../config.js";
import { streamRegistry } from "../chat/stream-registry.js";
import { streamSideQuestion } from "../agent/pi-runner.js";
import * as installer from "../office/libreoffice-installer.js";
import { executeJob, type JobExecutionOptions, type JobRunResult } from "../scheduler/job-runner.js";
import type { ChannelRegistry } from "../channels/channel.js";
import type { JobStore } from "../scheduler/job-store.js";
import { TEMP_WORKSPACE_ID } from "../workspace/workspace-registry.js";
import { createMemoryConfigStore } from "./config-store.js";
import { createRouter, type HttpApp } from "./hono-helpers.js";
import { routeTestApp } from "./http-test-helpers.js";
import { openSse, type SseStream } from "./sse.js";
import { registerBtwRoutes, type BtwRouteContext } from "./routes/btw.js";
import type { ChatRouteContext } from "./routes/chat.js";
import { registerChatStreamRoutes } from "./routes/chat-stream.js";
import { registerJobsRoutes } from "./routes/jobs.js";
import { registerPluginsRoutes } from "./routes/plugins.js";

vi.mock("../agent/pi-runner.js", async (importOriginal) => ({
	...await importOriginal<typeof import("../agent/pi-runner.js")>(),
	streamSideQuestion: vi.fn(),
}));

vi.mock("../scheduler/job-runner.js", () => ({
	executeJob: vi.fn(),
}));

async function listen(register: (app: HttpApp) => void) {
	const app = routeTestApp(register);
	const listener = getRequestListener(app.fetch, { overrideGlobalObjects: false });
	const server = createServer((req, res) => {
		res.setHeader("x-request-id", "sse-test-id");
		return listener(req, res);
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const addr = server.address();
	if (!addr || typeof addr === "string") throw new Error("no port");
	return {
		port: addr.port,
		close: async () => {
			server.closeAllConnections();
			server.close();
			await once(server, "close");
		},
	};
}

function openHttpStream(port: number, method: string, path: string, body?: unknown) {
	return new Promise<{ req: ReturnType<typeof httpRequest>; res: IncomingMessage }>((resolve, reject) => {
		const payload = body === undefined ? undefined : JSON.stringify(body);
		const req = httpRequest({
			host: "127.0.0.1",
			port,
			method,
			path,
			headers: payload === undefined ? {} : {
				"content-type": "application/json",
				"content-length": Buffer.byteLength(payload),
			},
		}, (res) => resolve({ req, res }));
		req.on("error", reject);
		if (payload !== undefined) req.write(payload);
		req.end();
	});
}

function createStreamReader(res: IncomingMessage) {
	let text = "";
	let ended = false;
	let failure: unknown = null;
	const waiters: Array<() => void> = [];
	const notify = () => {
		for (const wake of waiters.splice(0)) wake();
	};
	res.on("data", (chunk: Buffer) => {
		text += chunk.toString("utf-8");
		notify();
	});
	res.on("end", () => {
		ended = true;
		notify();
	});
	res.on("error", (err) => {
		failure = err;
		ended = true;
		notify();
	});
	return {
		async waitFor(match: string) {
			while (!text.includes(match)) {
				if (failure) throw failure;
				if (ended) return text;
				await new Promise<void>((resolve) => waiters.push(resolve));
			}
			return text;
		},
		async readAll() {
			while (!ended) {
				await new Promise<void>((resolve) => waiters.push(resolve));
			}
			if (failure) throw failure;
			return text;
		},
	};
}

describe("SSE helper & real HTTP transport", () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.clearAllMocks();
	});

	it("emits protocol-specific heartbeats and clears timers on finish and disconnect", async () => {
		vi.useFakeTimers();
		const app = createRouter();
		let defaultStream!: SseStream;
		let installStream!: SseStream;
		app.get("/default", (c) => {
			defaultStream = openSse(c);
			return defaultStream.response;
		});
		app.get("/install", (c) => {
			installStream = openSse(c, "install");
			return installStream.response;
		});

		const defaultRes = await app.request("/default");
		const installRes = await app.request("/install");
		const defaultReader = defaultRes.body!.getReader();
		const installReader = installRes.body!.getReader();
		const decoder = new TextDecoder();

		await vi.advanceTimersByTimeAsync(15_000);
		expect(decoder.decode((await defaultReader.read()).value)).toBe(": heartbeat\n\n");

		await vi.advanceTimersByTimeAsync(5_000);
		expect(decoder.decode((await installReader.read()).value)).toBe(": ping\n\n");

		const defaultClosed = vi.fn();
		const installClosed = vi.fn();
		defaultStream.onClose(defaultClosed);
		installStream.onClose(installClosed);

		defaultStream.finish();
		expect(defaultStream.signal.aborted).toBe(false);
		expect(defaultClosed).toHaveBeenCalledOnce();
		expect(decoder.decode((await defaultReader.read()).value)).toBe("data: [DONE]\n\n");
		expect((await defaultReader.read()).done).toBe(true);

		await installReader.cancel();
		expect(installStream.signal.aborted).toBe(true);
		expect(installClosed).toHaveBeenCalledOnce();
	});

	it("flushes headers before first chunk, drains queued frames before EOF, and preserves x-request-id", async () => {
		let liveStream!: SseStream;
		const srv = await listen((app) => {
			app.get("/live", (c) => {
				liveStream = openSse(c);
				return liveStream.response;
			});
			app.get("/replay", (c) => {
				const stream = openSse(c);
				stream.send({ seq: 1 });
				stream.send({ seq: 2 });
				stream.finish();
				return stream.response;
			});
		});
		try {
			const replay = await openHttpStream(srv.port, "GET", "/replay");
			expect(replay.res.statusCode).toBe(200);
			expect(replay.res.headers["content-type"]).toBe("text/event-stream");
			expect(replay.res.headers["cache-control"]).toBe("no-cache");
			expect(replay.res.headers["x-accel-buffering"]).toBe("no");
			expect(replay.res.headers["x-request-id"]).toBe("sse-test-id");
			const body = await createStreamReader(replay.res).readAll();
			expect(body).toBe('data: {"seq":1}\n\ndata: {"seq":2}\n\ndata: [DONE]\n\n');

			const live = await openHttpStream(srv.port, "GET", "/live");
			expect(live.res.statusCode).toBe(200);
			expect(live.res.headers["x-request-id"]).toBe("sse-test-id");
			const closed = new Promise<void>((resolve) => liveStream.onClose(resolve));
			live.req.destroy();
			live.res.destroy();
			await closed;
			expect(liveStream.signal.aborted).toBe(true);
		} finally {
			await srv.close();
		}
	});

	it("replays chat events over real HTTP including terminal turns and validates params", async () => {
		const state = streamRegistry.createTurn({
			sessionId: "sess-replay.jsonl",
			clientRequestId: "req-replay",
			workspaceId: TEMP_WORKSPACE_ID,
			workspaceRoot: "/tmp",
			inputSnapshot: { prompt: "hi", submittedAt: new Date().toISOString(), images: [] },
			baselineMessageCount: 0,
			baselineSessionRevision: "rev-0",
		});
		streamRegistry.publishStreamEvent(state, { type: "stream_state", status: "running" });
		streamRegistry.finishTurn(state, "completed", { type: "done", fullText: "ok" }, { persisted: true });

		const srv = await listen((app) => registerChatStreamRoutes(app, {} as ChatRouteContext));
		try {
			expect((await fetch(`http://127.0.0.1:${srv.port}/api/chat/events/sess-replay.jsonl?after=0`)).status).toBe(400);
			expect((await fetch(`http://127.0.0.1:${srv.port}/api/chat/events/other.jsonl?turnId=${state.turnId}&after=0`)).status).toBe(404);

			const replay = await openHttpStream(srv.port, "GET", `/api/chat/events/sess-replay.jsonl?turnId=${state.turnId}&after=0`);
			expect(replay.res.statusCode).toBe(200);
			const text = await createStreamReader(replay.res).readAll();
			expect(text).toContain('"type":"stream_state"');
			expect(text).toContain('"type":"done"');
			expect(text.endsWith("data: [DONE]\n\n")).toBe(true);
		} finally {
			await srv.close();
		}
	});

	it("aborts side-question streaming when the HTTP client disconnects", async () => {
		const dir = await mkdtemp(join(tmpdir(), "inno-btw-sse-"));
		const sessionFile = join(dir, "sessions", "sess-1.jsonl");
		await mkdir(join(dir, "sessions"), { recursive: true });
		await writeFile(sessionFile, "");
		let capturedSignal: AbortSignal | undefined;
		vi.mocked(streamSideQuestion).mockImplementation(async ({ signal }) => {
			capturedSignal = signal;
			await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }));
			return { answer: "", startedAt: "2026-12-24T00:00:00Z", finishedAt: "2026-12-24T00:00:00Z" };
		});
		const ctx: BtwRouteContext = {
			dataDir: dir,
			sessionFileFromId: (_d, id) => (id === "sess-1" ? sessionFile : null),
			parseSessionFile: () => ({ messages: [] }),
		};
		const srv = await listen((app) => registerBtwRoutes(app, ctx));
		try {
			const conn = await openHttpStream(srv.port, "POST", "/api/btw/ask/stream", {
				sessionId: "sess-1",
				question: "hi",
				thread: [],
			});
			expect(conn.res.statusCode).toBe(200);
			const first = await createStreamReader(conn.res).waitFor('"type":"start"');
			expect(first).toContain('"type":"start"');
			await vi.waitFor(() => expect(capturedSignal).toBeDefined());
			expect(capturedSignal!.aborted).toBe(false);
			conn.req.destroy();
			conn.res.destroy();
			await vi.waitFor(() => expect(capturedSignal!.aborted).toBe(true));
		} finally {
			await srv.close();
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("keeps manual job execution and StreamRegistry turn alive on SSE client disconnect", async () => {
		const sessionId = "job-disconnect.jsonl";
		let finishJob!: (result: JobRunResult) => void;
		let capturedOpts: JobExecutionOptions | undefined;
		vi.mocked(executeJob).mockImplementation((_job, _store, _channels, _trigger, _checkIn, opts) => {
			capturedOpts = opts;
			return new Promise<JobRunResult>((resolve) => { finishJob = resolve; });
		});
		const srv = await listen((app) => registerJobsRoutes(app, {
			jobStore: { getAsync: async () => ({ id: "job-d", name: "Long", cron: "0 9 * * *", taskType: "daily_review", prompt: "run", enabled: true }) } as unknown as JobStore,
			channelRegistry: {} as ChannelRegistry,
			resolveSessionPath: async () => `/tmp/${sessionId}`,
		}));
		try {
			const conn = await openHttpStream(srv.port, "POST", "/api/jobs/job-d/run/stream", { sessionId, clientRequestId: "req-d" });
			expect(conn.res.statusCode).toBe(200);
			const reader = createStreamReader(conn.res);
			await reader.waitFor('"status":"queued"');
			await vi.waitFor(() => expect(capturedOpts?.preparedState).toBeDefined());
			const state = capturedOpts!.preparedState!;
			streamRegistry.publishStreamEvent(state, { type: "stream_state", status: "running" });
			await reader.waitFor('"status":"running"');
			conn.req.destroy();
			conn.res.destroy();
			expect(streamRegistry.hasActiveSessionWork(sessionId)).toBe(true);
			streamRegistry.finishTurn(state, "completed", { type: "done", fullText: "ok" }, { persisted: true });
			finishJob({ runId: "run-d", jobId: "job-d", success: true, output: "ok" });
			await vi.waitFor(() => expect(streamRegistry.hasActiveSessionWork(sessionId)).toBe(false));
		} finally {
			await srv.close();
		}
	});

	it("unsubscribes plugin install stream on HTTP disconnect without sending [DONE]", async () => {
		const unsubscribe = vi.fn();
		const subSpy = vi.spyOn(installer, "subscribeLibreOfficeInstall").mockReturnValue(unsubscribe);
		const progressSpy = vi.spyOn(installer, "getLibreOfficeInstallProgress").mockReturnValue({
			stage: "downloading",
			percent: 40,
			receivedBytes: 40,
			totalBytes: 100,
			version: installer.LIBREOFFICE_INSTALL_VERSION,
		});
		const srv = await listen((app) => registerPluginsRoutes(app, {
			paths: { workspaceDir: "" } as import("../runtime.js").RuntimePaths,
			scheduleSkillsReload: vi.fn(),
			configStore: createMemoryConfigStore({ providers: {} } as InnoConfig),
		}));
		try {
			const conn = await openHttpStream(srv.port, "GET", "/api/plugins/office-engine/install/stream");
			expect(conn.res.statusCode).toBe(200);
			expect(conn.res.headers["content-type"]).toBe("text/event-stream; charset=utf-8");
			expect(conn.res.headers["cache-control"]).toBe("no-cache, no-transform");
			expect(conn.res.headers["x-accel-buffering"]).toBeUndefined();
			const chunk = await createStreamReader(conn.res).waitFor('"percent":40');
			expect(chunk).toContain("event: progress\ndata: ");
			expect(chunk).not.toContain("data: [DONE]");
			conn.req.destroy();
			conn.res.destroy();
			await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce());
		} finally {
			subSpy.mockRestore();
			progressSpy.mockRestore();
			await srv.close();
		}
	});
});
