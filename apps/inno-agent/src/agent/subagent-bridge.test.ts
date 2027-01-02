import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	capSubagentPayload,
	collectStoppableTopLevelRunIds,
	parseSubagentStatusText,
	sanitizeSubagentPayload,
	scrubEmbeddedHostPaths,
	SubagentHostBridge,
} from "./subagent-bridge.js";
import type { SubagentEventBus } from "./extensions/bundled-plugins.js";
import { isGuardedSubagentTool, SUBAGENT_READONLY_TOOLS } from "../shared/subagent-tools.js";

function createMockEventBus(): SubagentEventBus & { listenerCount: (ch: string) => number } {
	const map = new Map<string, Set<(data: unknown) => void>>();
	return {
		on(channel, handler) {
			let set = map.get(channel);
			if (!set) {
				set = new Set();
				map.set(channel, set);
			}
			set.add(handler);
			return () => {
				map.get(channel)?.delete(handler);
			};
		},
		emit(channel, data) {
			for (const fn of [...(map.get(channel) ?? [])]) fn(data);
		},
		listenerCount(ch) {
			return map.get(ch)?.size ?? 0;
		},
	};
}

describe("subagent-tools classification", () => {
	it("guards dispatch/control tools while keeping read-only inspection tools open", () => {
		expect(SUBAGENT_READONLY_TOOLS.has("subagent_agents")).toBe(true);
		expect(SUBAGENT_READONLY_TOOLS.has("subagent_status")).toBe(true);
		expect(isGuardedSubagentTool("subagent_agents")).toBe(false);
		expect(isGuardedSubagentTool("subagent_status")).toBe(false);
		for (const tool of [
			"subagent",
			"subagent_workflow",
			"subagent_resume",
			"subagent_steer",
			"subagent_stop",
			"subagent_wait",
			"subagent_reply",
			"subagent_schedule",
			"subagent_worktree",
			"subagent_agent_edit",
		]) {
			expect(isGuardedSubagentTool(tool), tool).toBe(true);
		}
	});
});

describe("SubagentHostBridge", () => {
	it("rejects disallowed RPC methods such as spawn and manage", async () => {
		const bus = createMockEventBus();
		const bridge = new SubagentHostBridge({ getSessionId: () => "s1", onEvent: vi.fn() });
		bridge.attach(bus);

		const spawnRes = await bridge.callRpc("spawn" as never, {});
		expect(spawnRes.ok).toBe(false);
		if (!spawnRes.ok) expect(spawnRes.error.code).toBe("method_not_allowed");

		const manageRes = await bridge.callRpc("manage" as never, {});
		expect(manageRes.ok).toBe(false);
		if (!manageRes.ok) expect(manageRes.error.code).toBe("method_not_allowed");
		bridge.detach();
	});

	it("forwards sanitized events and correlates RPC replies while cleaning up listeners", async () => {
		const bus = createMockEventBus();
		const onEvent = vi.fn();
		const bridge = new SubagentHostBridge({ getSessionId: () => "sess-1", onEvent });
		bridge.attach(bus);

		bus.emit("subagent:child-status", {
			runId: "r1",
			childId: "c1",
			agent: "scout",
			status: "started",
			asyncDir: "/secret/host/path",
		});
		expect(onEvent).toHaveBeenCalledWith(
			"sess-1",
			"child_status",
			expect.objectContaining({ runId: "r1", childId: "c1", agent: "scout", status: "started" }),
		);
		expect(onEvent.mock.calls[0]?.[2]).not.toHaveProperty("asyncDir");

		bus.on("subagents:rpc:v1:request", (raw) => {
			const req = raw as { requestId: string };
			bus.emit(`subagents:rpc:v1:reply:${req.requestId}`, {
				version: 1,
				requestId: req.requestId,
				success: true,
				data: {
					text: "ok",
					asyncDir: "/tmp/leak",
					sessionFile: "/tmp/leak.jsonl",
				},
			});
		});

		const res = await bridge.callRpc("status", {});
		expect(res.ok).toBe(true);
		if (res.ok) {
			expect(res.data).toEqual({ text: "ok" });
		}
		bridge.detach();
		expect(bus.listenerCount("subagent:child-status")).toBe(0);
	});

	it("cleans up pending listener on timeout", async () => {
		vi.useFakeTimers();
		const bus = createMockEventBus();
		const bridge = new SubagentHostBridge({ getSessionId: () => "s1", onEvent: vi.fn() });
		bridge.attach(bus);

		const promise = bridge.callRpc("status", {}, 50);
		vi.advanceTimersByTime(60);
		const res = await promise;
		expect(res.ok).toBe(false);
		if (!res.ok) expect(res.error.code).toBe("timeout");
		vi.useRealTimers();
		bridge.detach();
	});
});

describe("payload sanitization and budget capping", () => {
	it("strips filesystem path keys and enforces byte budget", () => {
		const cleaned = sanitizeSubagentPayload({
			runId: "r1",
			cwd: "/abs/cwd",
			sessionFile: "/abs/file.jsonl",
			nested: { asyncDir: "/abs/async", keep: "yes" },
		});
		expect(cleaned).toEqual({ runId: "r1", nested: { keep: "yes" } });

		const oversized = capSubagentPayload({ text: "x".repeat(80_000), runId: "r1" }, 4_096);
		expect(oversized.truncated).toBe(true);
		expect((oversized.data as { truncated?: boolean }).truncated).toBe(true);

		const withEntries = capSubagentPayload({
			runId: "r2",
			text: "x".repeat(20_000),
			entries: [
				{ role: "assistant", text: "first step" },
				{ role: "assistant", text: "latest step" },
			],
		}, 4_096);
		expect(withEntries.truncated).toBe(true);
		const capped = withEntries.data as { entries?: Array<{ text: string }> };
		expect(capped.entries?.at(-1)?.text).toBe("latest step");
		expect(Buffer.byteLength(JSON.stringify(withEntries.data), "utf8")).toBeLessThanOrEqual(4_096);
	});

	it("parses structured metadata and scrubs embedded /Users and /var/folders paths", () => {
		const meta = parseSubagentStatusText([
			"State: complete",
			"Mode: single [fresh]",
			"Step: 0 (scout: workspace-recon) [fresh] | complete | active 1m ago | 4 turns | 5 tools | 5.5k tok | deepseek/deepseek-flash · thinking low",
			"  Session: /Users/alice/.inno-agent/data/sessions/s1/run-0/session.jsonl",
		].join("\n"));
		expect(meta).toMatchObject({
			state: "complete",
			mode: "single",
			context: "fresh",
			agent: "scout",
			label: "workspace-recon",
			turns: 4,
			toolCount: 5,
			tokensText: "5.5k tok",
			model: "deepseek/deepseek-flash",
			thinking: "low",
		});
		expect(scrubEmbeddedHostPaths("cd /Users/alice/Documents/.tmp && ls /var/folders/xx/yy/pi")).toBe("cd ~/Documents/.tmp && ls <tmp>");
	});

	it("normalizes 'No run matches' status replies to stopped notFound without leaking CLI diagnostics", async () => {
		const bus = createMockEventBus();
		const bridge = new SubagentHostBridge({ getSessionId: () => "sess-1", onEvent: vi.fn() });
		bridge.attach(bus);

		bus.on("subagents:rpc:v1:request", (raw) => {
			const req = raw as { requestId: string };
			bus.emit(`subagents:rpc:v1:reply:${req.requestId}`, {
				version: 1,
				requestId: req.requestId,
				success: true,
				data: {
					text: "Transcript target: run call_00_abc · child 0 No run matches 'call_00_abc' as an id or prefix. No active top-level async runs were found in this session.",
					details: { mode: "single", results: [] },
				},
			});
		});

		const res = await bridge.callRpc("status", { id: "call_00_abc", view: "transcript", lines: 120 });
		expect(res.ok).toBe(true);
		if (res.ok) {
			const data = res.data as Record<string, unknown>;
			expect(data.state).toBe("stopped");
			expect(data.notFound).toBe(true);
			expect(data.text).toBe("");
			expect(String(data.error)).not.toContain("Transcript target");
		}
		bridge.detach();
	});

	it("recovers persisted foreground session transcripts on RPC 'No run matches' errors", async () => {
		const root = await mkdtemp(path.join(os.tmpdir(), "sa-fg-"));
		try {
			const sessionId = "01a2ca8c-e9c3-7305-a424-d63fee5c6e47";
			const runId = "110ac774-d9f5-47a6-b92d-43b6ee15e79b";
			const runDir = path.join(root, `2026-12-31T05-22-42-243Z_${sessionId}`, runId, "run-0");
			const artifactsDir = path.join(root, "subagent-artifacts");
			await mkdir(runDir, { recursive: true });
			await mkdir(artifactsDir, { recursive: true });
			await writeFile(
				path.join(runDir, "session.jsonl"),
				[
					JSON.stringify({ role: "user", content: "Inspect workspace" }),
					JSON.stringify({ role: "assistant", content: [{ type: "toolCall", name: "bash", arguments: { command: "ls -la /Users/alice/.tmp" } }] }),
					JSON.stringify({ role: "assistant", content: [{ type: "text", text: "Done inspecting." }] }),
				].join("\n"),
				"utf8",
			);
			await writeFile(
				path.join(artifactsDir, `${runId}_scout_0_meta.json`),
				JSON.stringify({
					runId,
					agent: "scout",
					exitCode: 0,
					model: "deepseek/deepseek-flash:low",
					durationMs: 15515,
					toolCount: 8,
					usage: { input: 6834, output: 3109, turns: 6 },
				}),
				"utf8",
			);

			const bus = createMockEventBus();
			const bridge = new SubagentHostBridge({
				getSessionId: () => sessionId,
				getAllowedSessionRoots: () => [root],
				onEvent: vi.fn(),
			});
			bridge.attach(bus);

			bus.on("subagents:rpc:v1:request", (raw) => {
				const req = raw as { requestId: string };
				bus.emit(`subagents:rpc:v1:reply:${req.requestId}`, {
					version: 1,
					requestId: req.requestId,
					success: false,
					error: {
						code: "tool_error",
						message: `Transcript target: run ${runId} · child 0 No run matches '${runId}' as an id or prefix.`,
					},
				});
			});

			const res = await bridge.callRpc("status", { id: runId, view: "transcript", lines: 120 });
			expect(res.ok).toBe(true);
			if (res.ok) {
				const data = res.data as Record<string, unknown>;
				expect(data.state).toBe("completed");
				expect(data.agent).toBe("scout");
				expect(data.model).toBe("deepseek/deepseek-flash");
				expect(data.thinking).toBe("low");
				expect(data.turns).toBe(6);
				expect(data.toolCount).toBe(8);
				expect(data.tokensText).toBe("9.9k tok");
				expect(data.durationMs).toBe(15515);
				expect(data.task).toBe("Inspect workspace");
				expect(data.finalOutput).toBe("Done inspecting.");
				expect(JSON.stringify(data.entries)).not.toContain("/Users/alice");
			}
			bridge.detach();
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	it("collects only stoppable top-level async run IDs and excludes paused/completed/nested runs", () => {
		const ids = collectStoppableTopLevelRunIds({
			asyncSnapshot: {
				runs: [
					{
						id: "workflow-1",
						state: "running",
						children: [
							{ id: "child-run-1", kind: "subagent", state: "running" },
							{ id: "task-2", kind: "step", state: "running" },
						],
					},
					{ id: "child-run-1", state: "running" },
					{ id: "queued-run-2", state: "queued" },
					{ id: "paused-run-3", state: "paused" },
					{ id: "done-run-4", state: "complete" },
					{ id: "stopping-run-5", state: "stopping" },
					// Orphaned running child whose parent workflow is already complete must still be stopped.
					{
						id: "finished-wf",
						state: "complete",
						children: [{ id: "orphan-run-6", kind: "subagent", state: "running" }],
					},
					{ id: "orphan-run-6", state: "running" },
				],
			},
		});
		expect(ids).toEqual(["workflow-1", "queued-run-2", "orphan-run-6"]);
	});

	it("stops all active top-level runs via RPC and tolerates partial stop failures", async () => {
		const bus = createMockEventBus();
		const bridge = new SubagentHostBridge({ getSessionId: () => "sess-1", onEvent: vi.fn() });
		bridge.attach(bus);

		const stopCalls: string[] = [];
		bus.on("subagents:rpc:v1:request", (raw) => {
			const req = raw as { requestId: string; method: string; params?: { id?: string } };
			if (req.method === "status") {
				bus.emit(`subagents:rpc:v1:reply:${req.requestId}`, {
					version: 1,
					requestId: req.requestId,
					success: true,
					data: {
						asyncSnapshot: {
							runs: [
								{ id: "workflow-live", state: "running", children: [{ id: "nested-child", state: "running" }] },
								{ id: "nested-child", state: "running" },
								{ id: "single-live", state: "queued" },
								{ id: "paused-keep", state: "paused" },
							],
						},
					},
				});
				return;
			}
			if (req.method === "stop" && req.params?.id) {
				stopCalls.push(req.params.id);
				const ok = req.params.id !== "single-live";
				bus.emit(`subagents:rpc:v1:reply:${req.requestId}`, ok
					? { version: 1, requestId: req.requestId, success: true, data: { state: "stopping" } }
					: { version: 1, requestId: req.requestId, success: false, error: { code: "invalid_state", message: "already finished" } });
			}
		});

		const stopped = await bridge.stopActiveRuns(500);
		expect(stopCalls.sort()).toEqual(["single-live", "workflow-live"]);
		expect(stopped).toBe(1);
		bridge.detach();
		expect(await bridge.stopActiveRuns(500)).toBe(0);
	});
});
