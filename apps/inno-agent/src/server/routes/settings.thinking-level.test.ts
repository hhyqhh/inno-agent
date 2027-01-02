import { routeTestApp, requestJson } from "../http-test-helpers.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InnoConfig } from "../../config.js";
import { getAgentExecutor, setAgentExecutor } from "../../agent/executor.js";
import { applyChatThinkingLevel, refreshConfiguredProviders, switchModel, syncConfig } from "../../agent/pi-runner.js";
import { createMemoryConfigStore } from "../config-store.js";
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

const deepseek = { baseUrl: "https://api.deepseek.com/v1", apiKey: "secret", models: [
	{ id: "deepseek-flash", name: "DeepSeek Flash", reasoning: true, input: ["text"] as ["text"], contextWindow: 128000, maxTokens: 8192 },
	{ id: "custom-model", name: "Custom", reasoning: true, input: ["text"] as ["text"], contextWindow: 128000, maxTokens: 8192 },
	{ id: "plain-model", name: "Plain", reasoning: false, input: ["text"] as ["text"], contextWindow: 128000, maxTokens: 8192 },
] };

describe("thinking level settings route", () => {
	let config: InnoConfig;

	afterEach(() => vi.clearAllMocks());

	async function request(method: string, url: string, body?: unknown): Promise<{ status: number; payload: any }> {
		config = { defaultProvider: "deepseek", defaultModel: "deepseek-flash", providers: { deepseek } } as InnoConfig;
		const configStore = createMemoryConfigStore(config, {
			onSync: (next) => {
				config = next;
				syncConfig(next);
			},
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
		const result = await requestJson(app, method, url, body);
		return { status: result.status, payload: result.body };
	}

	const stored = (id: string) => config.providers.deepseek.models.find((model) => model.id === id);

	it.each(["deepseek", "missing", "constructor"])("rejects unknown model for %s before switching or saving", async (provider) => {
		const result = await request("POST", "/api/settings/model", { provider, model: "unknown" });
		expect(result).toMatchObject({ status: 404, payload: { error: expect.stringContaining("not found") } });
		expect(config.defaultModel).toBe("deepseek-flash");
		expect(switchModel).not.toHaveBeenCalled();
		expect(syncConfig).not.toHaveBeenCalled();
	});

	it("stores the chat level and applies it after the save", async () => {
		const result = await request("POST", "/api/settings/thinking-level", { provider: "deepseek", model: "deepseek-flash", level: "xhigh" });
		expect(result.status).toBe(200);
		expect(result.payload).toEqual({ provider: "deepseek", model: "deepseek-flash", chatThinkingLevel: "xhigh" });
		expect(stored("deepseek-flash")?.chatThinkingLevel).toBe("xhigh");
		expect(syncConfig).toHaveBeenCalledOnce();
		expect(applyChatThinkingLevel).toHaveBeenCalledExactlyOnceWith("deepseek", "deepseek-flash");
	});

	it("clears the chat level back to the default with an empty value", async () => {
		await request("POST", "/api/settings/thinking-level", { provider: "deepseek", model: "deepseek-flash", level: "low" });
		const result = await request("POST", "/api/settings/thinking-level", { provider: "deepseek", model: "deepseek-flash", level: null });
		expect(result.status).toBe(200);
		expect(stored("deepseek-flash")).not.toHaveProperty("chatThinkingLevel");
	});

	it.each([
		["rejects a level the model does not support", { provider: "deepseek", model: "deepseek-flash", level: "medium" }],
		["rejects a level on a model without reasoning", { provider: "deepseek", model: "plain-model", level: "low" }],
	])("%s", async (_name, body) => {
		const result = await request("POST", "/api/settings/thinking-level", body);
		expect(result.status).toBe(400);
		expect(applyChatThinkingLevel).not.toHaveBeenCalled();
	});

	it("accepts any known level for a model outside the catalog and exposes chat-only xhigh/max stops", async () => {
		const result = await request("POST", "/api/settings/thinking-level", { provider: "deepseek", model: "custom-model", level: "max" });
		expect(result.status).toBe(200);
		expect(stored("custom-model")?.chatThinkingLevel).toBe("max");
		const safe = await buildSafeSettings(config);
		expect(safe.configuredModels.find((m) => m.id === "custom-model")?.thinkingLevels).toContain("max");
	});

	it("reports clamped default or persisted chatThinkingLevel as activeThinkingLevel when Master has no session", async () => {
		piRunner.getSessionIfInitialized.mockReturnValue(null);
		const fresh = await request("GET", "/api/settings");
		// deepseek-flash supports off/low/high/xhigh, so DEFAULT_CHAT_THINKING_LEVEL ("medium") clamps up to "high".
		expect(fresh.payload.activeThinkingLevel).toBe("high");
		await request("POST", "/api/settings/thinking-level", { provider: "deepseek", model: "deepseek-flash", level: "xhigh" });
		const afterSave = await buildSafeSettings(config);
		expect(afterSave.activeThinkingLevel).toBe("xhigh");
	});

	it.each([
		[404, "an unknown model", { provider: "deepseek", model: "nope", level: "low" }],
		[400, "an unknown level", { provider: "deepseek", model: "deepseek-flash", level: "ultra" }],
		[400, "a missing model", { provider: "deepseek", level: "low" }],
	])("returns %i for %s", async (status, _name, body) => {
		expect((await request("POST", "/api/settings/thinking-level", body)).status).toBe(status);
	});

	it("reports each model's slider stops in the settings view", async () => {
		const result = await request("GET", "/api/settings");
		const models = result.payload.configuredModels as Array<Record<string, any>>;
		expect(models.find((model) => model.id === "deepseek-flash")).toMatchObject({
			thinkingLevels: ["off", "low", "high", "xhigh"],
			// xhigh reaches DeepSeek as "max".
			thinkingLabels: { xhigh: "max" },
		});
		// A model outside the catalog offers the SDK's levels, with the extended ones hidden.
		expect(models.find((model) => model.id === "custom-model")).toMatchObject({ thinkingLevels: ["off", "minimal", "low", "medium", "high"], thinkingLabels: {} });
		expect(models.find((model) => model.id === "plain-model")).toMatchObject({ thinkingLevels: ["off"] });
	});

	it("keeps availableModels in config.providers order even when the runtime registry returns a different order", async () => {
		piRunner.getSessionIfInitialized.mockReturnValue({ model: { provider: "deepseek", id: "deepseek-flash" }, thinkingLevel: "high" } as any);
		piRunner.getAvailableModels.mockReturnValue([
			{ id: "plain-model", name: "Plain", provider: "deepseek", reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 8192 },
			{ id: "extra-sdk-model", name: "Extra", provider: "other", reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 8192 },
			{ id: "deepseek-flash", name: "DeepSeek Flash", provider: "deepseek", reasoning: true, input: ["text"], contextWindow: 128000, maxTokens: 8192 },
			{ id: "custom-model", name: "Custom", provider: "deepseek", reasoning: true, input: ["text"], contextWindow: 128000, maxTokens: 8192 },
		] as any);
		const result = await request("GET", "/api/settings");
		const ids = (result.payload.availableModels as Array<{ id: string }>).map((m) => m.id);
		expect(ids).toEqual(["deepseek-flash", "custom-model", "plain-model", "extra-sdk-model"]);
	});

	it("allows deleting the active default model and leaves defaultModel unselected", async () => {
		const result = await request("DELETE", "/api/settings/providers/deepseek/models/deepseek-flash");
		expect(result.status).toBe(200);
		expect(result.payload.defaultProvider).toBe("");
		expect(result.payload.defaultModel).toBe("");
	});

	it("allows deleting the last provider and leaves providers empty", async () => {
		const result = await request("DELETE", "/api/settings/providers/deepseek");
		expect(result.status).toBe(200);
		expect(result.payload.providers).toEqual({});
		expect(result.payload.defaultProvider).toBe("");
		expect(result.payload.defaultModel).toBe("");
	});

	it("renames a custom provider while preserving its apiKey and defaultProvider reference", async () => {
		const result = await request("PUT", "/api/settings/providers", {
			providerId: "my-deepseek",
			previousProviderId: "deepseek",
			baseUrl: "https://api.deepseek.com/v1",
			apiKey: "",
			api: "openai-completions",
			preserveApiKey: true,
			models: [deepseek.models[0]],
		});
		expect(result.status).toBe(200);
		expect(result.payload.providers["my-deepseek"]).toBeTruthy();
		expect(result.payload.providers["deepseek"]).toBeUndefined();
		expect(result.payload.defaultProvider).toBe("my-deepseek");
		expect(config.providers["my-deepseek"]?.apiKey).toBe("secret");
	});

	it("refreshes the host model registry in worker-pool mode and prefers configured model names", async () => {
		const originalExecutor = getAgentExecutor();
		const workerRefresh = vi.fn(async () => {});
		setAgentExecutor({
			...originalExecutor,
			mode: "worker-pool",
			refreshConfiguredProviders: workerRefresh,
		});
		try {
			piRunner.getSessionIfInitialized.mockReturnValue({ model: { provider: "deepseek", id: "deepseek-flash" }, thinkingLevel: "high" } as any);
			piRunner.getAvailableModels.mockReturnValue([
				{ id: "deepseek-flash", name: "DeepSeek V4.1 Flash 1017", provider: "deepseek", reasoning: true, input: ["text"], contextWindow: 1048576, maxTokens: 131072 },
			] as any);
			const result = await request("PUT", "/api/settings/providers", {
				providerId: "deepseek",
				baseUrl: "https://api.deepseek.com/v1",
				apiKey: "",
				api: "openai-completions",
				preserveApiKey: true,
				models: [{ ...deepseek.models[0], name: "DeepSeek V4.1 Flash 1214" }],
			});
			expect(result.status).toBe(200);
			expect(refreshConfiguredProviders).toHaveBeenCalledOnce();
			expect(workerRefresh).toHaveBeenCalledOnce();
			expect(result.payload.availableModels[0]?.name).toBe("DeepSeek V4.1 Flash 1214");
		} finally {
			setAgentExecutor(originalExecutor);
		}
	});
});
