import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import { probeProviderModels } from "../../agent/model-probe.js";
import {
	applyChatThinkingLevel,
	getAvailableModels,
	getSessionIfInitialized,
	refreshConfiguredProviders,
	switchModel,
	syncConfig,
} from "../../agent/pi-runner.js";
import {
	deleteModel,
	deleteProvider,
	isCodemodeEnabled,
	isComputerUseEnabled,
	normalizeContentHubConfig,
	normalizeSmartInputConfig,
	normalizeHomeShortcuts,
	normalizeRecentFiles,
	normalizeSidebarState,
	normalizeUiConfig,
	saveConfig,
	setChatThinkingLevel,
	setDefaultModel,
	upsertProvider,
	type InnoConfig,
	type InnoModelConfig,
	type InnoProviderConfig,
	type InnoSmartInputConfig,
} from "../../config.js";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import { resolveThinkingSpec, thinkingLabel, type ThinkingLabel, type ThinkingLevel } from "../../shared/model-thinking-catalog.js";
import { manualThinkingLevelMap, parseThinkingLevel } from "../../shared/thinking-settings.js";
import { logger } from "../../logger.js";
import { checkLatestVersion } from "../version-check.js";
import {
	getWebAccessSettingsView,
	updateWebAccessSettings,
} from "../../agent/web-access-config.js";
import { writePermissionPolicyConfig } from "../../agent/permission-system-config.js";
import {
	getSmartCompactSettingsView,
	isSmartCompactPreset,
	updateSmartCompactPreset,
} from "../../agent/smart-compact-extension.js";
import {
	deleteManagedServer,
	getMcpOverview,
	setManagedServerDisabled,
	upsertManagedServer,
	type McpServerEntry,
} from "../../mcp/mcp-config-store.js";
import type { RuntimePaths } from "../../runtime.js";
import { applyProviderProxyBypass } from "../../utils/proxy-bypass.js";
import { json, matchRoute, readBody } from "../http-helpers.js";
import { handleFontRoutes } from "./fonts.js";

/**
 * Server state the settings routes touch. `config` is reassigned on every
 * write endpoint, so it flows through getter/setter; the three callbacks are
 * owned by server.ts (they serve other route domains too).
 */
export interface SettingsRouteContext {
	paths: RuntimePaths;
	getConfig: () => InnoConfig;
	setConfig: (config: InnoConfig) => void;
	/** Serialized multi-process safe config mutator owned by server.ts. */
	mutateConfig?: (updater: (current: InnoConfig) => InnoConfig | void | Promise<InnoConfig | void>) => Promise<InnoConfig>;
	reloadFeishuChannel: () => Promise<void>;
	/** Hot-reload all configured channels (Feishu, QQ, WeChat) after channel settings change. */
	reloadChannels?: () => Promise<void>;
	scheduleSkillsReload: () => void;
	invalidateContentSource: () => void;
}

// ---------------------------------------------------------------------------
// Helpers moved verbatim from server.ts (only used by this route domain).
// ---------------------------------------------------------------------------

function maskSecret(value: string | undefined): string {
	return value ? `****${value.slice(-4)}` : "";
}

function providerModelToRuntimeModel(model: InnoModelConfig, provider: string, baseUrl: string, api?: string) {
	return {
		id: model.id,
		name: model.name,
		provider,
		reasoning: model.reasoning,
		thinkingLevel: model.thinkingLevel,
		chatThinkingLevel: model.chatThinkingLevel,
		input: model.input,
		contextWindow: model.contextWindow,
		maxTokens: model.maxTokens,
		baseUrl,
		api,
		...describeThinkingLevels(model, { baseUrl, api }),
	};
}

/**
 * Slider stops for a model as the SDK will actually accept them. A registered
 * runtime model already carries its level map; a configured-only model is
 * resolved through the thinking catalog, keeping the legacy manual opt-in for
 * models the catalog does not know. `thinkingLabels` holds only stops whose
 * display name differs from the level itself.
 */
function describeThinkingLevels(
	model: { id: string; reasoning: boolean; thinkingLevel?: ModelThinkingLevel },
	target: { baseUrl?: string; api?: string },
	runtimeModel?: Model<any>,
): { thinkingLevels: ThinkingLevel[]; thinkingLabels: Partial<Record<ThinkingLevel, ThinkingLabel>> } {
	const spec = resolveThinkingSpec(model.id, target);
	const map = runtimeModel?.thinkingLevelMap ?? spec?.map ?? manualThinkingLevelMap(model.thinkingLevel);
	const levels = getSupportedThinkingLevels(runtimeModel ?? ({ reasoning: model.reasoning, thinkingLevelMap: map } as Model<any>));
	const thinkingLabels: Partial<Record<ThinkingLevel, ThinkingLabel>> = {};
	for (const level of levels) {
		const label = spec ? thinkingLabel(spec, level) : level;
		if (label !== level) thinkingLabels[level] = label;
	}
	return { thinkingLevels: levels, thinkingLabels };
}

function buildSafeSettings(config: InnoConfig) {
	// Settings are available while Agent extensions are still initializing.
	const session = getSessionIfInitialized();
	const currentModel = session?.model;
	const configuredModels = Object.entries(config.providers).flatMap(([providerId, providerConfig]) =>
		providerConfig.models.map((model) => providerModelToRuntimeModel(model, providerId, providerConfig.baseUrl, providerConfig.api)),
	);
	// Pin configured models to their config.providers order so cold-start
	// fallback (configuredModels) and post-init registry reads (getAvailableModels)
	// never reorder the model picker mid-session.
	const configuredOrder = new Map<string, number>();
	configuredModels.forEach((model, index) => {
		const key = `${model.provider}\0${model.id}`;
		if (!configuredOrder.has(key)) configuredOrder.set(key, index);
	});
	const sourceModels = session ? getAvailableModels() : configuredModels;
	const orderedModels = sourceModels
		.map((model, index) => ({ model, index, rank: configuredOrder.get(`${model.provider}\0${model.id}`) }))
		.sort((a, b) => {
			if (a.rank !== undefined && b.rank !== undefined) return a.rank - b.rank;
			if (a.rank !== undefined) return -1;
			if (b.rank !== undefined) return 1;
			return a.index - b.index;
		})
		.map((entry) => entry.model);
	const availableModels = orderedModels.map((model) => {
		const configured = config.providers[model.provider]?.models.find((m) => m.id === model.id);
		return {
			id: model.id,
			name: model.name,
			provider: model.provider,
			reasoning: model.reasoning,
			thinkingLevel: configured?.thinkingLevel,
			chatThinkingLevel: configured?.chatThinkingLevel,
			input: model.input,
			contextWindow: model.contextWindow,
			maxTokens: model.maxTokens,
			baseUrl: model.baseUrl,
			// Only a registered runtime model carries the level map the SDK sees.
			...describeThinkingLevels(configured ?? { id: model.id, reasoning: model.reasoning }, model, session ? (model as Model<any>) : undefined),
		};
	});

	// When config explicitly has no selected default model (e.g. after deleting
	// the active model), report empty strings instead of falling back to a stale
	// runtime session model.
	const hasConfigDefault = Boolean(config.defaultProvider && config.defaultModel);
	const runtimeMatchesConfigured = Boolean(
		hasConfigDefault &&
			currentModel &&
			config.providers[currentModel.provider]?.models.some((m) => m.id === currentModel.id),
	);

	return {
		...config,
		defaultProvider: hasConfigDefault ? (runtimeMatchesConfigured ? currentModel!.provider : config.defaultProvider) : "",
		defaultModel: hasConfigDefault ? (runtimeMatchesConfigured ? currentModel!.id : config.defaultModel) : "",
		// The level the running session is at, for display before any level is chosen.
		activeThinkingLevel: hasConfigDefault ? session?.thinkingLevel : undefined,
		configuredModels,
		availableModels,
		providers: Object.fromEntries(
			Object.entries(config.providers).map(([providerId, providerConfig]) => [
				providerId,
				{
					...providerConfig,
					apiKey: maskSecret(providerConfig.apiKey),
					headers: providerConfig.headers
						? Object.fromEntries(Object.entries(providerConfig.headers).map(([key, value]) => [key, maskSecret(value)]))
						: undefined,
				},
			]),
		),
		feishu: config.feishu
			? { ...config.feishu, appSecret: config.feishu.appSecret ? "****" : "" }
			: undefined,
		bridge: config.bridge
			? { token: maskSecret(config.bridge.token) }
			: undefined,
		github: config.github
			? { token: maskSecret(config.github.token) }
			: undefined,
		ocrApi: config.ocrApi
			? {
				token: maskSecret(config.ocrApi.token),
				model: config.ocrApi.model,
				baseUrl: config.ocrApi.baseUrl,
			}
			: undefined,
		tavily: config.tavily
			? { apiKey: maskSecret(config.tavily.apiKey) }
			: undefined,
		contentHub: config.contentHub
			? { ...config.contentHub, token: maskSecret(config.contentHub.token) }
			: undefined,
		// Effective computer-use state for the settings UI: `enabled` resolves
		// the INNO_DESKTOP default, `explicit` is the user's override (null =
		// unset). Changes only take effect on server restart (the extension
		// registers its tools at session init).
		computerUse: {
			enabled: isComputerUseEnabled(config),
			explicit: config.plugins?.computerUse?.enabled ?? null,
			isDesktop: process.env.INNO_DESKTOP === "1",
		},
		// Codemode toggle state for the settings UI. Like computer use, the
		// change only takes effect on server restart (the extension registers
		// at session init and defaultTools syncs at bootstrap).
		codemode: {
			enabled: isCodemodeEnabled(config),
		},
		// Enablement lives in Inno config; threshold presets live in the global
		// Pi file that Smart Compact actually reads.
		smartCompact: getSmartCompactSettingsView(config),
	};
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
 * /api/settings* and /api/mcp* route domain. Returns true when the request
 * was handled. Extracted verbatim from server.ts during the P2 route split —
 * behavior unchanged.
 */
export async function handleSettingsRoutes(
	req: HttpReq,
	res: ServerResponse,
	method: string,
	url: string,
	ctx: SettingsRouteContext,
): Promise<boolean> {
	if (await handleFontRoutes(res, method, url)) return true;
	const { paths } = ctx;
	// Always read/mutate through the serialized owner after awaiting request
	// bodies or provider calls so concurrent settings/plugin writes never
	// overwrite each other from a stale pre-await snapshot.
	const applyConfigUpdate = async (
		updater: (current: InnoConfig) => InnoConfig | void,
		options?: { sync?: boolean },
	): Promise<InnoConfig> => {
		if (ctx.mutateConfig) {
			return ctx.mutateConfig(updater);
		}
		const latest = ctx.getConfig();
		const draft = updater(latest) ?? latest;
		const saved = saveConfig(paths.configPath, draft);
		ctx.setConfig(saved);
		if (options?.sync !== false) syncConfig(saved);
		return saved;
	};

	if (method === "GET" && url === "/api/settings") {
		json(res, 200, buildSafeSettings(ctx.getConfig()));
		return true;
	}

	if (method === "POST" && url === "/api/settings/model") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const provider = typeof body.provider === "string" ? body.provider.trim() : "";
		const model = typeof body.model === "string" ? body.model.trim() : "";
		if (!provider || !model) {
			json(res, 400, { error: "Missing provider or model" });
			return true;
		}

		// Validate against current config before switching the live runtime model.
		setDefaultModel({ ...ctx.getConfig() }, provider, model);
		if (getSessionIfInitialized()) await switchModel(provider, model);
		await applyConfigUpdate((current) => setDefaultModel({ ...current }, provider, model));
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
		const body = (await readBody(req)) as Record<string, unknown>;
		const provider = typeof body.provider === "string" ? body.provider.trim() : "";
		const model = typeof body.model === "string" ? body.model.trim() : "";
		if (!provider || !model) {
			json(res, 400, { error: "Missing provider or model" });
			return true;
		}
		const currentConfig = ctx.getConfig();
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
		await applyConfigUpdate((current) => setChatThinkingLevel(current, provider, model, level));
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
			updatedConfig = await applyConfigUpdate((current) =>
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
		if (session) await refreshConfiguredProviders(updatedConfig);
		const active = session?.model;
		const matchedPrev = payload.previousProviderId && active?.provider === payload.previousProviderId;
		const editingActive = (active?.provider === payload.providerId || matchedPrev) && payload.provider.models.some(m => m.id === active!.id);
		if (session && (payload.makeDefault || editingActive)) {
			const targetProvider = payload.makeDefault ? updatedConfig.defaultProvider : payload.providerId;
			const targetModel = payload.makeDefault ? updatedConfig.defaultModel : active!.id;
			if (targetProvider && targetModel) {
				await switchModel(targetProvider, targetModel);
				if (payload.makeDefault) {
					updatedConfig = await applyConfigUpdate((current) => setDefaultModel({ ...current }, targetProvider, targetModel));
				}
			}
		}
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// Probe a provider's model list server-side (the browser can't call
	// provider APIs directly due to CORS + API key exposure). If apiKey is
	// omitted, fall back to the stored key of an existing provider.
	if (method === "POST" && url === "/api/settings/providers/probe-models") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const baseUrl = typeof body.baseUrl === "string" ? body.baseUrl.trim() : "";
		const api = typeof body.api === "string" ? body.api : undefined;
		let apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
		const providerId = typeof body.providerId === "string" ? body.providerId.trim() : "";
		if ((!apiKey || apiKey.startsWith("****")) && providerId) {
			const stored = ctx.getConfig().providers?.[providerId];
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
			updatedConfig = await applyConfigUpdate((current) => deleteModel(current, providerId, modelId));
			if (getSessionIfInitialized()) await refreshConfiguredProviders(updatedConfig);
		} catch (err) {
			logger.error({ err, providerId, modelId }, "failed to delete model");
			json(res, 400, { error: err instanceof Error ? err.message : String(err) });
			return true;
		}
		json(res, 200, buildSafeSettings(updatedConfig));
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
			updatedConfig = await applyConfigUpdate((current) => deleteProvider(current, providerId));
			if (getSessionIfInitialized()) await refreshConfiguredProviders(updatedConfig);
		} catch (err) {
			logger.error({ err }, "failed to update channel settings");
			json(res, 400, { error: err instanceof Error ? err.message : String(err) });
			return true;
		}
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// --- Channels Settings ---
	if (method === "PUT" && url === "/api/settings/channels") {
		const body = (await readBody(req)) as Record<string, unknown>;
		let updatedConfig: InnoConfig;
		try {
			updatedConfig = await applyConfigUpdate((current) => {
				const next: InnoConfig = { ...current };
				// Update feishu config
				if (body.feishu && typeof body.feishu === "object") {
					const feishuBody = body.feishu as Record<string, unknown>;
					const appId = typeof feishuBody.appId === "string" ? feishuBody.appId.trim() : "";
					const appSecret = typeof feishuBody.appSecret === "string" ? feishuBody.appSecret.trim() : "";
					if (appId) {
						next.feishu = {
							appId,
							appSecret: appSecret || current.feishu?.appSecret || "",
						};
					}
				}
				// Update channels config
				if (body.channels && typeof body.channels === "object") {
					const channels = body.channels as Record<string, unknown>;
					const nextChannels: Record<string, unknown> = { ...(current.channels ?? {}) };
					for (const name of ["feishu", "qq", "wechat"] as const) {
						const ch = channels[name];
						if (ch && typeof ch === "object") {
							const chObj = ch as Record<string, unknown>;
							nextChannels[name] = {
								...(nextChannels[name] as object ?? {}),
								enabled: typeof chObj.enabled === "boolean" ? chObj.enabled : false,
								...(typeof chObj.personalOnly === "boolean" ? { personalOnly: chObj.personalOnly } : {}),
								...(Array.isArray(chObj.allowedUserIds) ? { allowedUserIds: chObj.allowedUserIds.filter((v: unknown) => typeof v === "string") } : {}),
								...(typeof chObj.mode === "string" ? { mode: chObj.mode } : {}),
								...(typeof chObj.sidecarBaseUrl === "string" ? { sidecarBaseUrl: chObj.sidecarBaseUrl.trim() } : {}),
							};
						}
					}
					next.channels = nextChannels as InnoConfig["channels"];
				}
				// Update bridge config
				if (body.bridge && typeof body.bridge === "object") {
					const bridgeBody = body.bridge as Record<string, unknown>;
					const token = typeof bridgeBody.token === "string" ? bridgeBody.token.trim() : "";
					if (token && !token.startsWith("****")) {
						next.bridge = { token };
					}
				}
				return next;
			});
		} catch (err) {
			logger.warn({ err }, "failed to update channel settings");
			json(res, 400, { error: err instanceof Error ? err.message : String(err) });
			return true;
		}

		// Hot-reload all channels (Feishu, QQ, WeChat, bridge token) so
		// enabling, disabling, or rotating credentials takes effect immediately.
		try {
			if (ctx.reloadChannels) {
				await ctx.reloadChannels();
			} else {
				await ctx.reloadFeishuChannel();
			}
		} catch (err) {
			logger.warn({ err }, "channels hot-reload failed");
		}

		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// --- Memory Settings (L3 cross-conversation recall toggle) ---
	if (method === "PUT" && url === "/api/settings/memory") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const keys = ["l1Enabled", "l2Enabled", "l3Enabled"] as const;
		if (keys.every((k) => typeof body[k] !== "boolean")) {
			json(res, 400, { error: "Provide at least one of l1Enabled / l2Enabled / l3Enabled (boolean)" });
			return true;
		}
		for (const k of keys) {
			if (body[k] !== undefined && typeof body[k] !== "boolean") {
				json(res, 400, { error: `${k} must be a boolean` });
				return true;
			}
		}
		// Merge over current values so a partial payload leaves the other
		// layers untouched. normalizeMemoryConfig backfills defaults.
		const updatedConfig = await applyConfigUpdate((current) => {
			const prev = current.memory ?? { l1Enabled: true, l2Enabled: true, l3Enabled: true };
			return {
				...current,
				memory: {
					l1Enabled: typeof body.l1Enabled === "boolean" ? body.l1Enabled : prev.l1Enabled,
					l2Enabled: typeof body.l2Enabled === "boolean" ? body.l2Enabled : prev.l2Enabled,
					l3Enabled: typeof body.l3Enabled === "boolean" ? body.l3Enabled : prev.l3Enabled,
				},
			};
		});
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// --- Computer use toggle. Persists plugins.computerUse.enabled. The
	// extension registers its tools once per process (the extension factory
	// runs at session init), so the change only takes effect on the next
	// server restart — the response flags this so the UI can say so. ---
	if (method === "PUT" && url === "/api/settings/computer-use") {
		const body = (await readBody(req)) as Record<string, unknown>;
		if (typeof body.enabled !== "boolean") {
			json(res, 400, { error: "enabled must be a boolean" });
			return true;
		}
		const updatedConfig = await applyConfigUpdate((current) => ({
			...current,
			plugins: { ...current.plugins, computerUse: { enabled: body.enabled as boolean } },
		}));
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// --- Codemode toggle. Persists plugins.codemode.enabled. Same restart
	// semantics as computer use: the extension registers at session init and
	// the defaultTools activation entry syncs at bootstrap. ---
	if (method === "PUT" && url === "/api/settings/codemode") {
		const body = (await readBody(req)) as Record<string, unknown>;
		if (typeof body.enabled !== "boolean") {
			json(res, 400, { error: "enabled must be a boolean" });
			return true;
		}
		const updatedConfig = await applyConfigUpdate((current) => ({
			...current,
			plugins: { ...current.plugins, codemode: { enabled: body.enabled as boolean } },
		}));
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// Smart Compact loads once at startup, so enablement takes effect after a
	// restart. The plugin stats its global settings file for each operation,
	// making threshold-preset changes effective at the next compaction.
	if (method === "PUT" && url === "/api/settings/smart-compact") {
		const body = (await readBody(req)) as Record<string, unknown>;
		if (body.enabled === undefined && body.preset === undefined) {
			json(res, 400, { error: "Provide enabled (boolean) or preset (150k, 300k, 500k)" });
			return true;
		}
		if (body.enabled !== undefined && typeof body.enabled !== "boolean") {
			json(res, 400, { error: "enabled must be a boolean" });
			return true;
		}
		if (body.preset !== undefined && !isSmartCompactPreset(body.preset)) {
			json(res, 400, { error: "preset must be one of: 150k, 300k, 500k" });
			return true;
		}
		let updatedConfig = ctx.getConfig();
		try {
			if (body.preset !== undefined) updateSmartCompactPreset(body.preset);
			if (typeof body.enabled === "boolean") {
				updatedConfig = await applyConfigUpdate((current) => ({
					...current,
					plugins: {
						...current.plugins,
						smartCompact: { ...current.plugins?.smartCompact, enabled: body.enabled as boolean },
					},
				}));
			}
		} catch (err) {
			logger.warn({ err }, "failed to update Smart Compact settings");
			json(res, 500, { error: "Failed to update Smart Compact settings" });
			return true;
		}
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// --- Permission policy mode (default / auto / yolo). Rewrites the plugin's
	// config file from the managed template, then triggers a resources reload —
	// the plugin re-reads its config on resources_discover, so the switch takes
	// effect without a server restart. ---
	if (method === "PUT" && url === "/api/settings/permissions") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const mode = body.mode;
		if (mode !== "default" && mode !== "auto" && mode !== "yolo") {
			json(res, 400, { error: "mode must be one of: default, auto, yolo" });
			return true;
		}
		const updatedConfig = await applyConfigUpdate((current) => ({
			...current,
			plugins: {
				...current.plugins,
				permissionSystem: { ...current.plugins?.permissionSystem, mode },
			},
		}));
		try {
			writePermissionPolicyConfig(paths.configDir, mode);
		} catch (err) {
			logger.warn({ err }, "failed to write permission policy config");
			json(res, 500, { error: "Failed to write permission policy config" });
			return true;
		}
		ctx.scheduleSkillsReload();
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// --- Smart Input (便捷输入): composer keyword bubbles + file bindings.
	// Accepts the full settings object; rules are normalized (trimmed keywords,
	// deduped, allowed/excluded extensions lowercased with a leading dot) before
	// persisting so a partial or hand-edited payload can never produce a broken
	// rule set. ---
	if (method === "PUT" && url === "/api/settings/smart-input") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const next = normalizeSmartInputConfig(body as Partial<InnoSmartInputConfig>);
		const updatedConfig = await applyConfigUpdate((current) => ({ ...current, smartInput: next }));
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// --- MCP master switch. Takes effect on the next process start: the
	// extension set is fixed at boot, so toggling loads/unloads the
	// pi-mcp-adapter extension only after a restart. The UI compares
	// `mcp.enabled` (config) against GET /api/mcp's `adapterLoaded`
	// (runtime) to surface the restart hint.
	if (method === "PUT" && url === "/api/settings/mcp") {
		const body = (await readBody(req)) as Record<string, unknown>;
		if (typeof body.enabled !== "boolean") {
			json(res, 400, { error: "enabled must be a boolean" });
			return true;
		}
		const updatedConfig = await applyConfigUpdate((current) => ({ ...current, mcp: { enabled: body.enabled as boolean } }));
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// --- MCP server management (managed file: <configDir>/mcp-adapter.json) ---
	if (method === "GET" && url === "/api/mcp") {
		json(res, 200, getMcpOverview(ctx.getConfig(), paths));
		return true;
	}

	const mcpServerPutMatch = matchRoute("PUT", method, url, "/api/mcp/servers/:name");
	if (mcpServerPutMatch) {
		const name = mcpServerPutMatch.name;
		const body = (await readBody(req)) as McpServerEntry;
		try {
			upsertManagedServer(paths, name, body);
		} catch (err) {
			json(res, 400, { error: err instanceof Error ? err.message : "Invalid server definition" });
			return true;
		}
		// Best-effort hot apply; if the runtime doesn't pick it up the UI
		// tells the user to restart (same fire-and-forget pattern as skills).
		ctx.scheduleSkillsReload();
		json(res, 200, getMcpOverview(ctx.getConfig(), paths));
		return true;
	}

	const mcpServerPatchMatch = matchRoute("PATCH", method, url, "/api/mcp/servers/:name");
	if (mcpServerPatchMatch) {
		const body = (await readBody(req)) as Record<string, unknown>;
		if (typeof body.disabled !== "boolean") {
			json(res, 400, { error: "disabled must be a boolean" });
			return true;
		}
		if (!setManagedServerDisabled(paths, mcpServerPatchMatch.name, body.disabled)) {
			json(res, 404, { error: "Server not found in managed config (it may come from an external config file)" });
			return true;
		}
		ctx.scheduleSkillsReload();
		json(res, 200, getMcpOverview(ctx.getConfig(), paths));
		return true;
	}

	const mcpServerDeleteMatch = matchRoute("DELETE", method, url, "/api/mcp/servers/:name");
	if (mcpServerDeleteMatch) {
		if (!deleteManagedServer(paths, mcpServerDeleteMatch.name)) {
			json(res, 404, { error: "Server not found in managed config (it may come from an external config file)" });
			return true;
		}
		ctx.scheduleSkillsReload();
		json(res, 200, getMcpOverview(ctx.getConfig(), paths));
		return true;
	}

	if (method === "PUT" && url === "/api/settings/github") {
		const body = (await readBody(req)) as Record<string, unknown>;
		if (typeof body.token !== "string") {
			json(res, 400, { error: "Missing token (string)" });
			return true;
		}
		const incoming = body.token.trim();
		const updatedConfig = await applyConfigUpdate((current) => {
			// A masked value (e.g. "****abcd") means "keep the existing token".
			const token = incoming.startsWith("****") ? (current.github?.token ?? "") : incoming;
			return { ...current, github: token ? { token } : undefined };
		});
		// Rebuild the content source so the new auth (and higher limit) applies.
		ctx.invalidateContentSource();
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// --- OCR API settings (Baidu PaddleOCR-VL token / model / baseUrl) ---
	if (method === "PUT" && url === "/api/settings/ocr") {
		const body = (await readBody(req)) as Record<string, unknown>;
		if (typeof body.token !== "string") {
			json(res, 400, { error: "Missing token (string)" });
			return true;
		}
		const incoming = body.token.trim();
		const updatedConfig = await applyConfigUpdate((current) => {
			// A masked value (e.g. "****abcd") means "keep the existing token".
			const token = incoming.startsWith("****") ? (current.ocrApi?.token ?? "") : incoming;
			const model = typeof body.model === "string" ? body.model.trim() : current.ocrApi?.model;
			const baseUrl = typeof body.baseUrl === "string" ? body.baseUrl.trim() : current.ocrApi?.baseUrl;
			return {
				...current,
				ocrApi: !token
					? undefined
					: { token, model: model || undefined, baseUrl: baseUrl || undefined },
			};
		});
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// --- Tavily settings (web_search tool API key) ---
	if (method === "PUT" && url === "/api/settings/tavily") {
		const body = (await readBody(req)) as Record<string, unknown>;
		if (typeof body.apiKey !== "string") {
			json(res, 400, { error: "Missing apiKey (string)" });
			return true;
		}
		const incoming = body.apiKey.trim();
		const updatedConfig = await applyConfigUpdate((current) => {
			// A masked value (e.g. "****abcd") means "keep the existing key".
			const apiKey = incoming.startsWith("****") ? (current.tavily?.apiKey ?? "") : incoming;
			return { ...current, tavily: apiKey ? { apiKey } : undefined };
		});
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// --- Web research settings (pi-web-access providers: web_research / source_check / fetch_content) ---
	if (method === "GET" && url === "/api/settings/web-access") {
		json(res, 200, getWebAccessSettingsView(paths.configDir));
		return true;
	}

	if (method === "PUT" && url === "/api/settings/web-access") {
		const body = (await readBody(req)) as Record<string, unknown>;
		if (body.provider !== undefined && typeof body.provider !== "string") {
			json(res, 400, { error: "provider must be a string" });
			return true;
		}
		if (body.values !== undefined && (typeof body.values !== "object" || body.values === null || Array.isArray(body.values))) {
			json(res, 400, { error: "values must be an object keyed by provider id" });
			return true;
		}
		const view = updateWebAccessSettings(paths.configDir, {
			provider: body.provider as string | undefined,
			values: body.values as Record<string, string> | undefined,
		});
		json(res, 200, view);
		return true;
	}

	// --- Content Hub settings (source for skill library + presets) ---
	if (method === "PUT" && url === "/api/settings/content-hub") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const updatedConfig = await applyConfigUpdate((current) => {
			const prevHub = current.contentHub ?? normalizeContentHubConfig(undefined, current.github?.token);
			const str = (key: string, fallback: string): string =>
				typeof body[key] === "string" ? (body[key] as string).trim() : fallback;
			// A masked token (e.g. "****abcd") means "keep the existing token".
			const incomingToken = typeof body.token === "string" ? body.token.trim() : "";
			const token = incomingToken.startsWith("****") ? prevHub.token : incomingToken;
			return {
				...current,
				contentHub: normalizeContentHubConfig({
					type: body.type === "bundle" ? "bundle" : "github",
					owner: str("owner", prevHub.owner),
					repo: str("repo", prevHub.repo),
					ref: str("ref", prevHub.ref),
					skillsPath: str("skillsPath", prevHub.skillsPath),
					presetsPath: str("presetsPath", prevHub.presetsPath),
					baseUrl: str("baseUrl", prevHub.baseUrl),
					token,
				}),
			};
		});
		// Rebuild the content source so the new hub takes effect immediately.
		ctx.invalidateContentSource();
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// PUT /api/settings/theme — persist UI theme preference
	if (method === "PUT" && url === "/api/settings/theme") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const theme = typeof body.theme === "string" ? body.theme.trim() : "";
		// Legacy values (warm/ocean/innospark) stay accepted so older clients do
		// not break; the web UI normalizes them to "light" on read.
		const ALLOWED_THEMES = ["light", "dark", "system", "warm", "ocean", "innospark"];
		if (!ALLOWED_THEMES.includes(theme)) {
			json(res, 400, { error: `Invalid theme. Allowed: ${ALLOWED_THEMES.join(", ")}` });
			return true;
		}
		const updatedConfig = await applyConfigUpdate((current) => ({
			...current,
			ui: { ...normalizeUiConfig(current.ui), theme },
		}), { sync: false });
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// PUT /api/settings/close-behavior — persist the cross-platform window-close preference
	if (method === "PUT" && url === "/api/settings/close-behavior") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const closeBehavior = body.closeBehavior;
		if (closeBehavior !== "ask" && closeBehavior !== "hide" && closeBehavior !== "quit") {
			json(res, 400, { error: "closeBehavior must be one of ask, hide, quit" });
			return true;
		}
		const updatedConfig = await applyConfigUpdate((current) => ({
			...current,
			ui: { ...normalizeUiConfig(current.ui), closeBehavior },
		}), { sync: false });
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// PUT /api/settings/narrow-window-panel-mode — persist desktop narrow-window panel opening behavior
	if (method === "PUT" && url === "/api/settings/narrow-window-panel-mode") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const mode = body.narrowWindowPanelMode;
		if (mode !== "expand" && mode !== "direct") {
			json(res, 400, { error: "narrowWindowPanelMode must be one of expand, direct" });
			return true;
		}
		const updatedConfig = await applyConfigUpdate((current) => ({
			...current,
			ui: normalizeUiConfig({ ...normalizeUiConfig(current.ui), narrowWindowPanelMode: mode }),
		}), { sync: false });
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// PUT /api/settings/ui-scale — persist UI typography scale preference
	if (method === "PUT" && url === "/api/settings/ui-scale") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const uiScale = body.uiScale;
		if (uiScale !== "comfortable" && uiScale !== "compact") {
			json(res, 400, { error: "uiScale must be one of comfortable, compact" });
			return true;
		}
		const updatedConfig = await applyConfigUpdate((current) => ({
			...current,
			ui: normalizeUiConfig({ ...normalizeUiConfig(current.ui), uiScale }),
		}), { sync: false });
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// PUT /api/settings/task-process-display — persist chat task process timeline expansion preference
	if (method === "PUT" && url === "/api/settings/task-process-display") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const taskProcessDisplay = body.taskProcessDisplay;
		if (taskProcessDisplay !== "summary" && taskProcessDisplay !== "expanded") {
			json(res, 400, { error: "taskProcessDisplay must be one of summary, expanded" });
			return true;
		}
		const updatedConfig = await applyConfigUpdate((current) => ({
			...current,
			ui: normalizeUiConfig({ ...normalizeUiConfig(current.ui), taskProcessDisplay }),
		}), { sync: false });
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// PUT /api/settings/markdown — persist user-facing Markdown parsing preferences
	if (method === "PUT" && url === "/api/settings/markdown") {
		const body = (await readBody(req)) as Record<string, unknown>;
		if (typeof body.mathSingleDollar !== "boolean") {
			json(res, 400, { error: "mathSingleDollar must be a boolean" });
			return true;
		}
		const updatedConfig = await applyConfigUpdate((current) => ({
			...current,
			ui: { ...normalizeUiConfig(current.ui), mathSingleDollar: body.mathSingleDollar as boolean },
		}), { sync: false });
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// PUT /api/settings/update-preferences — persist developer skip-update-check preference
	if (method === "PUT" && url === "/api/settings/update-preferences") {
		const body = (await readBody(req)) as Record<string, unknown>;
		if (typeof body.skipUpdateCheck !== "boolean") {
			json(res, 400, { error: "skipUpdateCheck must be a boolean" });
			return true;
		}
		const updatedConfig = await applyConfigUpdate((current) => ({
			...current,
			ui: normalizeUiConfig({ ...normalizeUiConfig(current.ui), skipUpdateCheck: body.skipUpdateCheck as boolean }),
		}), { sync: false });
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// GET /api/version/check — lightweight version check against GitHub Releases (respects developer skip flag)
	if (method === "GET" && (url === "/api/version/check" || url.startsWith("/api/version/check?"))) {
		const skipUpdateCheck = normalizeUiConfig(ctx.getConfig().ui).skipUpdateCheck === true;
		const result = await checkLatestVersion({ skipUpdateCheck });
		json(res, 200, result);
		return true;
	}

	// PUT /api/settings/home-shortcuts — persist pinned home shortcut cards across Electron/web restarts
	if (method === "PUT" && url === "/api/settings/home-shortcuts") {
		const body = (await readBody(req)) as Record<string, unknown>;
		if (!Array.isArray(body.cards)) {
			json(res, 400, { error: "cards must be an array" });
			return true;
		}
		const cards = normalizeHomeShortcuts(body.cards);
		const updatedConfig = await applyConfigUpdate((current) => ({
			...current,
			ui: { ...normalizeUiConfig(current.ui), homeShortcuts: cards },
		}), { sync: false });
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// PUT /api/settings/recent-files — persist workspace start-page recent file history
	if (method === "PUT" && url === "/api/settings/recent-files") {
		const body = (await readBody(req)) as Record<string, unknown>;
		if (!Array.isArray(body.recentFiles)) {
			json(res, 400, { error: "recentFiles must be an array" });
			return true;
		}
		const recentFiles = normalizeRecentFiles(body.recentFiles);
		const updatedConfig = await applyConfigUpdate((current) => ({
			...current,
			ui: { ...normalizeUiConfig(current.ui), recentFiles },
		}));
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	// PUT /api/settings/sidebar-state — persist session sidebar expand/collapse state
	if (method === "PUT" && url === "/api/settings/sidebar-state") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const patch = normalizeSidebarState(body);
		if (!patch) {
			json(res, 400, { error: "sidebarState patch must include collapsedGroups or collapsedSections" });
			return true;
		}
		const updatedConfig = await applyConfigUpdate((current) => {
			const currentUi = normalizeUiConfig(current.ui);
			return {
				...current,
				ui: {
					...currentUi,
					sidebarState: { ...currentUi.sidebarState, ...patch },
				},
			};
		});
		json(res, 200, buildSafeSettings(updatedConfig));
		return true;
	}

	return false;
}
