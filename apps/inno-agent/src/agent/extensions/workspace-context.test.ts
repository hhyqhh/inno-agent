import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { InnoConfig } from "../../config.js";
import { resolveRuntimePaths } from "../../runtime.js";
import type { RunRecordStore } from "../../terminal/run-record-store.js";
import type { AgentCapabilityBundle } from "../capabilities.js";
import { extractUsage } from "../observability-extension.js";
import { INNO_SYSTEM_PROMPT } from "../system-prompt.js";
import { createRemoteHostTools, type WorkerHostRpcClient } from "../worker-host-rpc.js";
import type { TurnWorkspaceSnapshot } from "../worker-protocol.js";
import {
	filterSystemPromptGlobalSkills,
	registerWorkspaceContextHook,
	resolveEffectiveSkillScope,
} from "./workspace-context.js";
import { registerWorkspaceGuards } from "./workspace-guard.js";

describe("workspace-context prefix-cache ordering", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "inno-ws-ctx-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("keeps static system prompt prefix byte-identical while appending volatile recall and run output at the tail", async () => {
		const paths = resolveRuntimePaths({
			home: dir,
			dataDir: join(dir, "data"),
			workspaceDir: join(dir, "workspace"),
		});
		mkdirSync(paths.workspaceDir, { recursive: true });
		writeFileSync(join(paths.workspaceDir, "agent.md"), "Stable workspace instructions", "utf-8");

		let turnRecallText = "[L3 Recall Turn 1] First topic";
		let latestRunOutput = "run-output-1";
		const capabilities: AgentCapabilityBundle = {
			tools: [],
			getSystemContextSections: async () => ["[L1 Stable Profile] Learner prefers concise proofs."],
			getTurnRecallSections: async () => [turnRecallText],
		};

		const runRecordStore = {
			getLatestForSession: () => ({
				id: "run-1",
				sessionId: "sess-1",
				workspaceId: "default",
				command: "node test.js",
				cwd: paths.workspaceDir,
				startedAt: "2026-12-14T10:00:00.000Z",
				endedAt: "2026-12-14T10:00:01.000Z",
				exitCode: 0,
			}),
			getOutputTail: () => latestRunOutput,
		} as unknown as RunRecordStore;

		const handlers: Array<(event: { type: string; prompt: string; systemPrompt: string }, ctx: unknown) => Promise<{ systemPrompt: string }>> = [];
		const pi = {
			on: (event: string, handler: typeof handlers[number]) => {
				if (event === "before_agent_start") handlers.push(handler);
			},
		} as unknown as ExtensionAPI;

		const config = {
			providers: {},
			plugins: { todo: { enabled: true }, webAccess: { enabled: true } },
		} as unknown as InnoConfig;

		registerWorkspaceContextHook(pi, { current: config }, paths, capabilities, {
			runRecordStore,
			getCurrentSessionId: () => "sess-1",
		});

		const basePrompt = "<pi-sdk-base-system-prompt>";
		const hookCtx = { sessionManager: { getSessionFile: () => "/tmp/sess-1.jsonl" } };

		const turn1 = await handlers[0]({ type: "before_agent_start", prompt: "turn 1", systemPrompt: basePrompt }, hookCtx);
		turnRecallText = "[L3 Recall Turn 2] Completely different topic";
		latestRunOutput = "run-output-2-different";
		const turn2 = await handlers[0]({ type: "before_agent_start", prompt: "turn 2", systemPrompt: basePrompt }, hookCtx);

		// Static sections must precede volatile L3 recall and terminal run output.
		const idxBase = turn1.systemPrompt.indexOf(basePrompt);
		const idxInno = turn1.systemPrompt.indexOf(INNO_SYSTEM_PROMPT);
		const idxAgentMd = turn1.systemPrompt.indexOf("Stable workspace instructions");
		const idxL1 = turn1.systemPrompt.indexOf("[L1 Stable Profile]");
		const idxL3 = turn1.systemPrompt.indexOf("[L3 Recall Turn 1]");
		const idxRun = turn1.systemPrompt.indexOf("[最近一次代码运行]");

		expect(idxBase).toBe(0);
		expect(idxInno).toBeGreaterThan(idxBase);
		expect(idxAgentMd).toBeGreaterThan(idxInno);
		expect(idxL1).toBeGreaterThan(idxAgentMd);
		expect(idxL3).toBeGreaterThan(idxL1);
		expect(idxRun).toBeGreaterThan(idxL3);

		// Everything before the volatile L3 recall section must be byte-identical across turns.
		const stablePrefix1 = turn1.systemPrompt.slice(0, turn1.systemPrompt.indexOf("[L3 Recall Turn 1]"));
		const stablePrefix2 = turn2.systemPrompt.slice(0, turn2.systemPrompt.indexOf("[L3 Recall Turn 2]"));
		expect(stablePrefix1).toBe(stablePrefix2);
	});
});

describe("observability extractUsage cacheHitRatio", () => {
	it("computes cacheHitRatio from input and cacheRead tokens", () => {
		const summary = extractUsage({
			role: "assistant",
			usage: {
				input: 200,
				output: 50,
				cacheRead: 800,
				cacheWrite: 0,
				totalTokens: 1050,
				cost: { total: 0.01 },
			},
		});
		expect(summary).toMatchObject({
			inputTokens: 200,
			outputTokens: 50,
			cacheReadTokens: 800,
			cacheHitRatio: 0.8,
		});
	});
	it("includes cacheWrite in cacheHitRatio denominator", () => {
		const summary = extractUsage({
			role: "assistant",
			usage: {
				input: 100,
				output: 40,
				cacheRead: 600,
				cacheWrite: 300,
				totalTokens: 1040,
				cost: { total: 0.01 },
			},
		});
		expect(summary).toMatchObject({
			cacheReadTokens: 600,
			cacheWriteTokens: 300,
			cacheHitRatio: 0.6,
		});
	});
});

describe("workspace-guard worker fail-closed and snapshot enforcement", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "inno-ws-guard-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("fails closed when requireWorkspaceGuard is enabled without a turn workspace snapshot", async () => {
		const paths = resolveRuntimePaths({
			home: dir,
			dataDir: join(dir, "data"),
			workspaceDir: join(dir, "root-ws"),
		});
		mkdirSync(paths.workspaceDir, { recursive: true });

		type ToolCallHandler = (event: { toolName: string; input: Record<string, unknown> }) => Promise<{ block: boolean; reason?: string } | undefined>;
		const handlers: ToolCallHandler[] = [];
		const pi = {
			on: (event: string, handler: ToolCallHandler) => {
				if (event === "tool_call") handlers.push(handler);
			},
		} as unknown as ExtensionAPI;

		let snapshot: TurnWorkspaceSnapshot | null = null;
		registerWorkspaceGuards(pi, paths, {
			getTurnWorkspaceSnapshot: () => snapshot,
			requireWorkspaceGuard: true,
		});

		const runGuards = async (toolName: string, input: Record<string, unknown>) => {
			for (const handler of handlers) {
				const verdict = await handler({ toolName, input });
				if (verdict?.block) return verdict;
			}
			return undefined;
		};

		// Missing snapshot -> fail closed for bash, subagent, write, and edit.
		expect(await runGuards("bash", { command: "ls" })).toMatchObject({ block: true });
		expect(await runGuards("subagent", { prompt: "hi" })).toMatchObject({ block: true });
		expect(await runGuards("write", { path: "note.md" })).toMatchObject({ block: true });
		expect(await runGuards("edit", { path: "note.md" })).toMatchObject({ block: true });

		// Supply a snapshot for a specific sub-workspace with linked workspaces enabled.
		const sessionWs = join(paths.workspaceDir, "ws-a");
		mkdirSync(sessionWs, { recursive: true });
		snapshot = {
			workspaceId: "ws-a",
			workspaceDir: sessionWs,
			linkedWorkspaces: [{ id: "ws-ref", name: "Ref", absDir: join(paths.workspaceDir, "ws-ref") }],
			relatedSessionIds: [],
			hasLinkedWorkspaces: true,
		};

		// bash/subagent remain blocked because of read-only linked workspaces; local write allowed; escape blocked.
		expect(await runGuards("bash", { command: "ls" })).toMatchObject({ block: true });
		expect(await runGuards("write", { path: "inside.md" })).toBeUndefined();
		expect(await runGuards("write", { path: "../ws-ref/escape.md" })).toMatchObject({ block: true });
	});

	it("proxies remote host tools over HostRpc and surfaces RPC failures safely", async () => {
		const calls: Array<{ service: string; method: string; params?: Record<string, unknown> }> = [];
		const fakeClient: WorkerHostRpcClient = {
			async call<T>(service: string, method: string, params?: Record<string, unknown>): Promise<T> {
				calls.push({ service, method, params });
				if (method === "fail_tool") throw new Error("master unreachable");
				return { content: [{ type: "text", text: "dispatched" }], details: { ok: true } } as T;
			},
			handleResult() {},
			failAll() {},
		};
		const tools = createRemoteHostTools(
			[
				{ name: "ok_tool", label: "OK", description: "ok", parameters: {} },
				{ name: "fail_tool", label: "Fail", description: "fail", parameters: {} },
			],
			fakeClient,
		);
		const okRes = await tools[0].execute("c1", { x: 1 } as never, undefined, undefined, undefined as never);
		expect(okRes.content[0]).toMatchObject({ type: "text", text: "dispatched" });
		expect(calls[0]).toEqual({ service: "host_tool", method: "ok_tool", params: { x: 1 } });

		const failRes = await tools[1].execute("c2", {} as never, undefined, undefined, undefined as never);
		expect(failRes.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("master unreachable") });
	});

	it("filters global <skills> in systemPrompt according to workspace skillScope and private skills", async () => {
		const paths = resolveRuntimePaths({
			home: dir,
			dataDir: join(dir, "data"),
			workspaceDir: join(dir, "ws-root"),
		});
		const wsPrivate = join(paths.workspaceDir, "ws-private");
		const wsSelected = join(paths.workspaceDir, "ws-selected");
		const wsLegacy = join(paths.workspaceDir, "ws-legacy");
		mkdirSync(join(wsPrivate, ".skills", "local-only"), { recursive: true });
		writeFileSync(
			join(wsPrivate, ".skills", "local-only", "SKILL.md"),
			"---\nname: local-only\ndescription: Private skill\n---\nBody",
			"utf-8",
		);
		mkdirSync(wsSelected, { recursive: true });
		mkdirSync(wsLegacy, { recursive: true });

		const basePromptWithSkills = [
			"<preamble>Base prompt</preamble>",
			"<skills>",
			"The following skills provide specialized instructions.",
			"",
			"<available_skills>",
			"  <skill>",
			"    <name>math-prep</name>",
			"    <description>Math lesson prep</description>",
			"    <location>/skills/math-prep/SKILL.md</location>",
			"  </skill>",
			"  <skill>",
			"    <name>docx</name>",
			"    <description>Word doc helper</description>",
			"    <location>/skills/docx/SKILL.md</location>",
			"  </skill>",
			"</available_skills>",
			"</skills>",
			"<cwd>/tmp</cwd>",
		].join("\n");

		// Pure helpers
		expect(resolveEffectiveSkillScope(undefined, false)).toBe("all");
		expect(resolveEffectiveSkillScope(undefined, true)).toBe("selected");
		expect(resolveEffectiveSkillScope({ skillNames: ["math-prep"] }, false)).toBe("selected");
		expect(resolveEffectiveSkillScope({ skillScope: "all", skillNames: ["math-prep"] }, true)).toBe("all");
		expect(resolveEffectiveSkillScope({ skillScope: "selected", skillNames: [] }, false)).toBe("selected");

		const filteredOne = filterSystemPromptGlobalSkills(basePromptWithSkills, new Set(["math-prep"]));
		expect(filteredOne).toContain("<name>math-prep</name>");
		expect(filteredOne).not.toContain("<name>docx</name>");
		expect(filteredOne).toContain("<cwd>/tmp</cwd>");

		const filteredNone = filterSystemPromptGlobalSkills(basePromptWithSkills, new Set());
		expect(filteredNone).not.toContain("<skills>");
		expect(filteredNone).not.toContain("<available_skills>");
		expect(filteredNone).toContain("<preamble>Base prompt</preamble>");
		expect(filteredNone).toContain("<cwd>/tmp</cwd>");

		// Integration through before_agent_start hook
		const handlers: Array<(event: { type: string; prompt: string; systemPrompt: string }, ctx: unknown) => Promise<{ systemPrompt: string }>> = [];
		const pi = {
			on: (event: string, handler: (typeof handlers)[number]) => {
				if (event === "before_agent_start") handlers.push(handler);
			},
		} as unknown as ExtensionAPI;

		let snapshot: TurnWorkspaceSnapshot | null = null;
		registerWorkspaceContextHook(
			pi,
			{ current: { plugins: {} } as unknown as InnoConfig },
			paths,
			{} as AgentCapabilityBundle,
			{ getTurnWorkspaceSnapshot: () => snapshot },
		);
		const hookCtx = { sessionManager: { getSessionFile: () => join(dir, "s-filter.jsonl") } };

		// 1. Legacy workspace (no skillScope, no skillNames, no private skills) -> keeps all global skills
		snapshot = {
			workspaceId: "ws-legacy",
			workspaceDir: wsLegacy,
			linkedWorkspaces: [],
			relatedSessionIds: [],
			hasLinkedWorkspaces: false,
		};
		const legacyOut = await handlers[0]({ type: "before_agent_start", prompt: "hi", systemPrompt: basePromptWithSkills }, hookCtx);
		expect(legacyOut.systemPrompt).toContain("<name>math-prep</name>");
		expect(legacyOut.systemPrompt).toContain("<name>docx</name>");

		// 2. Explicit selected workspace with 1 skill -> keeps only math-prep
		snapshot = {
			workspaceId: "ws-selected",
			workspaceDir: wsSelected,
			skillScope: "selected",
			skillNames: ["math-prep"],
			linkedWorkspaces: [],
			relatedSessionIds: [],
			hasLinkedWorkspaces: false,
		};
		const selectedOut = await handlers[0]({ type: "before_agent_start", prompt: "hi", systemPrompt: basePromptWithSkills }, hookCtx);
		expect(selectedOut.systemPrompt).toContain("<name>math-prep</name>");
		expect(selectedOut.systemPrompt).not.toContain("<name>docx</name>");

		// 3. Private-skills workspace without explicit skillScope -> strips global skills, keeps private skill
		snapshot = {
			workspaceId: "ws-private",
			workspaceDir: wsPrivate,
			linkedWorkspaces: [],
			relatedSessionIds: [],
			hasLinkedWorkspaces: false,
		};
		const privateOut = await handlers[0]({ type: "before_agent_start", prompt: "hi", systemPrompt: basePromptWithSkills }, hookCtx);
		expect(privateOut.systemPrompt).not.toContain("<name>math-prep</name>");
		expect(privateOut.systemPrompt).not.toContain("<name>docx</name>");
		expect(privateOut.systemPrompt).toContain("local-only");
	});
});
