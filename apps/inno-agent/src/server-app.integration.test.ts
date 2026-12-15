import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getAgentExecutor } from "./agent/executor.js";
import { getSessionIfInitialized } from "./agent/pi-runner.js";
import { resolveRuntimePaths } from "./runtime.js";
import { createServerApp, type ServerApp } from "./server-app.js";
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

		// /api/diagnostics is protected by INNOAGENT_BASE_API_TOKEN.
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
			executionMode: "in-process",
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
	});

	it("closes idempotently without throwing on repeat close()", async () => {
		const { app } = await startTestApp();
		await app.close();
		await app.close();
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
		const prevMode = process.env.INNOAGENT_BASE_EXECUTION_MODE;
		const prevWarm = process.env.INNOAGENT_BASE_WARM_WORKERS;
		process.env.INNOAGENT_BASE_EXECUTION_MODE = "worker-pool";
		process.env.INNOAGENT_BASE_WARM_WORKERS = "0";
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

			await app.close();
			expect(getAgentExecutor().mode).toBe("in-process");
		} finally {
			if (prevMode === undefined) delete process.env.INNOAGENT_BASE_EXECUTION_MODE;
			else process.env.INNOAGENT_BASE_EXECUTION_MODE = prevMode;
			if (prevWarm === undefined) delete process.env.INNOAGENT_BASE_WARM_WORKERS;
			else process.env.INNOAGENT_BASE_WARM_WORKERS = prevWarm;
		}
	});
});
