import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetAgentExecutor, setAgentExecutor, type AgentExecutor } from "../../agent/executor.js";
import type { ConfigStore } from "../config-store.js";
import { SubagentEventHub } from "../subagent-event-hub.js";
import { registerSubagentsRoutes } from "./subagents.js";

const tempDirs: string[] = [];
afterEach(async () => {
	resetAgentExecutor();
	while (tempDirs.length > 0) {
		await rm(tempDirs.pop()!, { recursive: true, force: true });
	}
});

function createTestApp(opts: {
	enabled?: boolean;
	rpc?: AgentExecutor["callSubagentRpc"];
	sessionDir?: string;
	sessionFileFromId?: (dir: string, id: string) => Promise<string | null>;
	asyncRunsRoot?: string;
}) {
	const app = new Hono<{ Variables: { ensureAgentReady?: () => Promise<void> } }>();
	app.use("*", async (c, next) => {
		c.set("ensureAgentReady", async () => {});
		await next();
	});
	const eventHub = new SubagentEventHub();
	const configStore = {
		get: () => ({ subagents: { enabled: opts.enabled ?? true } }),
	} as unknown as ConfigStore;

	setAgentExecutor({
		mode: "worker-pool",
		callSubagentRpc: opts.rpc,
	} as unknown as AgentExecutor);

	registerSubagentsRoutes(app as never, {
		sessionDir: opts.sessionDir ?? "/sessions",
		configStore,
		eventHub,
		sessionFileFromId: opts.sessionFileFromId ?? (async (_dir, id) => (id === "s1" ? "/sessions/s1.jsonl" : null)),
		asyncRunsRoot: opts.asyncRunsRoot,
	});
	return { app, eventHub };
}

describe("subagents routes", () => {
	it("returns enabled=false when subagents feature flag is off", async () => {
		const { app } = createTestApp({ enabled: false });
		const res = await app.request("/api/subagents/s1");
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ enabled: false, ready: false });
		resetAgentExecutor();
	});

	it("rejects invalid ids and missing sessions cleanly", async () => {
		const { app } = createTestApp({ enabled: true, rpc: vi.fn() });
		expect((await app.request("/api/subagents/bad%20id")).status).toBe(400);
		expect((await app.request("/api/subagents/missing")).status).toBe(404);
		expect((await app.request("/api/subagents/s1/runs/bad%2Fid")).status).toBe(400);
		resetAgentExecutor();
	});

	it("maps foreign_session RPC error to 403 and forwards stop/steer params", async () => {
		const rpc = vi.fn()
			.mockResolvedValueOnce({ ok: false, error: { code: "foreign_session", message: "Forbidden" } })
			.mockResolvedValueOnce({ ok: true, data: { state: "stopping" } })
			.mockResolvedValueOnce({ ok: true, data: { deliveryStatus: "delivered" } });
		const { app } = createTestApp({ enabled: true, rpc });

		const detailRes = await app.request("/api/subagents/s1/runs/r1");
		expect(detailRes.status).toBe(403);

		const stopRes = await app.request("/api/subagents/s1/runs/r1/stop", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ childId: "c1" }),
		});
		expect(stopRes.status).toBe(200);
		expect(rpc).toHaveBeenNthCalledWith(2, "s1", "/sessions/s1.jsonl", "stop", { id: "r1", childId: "c1" });

		const steerRes = await app.request("/api/subagents/s1/runs/r1/steer", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ message: "Focus on auth", mode: "follow_up", index: 1 }),
		});
		expect(steerRes.status).toBe(200);
		expect(rpc).toHaveBeenNthCalledWith(3, "s1", "/sessions/s1.jsonl", "steer", {
			id: "r1",
			message: "Focus on auth",
			mode: "follow_up",
			index: 1,
		});
		resetAgentExecutor();
	});

	it("rejects empty or oversized steer messages", async () => {
		const rpc = vi.fn();
		const { app } = createTestApp({ enabled: true, rpc });
		const emptyRes = await app.request("/api/subagents/s1/runs/r1/steer", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ message: "   " }),
		});
		expect(emptyRes.status).toBe(400);

		const bigRes = await app.request("/api/subagents/s1/runs/r1/steer", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ message: "a".repeat(2_001) }),
		});
		expect(bigRes.status).toBe(400);
		expect(rpc).not.toHaveBeenCalled();
	});

	it("backfills terminal workflow runs from status.json when wait was aborted or RPC dropped them", async () => {
		const root = await mkdtemp(path.join(os.tmpdir(), "inno-subagent-backfill-"));
		tempDirs.push(root);
		const sessionDir = path.join(root, "sessions");
		const asyncRunsRoot = path.join(root, "async-runs");
		const outsideDir = path.join(root, "outside");
		await Promise.all([mkdir(sessionDir), mkdir(asyncRunsRoot), mkdir(outsideDir)]);

		const sessionPath = path.join(sessionDir, "s1.jsonl");
		const workflowId = "477d8b1c-6989-4a09-b53a-40fd4221729f";
		const staleId = "11111111-2222-4333-8444-555555555555";
		const foreignId = "99999999-2222-4333-8444-555555555555";
		const runningId = "aaaaaaaa-2222-4333-8444-555555555555";
		const linkedId = "bbbbbbbb-2222-4333-8444-555555555555";

		await writeFile(sessionPath, [
			JSON.stringify({ message: { role: "toolResult", toolName: "subagent", details: { asyncId: workflowId, mode: "workflow" } } }),
			JSON.stringify({ message: { role: "toolResult", toolName: "subagent_wait", isError: true, details: {} } }),
			JSON.stringify({ message: { role: "toolResult", toolName: "subagent", details: { asyncId: foreignId } } }),
			JSON.stringify({ message: { role: "toolResult", toolName: "subagent", details: { asyncId: runningId } } }),
			JSON.stringify({ message: { role: "toolResult", toolName: "subagent", details: { asyncId: linkedId } } }),
		].join("\n"));

		const writeStatus = async (runId: string, payload: Record<string, unknown>) => {
			const dir = path.join(asyncRunsRoot, runId);
			await mkdir(dir, { recursive: true });
			await writeFile(path.join(dir, "status.json"), JSON.stringify(payload));
		};

		await writeStatus(workflowId, {
			runId: workflowId,
			sessionId: sessionPath,
			cwd: "/Users/secret/project",
			mode: "workflow",
			state: "complete",
			startedAt: 1000,
			endedAt: 23101,
			turnCount: 20,
			totalTokens: { input: 100, output: 50, total: 150 },
			steps: [
				{ workflowKey: "task-1", runId: "1a364c7a-6a70-4b31-9f64-1afc8fbcc5f4", agent: "scout", label: "md-scout", status: "completed", durationMs: 22101, turnCount: 11, sessionFile: "/Users/secret/session.jsonl" },
				{ workflowKey: "task-2", runId: "6fec877e-c6ba-4fce-a93a-90909a5f5ca9", agent: "scout", label: "py-scout", status: "failed", error: "Read failed at /Users/secret/file.py", durationMs: 10582 },
				{ workflowKey: "task-3", runId: "db663982-b044-4b4b-95f7-08e89283d0ea", agent: "scout", label: "doc-scout", status: "stopped", durationMs: 10596 },
			],
		});
		await writeStatus(staleId, {
			runId: staleId,
			sessionId: sessionPath,
			mode: "single",
			state: "complete",
			startedAt: 500,
			endedAt: 1500,
			steps: [{ agent: "scout", label: "stale-scout", status: "complete" }],
		});
		await writeStatus(foreignId, {
			runId: foreignId,
			sessionId: path.join(sessionDir, "other-session.jsonl"),
			mode: "single",
			state: "complete",
		});
		await writeStatus(runningId, {
			runId: runningId,
			sessionId: sessionPath,
			mode: "single",
			state: "running",
		});
		await writeFile(path.join(outsideDir, "status.json"), JSON.stringify({
			runId: linkedId,
			sessionId: sessionPath,
			mode: "single",
			state: "complete",
		}));
		await symlink(outsideDir, path.join(asyncRunsRoot, linkedId));

		const rpc = vi.fn().mockResolvedValue({
			ok: true,
			data: {
				fleet: { entries: [], totalActive: 0, omitted: 0 },
				asyncSnapshot: {
					runs: [{ id: staleId, state: "running", children: [{ id: "step:0", state: "running" }] }],
				},
			},
		});
		const { app } = createTestApp({
			enabled: true,
			rpc,
			sessionDir,
			asyncRunsRoot,
			sessionFileFromId: async (_dir, id) => (id === "s1" ? sessionPath : null),
		});

		const res = await app.request("/api/subagents/s1");
		expect(res.status).toBe(200);
		const body = await res.json() as {
			asyncSnapshot: { runs: Array<Record<string, unknown>> };
			terminalCompletions?: Array<Record<string, unknown>>;
		};
		const serialized = JSON.stringify(body);
		expect(serialized).not.toContain("/Users/secret");

		// Only the existing in-flight entry stays in live `asyncSnapshot.runs` (upgraded in place).
		expect(body.asyncSnapshot.runs).toHaveLength(1);
		expect(body.asyncSnapshot.runs[0]).toMatchObject({ id: staleId, state: "completed", status: "completed" });
		// Historical completed runs arrive via `terminalCompletions` with per-step outcomes.
		expect(body.terminalCompletions).toEqual(expect.arrayContaining([
			{ runId: staleId, state: "completed", results: [{ state: "completed" }] },
			{
				runId: workflowId,
				state: "completed",
				results: [{ state: "completed" }, { state: "failed" }, { state: "stopped" }],
			},
		]));
		expect(serialized).not.toContain(foreignId);
		expect(serialized).not.toContain(runningId);
		expect(serialized).not.toContain(linkedId);
	});
});
