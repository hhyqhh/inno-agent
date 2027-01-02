import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeConfig } from "../config.js";
import type { RuntimePaths } from "../runtime.js";
import type { AgentCapabilityFactory } from "./capabilities.js";
import { ModelRuntimeProvider } from "./model-runtime-provider.js";

vi.mock("./extensions/domain-tools.js", () => ({ registerDomainTools: vi.fn() }));
vi.mock("./extensions/workspace-guard.js", () => ({ registerWorkspaceGuards: vi.fn() }));
vi.mock("./extensions/workspace-context.js", () => ({
	buildLinkedWorkspaceSkillsSection: vi.fn(() => ""),
	formatLinkedWorkspacesSection: vi.fn(() => ""),
	registerWorkspaceContextHook: vi.fn(),
	resolveActiveWorkspaceDirAsync: vi.fn(async () => "/tmp"),
	resolveAllowedReadDirs: vi.fn(() => []),
}));
vi.mock("./native-image-fallback.js", () => ({ registerTurnContextHook: vi.fn() }));
vi.mock("./extensions/hook-context-isolation.js", () => ({ registerHookContextIsolation: vi.fn() }));
vi.mock("./extensions/compaction-cache-policy.js", () => ({ registerCompactionCachePolicy: vi.fn() }));
vi.mock("./extensions/bundled-plugins.js", () => ({ registerBundledPlugins: vi.fn(async () => {}) }));

import { createInnoExtension } from "./inno-extension.js";

describe("createInnoExtension model_select persistence guard", () => {
	const tempDirs: string[] = [];

	afterEach(async () => {
		for (const dir of tempDirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("suppresses persistDefaultModel during alignSessionModel with an explicit targetModel", async () => {
		const dir = await mkdtemp(join(tmpdir(), "inno-ext-model-"));
		tempDirs.push(dir);
		const config = normalizeConfig({
			defaultProvider: "alpha",
			defaultModel: "alpha-1",
			providers: {
				alpha: {
					baseUrl: "https://alpha.example.invalid/v1",
					apiKey: "alpha-key",
					models: [
						{ id: "alpha-1", name: "Alpha 1", reasoning: false, input: ["text"], contextWindow: 64_000, maxTokens: 4096 },
						{ id: "alpha-2", name: "Alpha 2", reasoning: true, input: ["text"], contextWindow: 64_000, maxTokens: 4096 },
					],
				},
			},
		});
		const configHolder = { current: config };
		const persistDefaultModel = vi.fn();
		const setThinkingLevel = vi.fn();
		const handlers = new Map<string, (event: unknown, ctx?: unknown) => Promise<void> | void>();
		const pi = {
			registerProvider: vi.fn(),
			registerTool: vi.fn(),
			setThinkingLevel,
			on: (event: string, handler: (event: unknown, ctx?: unknown) => Promise<void> | void) => {
				handlers.set(event, handler);
			},
		} as unknown as ExtensionAPI;
		const factory = createInnoExtension(
			configHolder,
			{ dataDir: dir, configPath: join(dir, "config.json"), workspaceDir: dir } as RuntimePaths,
			undefined,
			{
				persistDefaultModel,
				capabilityFactory: () => ({}) as ReturnType<AgentCapabilityFactory>,
			},
		);
		await factory(pi);

		const provider = new ModelRuntimeProvider();
		await provider.initStandalone(config, { agentDir: dir, modelsPath: null });
		const modelSelect = handlers.get("model_select");
		expect(modelSelect).toBeTypeOf("function");

		const session = {
			model: provider.getDefaultModel(),
			setModel: vi.fn(async (target: unknown) => {
				session.model = target as typeof session.model;
				await modelSelect?.({ model: target });
			}),
			setThinkingLevel,
		};

		await provider.alignSessionModel(session, config, { provider: "alpha", modelId: "alpha-2" });
		expect(session.setModel).toHaveBeenCalledOnce();
		expect(setThinkingLevel).toHaveBeenCalled();
		expect(persistDefaultModel).not.toHaveBeenCalled();

		// Unscoped manual model switch still persists the new global default.
		await modelSelect?.({ model: session.model });
		expect(persistDefaultModel).toHaveBeenCalledExactlyOnceWith("alpha", "alpha-2");
	});
});
