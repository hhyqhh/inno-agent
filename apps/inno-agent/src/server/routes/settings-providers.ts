import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { honoJson, type HttpApp, parseHonoValidatedBody, type HttpContext } from "../hono-helpers.js";
import { probeProviderModels } from "../../agent/model-probe.js";
import { sameHttpOrigin } from "../../utils/network-safety.js";
import { getAgentExecutor } from "../../agent/executor.js";
import {
	applyChatThinkingLevel,
	getSessionIfInitialized,
	refreshConfiguredProviders,
	switchModel,
} from "../../agent/pi-runner.js";
import {
	deleteModel,
	deleteProvider,
	setChatThinkingLevel,
	setDefaultModel,
	setModelOrder,
	upsertProvider,
	type InnoConfig,
	type InnoModelConfig,
	type InnoProviderConfig,
} from "../../config.js";
import { logger } from "../../logger.js";
import { resolveThinkingSpec } from "../../shared/model-thinking-catalog.js";
import { parseThinkingLevel } from "../../shared/thinking-settings.js";
import { applyProviderProxyBypass } from "../../utils/proxy-bypass.js";
import type { ConfigStore } from "../config-store.js";
import {
	JsonObjectSchema,
	ModelOrderRequestSchema,
	ProbeModelsRequestSchema,
	SwitchModelRequestSchema,
	ThinkingLevelRequestSchema,
} from "../route-schemas.js";

export interface SettingsProvidersDeps {
	configStore: ConfigStore;
	buildSafeSettings: (config: InnoConfig) => Promise<unknown>;
}

async function syncProviderRuntime(updatedConfig: InnoConfig): Promise<void> {
	// Refresh the Master standalone ModelRegistry (if initialized) and broadcast
	// provider updates to worker processes.
	if (getSessionIfInitialized()) {
		await refreshConfiguredProviders(updatedConfig);
	}
	await getAgentExecutor().refreshConfiguredProviders(updatedConfig);
}

function parseModelConfig(value: unknown): InnoModelConfig {
	if (!value || typeof value !== "object") throw new Error("Invalid model");
	const record = value as Record<string, unknown>;
	const id = typeof record.id === "string" ? record.id.trim() : "";
	if (!id) throw new Error("Model id is required");
	return {
		id,
		name: typeof record.name === "string" && record.name.trim() ? record.name.trim() : id,
		reasoning: Boolean(record.reasoning),
		...(record.thinkingLevel !== undefined ? { thinkingLevel: parseThinkingLevel(record.thinkingLevel) } : {}),
		...(record.chatThinkingLevel !== undefined ? { chatThinkingLevel: parseThinkingLevel(record.chatThinkingLevel) } : {}),
		input: ("input" in record)
			? (Array.isArray(record.input) && record.input.includes("image") ? ["text", "image"] : ["text"])
			: ["text", "image"],
		contextWindow: typeof record.contextWindow === "number" ? record.contextWindow : Number(record.contextWindow ?? 128000),
		maxTokens: typeof record.maxTokens === "number" ? record.maxTokens : Number(record.maxTokens ?? 8192),
	};
}

function parseStringHeaders(value: unknown): Record<string, string> | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const headers: Record<string, string> = {};
	for (const [key, headerValue] of Object.entries(value as Record<string, unknown>)) {
		const normalizedKey = key.trim();
		if (normalizedKey && typeof headerValue === "string") {
			headers[normalizedKey] = headerValue;
		}
	}
	return Object.keys(headers).length > 0 ? headers : undefined;
}

function parseProviderPayload(body: Record<string, unknown>): {
	providerId: string;
	previousProviderId?: string;
	renamedModel?: { from: string; to: string };
	provider: InnoProviderConfig;
	makeDefault: boolean;
	preserveApiKey: boolean;
	preserveHeaders: boolean;
} {
	const providerId = typeof body.providerId === "string" ? body.providerId.trim() : "";
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(providerId)) {
		throw new Error("Provider id must use letters, numbers, dot, underscore, or dash");
	}
	const previousProviderId = typeof body.previousProviderId === "string" ? body.previousProviderId.trim() : "";
	let renamedModel: { from: string; to: string } | undefined;
	if (body.renamedModel && typeof body.renamedModel === "object" && !Array.isArray(body.renamedModel)) {
		const rawRename = body.renamedModel as Record<string, unknown>;
		const from = typeof rawRename.from === "string" ? rawRename.from.trim() : "";
		const to = typeof rawRename.to === "string" ? rawRename.to.trim() : "";
		if (from && to && from !== to) renamedModel = { from, to };
	}
	const baseUrl = typeof body.baseUrl === "string" ? body.baseUrl.trim() : "";
	const apiKey = typeof body.apiKey === "string" ? body.apiKey : "";
	const api = typeof body.api === "string" ? body.api.trim() : "openai-completions";
	const headers = parseStringHeaders(body.headers);
	const rawModels = Array.isArray(body.models) ? body.models : [];
	const models = rawModels.map(parseModelConfig);
	return {
		providerId,
		...(previousProviderId ? { previousProviderId } : {}),
		...(renamedModel ? { renamedModel } : {}),
		provider: {
			baseUrl,
			apiKey,
			api,
			...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
			...(body.authHeader === true ? { authHeader: true } : {}),
			...(body.bypassProxy === true ? { bypassProxy: true } : {}),
			models,
		},
		makeDefault: Boolean(body.makeDefault),
		preserveApiKey: Boolean(body.preserveApiKey),
		preserveHeaders: !Object.hasOwn(body, "headers"),
	};
}

/**
 * Provider, model, probe, and thinking-level sub-routes under /api/settings/*.
 */
export function registerSettingsProviderRoutes(app: HttpApp, deps: SettingsProvidersDeps) {
	const { configStore, buildSafeSettings } = deps;

	app.post("/api/settings/model", async (c) => {
		const body = await parseHonoValidatedBody(c, SwitchModelRequestSchema);
		const provider = (body.provider ?? "").trim();
		const model = (body.model ?? "").trim();
		if (!provider || !model) {
			return honoJson(c, 400, { error: "Missing provider or model" });
		}

		// Validate against current config before switching the live runtime model.
		const { providers } = configStore.get();
		if (!Object.hasOwn(providers, provider) || !providers[provider].models.some((item) => item.id === model)) {
			return honoJson(c, 404, { error: `Model ${provider}/${model} not found in config` });
		}
		if (getSessionIfInitialized()) await switchModel(provider, model);
		await configStore.mutate((current) => setDefaultModel({ ...current }, provider, model));
		const currentModel = getSessionIfInitialized()?.model;
		return honoJson(c, 200, {
			defaultProvider: currentModel?.provider ?? provider,
			defaultModel: currentModel?.id ?? model,
		});
	});

	// Set the level a model's conversation turns use. An empty level clears it
	// back to the model's default. Shares the config write path with the model
	// switch above; the runtime is updated after the save succeeds.
	app.post("/api/settings/thinking-level", async (c) => {
		const body = await parseHonoValidatedBody(c, ThinkingLevelRequestSchema);
		const provider = (body.provider ?? "").trim();
		const model = (body.model ?? "").trim();
		if (!provider || !model) {
			return honoJson(c, 400, { error: "Missing provider or model" });
		}
		const currentConfig = configStore.get();
		const providerConfig = currentConfig.providers[provider];
		const target = providerConfig?.models.find((m) => m.id === model);
		if (!providerConfig || !target) {
			return honoJson(c, 404, { error: `Model ${provider}/${model} not found in config` });
		}
		let level: ModelThinkingLevel | undefined;
		try {
			level = body.level == null || body.level === "" ? undefined : parseThinkingLevel(body.level);
		} catch (err) {
			return honoJson(c, 400, { error: err instanceof Error ? err.message : String(err) });
		}
		const spec = resolveThinkingSpec(model, providerConfig);
		if (level && (!target.reasoning || (spec && !spec.levels.includes(level)))) {
			return honoJson(c, 400, { error: `Thinking level ${level} is not supported by ${model}` });
		}
		await configStore.mutate((current) => setChatThinkingLevel(current, provider, model, level));
		applyChatThinkingLevel(provider, model);
		logger.info({ provider, model, chatThinkingLevel: level ?? null }, "chat thinking level updated");
		return honoJson(c, 200, { provider, model, chatThinkingLevel: level });
	});

	const saveProvider = async (c: HttpContext) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		let payload: ReturnType<typeof parseProviderPayload>;
		try { payload = parseProviderPayload(body); } catch (err) {
			return honoJson(c, 400, { error: err instanceof Error ? err.message : String(err) });
		}
		let updatedConfig: InnoConfig;
		try {
			updatedConfig = await configStore.mutate((current) =>
				upsertProvider(current, payload.providerId, payload.provider, {
					makeDefault: payload.makeDefault,
					preserveApiKey: payload.preserveApiKey,
					preserveHeaders: payload.preserveHeaders,
					previousProviderId: payload.previousProviderId,
					renamedModel: payload.renamedModel,
				}),
			);
		} catch (err) {
			return honoJson(c, 400, { error: err instanceof Error ? err.message : String(err) });
		}
		applyProviderProxyBypass(updatedConfig);
		const session = getSessionIfInitialized();
		await syncProviderRuntime(updatedConfig);
		const active = session?.model;
		const matchedPrev = payload.previousProviderId && active?.provider === payload.previousProviderId;
		const editingActive = (active?.provider === payload.providerId || matchedPrev) && payload.provider.models.some(m => m.id === active!.id);
		if (session && (payload.makeDefault || editingActive)) {
			const targetProvider = payload.makeDefault ? updatedConfig.defaultProvider : payload.providerId;
			const targetModel = payload.makeDefault ? updatedConfig.defaultModel : active!.id;
			if (targetProvider && targetModel) {
				await switchModel(targetProvider, targetModel);
				if (payload.makeDefault) {
					updatedConfig = await configStore.mutate((current) => setDefaultModel({ ...current }, targetProvider, targetModel));
				}
			}
		}
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	};
	app.put("/api/settings/providers", saveProvider);
	app.post("/api/settings/providers", saveProvider);
	app.patch("/api/settings/providers", saveProvider);

	app.put("/api/settings/model-order", async (c) => {
		const body = await parseHonoValidatedBody(c, ModelOrderRequestSchema);
		if (body.modelOrder === undefined && body.providerOrder === undefined) {
			return honoJson(c, 400, { error: "modelOrder or providerOrder is required" });
		}
		const updatedConfig = await configStore.mutate((current) =>
			setModelOrder(current, {
				...(body.modelOrder !== undefined ? { modelOrder: body.modelOrder } : {}),
				...(body.providerOrder !== undefined ? { providerOrder: body.providerOrder } : {}),
			}),
		);
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	// Probe a provider's model list server-side (the browser can't call
	// provider APIs directly due to CORS + API key exposure). If apiKey is
	// omitted, fall back to the stored key of an existing provider.
	app.post("/api/settings/providers/probe-models", async (c) => {
		const body = await parseHonoValidatedBody(c, ProbeModelsRequestSchema);
		const baseUrl = (body.baseUrl ?? "").trim();
		const api = body.api;
		let apiKey = (body.apiKey ?? "").trim();
		const providerId = (body.providerId ?? "").trim();
		if ((!apiKey || apiKey.startsWith("****")) && providerId) {
			const stored = configStore.get().providers?.[providerId];
			// Only reuse the stored secret when probing the same origin, so editing
			// baseUrl to an untrusted host cannot exfiltrate an existing API key.
			apiKey = sameHttpOrigin(stored?.baseUrl, baseUrl) ? (stored?.apiKey ?? "") : "";
		}
		try {
			const result = await probeProviderModels({ baseUrl, apiKey, api });
			return honoJson(c, 200, result);
		} catch (err) {
			return honoJson(c, 400, { error: err instanceof Error ? err.message : String(err) });
		}
	});

	app.delete("/api/settings/providers/:providerId/models/:modelId", async (c) => {
		const { providerId, modelId } = c.req.param();
		if (!providerId || !modelId) {
			return honoJson(c, 400, { error: "Missing provider or model id" });
		}
		let updatedConfig: InnoConfig;
		try {
			updatedConfig = await configStore.mutate((current) => deleteModel(current, providerId, modelId));
			await syncProviderRuntime(updatedConfig);
		} catch (err) {
			logger.error({ err, providerId, modelId }, "failed to delete model");
			return honoJson(c, 400, { error: err instanceof Error ? err.message : String(err) });
		}
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	app.delete("/api/settings/providers/:providerId", async (c) => {
		const providerId = c.req.param("providerId");
		if (!providerId) {
			return honoJson(c, 400, { error: "Missing provider id" });
		}
		let updatedConfig: InnoConfig;
		try {
			updatedConfig = await configStore.mutate((current) => deleteProvider(current, providerId));
			await syncProviderRuntime(updatedConfig);
		} catch (err) {
			logger.error({ err, providerId }, "failed to delete provider");
			return honoJson(c, 400, { error: err instanceof Error ? err.message : String(err) });
		}
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});
}
