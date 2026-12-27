import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
	createAgentSession,
	createCodemodeExtension,
	createToolSearchExtension,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import { syncProgressiveDefaultToolsAsync } from "./pi-settings-sync.js";
import { createRemoteHostTools, type WorkerHostRpcClient } from "./worker-host-rpc.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "inno-codemode-store-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

describe("codemode store/load & MCP progressive tool_search", () => {
	it("syncs both +codemode and +tool_search cleanly into settings.json defaultTools", async () => {
		const agentDir = makeTempDir();
		await syncProgressiveDefaultToolsAsync(agentDir, { codemode: true, toolSearch: true });
		const first = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
		expect(first.defaultTools).toEqual(["+codemode", "+tool_search"]);

		await syncProgressiveDefaultToolsAsync(agentDir, { codemode: false, toolSearch: true });
		const second = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
		expect(second.defaultTools).toEqual(["+tool_search"]);

		await syncProgressiveDefaultToolsAsync(agentDir, { codemode: false, toolSearch: false });
		const third = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
		expect(third.defaultTools).toBeUndefined();
	});

	it("discovers deferred MCP remote tools via tool_search and persists codemode store/load per branch", async () => {
		const root = makeTempDir();
		const configDir = join(root, "config");
		const workspaceDir = join(root, "workspace");

		await syncProgressiveDefaultToolsAsync(configDir, { codemode: true, toolSearch: true });

		const mockRpcClient: WorkerHostRpcClient = {
			call: async <T = unknown>(service: string, method: string, params?: Record<string, unknown>): Promise<T> => {
				if (service === "mcp" && method === "mcp__docs__find_spec") {
					return {
						content: [{ type: "text", text: `SPEC:${String(params?.topic ?? "")}` }],
					} as unknown as T;
				}
				return { content: [{ type: "text", text: "ok" }] } as unknown as T;
			},
			handleResult: () => false,
			failAll: () => {},
		};

		const deferredMcpTools = createRemoteHostTools(
			[
				{
					name: "mcp__docs__find_spec",
					label: "Find Spec",
					description: "Search RFC technical specifications in MCP docs server",
					parameters: Type.Object({ topic: Type.String() }) as unknown as Record<string, unknown>,
					exposure: "deferred",
					namespace: { name: "docs", description: "Technical specification docs" },
				},
			],
			mockRpcClient,
			"mcp",
		);

		const provider = fauxProvider({
			provider: `faux-progressive-${Date.now()}`,
			models: [{ id: "faux-model", contextWindow: 32_000, maxTokens: 4_096 }],
		});
		const credentials = new InMemoryCredentialStore();
		await credentials.modify(provider.models[0].provider, async () => ({ type: "api_key", key: "test-key" }));
		const modelRuntime = await ModelRuntime.create({ credentials, modelsPath: null, refreshOnCreate: false });
		const settingsManager = SettingsManager.create(workspaceDir, configDir);
		const resourceLoader = new DefaultResourceLoader({
			cwd: workspaceDir,
			agentDir: configDir,
			settingsManager,
			extensionFactories: [
				(pi) => { pi.registerProvider(provider.provider); },
				createToolSearchExtension(),
				createCodemodeExtension(),
			],
			noExtensions: true,
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
			noContextFiles: true,
			systemPrompt: "You are a deterministic test agent.",
		});
		await resourceLoader.reload();

		const sessionManager = SessionManager.inMemory(workspaceDir);
		const { session } = await createAgentSession({
			cwd: workspaceDir,
			agentDir: configDir,
			model: provider.models[0],
			thinkingLevel: "off",
			modelRuntime,
			resourceLoader,
			sessionManager,
			settingsManager,
			customTools: deferredMcpTools,
		});

		try {
			await session.bindExtensions({ onError: (error) => { throw error; } });

			// Deferred MCP tool starts inactive, while tool_search and codemode are active.
			expect(session.getActiveToolNames()).toContain("tool_search");
			expect(session.getActiveToolNames()).toContain("codemode");
			expect(session.getActiveToolNames()).not.toContain("mcp__docs__find_spec");

			// Step 1: tool_search loads deferred MCP tool for subsequent calls.
			// Step 2: call loaded MCP tool directly; Step 3: codemode store() persists; Step 4: load() reads back.
			provider.setResponses([
				fauxAssistantMessage([fauxToolCall("tool_search", { query: "technical specifications docs" })]),
				fauxAssistantMessage([fauxToolCall("mcp__docs__find_spec", { topic: "learner-v2" })]),
				fauxAssistantMessage("Found learner-v2 spec."),
			]);
			await session.prompt("Find learner-v2 spec");
			expect(session.getActiveToolNames()).toContain("mcp__docs__find_spec");
			expect(JSON.stringify(session.messages)).toContain("SPEC:learner-v2");

			provider.setResponses([
				fauxAssistantMessage([
					fauxToolCall("codemode", { code: 'store("last_topic", "learner-v2"); return "stored";' }),
				]),
				fauxAssistantMessage([
					fauxToolCall("codemode", { code: 'return load("last_topic");' }),
				]),
				fauxAssistantMessage("Verified store/load."),
			]);
			await session.prompt("Persist and reload topic in codemode store");

			const branch = session.sessionManager.getBranch();
			expect(branch.some((entry) => entry.type === "custom" && entry.customType === "codemode-store")).toBe(true);
			expect(JSON.stringify(session.messages)).toContain("learner-v2");
		} finally {
			session.dispose();
		}
	}, 30_000);
});
