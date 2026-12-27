import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, request as httpRequest, type Server, type ServerResponse } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * HTTP smoke tests for server.ts — the safety net for the route-domain
 * extraction in docs/archive/quality-remediation-plan.md (P2).
 *
 * server.ts is a side-effect-only entry point (no exports), so these tests
 * spawn it as a child process against a throwaway --home with a dummy
 * provider, then assert status codes / redaction on a handful of endpoints.
 * No external LLM calls are made; streaming tests use a local provider stub.
 */

const SERVER_ENTRY = resolve(import.meta.dirname, "server.ts");
const REPO_ROOT = resolve(import.meta.dirname, "../../..");

const DUMMY_API_KEY = "sk-test-secret-key-12345";

let home: string;
let workspace: string;
let port: number;
let child: ChildProcess;
let childLog = "";
let providerServer: Server;
let providerRequests = 0;
let startupResponse: ServerResponse | undefined;
let startupReleased = false;

function allLogs(): Array<Record<string, unknown>> {
	const dir = join(home, "data", "log");
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((name) => /^server-.*\.log$/.test(name))
		.flatMap((name) => readFileSync(join(dir, name), "utf-8").split("\n").slice(0, -1))
		.map((line) => JSON.parse(line) as Record<string, unknown>);
}

function requestLogs(requestId: string): Array<Record<string, unknown>> {
	return allLogs().filter((entry) => entry.requestId === requestId);
}

async function getFreePort(): Promise<number> {
	return new Promise((resolvePort, reject) => {
		const srv = createServer();
		srv.listen(0, "127.0.0.1", () => {
			const freePort = (srv.address() as AddressInfo).port;
			srv.close(() => resolvePort(freePort));
		});
		srv.on("error", reject);
	});
}

function api(path: string): Promise<Response> {
	return fetch(`http://127.0.0.1:${port}${path}`);
}

beforeAll(async () => {
	home = mkdtempSync(join(tmpdir(), "inno-smoke-home-"));
	workspace = mkdtempSync(join(tmpdir(), "inno-smoke-ws-"));
	providerServer = createHttpServer((req, res) => {
		if (req.url === "/startup") {
			startupResponse = res;
			if (startupReleased) res.end("ready");
			return;
		}
		providerRequests += 1;
		req.resume();
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		// Keep a real chat stream pending until the test cancels its turn.
		res.write(`data: ${JSON.stringify({
			id: "smoke-stream", object: "chat.completion.chunk", created: 0, model: "dummy-model",
			choices: [{ index: 0, delta: { role: "assistant", content: "pending" }, finish_reason: null }],
		})}\n\n`);
	});
	await new Promise<void>((resolveReady) => providerServer.listen(0, "127.0.0.1", resolveReady));
	const providerPort = (providerServer.address() as AddressInfo).port;
	mkdirSync(join(home, "config"), { recursive: true });
	writeFileSync(
		join(home, "config", "config.json"),
		JSON.stringify({
			defaultProvider: "dummy",
			defaultModel: "dummy-model",
			providers: {
				dummy: {
					baseUrl: `http://127.0.0.1:${providerPort}`,
					apiKey: DUMMY_API_KEY,
					api: "openai-completions",
					models: [{ id: "dummy-model" }],
				},
			},
		}),
		"utf-8",
	);

	// Hold a real extension session_start hook to reproduce slow Agent startup
	// without timing assumptions or production-only test switches.
	mkdirSync(join(home, "config", "extensions"), { recursive: true });
	writeFileSync(join(home, "config", "extensions", "startup-gate.ts"), `
export default function (pi) {
	pi.on("session_start", async () => {
		await fetch("http://127.0.0.1:${providerPort}/startup");
	});
}
`);
	mkdirSync(join(workspace, ".tmp"), { recursive: true });
	writeFileSync(join(workspace, ".tmp", "startup-preview.txt"), "preview during Agent startup");
	mkdirSync(join(home, "data", "sessions"), { recursive: true });
	writeFileSync(join(home, "data", "sessions", "startup-history.jsonl"), JSON.stringify({
		type: "session", version: 3, id: "startup-history", timestamp: new Date().toISOString(), cwd: workspace,
	}) + "\n");

	// Emit a synthetic response error only for an explicitly marked request.
	// This tests the defensive listener, not a client-disconnect crash claim.
	const errorHook = join(home, "response-error-hook.mjs");
	writeFileSync(errorHook, `
import { ServerResponse } from "node:http";
const end = ServerResponse.prototype.end;
ServerResponse.prototype.end = function (...args) {
	if (this.req.headers["x-test-response-error"] === "1") {
		this.emit("error", new Error("synthetic response error"));
	}
	return end.apply(this, args);
};
`);
	port = await getFreePort();
	const childEnv: NodeJS.ProcessEnv = { ...process.env, LOG_LEVEL: "debug" };
	delete childEnv.INNO_HOST;
	child = spawn(
		process.execPath,
		["--import", pathToFileURL(errorHook).href, "--import", "tsx", SERVER_ENTRY, "--home", home, "--data-dir", join(home, "data"), "--workspace", workspace, "--port", String(port)],
		{ cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"], env: childEnv },
	);
	child.stdout?.on("data", (chunk) => (childLog += chunk));
	child.stderr?.on("data", (chunk) => (childLog += chunk));

	// Wait for readiness: poll /health (it answers before any bootstrap).
	const deadline = Date.now() + 90_000;
	let ready = false;
	let exitCode: number | null = null;
	child.on("exit", (code) => {
		exitCode = code;
	});
	while (Date.now() < deadline) {
		if (exitCode !== null) {
			throw new Error(`server exited early with code ${exitCode}\n--- child log ---\n${childLog}`);
		}
		try {
			const res = await api("/health");
			if (res.status === 200) {
				ready = true;
				break;
			}
		} catch {
			// connection refused while the server is still starting
		}
		await new Promise((r) => setTimeout(r, 250));
	}
	if (!ready) {
		throw new Error(`server did not become ready within 90s\n--- child log ---\n${childLog}`);
	}
}, 120_000);

afterAll(async () => {
	if (child && !child.killed) {
		child.kill("SIGTERM");
		await new Promise<void>((resolveDone) => {
			const force = setTimeout(() => {
				child.kill("SIGKILL");
				resolveDone();
			}, 5_000);
			child.on("exit", () => {
				clearTimeout(force);
				resolveDone();
			});
		});
	}
	if (providerServer) {
		providerServer.closeAllConnections();
		await new Promise<void>((resolveDone) => providerServer.close(() => resolveDone()));
	}
	rmSync(home, { recursive: true, force: true });
	rmSync(workspace, { recursive: true, force: true });
}, 30_000);

describe("server smoke", () => {
	it("GET /health returns 200 ok without bootstrap side effects", async () => {
		const res = await api("/health");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: "ok" });
	});

	it("serves history, settings and file previews while Agent session_start is blocked", async () => {
		try {
			const initial = await fetch(`http://127.0.0.1:${port}/api/settings`, { signal: AbortSignal.timeout(5_000) });
			expect(initial.status).toBe(200);
			expect(((await initial.json()) as { availableModels: unknown[] }).availableModels).toEqual(expect.arrayContaining([expect.objectContaining({ id: "dummy-model" })]));
			const deadline = Date.now() + 15_000;
			while (!startupResponse && Date.now() < deadline) await new Promise((resolveWait) => setTimeout(resolveWait, 25));
			expect(startupResponse, childLog).toBeDefined();
			for (const path of ["/api/sessions", "/api/sessions/startup-history.jsonl", "/api/workspaces", "/api/jobs", "/api/channels", "/api/settings", "/api/chat/status/missing.jsonl", "/api/workspace/tree"]) {
				const res = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(3_000) });
				expect(res.status, path).toBe(200);
				await res.arrayBuffer();
			}
			const preview = await fetch(`http://127.0.0.1:${port}/api/workspace/raw?path=startup-preview.txt`, { signal: AbortSignal.timeout(3_000) });
			expect(preview.status).toBe(200);
			expect(await preview.text()).toBe("preview during Agent startup");
			const saveTheme = await fetch(`http://127.0.0.1:${port}/api/settings/theme`, {
				method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ theme: "dark" }), signal: AbortSignal.timeout(3_000),
			});
			expect(saveTheme.status).toBe(200);
			const providers = await fetch(`http://127.0.0.1:${port}/api/settings/providers`, {
				method: "PUT", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(3_000),
				body: JSON.stringify({ providerId: "startup-provider", makeDefault: true, baseUrl: "http://127.0.0.1:1", apiKey: "startup-key", models: [{ id: "startup-model" }] }),
			});
			expect(providers.status).toBe(200);
			const model = await fetch(`http://127.0.0.1:${port}/api/settings/model`, {
				method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(3_000),
				body: JSON.stringify({ provider: "startup-provider", model: "startup-model" }),
			});
			expect(model.status).toBe(200);

			let commandsFinished = false;
			const commands = api("/api/commands").then((res) => { commandsFinished = true; return res; });
			await new Promise((resolveWait) => setTimeout(resolveWait, 100));
			expect(commandsFinished).toBe(false);
			startupReleased = true;
			startupResponse!.end("ready");
			expect((await commands).status).toBe(200);
			const settings = await (await api("/api/settings")).json() as { defaultProvider: string; defaultModel: string };
			expect(settings).toMatchObject({ defaultProvider: "startup-provider", defaultModel: "startup-model" });
			// Restore the provider fixture used by the remaining smoke scenarios.
			await fetch(`http://127.0.0.1:${port}/api/settings/model`, {
				method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider: "dummy", model: "dummy-model" }),
			});
			await fetch(`http://127.0.0.1:${port}/api/settings/providers/startup-provider`, { method: "DELETE" });
		} finally {
			startupReleased = true;
			startupResponse?.end("ready");
		}
	}, 30_000);

	it("GET /api/settings returns 200 with provider API keys redacted", async () => {
		const res = await api("/api/settings");
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			providers: Record<string, { apiKey: string }>;
		};
		const apiKey = body.providers.dummy.apiKey;
		expect(apiKey).not.toBe(DUMMY_API_KEY);
		expect(apiKey).toMatch(/^\*\*\*\*/);
		expect(apiKey.endsWith(DUMMY_API_KEY.slice(-4))).toBe(true);
	}, 60_000 /* first /api/* call triggers lazy bootstrap */);

	it("GET /api/sessions returns 200", async () => {
		const res = await api("/api/sessions");
		expect(res.status).toBe(200);
	}, 60_000);

	it("GET /api/search remains reachable through prefix route dispatch", async () => {
		const res = await api("/api/search?category=workspace");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ results: [], total: 0, counts: {} });
	});

	it("GET /api/sessions/:id returns 404 for a missing session", async () => {
		const res = await api("/api/sessions/no-such-session.jsonl");
		expect(res.status).toBe(404);
	});

	it("editing a user message branches before it and hides the abandoned replies", async () => {
		const sessionId = "edit-branch-smoke.jsonl";
		const sessionDir = join(home, "data", "sessions");
		mkdirSync(sessionDir, { recursive: true });
		const timestamp = new Date().toISOString();
		const assistant = (text: string) => ({
			role: "assistant",
			content: [{ type: "text", text }],
			api: "openai-completions",
			provider: "dummy",
			model: "dummy-model",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "stop",
			timestamp: Date.now(),
		});
		const entries = [
			{ type: "session", version: 3, id: "edit-branch-smoke", timestamp, cwd: workspace },
			{ type: "message", id: "setup-user", parentId: null, timestamp, message: { role: "user", content: [{ type: "text", text: "Test my arithmetic" }], timestamp: Date.now() } },
			{ type: "message", id: "arithmetic-question", parentId: "setup-user", timestamp, message: assistant("36 / (9 - 3) * 2 = ?") },
			{ type: "message", id: "answer-12", parentId: "arithmetic-question", timestamp, message: { role: "user", content: [{ type: "text", text: "12" }], timestamp: Date.now() } },
			{ type: "message", id: "choice-question", parentId: "answer-12", timestamp, message: assistant("Correct. Which option is an equation?") },
		];
		writeFileSync(join(sessionDir, sessionId), `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`, "utf-8");

		const branched = await fetch(`http://127.0.0.1:${port}/api/sessions/${sessionId}/branch-before-message`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ entryId: "answer-12" }),
		});
		const branchedBody = await branched.json() as { error?: string };
		expect(branched.status, branchedBody.error).toBe(200);

		const detail = await api(`/api/sessions/${sessionId}`);
		expect(detail.status).toBe(200);
		const body = (await detail.json()) as { messages: Array<{ role: string; content: string; entryId?: string }> };
		expect(body.messages.map((message) => message.content)).toEqual([
			"Test my arithmetic",
			"36 / (9 - 3) * 2 = ?",
		]);
		expect(body.messages.some((message) => message.entryId === "answer-12")).toBe(false);
	}, 60_000);

	it("POST /api/sessions/:id/archive + unarchive round-trips", async () => {
		const archive = await fetch(`http://127.0.0.1:${port}/api/sessions/some-session.jsonl/archive`, { method: "POST" });
		expect(archive.status).toBe(200);
		expect((await archive.json()) as { archived: boolean }).toEqual({ id: "some-session.jsonl", archived: true });
		const unarchive = await fetch(`http://127.0.0.1:${port}/api/sessions/some-session.jsonl/unarchive`, { method: "POST" });
		expect(unarchive.status).toBe(200);
		expect((await unarchive.json()) as { archived: boolean }).toEqual({ id: "some-session.jsonl", archived: false });
	});

	it("GET /api/jobs returns 200", async () => {
		const res = await api("/api/jobs");
		expect(res.status).toBe(200);
	});

	it("GET /api/checkins exposes today's derived plan", async () => {
		const res = await api("/api/checkins/today");
		expect(res.status).toBe(200);
		const body = await res.json() as { dayStatus: string; todayCheckedIn: boolean };
		expect(body.dayStatus).toBe("no_tasks");
		expect(body.todayCheckedIn).toBe(false);
	});

	it("POST /api/jobs with an invalid cron returns 400 (route-domain extraction guard)", async () => {
		const res = await fetch(`http://127.0.0.1:${port}/api/jobs`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name: "bad", cron: "not a cron", prompt: "x", taskType: "custom_prompt" }),
		});
		expect(res.status).toBe(400);
		const body = (await res.json()) as { error: string };
		expect(body.error).toContain("Invalid cron");
	});

	it("PUT /api/settings/theme accepts a valid theme and rejects an invalid one", async () => {
		const ok = await fetch(`http://127.0.0.1:${port}/api/settings/theme`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ theme: "ocean" }),
		});
		expect(ok.status).toBe(200);
		const body = (await ok.json()) as { ui: { theme: string } };
		expect(body.ui.theme).toBe("ocean");

		// dark is the second supported theme in the redesigned UI
		const dark = await fetch(`http://127.0.0.1:${port}/api/settings/theme`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ theme: "dark" }),
		});
		expect(dark.status).toBe(200);
		const darkBody = (await dark.json()) as { ui: { theme: string } };
		expect(darkBody.ui.theme).toBe("dark");

		const bad = await fetch(`http://127.0.0.1:${port}/api/settings/theme`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ theme: "neon" }),
		});
		expect(bad.status).toBe(400);
	});

	it("PUT /api/settings/markdown persists the single-dollar math preference", async () => {
		const ok = await fetch(`http://127.0.0.1:${port}/api/settings/markdown`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ mathSingleDollar: true }),
		});
		expect(ok.status).toBe(200);
		const body = (await ok.json()) as { ui: { mathSingleDollar: boolean } };
		expect(body.ui.mathSingleDollar).toBe(true);

		const bad = await fetch(`http://127.0.0.1:${port}/api/settings/markdown`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ mathSingleDollar: "yes" }),
		});
		expect(bad.status).toBe(400);
	});

	it("PUT /api/settings/memory validates boolean fields", async () => {
		const res = await fetch(`http://127.0.0.1:${port}/api/settings/memory`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ l2Enabled: "yes" }),
		});
		expect(res.status).toBe(400);
	});

	it("GET /api/mcp returns 200 with the adapter overview", async () => {
		const res = await api("/api/mcp");
		expect(res.status).toBe(200);
	});

	it("practice: runs list 400 without sessionId, run detail 404, terminal create 400 without sessionId", async () => {
		expect((await api("/api/runs?limit=5")).status).toBe(400);
		expect((await api("/api/runs/run_missing")).status).toBe(404);
		const term = await fetch(`http://127.0.0.1:${port}/api/terminal/sessions`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({}),
		});
		expect(term.status).toBe(400);
	});

	it("GET /api/channels returns 200 with an empty list (no channels configured)", async () => {
		const res = await api("/api/channels");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([]);
	});

	it("GET /api/presets returns 200 with the bundled presets", async () => {
		const res = await api("/api/presets");
		expect(res.status).toBe(200);
		const body = (await res.json()) as Array<{ id: string }>;
		expect(Array.isArray(body)).toBe(true);
		expect(body.length).toBeGreaterThan(0);
	});

	it("POST /api/bridge/messages returns 404 when no bridge is configured", async () => {
		const res = await fetch(`http://127.0.0.1:${port}/api/bridge/messages`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({}),
		});
		expect(res.status).toBe(404);
	});

	it("GET /api/skills returns 200 with a list", async () => {
		const res = await api("/api/skills");
		expect(res.status).toBe(200);
		expect(Array.isArray(await res.json())).toBe(true);
	});

	it("learner profile: goal create → patch → delete round-trip", async () => {
		const profile = await api("/api/learner/profile");
		expect(profile.status).toBe(200);

		const created = await fetch(`http://127.0.0.1:${port}/api/learner/profile/goals`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ title: "smoke goal" }),
		});
		expect(created.status).toBe(201);
		const goal = (await created.json()) as { goal_id: string; title: string };
		expect(goal.title).toBe("smoke goal");

		const patched = await fetch(`http://127.0.0.1:${port}/api/learner/profile/goals/${goal.goal_id}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ status: "paused" }),
		});
		expect(patched.status).toBe(200);

		const removed = await fetch(`http://127.0.0.1:${port}/api/learner/profile/goals/${goal.goal_id}`, { method: "DELETE" });
		expect(removed.status).toBe(200);
		const gone = await fetch(`http://127.0.0.1:${port}/api/learner/profile/goals/${goal.goal_id}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ status: "active" }),
		});
		expect(gone.status).toBe(404);
	});

	it("POST /api/skills/upload validates required fields", async () => {
		const res = await fetch(`http://127.0.0.1:${port}/api/skills/upload`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ fileName: "x.zip" }),
		});
		expect(res.status).toBe(400);
	});

	it("GET /api/skills/:name/content returns 404 for a missing skill", async () => {
		const res = await api("/api/skills/no-such-skill/content");
		expect(res.status).toBe(404);
	});

	it("GET /api/jobs/:id/runs returns 200 for any id shape", async () => {
		const res = await api("/api/jobs/job_missing/runs");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([]);
	});

	it("wiki: pages/graph/stats return 200, missing page 404, traversal 400", async () => {
		expect((await api("/api/wiki/pages")).status).toBe(200);
		expect((await api("/api/wiki/reviews")).status).toBe(200);
		expect((await api("/api/wiki/graph")).status).toBe(200);
		expect((await api("/api/wiki/stats")).status).toBe(200);
		expect((await api("/api/wiki/page?path=wiki/concepts/nope.md")).status).toBe(404);
		expect((await api("/api/wiki/page?path=../escape.md")).status).toBe(400);
	});

	it("wiki: page updates keep the deterministic index synchronized", async () => {
		const path = "wiki/concepts/index-sync-smoke.md";
		const content = [
			"---",
			"title: Index Sync Smoke",
			"created: 2026-08-18",
			"type: concept",
			"tags: []",
			"related: []",
			"sources: []",
			"source_ids: []",
			"updated: 2026-08-18",
			"status: draft",
			"confidence: medium",
			"---",
			"# Index Sync Smoke",
		].join("\n");

		const saved = await fetch(`http://127.0.0.1:${port}/api/wiki/page`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ path, content }),
		});
		expect(saved.status).toBe(200);
		const indexAfterSave = await api("/api/wiki/page?path=wiki/index.md");
		expect(indexAfterSave.status).toBe(200);
		expect(((await indexAfterSave.json()) as { content: string }).content).toContain("[[concepts/index-sync-smoke]]");

		const removed = await fetch(`http://127.0.0.1:${port}/api/wiki/page?path=${encodeURIComponent(path)}`, {
			method: "DELETE",
		});
		expect(removed.status).toBe(200);
		const indexAfterDelete = await api("/api/wiki/page?path=wiki/index.md");
		expect(indexAfterDelete.status).toBe(200);
		expect(((await indexAfterDelete.json()) as { content: string }).content).not.toContain("[[concepts/index-sync-smoke]]");
	});

	it("POST /api/l2/raw/upload stores a file and rejects empty payloads", async () => {
		const bad = await fetch(`http://127.0.0.1:${port}/api/l2/raw/upload`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ fileName: "x.md" }),
		});
		expect(bad.status).toBe(400);

		const ok = await fetch(`http://127.0.0.1:${port}/api/l2/raw/upload`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ fileName: "notes.md", mimeType: "text/markdown", dataBase64: Buffer.from("# hi").toString("base64") }),
		});
		expect(ok.status).toBe(201);
		const body = (await ok.json()) as { rawPath: string };
		expect(body.rawPath).toMatch(/^raw[\\/]uploads[\\/].*\.md$/);
	});

	it("GET /api/workspaces returns 200 with the default workspaces", async () => {
		const res = await api("/api/workspaces");
		expect(res.status).toBe(200);
		expect(Array.isArray(await res.json())).toBe(true);
	});

	it("GET /api/workspace/tree returns 200 for the shared tmp workspace", async () => {
		const res = await api("/api/workspace/tree");
		expect(res.status).toBe(200);
		const body = (await res.json()) as { type: string; children: unknown[] };
		expect(body.type).toBe("directory");
		expect(Array.isArray(body.children)).toBe(true);
	});

	it("GET /api/workspace/file returns 404 for a missing file", async () => {
		const res = await api("/api/workspace/file?path=no-such-file.txt");
		expect(res.status).toBe(404);
	});

	it("GET /api/workspace/file rejects symlinks escaping the workspace (issue #162)", async () => {
		const tree = await api("/api/workspace/tree");
		const { root } = (await tree.json()) as { root: string };

		// A symlink planted inside the workspace (trivial via the agent's bash
		// tool) must not let the endpoint read host files outside the root.
		const secretDir = mkdtempSync(join(tmpdir(), "inno-smoke-secret-"));
		// Track what we plant in the shared workspace so the finally block can
		// leave the fixture exactly as it found it.
		const planted = ["escape-link", "direct-link.txt", "dangling-link.txt", "hello.txt"];
		try {
			writeFileSync(join(secretDir, "secret.txt"), "top-secret");
			// "junction" needs no symlink privilege on Windows and is ignored on POSIX.
			symlinkSync(secretDir, join(root, "escape-link"), "junction");
			// File symlinks do require the privilege on Windows; skip just this
			// assertion there when the shell is not elevated (CI runners are).
			let directLinkPlanted = true;
			try {
				symlinkSync(join(secretDir, "secret.txt"), join(root, "direct-link.txt"));
			} catch (err) {
				if (process.platform === "win32" && (err as NodeJS.ErrnoException).code === "EPERM") {
					directLinkPlanted = false;
				} else {
					throw err;
				}
			}

			const viaDir = await api("/api/workspace/file?path=escape-link/secret.txt");
			expect(viaDir.status).toBe(404);
			if (directLinkPlanted) {
				const viaFile = await api("/api/workspace/file?path=direct-link.txt");
				expect(viaFile.status).toBe(404);
			}

			// A *dangling* symlink (target missing) must not let write endpoints
			// create the target outside the workspace either. Same Windows
			// privilege caveat as the file symlink above.
			let danglingLinkPlanted = true;
			try {
				symlinkSync(join(secretDir, "missing.txt"), join(root, "dangling-link.txt"));
			} catch (err) {
				if (process.platform === "win32" && (err as NodeJS.ErrnoException).code === "EPERM") {
					danglingLinkPlanted = false;
				} else {
					throw err;
				}
			}
			if (danglingLinkPlanted) {
				const writeViaDangling = await fetch(`http://127.0.0.1:${port}/api/workspace/upload`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ files: [{ path: "dangling-link.txt", dataBase64: Buffer.from("pwned").toString("base64") }] }),
				});
				expect(writeViaDangling.status).toBe(201);
				const writeBody = (await writeViaDangling.json()) as { uploaded: unknown[] };
				expect(writeBody.uploaded).toHaveLength(0);
				expect(existsSync(join(secretDir, "missing.txt"))).toBe(false);
			}

			// Positive control: a genuine file inside the root stays readable.
			writeFileSync(join(root, "hello.txt"), "hello");
			const ok = await api("/api/workspace/file?path=hello.txt");
			expect(ok.status).toBe(200);
			const prefixed = await api("/api/workspace/file?path=.%2Fhello.txt");
			expect(prefixed.status).toBe(200);
			expect((await prefixed.json() as { path: string }).path).toBe("hello.txt");
		} finally {
			for (const name of planted) {
				rmSync(join(root, name), { recursive: true, force: true });
			}
			rmSync(secretDir, { recursive: true, force: true });
		}
	});

	it("DELETE /api/workspaces/tmp is rejected with 400", async () => {
		const res = await fetch(`http://127.0.0.1:${port}/api/workspaces/tmp`, { method: "DELETE" });
		expect(res.status).toBe(400);
	});

	it.each([
		["GET", "/api/definitely-not-a-route"],
		["POST", "/api/definitely-not-a-route"],
		["HEAD", "/api/definitely-not-a-route"],
		["GET", "/api/definitely-not-a-route?query=1"],
		["GET", "/api/jobs/unknown/deeper"],
		["GET", "/api/sessions/missing.jsonl/unknown"],
		["GET", "/api/skill-library-extra"],
		// Hono matches query-free paths (required for `?token=...` auth); probe an unknown subpath instead.
		["GET", "/api/jobs/unknown?query=1"],
		["GET", "/api"],
	])("unknown %s %s returns a JSON 404 (not the SPA index.html)", async (method, path) => {
		const res = await fetch(`http://127.0.0.1:${port}${path}`, { method });
		expect(res.status).toBe(404);
		expect(res.headers.get("content-type")).toContain("application/json");
		if (method !== "HEAD") expect(await res.json()).toEqual({ error: "Not found" });
	});

	it.each([
		["GET", "/api/sessions/%"],
		["PATCH", "/api/jobs/%GG"],
		["GET", "/api/skills/%E0%A4%A/content"],
		["PATCH", "/api/mcp/servers/%C3%28"],
		["GET", "/api/chat/status/%"],
		["GET", "/api/sessions/%/workspace"],
		["DELETE", "/api/workspaces/%F4%90%80%80"],
	])("%s %s rejects malformed URL encoding as JSON 400", async (method, path) => {
		const res = await fetch(`http://127.0.0.1:${port}${path}`, { method });
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: "Malformed URL encoding" });
		expect((await api("/health")).status).toBe(200);
	});

	it("missing hashed frontend assets return 404 instead of the SPA index", async () => {
		const res = await api("/assets/WorkspaceBrowser-definitely-missing.js");
		expect(res.status).toBe(404);
		expect(res.headers.get("content-type")).toContain("application/json");
	});

	it("chat: POST /api/chat 400 without prompt, stream 400 without fields, status 200 found:false", async () => {
		const noPrompt = await fetch(`http://127.0.0.1:${port}/api/chat`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({}),
		});
		expect(noPrompt.status).toBe(400);

		const noFields = await fetch(`http://127.0.0.1:${port}/api/chat/stream`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ prompt: "hi" }),
		});
		expect(noFields.status).toBe(400);

		const status = await api("/api/chat/status/no-such-session");
		expect(status.status).toBe(200);
		expect(await status.json()).toEqual({ found: false });

		const abort = await fetch(`http://127.0.0.1:${port}/api/chat/sess/turn/abort`, { method: "POST" });
		expect(abort.status).toBe(404);
	});

	it("POST with a malformed JSON body returns 400 (not 500)", async () => {
		const res = await fetch(`http://127.0.0.1:${port}/api/chat`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "not json{",
		});
		expect(res.status).toBe(400);
		expect(((await res.json()) as { error: string }).error).toContain("Invalid JSON");
	});

	it("POST with an oversized declared Content-Length returns 413 and survives to serve the next request", async () => {
		// Send headers only — the server must reject from the declared length
		// without consuming a single body byte. (issue #162: readBody had no cap)
		const { status, connection } = await new Promise<{ status: number; connection: string | undefined }>(
			(resolveReq, rejectReq) => {
				const req = httpRequest(
					{
						host: "127.0.0.1",
						port,
						path: "/api/chat",
						method: "POST",
						headers: {
							"Content-Type": "application/json",
							"Content-Length": String(33 * 1024 * 1024),
						},
					},
					(res) => {
						res.resume();
						res.on("end", () =>
							resolveReq({ status: res.statusCode ?? 0, connection: res.headers.connection }),
						);
					},
				);
				req.on("error", rejectReq);
				req.flushHeaders();
			},
		);
		expect(status).toBe(413);
		expect(connection).toBe("close");

		// The process must still be healthy after rejecting the oversized body.
		const res = await api("/health");
		expect(res.status).toBe(200);
	});

	it("upload endpoints honour the raised cap: 33 MB is accepted, 193 MB is rejected", async () => {
		// 33 MB exceeds the default 32 MB cap but is under the upload cap, so
		// the body is consumed and fails JSON parsing (400) rather than size
		// rejection (413).
		const accepted = await fetch(`http://127.0.0.1:${port}/api/skills/upload`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "a".repeat(33 * 1024 * 1024),
		});
		expect(accepted.status).toBe(400);

		// 193 MB exceeds even the upload cap — headers only, rejected early.
		const { status } = await new Promise<{ status: number }>((resolveReq, rejectReq) => {
			const req = httpRequest(
				{
					host: "127.0.0.1",
					port,
					path: "/api/skills/upload",
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						"Content-Length": String(193 * 1024 * 1024),
					},
				},
				(res) => {
					res.resume();
					res.on("end", () => resolveReq({ status: res.statusCode ?? 0 }));
				},
			);
			req.on("error", rejectReq);
			req.flushHeaders();
		});
		expect(status).toBe(413);
	});

	const seenRequestIds = new Set<string>();
	it.each([
		["/health", 200, 20],
		["/api/health", 200, 20],
		["/api/jobs", 200, 30],
		["/api/request-logging-missing?request-log-secret=do-not-log", 404, 30],
		["/assets/request-logging-missing.js", 404, 20],
		["/%ZZ", 400, 20],
	] as const)("correlates %s with exactly one access log at the expected level", async (path, statusCode, level) => {
		const res = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { "x-request-id": "client-supplied-id" } });
		expect(res.status).toBe(statusCode);
		const requestId = res.headers.get("x-request-id") ?? "";
		expect(requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		expect(seenRequestIds.has(requestId)).toBe(false);
		seenRequestIds.add(requestId);
		await res.arrayBuffer();
		await expect.poll(() => requestLogs(requestId).filter((entry) => entry.msg === "HTTP request")).toHaveLength(1);
		// A following completed request also lets the preceding normal close fire.
		await (await api("/health")).arrayBuffer();
		const logs = requestLogs(requestId);
		const access = logs.filter((entry) => entry.msg === "HTTP request");
		expect(access).toHaveLength(1);
		expect(access[0]).toMatchObject({
			level, method: "GET", path: path.split("?")[0], statusCode, requestId,
			durationMs: expect.any(Number), outcome: "finished",
		});
		expect(access[0].durationMs).toBeGreaterThanOrEqual(0);
		expect(JSON.stringify(logs)).not.toContain("request-log-secret");
		if (statusCode === 400) {
			expect(logs.filter((entry) => entry.msg === "unhandled error in HTTP handler")).toHaveLength(0);
		}
	});

	it("logs a synthetic response error at debug and still completes the response", async () => {
		const res = await fetch(`http://127.0.0.1:${port}/health`, { headers: { "x-test-response-error": "1" } });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: "ok" });
		const requestId = res.headers.get("x-request-id") ?? "";
		await expect.poll(() => requestLogs(requestId)).toHaveLength(2);
		expect(requestLogs(requestId)).toMatchObject([
			{ level: 20, requestId, msg: "HTTP response stream error", err: { message: "synthetic response error" } },
			{ level: 20, requestId, msg: "HTTP request", statusCode: 200, outcome: "finished" },
		]);
	});

	it("logs a disconnected SSE once, including after the server finishes the turn", async () => {
		const created = await fetch(`http://127.0.0.1:${port}/api/sessions`, { method: "POST", body: "{}" });
		expect(created.status).toBe(201);
		const { id: sessionId } = await created.json() as { id: string };
		const controller = new AbortController();
		const previousProviderRequests = providerRequests;
		let turnId: string | undefined;
		try {
			const res = await fetch(`http://127.0.0.1:${port}/api/chat/stream`, {
				method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
				body: JSON.stringify({ sessionId, clientRequestId: "request-logging-smoke", prompt: "Stay pending for the SSE disconnect test." }),
			});
			expect(res.status).toBe(200);
			expect(res.headers.get("content-type")).toBe("text/event-stream");
			const requestId = res.headers.get("x-request-id") ?? "";
			expect(requestId).not.toBe("");
			expect((await res.body!.getReader().read()).done).toBe(false);
			// Under full parallel test load, the first chat turn can take >1s from
			// /api/chat/stream queue entry to the mock provider request; align poll
			// timeouts with the 30s test budget instead of Vitest's 1000ms default.
			await expect.poll(() => providerRequests, { timeout: 10_000 }).toBeGreaterThan(previousProviderRequests);
			const state = await (await api(`/api/chat/status/${sessionId}`)).json() as { stream: { turnId: string } };
			turnId = state.stream.turnId;
			const accessLogs = () => requestLogs(requestId).filter((entry) => entry.msg === "HTTP request");
			// Downstream agent/LLM logs inherit requestId via AsyncLocalStorage while
			// the SSE access log itself is only emitted once the response closes.
			expect(requestLogs(requestId).some((entry) => entry.msg !== "HTTP request")).toBe(true);
			expect(accessLogs()).toHaveLength(0);
			controller.abort();
			await expect.poll(() => accessLogs(), { timeout: 5_000 }).toHaveLength(1);
			expect(accessLogs()[0]).toMatchObject({
				level: 30, method: "POST", path: "/api/chat/stream", statusCode: 200, requestId,
				durationMs: expect.any(Number), outcome: "disconnected", msg: "HTTP request",
			});
			const stopped = await fetch(`http://127.0.0.1:${port}/api/chat/${sessionId}/${turnId}/abort`, { method: "POST" });
			expect(stopped.status).toBe(202);
			await stopped.arrayBuffer();
			expect(accessLogs()).toHaveLength(1);
		} finally {
			controller.abort();
			if (turnId) await fetch(`http://127.0.0.1:${port}/api/chat/${sessionId}/${turnId}/abort`, { method: "POST" });
		}
	}, 30_000);
});

it("roundtrips and clears optional per-model effort without changing the original reasoning flag", async () => {
 const original = JSON.parse(readFileSync(join(home, "config", "config.json"), "utf-8"));
 const provider = original.providers.dummy;
 const save = (thinkingLevel: unknown, extra = {}) => fetch(`http://127.0.0.1:${port}/api/settings/providers`, {
  method: "PUT", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ providerId: "dummy", ...provider, preserveApiKey: true, models: [{ ...provider.models[0], thinkingLevel, ...extra }], makeDefault: false }),
 });
 try {
  const saved = await save("low");
  expect(saved.status).toBe(200);
  const settings = await saved.json() as any;
  expect(settings.configuredModels.find((m: any) => m.id === "dummy-model").thinkingLevel).toBe("low");
  expect(settings.providers.dummy.models[0].reasoning).toBe(provider.models[0].reasoning);
  expect(JSON.parse(readFileSync(join(home, "config", "config.json"), "utf-8")).providers.dummy.models[0].thinkingLevel).toBe("low");
  const invalid = await save("none");
  expect(invalid.status).toBe(400);
  const cleared = await save(undefined);
  expect(cleared.status).toBe(200);
  const clearedSettings = await cleared.json() as any;
  expect(clearedSettings.providers.dummy.models[0]).not.toHaveProperty("thinkingLevel");
 } finally {
  await save(undefined);
 }
});

it("hot-reloads bridge channels, live bridge token, and unregisters disabled channels", async () => {
	const putChannels = (body: unknown) => fetch(`http://127.0.0.1:${port}/api/settings/channels`, {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
	try {
		const enabledRes = await putChannels({
			bridge: { token: "live-bridge-token-1" },
			channels: { qq: { enabled: true, mode: "bridge", sidecarBaseUrl: "http://127.0.0.1:19999" } },
		});
		expect(enabledRes.status).toBe(200);

		const listAfterEnable = await (await api("/api/channels")).json() as Array<{ name: string; mode: string }>;
		expect(listAfterEnable).toContainEqual(expect.objectContaining({ name: "qq", mode: "bridge" }));

		// Wrong token rejected; newly configured live token passes auth.
		const badAuth = await fetch(`http://127.0.0.1:${port}/api/bridge/messages`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: "Bearer stale-token" },
			body: JSON.stringify({ channel: "qq", messageId: "m-bad", chatId: "c1", text: "" }),
		});
		expect(badAuth.status).toBe(401);

		const goodAuth = await fetch(`http://127.0.0.1:${port}/api/bridge/messages`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: "Bearer live-bridge-token-1" },
			body: JSON.stringify({ channel: "qq", messageId: "m-ok", chatId: "c1", text: "   " }),
		});
		expect(goodAuth.status).toBe(200);

		// Disabling qq must unregister it from ChannelRegistry immediately.
		const disabledRes = await putChannels({
			channels: { qq: { enabled: false, mode: "bridge", sidecarBaseUrl: "http://127.0.0.1:19999" } },
		});
		expect(disabledRes.status).toBe(200);
		const listAfterDisable = await (await api("/api/channels")).json() as Array<{ name: string }>;
		expect(listAfterDisable.some((c) => c.name === "qq")).toBe(false);
	} finally {
		await putChannels({ channels: { qq: { enabled: false } } });
	}
});

it("eagerly bootstraps on listen when INNO_EAGER_BOOT=1 and exits cleanly on SIGTERM", async () => {
	const eagerHome = mkdtempSync(join(tmpdir(), "inno-eager-home-"));
	const eagerPort = await getFreePort();
	mkdirSync(join(eagerHome, "config"), { recursive: true });
	writeFileSync(join(eagerHome, "config", "config.json"), JSON.stringify({ providers: {} }), "utf-8");

	const eagerChild = spawn(process.execPath, [
		"--import", "tsx",
		SERVER_ENTRY,
		"--home", eagerHome,
		"--data-dir", join(eagerHome, "data"),
		"--workspace", eagerHome,
		"--port", String(eagerPort),
	], {
		cwd: REPO_ROOT,
		env: { ...process.env, INNO_EAGER_BOOT: "1", INNO_DESKTOP: "1" },
		stdio: ["ignore", "pipe", "pipe"],
	});

	try {
		// Poll /health ONLY (never hit /api/*) — eager boot must still bootstrap stores on its own.
		await expect.poll(async () => {
			try {
				const res = await fetch(`http://127.0.0.1:${eagerPort}/health`);
				return res.ok;
			} catch {
				return false;
			}
		}, { timeout: 15_000 }).toBe(true);

		await expect.poll(() => existsSync(join(eagerHome, "data", "jobs")), { timeout: 15_000 }).toBe(true);

		const exitCode = await new Promise<number | null>((resolveExit) => {
			eagerChild.once("exit", (code) => resolveExit(code));
			eagerChild.kill("SIGTERM");
		});
		expect(exitCode).toBe(0);
	} finally {
		if (eagerChild.exitCode === null) eagerChild.kill("SIGKILL");
		rmSync(eagerHome, { recursive: true, force: true });
	}
}, 30_000);

it("binds 127.0.0.1 by default, enforces Origin/Host on HTTP and terminal WS, and allows Host-preserving dev proxy requests", async () => {
	// 1. Default bind must be loopback and logged with the real bound address.
	await expect.poll(
		() => allLogs().some((entry) => entry.host === "127.0.0.1" && entry.port === port && entry.msg === `[inno-server] listening on http://127.0.0.1:${port}`),
		{ timeout: 5_000 },
	).toBe(true);

	const rawHttp = (path: string, headers: Record<string, string>): Promise<number> => new Promise((resolveStatus, reject) => {
		const req = httpRequest({ host: "127.0.0.1", port, path, method: "GET", headers }, (res) => {
			res.resume();
			resolveStatus(res.statusCode ?? 0);
		});
		req.on("error", reject);
		req.end();
	});

	// 2. Cross-origin and DNS-rebinding Host headers must be rejected with 403.
	expect(await rawHttp("/api/sessions", { Host: `127.0.0.1:${port}`, Origin: "https://evil.example" })).toBe(403);
	expect(await rawHttp("/api/sessions", { Host: `evil.example:${port}`, Origin: `http://evil.example:${port}` })).toBe(403);
	expect(await rawHttp("/api/sessions", { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` })).toBe(200);

	// 3. Vite dev proxy path (no changeOrigin): preserves Host: localhost:5173 + Origin: http://localhost:5173.
	const proxyServer = createHttpServer((clientReq, clientRes) => {
		const upstream = httpRequest({
			host: "127.0.0.1",
			port,
			path: clientReq.url,
			method: clientReq.method,
			headers: clientReq.headers,
		}, (upRes) => {
			clientRes.writeHead(upRes.statusCode ?? 500, upRes.headers);
			upRes.pipe(clientRes);
		});
		upstream.on("error", (err) => {
			clientRes.writeHead(502);
			clientRes.end(err.message);
		});
		clientReq.pipe(upstream);
	});
	await new Promise<void>((resolveReady) => proxyServer.listen(0, "127.0.0.1", resolveReady));
	const proxyPort = (proxyServer.address() as AddressInfo).port;
	try {
		const proxiedStatus = await new Promise<number>((resolveStatus, reject) => {
			const req = httpRequest({
				host: "127.0.0.1",
				port: proxyPort,
				path: "/api/sessions",
				method: "GET",
				headers: { Host: `localhost:${proxyPort}`, Origin: `http://localhost:${proxyPort}` },
			}, (res) => {
				res.resume();
				resolveStatus(res.statusCode ?? 0);
			});
			req.on("error", reject);
			req.end();
		});
		expect(proxiedStatus).toBe(200);
	} finally {
		proxyServer.closeAllConnections();
		await new Promise<void>((resolveDone) => proxyServer.close(() => resolveDone()));
	}

	// 4. Terminal WebSocket upgrade rejects cross-origin/DNS-rebinding with 403 and upgrades same-origin with 101.
	const sessionRes = await fetch(`http://127.0.0.1:${port}/api/sessions`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({}),
	});
	expect(sessionRes.status).toBe(201);
	const { id: sessionId } = await sessionRes.json() as { id: string };

	const termRes = await fetch(`http://127.0.0.1:${port}/api/terminal/sessions`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ sessionId }),
	});
	expect(termRes.status).toBe(201);
	const { id: terminalId } = await termRes.json() as { id: string };

	const wsUpgrade = (headers: Record<string, string>): Promise<number> => new Promise((resolveStatus, reject) => {
		const req = httpRequest({
			host: "127.0.0.1",
			port,
			path: `/api/terminal/sessions/${terminalId}/ws`,
			headers: {
				Connection: "Upgrade",
				Upgrade: "websocket",
				"Sec-WebSocket-Version": "13",
				"Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
				...headers,
			},
		});
		req.on("response", (res) => {
			res.resume();
			resolveStatus(res.statusCode ?? 0);
		});
		req.on("upgrade", (_res, socket) => {
			socket.destroy();
			resolveStatus(101);
		});
		req.on("error", reject);
		req.end();
	});

	try {
		expect(await wsUpgrade({ Host: `127.0.0.1:${port}`, Origin: "https://evil.example" })).toBe(403);
		expect(await wsUpgrade({ Host: `evil.example:${port}`, Origin: `http://evil.example:${port}` })).toBe(403);
		expect(await wsUpgrade({ Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` })).toBe(101);
	} finally {
		await fetch(`http://127.0.0.1:${port}/api/terminal/sessions/${terminalId}/close`, { method: "POST" });
	}
}, 30_000);
