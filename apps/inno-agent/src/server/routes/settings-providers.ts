import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { probeProviderModels } from "../../agent/model-probe.js";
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
import { json, parseValidatedBody, readBody } from "../http-helpers.js";
import {
	ProbeModelsRequestSchema,
	SwitchModelRequestSchema,
	ThinkingLevelRequestSchema,
} from "../route-schemas.js";

export interface SettingsProvidersDeps {
	configStore: ConfigStore;
	buildSafeSettings: (config: InnoConfig) => Promise<unknown>;
}

async function syncProviderRuntime(updatedConfig: InnoConfig): Promise<void> {
	const session = getSessionIfInitialized();
	const executor = getAgentExecutor();
	// In worker-pool mode, executor.refreshConfiguredProviders() only broadcasts
	// to child workers. Also refresh the host ModelRegistry when the host session
	// is initialized so GET /api/settings (availableModels) and switchModel stay
	// in sync with config.json.
	if (session && executor.mode === "worker-pool") {
		await refreshConfiguredProviders(updatedConfig);
	}
	if (session || executor.mode === "worker-pool") {
		await executor.refreshConfiguredProviders(updatedConfig);
	}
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

export function parseProviderPayload(body: Record<string, unknown>): {
	providerId: string;
	previousProviderId?: string;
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
	const baseUrl = typeof body.baseUrl === "string" ? body.baseUrl.trim() : "";
	const apiKey = typeof body.apiKey === "string" ? body.apiKey : "";
	const api = typeof body.api === "string" ? body.api.trim() : "openai-completions";
	const headers = parseStringHeaders(body.headers);
	const rawModels = Array.isArray(body.models) ? body.models : [];
	const models = rawModels.map(parseModelConfig);
	return {
		providerId,
		...(previousProviderId ? { previousProviderId } : {}),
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
		preserveHeaders: !Object.prototype.hasOwnProperty.call(body, "headers"),
	};
}

/**
 * Provider, model, probe, and thinking-level sub-routes under /api/settings/*.
 */
export async function handleSettingsProviderRoutes(
	req: HttpReq,
	res: ServerResponse,
	method: string,
	url: string,
	deps: SettingsProvidersDeps,
): Promise<boolean> {
	const { configStore, buildSafeSettings } = deps;

	if (method === "POST" && url === "/api/settings/model") {
		const body = await parseValidatedBody(req, res, SwitchModelRequestSchema);
		if (!body) return true;
		const provider = (body.provider ?? "").trim();
		const model = (body.model ?? "").trim();
		if (!provider || !model) {
			json(res, 400, { error: "Missing provider or model" });
			return true;
		}

		// Validate against current config before switching the live runtime model.
		setDefaultModel({ ...configStore.get() }, provider, model);
		if (getSessionIfInitialized()) await switchModel(provider, model);
		await configStore.mutate((current) => setDefaultModel({ ...current }, provider, model));
		const currentModel = getSessionIfInitialized()?.model;
		json(res, 200, {
			defaultProvider: currentModel?.provider ?? provider,
			defaultModel: currentModel?.id ?? model,
		});
		return true;
	}

	// Set the level a model's conversation turns use. An empty level clears it
	// back to the model's default. Shares the config write path with the model
	// switch above; the runtime is updated after the save succeeds.
	if (method === "POST" && url === "/api/settings/thinking-level") {
		const body = await parseValidatedBody(req, res, ThinkingLevelRequestSchema);
		if (!body) return true;
		const provider = (body.provider ?? "").trim();
		const model = (body.model ?? "").trim();
		if (!provider || !model) {
			json(res, 400, { error: "Missing provider or model" });
			return true;
		}
		const currentConfig = configStore.get();
		const providerConfig = currentConfig.providers[provider];
		const target = providerConfig?.models.find((m) => m.id === model);
		if (!providerConfig || !target) {
			json(res, 404, { error: `Model ${provider}/${model} not found in config` });
			return true;
		}
		let level: ModelThinkingLevel | undefined;
		try {
			level = body.level == null || body.level === "" ? undefined : parseThinkingLevel(body.level);
		} catch (err) {
			json(res, 400, { error: err instanceof Error ? err.message : String(err) });
			return true;
		}
		const spec = resolveThinkingSpec(model, providerConfig);
		if (level && (!target.reasoning || (spec && !spec.levels.includes(level)))) {
			json(res, 400, { error: `Thinking level ${level} is not supported by ${model}` });
			return true;
		}
		await configStore.mutate((current) => setChatThinkingLevel(current, provider, model, level));
		applyChatThinkingLevel(provider, model);
		json(res, 200, { provider, model, chatThinkingLevel: level });
		return true;
	}

	if ((method === "PUT" || method === "POST" || method === "PATCH") && url === "/api/settings/providers") {
		const body = (await readBody(req)) as Record<string, unknown>;
		let payload: ReturnType<typeof parseProviderPayload>;
		try { payload = parseProviderPayload(body); } catch (err) {
			json(res, 400, { error: err instanceof Error ? err.message : String(err) });
			return true;
		}
		let updatedConfig: InnoConfig;
		try {
			updatedConfig = await configStore.mutate((current) =>
				upsertProvider(current, payload.providerId, payload.provider, {
					makeDefault: payload.makeDefault,
					preserveApiKey: payload.preserveApiKey,
					preserveHeaders: payload.preserveHeaders,
					previousProviderId: payload.previousProviderId,
				}),
			);
		} catch (err) {
			json(res, 400, { error: err instanceof Error ? err.message : String(err) });
			return true;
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
		json(res, 200, await buildSafeSettings(updatedConfig));
		return true;
	}

	// Probe a provider's model list server-side (the browser can't call
	// provider APIs directly due to CORS + API key exposure). If apiKey is
	// omitted, fall back to the stored key of an existing provider.
	if (method === "POST" && url === "/api/settings/providers/probe-models") {
		const body = await parseValidatedBody(req, res, ProbeModelsRequestSchema);
		if (!body) return true;
		const baseUrl = (body.baseUrl ?? "").trim();
		const api = body.api;
		let apiKey = (body.apiKey ?? "").trim();
		const providerId = (body.providerId ?? "").trim();
		if ((!apiKey || apiKey.startsWith("****")) && providerId) {
			const stored = configStore.get().providers?.[providerId];
			// Only reuse the stored secret when probing the same origin, so editing
			// baseUrl to an untrusted host cannot exfiltrate an existing API key.
			let sameOrigin = false;
			if (stored?.baseUrl && baseUrl) {
				try {
					sameOrigin = new URL(stored.baseUrl).origin === new URL(baseUrl).origin;
				} catch {
					sameOrigin = false;
				}
			}
			if (sameOrigin) apiKey = stored?.apiKey ?? "";
		}
		try {
			const result = await probeProviderModels({ baseUrl, apiKey, api });
			json(res, 200, result);
		} catch (err) {
			json(res, 400, { error: err instanceof Error ? err.message : String(err) });
		}
		return true;
	}

	// Delete a single model from a provider. Must be matched before the
	// provider-delete route below (which uses startsWith on the same prefix).
	if (method === "DELETE" && /^\/api\/settings\/providers\/[^/]+\/models\/[^/]+$/.test(url)) {
		const rest = url.slice("/api/settings/providers/".length);
		const [providerPart, modelPart] = rest.split("/models/");
		const providerId = decodeURIComponent(providerPart);
		const modelId = decodeURIComponent(modelPart);
		if (!providerId || !modelId) {
			json(res, 400, { error: "Missing provider or model id" });
			return true;
		}
		let updatedConfig: InnoConfig;
		try {
			updatedConfig = await configStore.mutate((current) => deleteModel(current, providerId, modelId));
			await syncProviderRuntime(updatedConfig);
		} catch (err) {
			logger.error({ err, providerId, modelId }, "failed to delete model");
			json(res, 400, { error: err instanceof Error ? err.message : String(err) });
			return true;
		}
		json(res, 200, await buildSafeSettings(updatedConfig));
		return true;
	}

	if (method === "DELETE" && url.startsWith("/api/settings/providers/")) {
		const providerId = decodeURIComponent(url.slice("/api/settings/providers/".length));
		if (!providerId) {
			json(res, 400, { error: "Missing provider id" });
			return true;
		}
		let updatedConfig: InnoConfig;
		try {
			updatedConfig = await configStore.mutate((current) => deleteProvider(current, providerId));
			await syncProviderRuntime(updatedConfig);
		} catch (err) {
			logger.error({ err, providerId }, "failed to delete provider");
			json(res, 400, { error: err instanceof Error ? err.message : String(err) });
			return true;
		}
		json(res, 200, await buildSafeSettings(updatedConfig));
		return true;
	}

	return false;
}
