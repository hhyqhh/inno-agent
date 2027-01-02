import { afterEach, describe, expect, it, vi } from "vitest";
import type { InnoConfig } from "../../config.js";
import { normalizeUiConfig } from "../../config-normalize.js";
import { createMemoryConfigStore } from "../config-store.js";
import { requestJson, routeTestApp } from "../http-test-helpers.js";
import { registerSettingsProviderRoutes } from "./settings-providers.js";
import { buildSafeSettings, registerSettingsRoutes } from "./settings.js";

const piRunner = vi.hoisted(() => ({
	getSessionIfInitialized: vi.fn(() => null),
	getAvailableModels: vi.fn(() => []),
	applyChatThinkingLevel: vi.fn(),
	syncConfig: vi.fn(),
}));
vi.mock("../../agent/pi-runner.js", () => ({
	...piRunner,
	refreshConfiguredProviders: vi.fn(),
	switchModel: vi.fn(),
}));
vi.mock("../../config.js", async (original) => ({
	...await original<typeof import("../../config.js")>(),
	saveConfig: vi.fn((_path, config) => config),
}));

function makeConfig(): InnoConfig {
	return {
		defaultProvider: "deepseek",
		defaultModel: "deepseek-flash",
		providers: {
			deepseek: {
				baseUrl: "https://api.deepseek.com/v1",
				apiKey: "secret-ds",
				models: [
					{ id: "deepseek-flash", name: "DeepSeek Flash", reasoning: true, input: ["text", "image"], contextWindow: 1048576, maxTokens: 131072 },
					{ id: "deepseek-v4-pro", name: "DeepSeek Pro", reasoning: true, input: ["text"], contextWindow: 1048576, maxTokens: 131072 },
				],
			},
			kimi: {
				baseUrl: "https://api.moonshot.cn/v1",
				apiKey: "secret-km",
				models: [
					{ id: "kimi-k3", name: "Kimi K3", reasoning: true, input: ["text", "image"], contextWindow: 262144, maxTokens: 65536 },
				],
			},
		},
	} as InnoConfig;
}

describe("model and provider order persistence", () => {
	afterEach(() => vi.clearAllMocks());

	function createApp(initial = makeConfig()) {
		let current = initial;
		const configStore = createMemoryConfigStore(initial, {
			onSync: (next) => { current = next; },
		});
		const ctx = {
			paths: { configPath: "/tmp/inno-config.json" },
			configStore,
			reloadFeishuChannel: vi.fn(),
			scheduleSkillsReload: vi.fn(),
			invalidateContentSource: vi.fn(),
		} as unknown as Parameters<typeof registerSettingsRoutes>[1];
		const app = routeTestApp((router) => {
			registerSettingsRoutes(router, ctx);
			registerSettingsProviderRoutes(router, { configStore, buildSafeSettings });
		});
		return { app, getConfig: () => current };
	}

	it("persists cross-provider modelOrder and providerOrder, applies to configuredModels/availableModels, and prunes stale keys", async () => {
		const { app, getConfig } = createApp();
		piRunner.getSessionIfInitialized.mockReturnValue({ model: { provider: "deepseek", id: "deepseek-flash" }, thinkingLevel: "high" } as any);
		piRunner.getAvailableModels.mockReturnValue([
			{ id: "deepseek-flash", name: "DeepSeek Flash", provider: "deepseek", reasoning: true, input: ["text", "image"], contextWindow: 1048576, maxTokens: 131072 },
			{ id: "deepseek-v4-pro", name: "DeepSeek Pro", provider: "deepseek", reasoning: true, input: ["text"], contextWindow: 1048576, maxTokens: 131072 },
			{ id: "kimi-k3", name: "Kimi K3", provider: "kimi", reasoning: true, input: ["text", "image"], contextWindow: 262144, maxTokens: 65536 },
		] as any);

		const res = await requestJson(app, "PUT", "/api/settings/model-order", {
			modelOrder: ["kimi:kimi-k3", "ghost:missing", "deepseek:deepseek-v4-pro", "deepseek:deepseek-flash"],
			providerOrder: ["kimi", "ghost", "deepseek"],
		});
		expect(res.status).toBe(200);
		expect(getConfig().ui?.modelOrder).toEqual(["kimi:kimi-k3", "deepseek:deepseek-v4-pro", "deepseek:deepseek-flash"]);
		expect(getConfig().ui?.providerOrder).toEqual(["kimi", "deepseek"]);
		const body = res.body as {
			configuredModels: Array<{ provider: string; id: string }>;
			availableModels: Array<{ provider: string; id: string }>;
		};
		expect(body.configuredModels.map((m) => `${m.provider}:${m.id}`))
			.toEqual(["kimi:kimi-k3", "deepseek:deepseek-v4-pro", "deepseek:deepseek-flash"]);
		expect(body.availableModels.map((m) => `${m.provider}:${m.id}`))
			.toEqual(["kimi:kimi-k3", "deepseek:deepseek-v4-pro", "deepseek:deepseek-flash"]);
	});

	it("rejects empty model-order payloads", async () => {
		const { app } = createApp();
		const res = await requestJson(app, "PUT", "/api/settings/model-order", {});
		expect(res.status).toBe(400);
	});

	it("preserves order across provider and single-model renames and prunes on deletion", async () => {
		const { app, getConfig } = createApp();
		await requestJson(app, "PUT", "/api/settings/model-order", {
			modelOrder: ["kimi:kimi-k3", "deepseek:deepseek-v4-pro", "deepseek:deepseek-flash"],
			providerOrder: ["kimi", "deepseek"],
		});

		const renameProviderRes = await requestJson(app, "PUT", "/api/settings/providers", {
			providerId: "moonshot",
			previousProviderId: "kimi",
			baseUrl: "https://api.moonshot.cn/v1",
			apiKey: "",
			api: "openai-completions",
			preserveApiKey: true,
			models: getConfig().providers.kimi.models,
		});
		expect(renameProviderRes.status).toBe(200);
		expect(getConfig().ui?.providerOrder).toEqual(["moonshot", "deepseek"]);
		expect(getConfig().ui?.modelOrder).toEqual(["moonshot:kimi-k3", "deepseek:deepseek-v4-pro", "deepseek:deepseek-flash"]);

		const renameModelRes = await requestJson(app, "PUT", "/api/settings/providers", {
			providerId: "moonshot",
			renamedModel: { from: "kimi-k3", to: "kimi-k3.1-pro" },
			baseUrl: "https://api.moonshot.cn/v1",
			apiKey: "",
			api: "openai-completions",
			preserveApiKey: true,
			models: [{ ...getConfig().providers.moonshot.models[0], id: "kimi-k3.1-pro" }],
		});
		expect(renameModelRes.status).toBe(200);
		expect(getConfig().ui?.modelOrder).toEqual(["moonshot:kimi-k3.1-pro", "deepseek:deepseek-v4-pro", "deepseek:deepseek-flash"]);

		const delRes = await app.request("/api/settings/providers/moonshot/models/kimi-k3.1-pro", { method: "DELETE" });
		expect(delRes.status).toBe(200);
		expect(getConfig().ui?.modelOrder).toEqual(["deepseek:deepseek-v4-pro", "deepseek:deepseek-flash"]);
		expect(getConfig().ui?.providerOrder).toEqual(["deepseek"]);
	});

	it("keeps modelOrder and providerOrder intact through normalizeUiConfig", () => {
		const normalized = normalizeUiConfig({
			theme: "dark",
			closeBehavior: "hide",
			mathSingleDollar: false,
			modelOrder: ["a:1", "a:1", " ", "b:2"],
			providerOrder: ["a", "b", "a"],
		});
		expect(normalized.modelOrder).toEqual(["a:1", "b:2"]);
		expect(normalized.providerOrder).toEqual(["a", "b"]);
	});
});
