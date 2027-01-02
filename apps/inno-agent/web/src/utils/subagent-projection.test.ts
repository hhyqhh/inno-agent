import { describe, expect, it } from "vitest";
import {
	applyLiveOverviewToGroup,
	buildSubagentRunGroupFromTool,
	compactSubagentToolPayload,
	deriveSubagentPillSummary,
	formatSubagentDuration,
	isRealSubagentRunId,
} from "./subagent-projection.js";

describe("subagent-projection", () => {
	it("links a timeline child to the same live run as its directory entry, never guessing between duplicate labels", () => {
		const group = buildSubagentRunGroupFromTool({
			toolCallId: "tc-1", toolName: "subagent", args: { agent: "worker", label: "Preview" },
		}, true)!;
		const run = { id: "actual", state: "running", children: [{ id: "step:0", kind: "step", label: "Preview", agent: "worker" }] };
		const overview = { ready: true, enabled: true, fleet: null, asyncSnapshot: { runs: [run] } };
		expect(applyLiveOverviewToGroup(group, overview).children[0]).toMatchObject({ runId: "actual", childId: "step:0" });
		overview.asyncSnapshot.runs.push({ ...run, id: "another" });
		expect(applyLiveOverviewToGroup(group, overview).children[0].runId).toBeUndefined();
	});

	it("uses the parent run for workflow step tabs and preserves sibling IDs and durations", () => {
		const result = deriveSubagentPillSummary({
			messages: [], activeTools: [], completedTools: [],
			overview: { ready: true, enabled: true, fleet: null, asyncSnapshot: { runs: [{
				id: "workflow", kind: "workflow", children: [
					{ id: "review", kind: "step", agent: "worker", state: "complete", startedAt: 1000, endedAt: 4000 },
					{ id: "write", kind: "step", agent: "worker", state: "running" },
				],
			}] } },
		});
		expect(result.groups[0].children[0]).toMatchObject({ runId: "workflow", childId: "review", durationMs: 3000 });
		expect(result.groups[0].children[1]).toMatchObject({ runId: "workflow", childId: "write" });
	});

	it("classifies parallel fan-out, chain, and multi-phase workflows accurately despite pi-subagents mode=workflow", () => {
		const parallelFromResource = buildSubagentRunGroupFromTool({
			toolCallId: "tc-p",
			toolName: "subagent",
			args: { tasks: [{ agent: "scout", label: "A" }, { agent: "scout", label: "B" }] },
			result: {
				details: {
					runId: "run-p",
					mode: "workflow",
					workflow: { resource: { kind: "workflow", name: "parallel" } },
				},
			},
		}, false);
		expect(parallelFromResource?.mode).toBe("parallel");

		const compactedParallel = compactSubagentToolPayload({
			details: { mode: "workflow", runId: "run-p", workflow: { resource: { name: "parallel" } } },
		}) as { details: { workflowResource?: string } };
		expect(compactedParallel.details.workflowResource).toBe("parallel");
		expect(buildSubagentRunGroupFromTool({ toolCallId: "tc-p2", toolName: "subagent", args: { tasks: [{ agent: "a" }, { agent: "b" }] }, result: compactedParallel }, false)?.mode).toBe("parallel");

		expect(buildSubagentRunGroupFromTool({
			toolCallId: "tc-c",
			toolName: "subagent",
			args: { chain: [{ agent: "scout" }, { agent: "worker" }] },
			result: { details: { runId: "run-c", mode: "workflow", workflow: { resource: { name: "chain" } } } },
		}, false)?.mode).toBe("chain");

		expect(buildSubagentRunGroupFromTool({
			toolCallId: "tc-w",
			toolName: "subagent_workflow",
			args: { workflow: "review-pipeline" },
			result: { details: { runId: "run-w", mode: "workflow", workflow: { resource: { name: "review-pipeline" }, phases: [{ id: "p1" }, { id: "p2" }] }, results: [{ index: 0 }, { index: 1 }] } },
		}, false)?.mode).toBe("workflow");
	});

	it("keeps parallel identities when snapshots arrive out of order", () => {
		const summary = deriveSubagentPillSummary({
			messages: [], activeTools: [], completedTools: [{
				toolCallId: "tc-1", toolName: "subagent", args: { tasks: [{ label: "A" }, { label: "B" }] },
				result: { details: { asyncId: "run-1" } },
			}],
			overview: { enabled: true, ready: true, fleet: null, asyncSnapshot: { runs: [{
				id: "run-1", state: "running", children: [
					{ id: "step:1", index: 1, state: "failed", agent: "scout" },
					{ id: "step:0", index: 0, state: "running", agent: "worker" },
				],
			}] } },
		});
		expect(summary.groups[0].children[0]).toMatchObject({ index: 0, childId: "step:0", agent: "worker", label: "A", status: "running" });
	});

	it("does not report a successful completion based on an unavailable fleet", () => {
		const summary = deriveSubagentPillSummary({
			messages: [], activeTools: [], completedTools: [{ toolCallId: "tc-1", toolName: "subagent", args: {}, result: { details: { asyncId: "run-1" } } }],
			overview: { enabled: true, ready: true, fleet: null, asyncSnapshot: null },
		});
		expect(summary.running).toBe(1);
	});

	it("compacts tool results while preserving structured card metadata and dropping paths", () => {
		const compacted = compactSubagentToolPayload({
			content: [{ type: "text", text: "Done scouting auth flow" }],
			details: {
				runId: "run-1",
				mode: "parallel",
				asyncDir: "/abs/secret/dir",
				sessionFile: "/abs/secret.jsonl",
				results: [
					{ index: 0, agent: "scout", label: "Auth", status: "completed", durationMs: 3200, sessionFile: "/nope" },
					{ index: 1, agent: "reviewer", label: "Tests", status: "failed", error: "Timeout" },
				],
			},
		}) as { details: { runId: string; asyncDir?: string; results: Array<Record<string, unknown>> } };

		expect(compacted.details.runId).toBe("run-1");
		expect(compacted.details.asyncDir).toBeUndefined();
		expect(compacted.details.results).toHaveLength(2);
		expect(compacted.details.results[0]).not.toHaveProperty("sessionFile");
		expect(compacted.details.results[1].error).toBe("Timeout");
	});

	it("builds parallel groups from tool args/results and merges live overview into pill summary", () => {
		const group = buildSubagentRunGroupFromTool(
			{
				toolCallId: "tc-1",
				toolName: "subagent",
				args: { tasks: [{ agent: "scout", label: "A" }, { agent: "worker", label: "B" }] },
				result: {
					details: {
						runId: "run-1",
						results: [
							{ index: 0, agent: "scout", label: "A", status: "completed", durationMs: 4000 },
							{ index: 1, agent: "worker", label: "B", status: "completed", durationMs: 6000 },
						],
					},
				},
			},
			false,
		);
		expect(group?.mode).toBe("parallel");
		expect(group?.status).toBe("completed");
		expect(group?.durationMs).toBe(10000);

		const summary = deriveSubagentPillSummary({
			messages: [
				{
					entryId: "m1",
					role: "assistant",
					content: "done",
					timestamp: Date.parse("2026-12-31T00:00:00.000Z"),
					tools: [
						{
							toolCallId: "tc-1",
							toolName: "subagent",
							args: {},
							result: { details: { runId: "run-1", results: [{ index: 0, agent: "scout", status: "completed", durationMs: 4000 }] } },
						},
					],
				},
			],
			activeTools: [],
			completedTools: [],
			overview: {
				enabled: true,
				ready: true,
				fleet: null,
				asyncSnapshot: {
					runs: [
						{
							id: "run-2",
							mode: "single",
							state: "running",
							agent: "reviewer",
							label: "Diff review",
						},
					],
				},
			},
		});
		expect(summary.completed).toBe(1);
		expect(summary.running).toBe(1);
		expect(summary.total).toBe(2);
		expect(formatSubagentDuration(65_000)).toBe("1m 5s");
	});

	it("deduplicates async launch stub against real asyncSnapshot schema, strips boilerplate, and scrubs paths", () => {
		const compacted = compactSubagentToolPayload({
			content: [
				{
					type: "text",
					text: "Run fan-out: 1/64 used, 63 remaining\nAsync: scout [459ab760-eec0-4134-8b35-347c900d8a6d]\nDetached non-interactive run: Pi auto-drains...",
				},
			],
			details: { mode: "single", results: [], asyncId: "459ab760-eec0-4134-8b35-347c900d8a6d", asyncDir: "/var/folders/abc" },
		}) as { content?: Array<{ text: string }>; details: { asyncId?: string; asyncDir?: string } };
		expect(compacted.details.asyncId).toBe("459ab760-eec0-4134-8b35-347c900d8a6d");
		expect(compacted.details.asyncDir).toBeUndefined();
		expect(compacted.content).toBeUndefined();

		const summary = deriveSubagentPillSummary({
			messages: [
				{
					entryId: "m1",
					role: "assistant",
					content: "ok",
					timestamp: Date.parse("2026-12-31T00:00:00.000Z"),
					tools: [
						{
							toolCallId: "tc-scout",
							toolName: "subagent",
							args: { agent: "scout", label: "workspace-recon", task: "工作区：/Users/alice/Documents/.tmp" },
							result: compacted,
						},
					],
				},
			],
			activeTools: [],
			completedTools: [],
			overview: {
				enabled: true,
				ready: true,
				fleet: { entries: [], totalActive: 0, omitted: 0 },
				asyncSnapshot: {
					runs: [
						{
							id: "459ab760-eec0-4134-8b35-347c900d8a6d",
							kind: "subagent",
							label: "scout",
							state: "complete",
							children: [
								{ id: "step:0", kind: "step", agent: "scout", label: "workspace-recon", state: "complete", activity: { turnCount: 4, toolCount: 5 } },
							],
						},
					],
				},
			},
		});
		expect(summary.total).toBe(1);
		expect(summary.running).toBe(0);
		expect(summary.completed).toBe(1);
		expect(summary.groups[0]?.children[0]?.label).toBe("workspace-recon");
		expect(summary.groups[0]?.children[0]?.taskPreview).toBe("工作区：~/Documents/.tmp");
		expect(summary.groups[0]?.children[0]?.toolCount).toBe(5);
		expect(summary.groups[0]?.children[0]?.runId).toBe("459ab760-eec0-4134-8b35-347c900d8a6d");
		expect(summary.groups[0]?.children[0]?.childId).toBe("step:0");
	});

	it("rejects placeholder IDs, strips Mission noise, parses Async parallel ids, and deduplicates by (agent, label)", () => {
		expect(isRealSubagentRunId("call_00_szGqdslKsmvs9K9i33tD5461")).toBe(false);
		expect(isRealSubagentRunId("step:0")).toBe(false);
		expect(isRealSubagentRunId("async")).toBe(false);
		expect(isRealSubagentRunId("459ab760-eec0-4134-8b35-347c900d8a6d")).toBe(true);

		const parallelCompacted = compactSubagentToolPayload({
			content: [{ type: "text", text: "Async parallel: [scout+scout] [999ab760-eec0-4134-8b35-347c900d8a6d]\nMission: ac923d33-099a-4f7e-85e6-e260c70297da (active)" }],
			details: { mode: "parallel", results: [] },
		}) as { content?: Array<{ text: string }>; details?: { asyncId?: string } };
		expect(parallelCompacted.details?.asyncId).toBe("999ab760-eec0-4134-8b35-347c900d8a6d");
		expect(parallelCompacted.content).toBeUndefined();

		const singleMissionStripped = buildSubagentRunGroupFromTool(
			{
				toolCallId: "call_00_real",
				toolName: "subagent",
				args: { agent: "scout", label: "workspace-recon" },
				result: {
					content: [{ type: "text", text: "Mission: ac923d33-099a-4f7e-85e6-e260c70297da (active)" }],
					details: { mode: "single", results: [{ index: 0, id: "call_00_real", agent: "scout", label: "workspace-recon", status: "completed" }] },
				},
			},
			false,
		);
		expect(singleMissionStripped?.runId).toBeUndefined();
		expect(singleMissionStripped?.children[0]?.runId).toBeUndefined();
		expect(singleMissionStripped?.children[0]?.outputPreview).toBeUndefined();

		// Unlinked parallel tool stub + 2 live asyncSnapshot runs sharing exact (agent, label) must not double count.
		const summary = deriveSubagentPillSummary({
			messages: [],
			activeTools: [],
			completedTools: [
				{
					toolCallId: "call_00_parallel",
					toolName: "subagent",
					args: {
						tasks: [
							{ agent: "scout", label: "HTML 页面侦察", task: "只读侦察任务，不要修改文件" },
							{ agent: "scout", label: "Python 脚本侦察", task: "只读侦察任务，不要修改文件" },
						],
					},
					result: { details: { mode: "parallel", results: [] } },
				},
			],
			overview: {
				enabled: true,
				ready: true,
				fleet: { entries: [], totalActive: 2, omitted: 0 },
				asyncSnapshot: {
					runs: [
						{ id: "111ab760-eec0-4134-8b35-347c900d8a6d", kind: "subagent", agent: "scout", label: "HTML 页面侦察", state: "running", children: [{ id: "step:0", agent: "scout", label: "HTML 页面侦察", state: "running" }] },
						{ id: "222ab760-eec0-4134-8b35-347c900d8a6d", kind: "subagent", agent: "scout", label: "Python 脚本侦察", state: "running", children: [{ id: "step:0", agent: "scout", label: "Python 脚本侦察", state: "running" }] },
					],
				},
			},
		});
		expect(summary.running).toBe(2);
		expect(summary.completed).toBe(0);
		expect(summary.total).toBe(2);
		expect(summary.groups[0]?.children[0]?.runId).toBe("111ab760-eec0-4134-8b35-347c900d8a6d");
	});
});
