import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { InnoConfig } from "../../config.js";
import { resolveRuntimePaths } from "../../runtime.js";
import type { RunRecordStore } from "../../terminal/run-record-store.js";
import type { SessionChannel } from "../../shared/session-model.js";
import type { AgentCapabilityBundle } from "../capabilities.js";
import { GENERATIVE_UI_PROMPT, GENERATIVE_UI_SHORT_HINT } from "../generative-ui-prompt.js";
import { GENERATIVE_UI_TOOL_NAMES } from "../generative-ui-tools.js";
import { extractUsage } from "../observability-extension.js";
import {
	INNO_SYSTEM_PROMPT,
	L1_PROMPT_HINT,
	L2_PROMPT_HINT,
	L3_PROMPT_HINT,
	OFFICE_PROMPT_HINT,
	TODO_PROMPT_HINT,
	WEB_ACCESS_PROMPT_HINT,
} from "../system-prompt.js";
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

	it("injects L1/L2/L3 and Office prompt hints only when enabled in config", async () => {
		const paths = resolveRuntimePaths({
			home: dir,
			dataDir: join(dir, "data"),
			workspaceDir: join(dir, "workspace"),
		});
		mkdirSync(paths.workspaceDir, { recursive: true });

		const handlers: Array<(event: { type: string; prompt: string; systemPrompt: string }, ctx: unknown) => Promise<{ systemPrompt: string }>> = [];
		const pi = {
			on: (event: string, handler: (typeof handlers)[number]) => {
				if (event === "before_agent_start") handlers.push(handler);
			},
		} as unknown as ExtensionAPI;

		const configHolder = {
			current: {
				providers: {},
				plugins: {},
			} as InnoConfig,
		};

		registerWorkspaceContextHook(pi, configHolder, paths, { tools: [] } as AgentCapabilityBundle, {
			getCurrentSessionId: () => "sess-flags",
		});
		const hookCtx = { sessionManager: { getSessionFile: () => "/tmp/sess-flags.jsonl" } };

		const defaultOut = await handlers[0]({ type: "before_agent_start", prompt: "hi", systemPrompt: "<base>" }, hookCtx);
		expect(defaultOut.systemPrompt).toContain(INNO_SYSTEM_PROMPT);
		expect(defaultOut.systemPrompt).toContain(L1_PROMPT_HINT);
		expect(defaultOut.systemPrompt).toContain(L2_PROMPT_HINT);
		expect(defaultOut.systemPrompt).toContain(L3_PROMPT_HINT);
		expect(defaultOut.systemPrompt).toContain(OFFICE_PROMPT_HINT);
		expect(defaultOut.systemPrompt).toContain(TODO_PROMPT_HINT.trim());
		expect(defaultOut.systemPrompt).toContain(WEB_ACCESS_PROMPT_HINT.trim());

		configHolder.current = {
			providers: {},
			memory: { l1Enabled: false, l2Enabled: false, l3Enabled: false },
			plugins: {
				officeEngine: { enabled: false },
				todo: { enabled: false },
				webAccess: { enabled: false },
			},
		} as InnoConfig;

		const disabledOut = await handlers[0]({ type: "before_agent_start", prompt: "hi", systemPrompt: "<base>" }, hookCtx);
		expect(disabledOut.systemPrompt).toContain(INNO_SYSTEM_PROMPT);
		expect(disabledOut.systemPrompt).not.toContain(L1_PROMPT_HINT);
		expect(disabledOut.systemPrompt).not.toContain(L2_PROMPT_HINT);
		expect(disabledOut.systemPrompt).not.toContain(L3_PROMPT_HINT);
		expect(disabledOut.systemPrompt).not.toContain(OFFICE_PROMPT_HINT);
		expect(disabledOut.systemPrompt).not.toContain(TODO_PROMPT_HINT.trim());
		expect(disabledOut.systemPrompt).not.toContain(WEB_ACCESS_PROMPT_HINT.trim());
	});

	it("injects only the compact generative UI hint and dynamically gates openui tools in web sessions", async () => {
		const paths = resolveRuntimePaths({
			home: dir,
			dataDir: join(dir, "data"),
			workspaceDir: join(dir, "workspace"),
		});
		mkdirSync(paths.workspaceDir, { recursive: true });

		const handlers: Array<(event: { type: string; prompt: string; systemPrompt: string }, ctx: unknown) => Promise<{ systemPrompt: string }>> = [];
		let activeTools = ["read", "edit", "write"];
		const setActiveCalls: string[][] = [];
		const pi = {
			on: (event: string, handler: (typeof handlers)[number]) => {
				if (event === "before_agent_start") handlers.push(handler);
			},
			getActiveTools: () => [...activeTools],
			setActiveTools: (next: string[]) => {
				activeTools = [...next];
				setActiveCalls.push([...next]);
			},
		} as unknown as ExtensionAPI;

		const enabled = { providers: {}, plugins: { generativeUi: { enabled: true } } } as InnoConfig;
		const configHolder = { current: enabled };
		let origin: SessionChannel | undefined = "web";
		let disableGenerativeUi = false;
		registerWorkspaceContextHook(pi, configHolder, paths, {
			tools: [],
			getTurnRecallSections: async () => ["[L3 Recall] volatile tail"],
		} as AgentCapabilityBundle, {
			getCurrentSessionId: () => "sess-genui",
			getTurnWorkspaceSnapshot: () => ({
				workspaceId: "default",
				workspaceDir: paths.workspaceDir,
				linkedWorkspaces: [],
				relatedSessionIds: [],
				hasLinkedWorkspaces: false,
				origin,
				...(disableGenerativeUi ? { disableGenerativeUi: true } : {}),
			}) as TurnWorkspaceSnapshot,
		});
		const run = (modelId: string) => handlers[0](
			{ type: "before_agent_start", prompt: "hi", systemPrompt: "<base>" },
			{ sessionManager: { getSessionFile: () => "/tmp/sess-genui.jsonl" }, model: { id: modelId } },
		);

		const webOut = await run("glm-5.4");
		expect(webOut.systemPrompt).toContain(GENERATIVE_UI_SHORT_HINT);
		expect(webOut.systemPrompt).not.toContain(GENERATIVE_UI_PROMPT);
		expect(activeTools).toEqual(["read", "edit", "write", ...GENERATIVE_UI_TOOL_NAMES]);
		expect(setActiveCalls).toHaveLength(1);
		// Part of the static prefix: after the plugin hints, before volatile recall.
		expect(webOut.systemPrompt.indexOf(WEB_ACCESS_PROMPT_HINT.trim())).toBeLessThan(webOut.systemPrompt.indexOf(GENERATIVE_UI_SHORT_HINT));
		expect(webOut.systemPrompt.indexOf(GENERATIVE_UI_SHORT_HINT)).toBeLessThan(webOut.systemPrompt.indexOf("[L3 Recall] volatile tail"));

		// Calling again with identical state must not churn setActiveTools.
		expect((await run("some-other-model")).systemPrompt).toContain(GENERATIVE_UI_SHORT_HINT);
		expect(setActiveCalls).toHaveLength(1);

		configHolder.current = { providers: {}, plugins: {} } as InnoConfig;
		expect((await run("glm-5.4")).systemPrompt).not.toContain(GENERATIVE_UI_SHORT_HINT);
		expect(activeTools).toEqual(["read", "edit", "write"]);
		expect(setActiveCalls).toHaveLength(2);

		configHolder.current = enabled;
		origin = "feishu";
		expect((await run("glm-5.4")).systemPrompt).not.toContain(GENERATIVE_UI_SHORT_HINT);
		expect(activeTools).toEqual(["read", "edit", "write"]);
		origin = undefined;
		expect((await run("glm-5.4")).systemPrompt).not.toContain(GENERATIVE_UI_SHORT_HINT);

		origin = "web";
		expect((await run("glm-5.4")).systemPrompt).toContain(GENERATIVE_UI_SHORT_HINT);
		expect(activeTools).toEqual(["read", "edit", "write", ...GENERATIVE_UI_TOOL_NAMES]);

		disableGenerativeUi = true;
		expect((await run("glm-5.4")).systemPrompt).not.toContain(GENERATIVE_UI_SHORT_HINT);
		expect(activeTools).toEqual(["read", "edit", "write"]);
	});

	it("passes sessionId to getSystemContextSections and invalidates snapshot on session_compact", async () => {
		const paths = resolveRuntimePaths({
			home: dir,
			dataDir: join(dir, "data"),
			workspaceDir: join(dir, "workspace"),
		});
		mkdirSync(paths.workspaceDir, { recursive: true });

		const beforeStartHandlers: Array<(event: { type: string; prompt: string; systemPrompt: string }, ctx: unknown) => Promise<{ systemPrompt: string }>> = [];
		const compactHandlers: Array<(event: unknown, ctx: unknown) => void> = [];
		const pi = {
			on: (event: string, handler: (...args: never[]) => unknown) => {
				if (event === "before_agent_start") beforeStartHandlers.push(handler as (typeof beforeStartHandlers)[number]);
				if (event === "session_compact") compactHandlers.push(handler as (typeof compactHandlers)[number]);
			},
		} as unknown as ExtensionAPI;

		const seenSessionIds: Array<string | undefined> = [];
		const invalidatedIds: Array<string | undefined> = [];
		const capabilities: AgentCapabilityBundle = {
			tools: [],
			getSystemContextSections: async (input) => {
				seenSessionIds.push(input?.sessionId);
				return ["[L1 Snapshot]"];
			},
			invalidateSessionSnapshot: (sessionId) => {
				invalidatedIds.push(sessionId);
			},
		};

		registerWorkspaceContextHook(
			pi,
			{ current: { providers: {}, plugins: {} } as InnoConfig },
			paths,
			capabilities,
			{ getCurrentSessionId: () => "sess-compact" },
		);

		const hookCtx = { sessionManager: { getSessionFile: () => "/tmp/sess-compact.jsonl" } };
		await beforeStartHandlers[0]({ type: "before_agent_start", prompt: "hello", systemPrompt: "<base>" }, hookCtx);
		expect(seenSessionIds).toEqual(["sess-compact"]);

		expect(compactHandlers).toHaveLength(1);
		compactHandlers[0]({ reason: "threshold" }, hookCtx);
		expect(invalidatedIds).toEqual(["sess-compact"]);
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
		expect(resolveEffectiveSkillScope(undefined, true)).toBe("all");
		expect(resolveEffectiveSkillScope({ workspaceId: "tmp", isTemp: true }, true)).toBe("all");
		expect(resolveEffectiveSkillScope({ workspaceId: "channel-feishu" }, true)).toBe("all");
		expect(resolveEffectiveSkillScope({ workspaceId: "workspace-abc" }, true)).toBe("all");
		expect(resolveEffectiveSkillScope({ workspaceId: "preset-lesson-plan" }, true)).toBe("selected");
		expect(resolveEffectiveSkillScope({ workspaceId: "preset-lesson-plan", skillScope: "all" }, true)).toBe("all");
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

		// 3. Preset workspace with private skills and no explicit skillScope -> strips global skills, keeps private skill
		snapshot = {
			workspaceId: "preset-private",
			workspaceDir: wsPrivate,
			linkedWorkspaces: [],
			relatedSessionIds: [],
			hasLinkedWorkspaces: false,
		};
		const presetPrivateOut = await handlers[0]({ type: "before_agent_start", prompt: "hi", systemPrompt: basePromptWithSkills }, hookCtx);
		expect(presetPrivateOut.systemPrompt).not.toContain("<name>math-prep</name>");
		expect(presetPrivateOut.systemPrompt).not.toContain("<name>docx</name>");
		expect(presetPrivateOut.systemPrompt).toContain("local-only");

		// 4. Temp workspace with stray private skills -> keeps all global skills (never silently wipes globals)
		snapshot = {
			workspaceId: "tmp",
			workspaceDir: wsPrivate,
			isTemp: true,
			linkedWorkspaces: [],
			relatedSessionIds: [],
			hasLinkedWorkspaces: false,
		};
		const tempWithPrivateOut = await handlers[0]({ type: "before_agent_start", prompt: "hi", systemPrompt: basePromptWithSkills }, hookCtx);
		expect(tempWithPrivateOut.systemPrompt).toContain("<name>math-prep</name>");
		expect(tempWithPrivateOut.systemPrompt).toContain("<name>docx</name>");
		expect(tempWithPrivateOut.systemPrompt).toContain("local-only");

		// 5. Normal workspace with private skills and no explicit skillScope -> keeps both global and private skills
		snapshot = {
			workspaceId: "workspace-normal",
			workspaceDir: wsPrivate,
			linkedWorkspaces: [],
			relatedSessionIds: [],
			hasLinkedWorkspaces: false,
		};
		const normalWithPrivateOut = await handlers[0]({ type: "before_agent_start", prompt: "hi", systemPrompt: basePromptWithSkills }, hookCtx);
		expect(normalWithPrivateOut.systemPrompt).toContain("<name>math-prep</name>");
		expect(normalWithPrivateOut.systemPrompt).toContain("<name>docx</name>");
		expect(normalWithPrivateOut.systemPrompt).toContain("local-only");
	});
});
