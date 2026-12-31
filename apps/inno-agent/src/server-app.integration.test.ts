import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { getAgentExecutor } from "./agent/executor.js";
import type { WorkerPoolExecutor } from "./agent/worker-pool.js";
import { getSessionIfInitialized } from "./agent/pi-runner.js";
import { resolveRuntimePaths } from "./runtime.js";
import { closeWebSocketServer, createServerApp, type ServerApp } from "./server-app.js";
import { closeStateDb, openStateDb, STATE_DB_SCHEMA_VERSION } from "./storage/state-db.js";

describe("createServerApp HTTP integration (probes, diagnostics, auth, streaming upload)", () => {
	const tempDirs: string[] = [];
	const openApps: ServerApp[] = [];

	afterEach(async () => {
		for (const app of openApps.splice(0)) {
			await app.close();
		}
		for (const dir of tempDirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	async function startTestApp(opts?: { apiToken?: string }) {
		const root = await mkdtemp(join(tmpdir(), "inno-server-app-"));
		tempDirs.push(root);
		const paths = resolveRuntimePaths({
			home: root,
			configDir: join(root, "config"),
			dataDir: join(root, "data"),
			skillsDir: join(root, "skills"),
			workspaceDir: join(root, "workspace"),
		});
		paths.webDistDir = join(root, "web");
		await mkdir(paths.configDir, { recursive: true });
		await writeFile(paths.configPath, JSON.stringify({ providers: {} }), "utf-8");
		const app = createServerApp({
			paths,
			host: "127.0.0.1",
			port: 0,
			apiToken: opts?.apiToken,
			disableBackgroundAgentInit: true,
			disableCatalogWarm: true,
			disableWordPreviewWarm: true,
		});
		openApps.push(app);
		const bound = await app.listen();
		return { app, paths, baseUrl: `http://127.0.0.1:${bound.port}` };
	}

	it("keeps fetch constructors, request ids, static HEAD and legacy responses intact", async () => {
		const constructors = [globalThis.Request, globalThis.Response];
		const { baseUrl, app, paths } = await startTestApp();
		await mkdir(join(paths.webDistDir, "pptist"), { recursive: true });
		await writeFile(join(paths.webDistDir, "index.html"), "shell");
		await writeFile(join(paths.webDistDir, "pptist", "index.html"), "slides");
		const head = await fetch(baseUrl + "/pptist/index.html", { method: "HEAD" });
		expect(head.status).toBe(200);
		expect(head.headers.get("content-length")).toBe("6");
		expect(await head.text()).toBe("");
		const cached = await fetch(baseUrl + "/pptist/index.html", { headers: { "if-none-match": head.headers.get("etag")! } });
		expect(cached.status).toBe(304);
		expect(cached.headers.get("content-security-policy")).toContain("frame-ancestors");
		expect(await (await fetch(baseUrl + "/client-route")).text()).toBe("shell");
		expect(globalThis.Request).toBe(constructors[0]);
		expect(globalThis.Response).toBe(constructors[1]);
		expect(app.server.headersTimeout).toBe(30_000);
		expect(app.server.keepAliveTimeout).toBe(65_000);
		for (const path of ["/Z:/foo", "/Z%3A/foo", "/assets/missing"]) {
			expect((await fetch(baseUrl + path)).status).toBe(404);
		}
		expect((await fetch(baseUrl + "//api/commands")).status).toBe(400);
		expect(app.getReadiness().bootstrapped).toBe(false);
		for (const path of ["/health", "/api/jobs", "/api/checkins", "/api/checkins/today", "/api/search?query=test&category=file"]) {
			const res = await fetch(baseUrl + path);
			expect(res.status).toBe(200);
			expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
			await res.json();
		}
	});

	it("keeps diagnostics bundles pre-bootstrap and propagates oversized POSTs", async () => {
		const { app, baseUrl } = await startTestApp({ apiToken: "diagnostic" });
		const url = baseUrl + "/api/diagnostics/bundle";
		// Query-string `?token=` is restricted to read-only GET/HEAD downloads and rejected on POST.
		expect((await fetch(url + "?token=diagnostic", { method: "POST", body: JSON.stringify({ clientLogs: [] }) })).status).toBe(401);
		const getRes = await fetch(url + "?token=diagnostic");
		expect(getRes.status).toBe(200);
		expect(await getRes.json()).toMatchObject({ schemaVersion: 1 });

		const res = await fetch(url, {
			method: "POST",
			headers: { Authorization: "Bearer diagnostic" },
			body: JSON.stringify({ clientLogs: [] }),
		});
		expect(res.status).toBe(200);
		expect(res.headers.get("content-disposition")).toContain("attachment");
		expect(await res.json()).toMatchObject({ schemaVersion: 1 });
		const { request } = await import("node:http");
		const tooLarge = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
			const req = request(
				url,
				{
					method: "POST",
					headers: {
						Authorization: "Bearer diagnostic",
						"Content-Length": 33 * 1024 * 1024,
					},
				},
				resolve,
			);
			req.on("error", reject);
			req.flushHeaders();
		});
		tooLarge.resume();
		expect(tooLarge.statusCode).toBe(413);
		expect(tooLarge.headers.connection).toBe("close");
		expect(app.getReadiness().bootstrapped).toBe(false);
	});

	it("exposes /healthz, /readyz (non-blocking), and /api/diagnostics with token auth", async () => {
		const { app, baseUrl } = await startTestApp({ apiToken: "secret-phase4a-token" });

		// Liveness probes always return 200 without auth or bootstrap.
		const healthz = await fetch(`${baseUrl}/healthz`);
		expect(healthz.status).toBe(200);
		expect(await healthz.json()).toEqual({ status: "ok" });

		const apiHealth = await fetch(`${baseUrl}/api/health`);
		expect(apiHealth.status).toBe(200);

		// Readiness probe before bootstrap returns 503 and does NOT trigger bootstrap.
		const readyBefore = await fetch(`${baseUrl}/readyz`);
		expect(readyBefore.status).toBe(503);
		expect(await readyBefore.json()).toMatchObject({
			ready: false,
			bootstrapped: false,
			agentReady: false,
		});

		// /api/diagnostics is protected by INNO_API_TOKEN.
		const diagUnauth = await fetch(`${baseUrl}/api/diagnostics`);
		expect(diagUnauth.status).toBe(401);

		const diagAuth = await fetch(`${baseUrl}/api/diagnostics`, {
			headers: { Authorization: "Bearer secret-phase4a-token" },
		});
		expect(diagAuth.status).toBe(200);
		const diagBody = await diagAuth.json() as Record<string, any>;
		expect(diagBody.pid).toBe(process.pid);
		expect(diagBody.readiness).toMatchObject({
			ready: false,
			bootstrapped: false,
			agentReady: false,
			executionMode: "worker-pool",
		});
		expect(diagBody.memory.rssBytes).toBeGreaterThan(0);
		expect(typeof diagBody.eventLoopDelayMs.p50).toBe("number");
		expect(typeof diagBody.eventLoopDelayMs.p99).toBe("number");
		expect(diagBody.bridges).toEqual({ pendingQuestions: 0, pendingPermissions: 0 });
		expect(diagBody.unoSidecar.initialized).toBe(false);

		// After bootstrap completes, /readyz returns 200 while /readyz?strict=1 still requires agentReady.
		await app.ensureBootstrapped();
		const readyAfter = await fetch(`${baseUrl}/readyz`);
		expect(readyAfter.status).toBe(200);
		expect(await readyAfter.json()).toMatchObject({
			ready: true,
			bootstrapped: true,
			agentReady: false,
		});

		const readyStrict = await fetch(`${baseUrl}/readyz?strict=1`);
		expect(readyStrict.status).toBe(503);
		expect(await readyStrict.json()).toMatchObject({
			ready: false,
			bootstrapped: true,
			agentReady: false,
		});
	});

	it("routes encoded session IDs and run queries through Hono without starting the agent", async () => {
		const { baseUrl } = await startTestApp();
		const session = baseUrl + "/api/sessions/r%252F1.jsonl";
		for (const [action, archived] of [["archive", true], ["unarchive", false]]) {
			const result = await fetch(session + "/" + action, { method: "POST" });
			expect(result.status).toBe(200);
			expect(await result.json()).toEqual({ id: "r%2F1.jsonl", archived });
		}
		const binding = await fetch(session + "/workspace?source=test");
		expect(await binding.json()).toMatchObject({ sessionId: "r%2F1.jsonl" });
		expect((await fetch(baseUrl + "/api/sessions/bad%/workspace")).status).toBe(400);
		expect((await fetch(baseUrl + "/api/runs")).status).toBe(400);
		expect(await (await fetch(baseUrl + "/api/runs?sessionId=empty.jsonl")).json()).toEqual([]);
		expect(await (await fetch(baseUrl + "/readyz")).json()).toMatchObject({ agentReady: false });
	});

	it("serves the mounted SSE routes over real HTTP", async () => {
		const { baseUrl } = await startTestApp();
		expect((await fetch(baseUrl + "/api/chat/events/missing.jsonl?turnId=t1&after=0")).status).toBe(404);
		expect((await fetch(baseUrl + "/api/btw/ask/stream", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ sessionId: "missing", question: "  " }),
		})).status).toBe(400);
		expect((await fetch(baseUrl + "/api/jobs/missing/run/stream", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ sessionId: "missing" }),
		})).status).toBe(404);
		const installRes = await fetch(baseUrl + "/api/plugins/office-engine/install/stream");
		expect(installRes.status).toBe(200);
		expect(installRes.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
		expect(installRes.headers.get("cache-control")).toBe("no-cache, no-transform");
		expect(installRes.headers.get("x-accel-buffering")).toBeNull();
		const reader = installRes.body!.getReader();
		const first = new TextDecoder().decode((await reader.read()).value);
		expect(first).toContain("event: progress\ndata: ");
		await reader.cancel();

		// Verify Phase 5 Hono domains including 204 No Content responses over real HTTP.
		for (const path of ["/api/skills", "/api/plugins", "/api/wiki/pages", "/api/chat/queue"]) {
			expect((await fetch(baseUrl + path)).status, path).toBe(200);
		}
		const createdJobRes = await fetch(baseUrl + "/api/jobs", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ name: "Smoke Job", cron: "0 9 * * *", prompt: "ping", enabled: false }),
		});
		expect(createdJobRes.status).toBe(201);
		const createdJob = await createdJobRes.json() as { id: string };
		const deletedJobRes = await fetch(`${baseUrl}/api/jobs/${encodeURIComponent(createdJob.id)}`, { method: "DELETE" });
		expect(deletedJobRes.status).toBe(204);
		expect(await deletedJobRes.text()).toBe("");
	});

	it("handles end-to-end workspace creation, binary streaming upload, and TypeBox validation over real HTTP", async () => {
		const { paths, baseUrl } = await startTestApp();

		// Invalid body type triggers TypeBox 400.
		const invalidCreate = await fetch(`${baseUrl}/api/workspaces`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name: 12345 }),
		});
		expect(invalidCreate.status).toBe(400);

		// Valid workspace creation bootstraps lazily and persists.
		const createRes = await fetch(`${baseUrl}/api/workspaces`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name: "Integration Lab" }),
		});
		expect(createRes.status).toBe(201);
		const ws = await createRes.json() as { id: string; relPath: string };
		expect(ws.id).toBeTruthy();

		// Raw binary streaming upload over real TCP socket.
		const payload = Buffer.from("real-http-streamed-bytes-🚀", "utf-8");
		const uploadRes = await fetch(
			`${baseUrl}/api/workspace/upload?path=${encodeURIComponent("notes/hello.bin")}&workspaceId=${encodeURIComponent(ws.id)}`,
			{
				method: "POST",
				headers: { "Content-Type": "application/octet-stream" },
				body: payload,
			},
		);
		expect(uploadRes.status).toBe(201);
		const uploaded = await uploadRes.json() as { uploaded: Array<{ path: string; size: number }> };
		expect(uploaded.uploaded).toHaveLength(1);
		expect(uploaded.uploaded[0]).toMatchObject({ path: "notes/hello.bin", size: payload.length });

		const onDisk = await readFile(join(paths.workspaceDir, ws.relPath, "notes/hello.bin"));
		expect(onDisk.equals(payload)).toBe(true);

		// Use Hono mutations on files produced by the legacy streaming handler.
		for (const [action, body] of [
			["create", { path: "dest", type: "directory" }],
			["rename", { oldPath: "notes/hello.bin", newPath: "notes/renamed.bin" }],
			["move", { sourcePath: "notes/renamed.bin", targetDir: "dest" }],
			["delete", { path: "dest/renamed.bin" }],
		] as const) {
			const response = await fetch(baseUrl + "/api/workspace/" + action, {
				method: "POST", headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ workspaceId: ws.id, ...body }),
			});
			expect(response.ok, action).toBe(true);
			if (action === "move") expect(await readFile(join(paths.workspaceDir, ws.relPath, "dest/renamed.bin"))).toEqual(payload);
		}
		expect((await fetch(baseUrl + "/api/commands", { method: "HEAD" })).status).toBe(404);
		await expect(readFile(join(paths.workspaceDir, ws.relPath, "dest/renamed.bin"))).rejects.toMatchObject({ code: "ENOENT" });

		// Verify preview, HEAD, ETag/304, Range/206, and empty-path download-folder over real HTTP.
		await writeFile(join(paths.workspaceDir, ws.relPath, "sample.txt"), "0123456789");
		const rawHead = await fetch(`${baseUrl}/api/workspace/raw?workspaceId=${encodeURIComponent(ws.id)}&path=sample.txt`, { method: "HEAD" });
		expect(rawHead.status).toBe(200);
		expect(rawHead.headers.get("accept-ranges")).toBe("bytes");
		expect(await rawHead.text()).toBe("");
		const etag = rawHead.headers.get("etag")!;
		const raw304 = await fetch(`${baseUrl}/api/workspace/raw?workspaceId=${encodeURIComponent(ws.id)}&path=sample.txt`, { headers: { "if-none-match": etag } });
		expect(raw304.status).toBe(304);
		const rawRange = await fetch(`${baseUrl}/api/workspace/raw?workspaceId=${encodeURIComponent(ws.id)}&path=sample.txt`, { headers: { range: "bytes=2-5" } });
		expect(rawRange.status).toBe(206);
		expect(rawRange.headers.get("content-range")).toBe("bytes 2-5/10");
		expect(await rawRange.text()).toBe("2345");
		const folderHead = await fetch(`${baseUrl}/api/workspace/download-folder?workspaceId=${encodeURIComponent(ws.id)}`, { method: "HEAD" });
		expect(folderHead.status).toBe(200);
		expect(folderHead.headers.get("content-type")).toBe("application/zip");
		expect(await folderHead.text()).toBe("");
		const folderGet = await fetch(`${baseUrl}/api/workspace/download-folder?workspaceId=${encodeURIComponent(ws.id)}`);
		expect(folderGet.status).toBe(200);
		expect((await folderGet.arrayBuffer()).byteLength).toBeGreaterThan(0);
	});

	it("closes idempotently without throwing on repeat close()", async () => {
		const { app } = await startTestApp();
		await app.close();
		await app.close();
	});

	it("fails closed on non-loopback bind without token unless explicitly opted in", async () => {
		const root = await mkdtemp(join(tmpdir(), "inno-non-loopback-"));
		tempDirs.push(root);
		const paths = resolveRuntimePaths({
			home: root,
			configDir: join(root, "config"),
			dataDir: join(root, "data"),
			skillsDir: join(root, "skills"),
			workspaceDir: join(root, "workspace"),
		});
		paths.webDistDir = join(root, "web");
		await mkdir(paths.configDir, { recursive: true });
		await writeFile(paths.configPath, JSON.stringify({ providers: {} }), "utf-8");

		const create = (overrides: { apiToken?: string; allowUnauthenticatedNonLoopback?: boolean }) => {
			const app = createServerApp({
				paths,
				host: "0.0.0.0",
				port: 0,
				disableBackgroundAgentInit: true,
				disableCatalogWarm: true,
				disableWordPreviewWarm: true,
				...overrides,
			});
			openApps.push(app);
			return app;
		};

		const refused = create({});
		await expect(refused.listen()).rejects.toThrow(/INNO_API_TOKEN.*INNO_ALLOW_UNAUTHENTICATED_NON_LOOPBACK/);
		expect(refused.server.listening).toBe(false);

		const withToken = create({ apiToken: "secret-token" });
		const tokenBound = await withToken.listen();
		expect(tokenBound.port).toBeGreaterThan(0);
		await withToken.close();

		const optedIn = create({ allowUnauthenticatedNonLoopback: true });
		const optInBound = await optedIn.listen();
		expect(optInBound.port).toBeGreaterThan(0);
		await optedIn.close();
	});

	it("closes promptly while an SSE stream is open", async () => {
		const { app, baseUrl } = await startTestApp();
		const controller = new AbortController();
		const res = await fetch(`${baseUrl}/api/plugins/office-engine/install/stream`, { signal: controller.signal });
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("text/event-stream");
		const start = Date.now();
		try {
			await Promise.race([
				app.close(),
				new Promise<never>((_, reject) => setTimeout(() => reject(new Error("app.close() hung on active SSE")), 2_000)),
			]);
		} finally {
			controller.abort();
			await res.body?.cancel().catch(() => {});
		}
		expect(Date.now() - start).toBeLessThan(2_000);
	});

	it("sends 1001 to WebSocket clients on shutdown and terminates unresponsive ones after the drain window", async () => {
		const server = createServer();
		const wss = new WebSocketServer({ noServer: true });
		server.on("upgrade", (req, socket, head) => {
			wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
		});
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		const addr = server.address();
		if (!addr || typeof addr === "string") throw new Error("no port");
		const client = new WebSocket(`ws://127.0.0.1:${addr.port}/`);
		const closeFrame = new Promise<{ code: number; reason: string }>((resolve) => {
			client.once("close", (code, reason) => resolve({ code, reason: reason.toString("utf-8") }));
		});
		try {
			await once(client, "open");
			await closeWebSocketServer(wss);
			expect(await closeFrame).toEqual({ code: 1001, reason: "Server shutting down" });
		} finally {
			client.terminate();
			server.closeAllConnections();
			server.close();
		}

		const stuckClient = { close: vi.fn(), terminate: vi.fn() };
		const fakeWss = {
			clients: new Set([stuckClient]),
			close: (cb?: () => void) => cb?.(),
		} as unknown as WebSocketServer;
		const startedAt = Date.now();
		await closeWebSocketServer(fakeWss);
		expect(Date.now() - startedAt).toBeGreaterThanOrEqual(220);
		expect(stuckClient.close).toHaveBeenCalledWith(1001, "Server shutting down");
		expect(stuckClient.terminate).toHaveBeenCalledOnce();
	});

	it("marks stale running turns as interrupted on boot and exposes them via /api/diagnostics and /api/chat/status", async () => {
		const root = await mkdtemp(join(tmpdir(), "inno-server-crash-"));
		tempDirs.push(root);
		const paths = resolveRuntimePaths({
			home: root,
			configDir: join(root, "config"),
			dataDir: join(root, "data"),
			skillsDir: join(root, "skills"),
			workspaceDir: join(root, "workspace"),
		});
		await mkdir(paths.configDir, { recursive: true });
		await writeFile(paths.configPath, JSON.stringify({ providers: {} }), "utf-8");

		// Seed a stale `running` turn left behind by a simulated previous crash.
		const preCrashDb = await openStateDb(paths.dataDir);
		if (!preCrashDb) return;
		preCrashDb.upsertTurnCreated({
			turnId: "turn-before-crash",
			sessionId: "crashed-session.jsonl",
			clientRequestId: "req-crash",
			workspaceId: "default",
			createdAt: "2026-01-01T00:00:00.000Z",
			promptPreview: "unfinished prompt before crash",
		});
		preCrashDb.markTurnRunning("turn-before-crash", "2026-01-01T00:00:01.000Z");
		closeStateDb(paths.dataDir);

		// Boot a fresh server instance against the same dataDir.
		const app = createServerApp({
			paths,
			host: "127.0.0.1",
			port: 0,
			disableBackgroundAgentInit: true,
			disableCatalogWarm: true,
			disableWordPreviewWarm: true,
		});
		openApps.push(app);
		const bound = await app.listen();
		const baseUrl = `http://127.0.0.1:${bound.port}`;
		await app.ensureBootstrapped();

		const diagRes = await fetch(`${baseUrl}/api/diagnostics`);
		expect(diagRes.status).toBe(200);
		const diag = await diagRes.json() as Record<string, any>;
		expect(diag.stateDb).toMatchObject({ enabled: true, schemaVersion: STATE_DB_SCHEMA_VERSION });
		expect(diag.turnLedger.interruptedOnBootCount).toBe(1);
		expect(diag.turnLedger.countsByStatus.interrupted).toBe(1);
		expect(diag.metrics?.counters?.inno_turns_interrupted_on_boot_total).toBeGreaterThanOrEqual(1);
		expect(diag.turnLedger.recentInterrupted[0]).toMatchObject({
			turnId: "turn-before-crash",
			sessionId: "crashed-session.jsonl",
		});

		const promRes = await fetch(`${baseUrl}/api/diagnostics?format=prometheus`);
		expect(promRes.status).toBe(200);
		expect(promRes.headers.get("content-type")).toContain("text/plain");
		expect(await promRes.text()).toContain("inno_turns_interrupted_on_boot_total");

		// /api/chat/status keeps `found: false` (no live SSE stream) and surfaces `lastInterruptedTurn`.
		const statusRes = await fetch(`${baseUrl}/api/chat/status/${encodeURIComponent("crashed-session.jsonl")}`);
		expect(statusRes.status).toBe(200);
		const statusBody = await statusRes.json() as Record<string, any>;
		expect(statusBody.found).toBe(false);
		expect(statusBody.lastInterruptedTurn).toMatchObject({
			turnId: "turn-before-crash",
			sessionId: "crashed-session.jsonl",
			status: "interrupted",
			promptPreview: "unfinished prompt before crash",
		});
	});

	it("skips Master initSession in worker-pool mode while serving /api/commands, /api/skills, and /api/diagnostics", async () => {
		const prevWarm = process.env.INNO_WARM_WORKERS;
		process.env.INNO_WARM_WORKERS = "0";
		try {
			const root = await mkdtemp(join(tmpdir(), "inno-server-wp-"));
			tempDirs.push(root);
			const paths = resolveRuntimePaths({
				home: root,
				configDir: join(root, "config"),
				dataDir: join(root, "data"),
				skillsDir: join(root, "skills"),
				workspaceDir: join(root, "workspace"),
			});
			await mkdir(paths.configDir, { recursive: true });
			await mkdir(join(paths.skillsDir, "wp-skill"), { recursive: true });
			await writeFile(
				join(paths.skillsDir, "wp-skill", "SKILL.md"),
				"---\nname: wp-skill\ndescription: Worker-pool standalone skill\n---\nBody\n",
				"utf-8",
			);
			await writeFile(paths.configPath, JSON.stringify({ providers: {}, mcp: { enabled: false } }), "utf-8");

			const app = createServerApp({
				paths,
				host: "127.0.0.1",
				port: 0,
				disableBackgroundAgentInit: true,
				disableCatalogWarm: true,
				disableWordPreviewWarm: true,
			});
			openApps.push(app);
			const bound = await app.listen();
			const baseUrl = `http://127.0.0.1:${bound.port}`;
			await app.ensureAgentReady();

			// Master skipped full AgentSession creation and switched to WorkerPoolExecutor.
			expect(getSessionIfInitialized()).toBeNull();
			expect(getAgentExecutor().mode).toBe("worker-pool");

			const cmdsRes = await fetch(`${baseUrl}/api/commands`);
			expect(cmdsRes.status).toBe(200);
			const cmdsBody = await cmdsRes.json() as { commands: Array<{ name: string; source: string }> };
			expect(cmdsBody.commands.some((c) => c.name === "recall")).toBe(true);
			expect(cmdsBody.commands.some((c) => c.name === "skill:wp-skill")).toBe(true);

			const skillsRes = await fetch(`${baseUrl}/api/skills`);
			expect(skillsRes.status).toBe(200);
			const skillsBody = await skillsRes.json() as Array<{ name: string; loaded: boolean }>;
			expect(skillsBody).toEqual([expect.objectContaining({ name: "wp-skill", loaded: true })]);

			const diagRes = await fetch(`${baseUrl}/api/diagnostics`);
			expect(diagRes.status).toBe(200);
			const diag = await diagRes.json() as Record<string, any>;
			expect(diag.readiness).toMatchObject({ ready: true, agentReady: true, executionMode: "worker-pool" });
			expect(diag.workerPool).toMatchObject({ maxWorkers: expect.any(Number), warmWorkers: 0 });
			expect(diag.mcpHub).toMatchObject({ enabled: false, started: false, toolCount: 0 });

			const pool = getAgentExecutor() as WorkerPoolExecutor;
			const staleSpy = vi.spyOn(pool, "markWorkersStale");

			const codemodeRes = await fetch(`${baseUrl}/api/plugins/codemode`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ enabled: true }),
			});
			expect(codemodeRes.status).toBe(200);
			const codemodeBody = await codemodeRes.json() as { plugin: { activation: string; restartRequired: boolean; enabled: boolean } };
			expect(codemodeBody.plugin).toMatchObject({ enabled: true, activation: "session-reload", restartRequired: false });
			expect(staleSpy).toHaveBeenCalledTimes(1);

			const litRes = await fetch(`${baseUrl}/api/settings/literature-review`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ enabled: true }),
			});
			expect(litRes.status).toBe(200);
			expect(staleSpy).toHaveBeenCalledTimes(2);

			// UI-only built-in editors stay immediate and do not recycle agent workers.
			const editorRes = await fetch(`${baseUrl}/api/plugins/word-editor`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ enabled: false }),
			});
			expect(editorRes.status).toBe(200);
			const editorBody = await editorRes.json() as { plugin: { activation: string; restartRequired: boolean } };
			expect(editorBody.plugin).toMatchObject({ activation: "immediate", restartRequired: false });
			expect(staleSpy).toHaveBeenCalledTimes(2);

			const settingsRes = await fetch(`${baseUrl}/api/settings`);
			expect(settingsRes.status).toBe(200);
			const settingsBody = await settingsRes.json() as { executionMode?: string };
			expect(settingsBody.executionMode).toBe("worker-pool");

			await app.close();
			expect(getAgentExecutor()).not.toBe(pool);
		} finally {
			if (prevWarm === undefined) delete process.env.INNO_WARM_WORKERS;
			else process.env.INNO_WARM_WORKERS = prevWarm;
		}
	});
});
