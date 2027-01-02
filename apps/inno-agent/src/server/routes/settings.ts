import { clampThinkingLevel, getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import { honoJson, type HttpApp, parseHonoValidatedBody } from "../hono-helpers.js";
import { JsonObjectSchema } from "../route-schemas.js";
import { getAgentExecutor } from "../../agent/executor.js";
import { DEFAULT_OCR_BASE_URL } from "../../agent/ocr-tools.js";
import { getAvailableModels, getSessionIfInitialized } from "../../agent/pi-runner.js";
import { writePermissionPolicyConfigAsync } from "../../agent/permission-system-config.js";
import {
	getSmartCompactSettingsViewAsync,
	isSmartCompactPreset,
	updateSmartCompactPresetAsync,
} from "../../agent/smart-compact-extension.js";
import {
	getWebAccessSettingsViewAsync,
	updateWebAccessSettingsAsync,
} from "../../agent/web-access-config.js";
import {
	isCodemodeEnabled,
	isCodemodeReadOnly,
	isComputerUseEnabled,
	normalizeContentHubConfig,
	normalizePromptAssistConfig,
	normalizeSmartInputConfig,
	type InnoConfig,
	type InnoModelConfig,
	type InnoPromptAssistConfig,
	type InnoSmartInputConfig,
	type PermissionPolicyMode,
} from "../../config.js";
import { logger } from "../../logger.js";
import {
	applyLiteratureReviewSettingsPatch,
	getLiteratureReviewSettingsView,
	probeLiteratureReviewConnections,
	type LiteratureReviewSettingsPatch,
} from "../../agent/literature-review-config.js";
import type { RuntimePaths } from "../../runtime.js";
import { resolveThinkingSpec, thinkingLabel, type ThinkingLabel, type ThinkingLevel } from "../../shared/model-thinking-catalog.js";
import { DEFAULT_CHAT_THINKING_LEVEL, manualThinkingLevelMapFor, resolveChatThinkingLevel } from "../../shared/thinking-settings.js";
import { assertSafeProbeUrl, sameHttpOrigin } from "../../utils/network-safety.js";
import type { ConfigStore } from "../config-store.js";

/**
 * Server state the settings routes touch. All config reads and serialized writes
 * flow through the single `configStore` owner so concurrent async handlers can
 * never overwrite each other from a stale pre-await snapshot.
 */
export interface SettingsRouteContext {
	paths: RuntimePaths;
	configStore: ConfigStore;
	reloadFeishuChannel: () => Promise<void>;
	/** Hot-reload all configured channels (Feishu, QQ, WeChat) after channel settings change. */
	reloadChannels?: () => Promise<void>;
	scheduleSkillsReload: () => void;
	invalidateContentSource: () => void;
}

function maskSecret(value: string | undefined): string {
	if (!value) return "";
	// Avoid echoing short secrets back verbatim after the mask prefix.
	return value.length <= 4 ? "****" : `****${value.slice(-4)}`;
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
	model: { id: string; reasoning: boolean; thinkingLevel?: ModelThinkingLevel; chatThinkingLevel?: ModelThinkingLevel },
	target: { baseUrl?: string; api?: string },
	runtimeModel?: Model<any>,
): { thinkingLevels: ThinkingLevel[]; thinkingLabels: Partial<Record<ThinkingLevel, ThinkingLabel>> } {
	const spec = resolveThinkingSpec(model.id, target);
	const map = runtimeModel?.thinkingLevelMap ?? spec?.map ?? manualThinkingLevelMapFor(model);
	const levels = getSupportedThinkingLevels(runtimeModel ?? ({ reasoning: model.reasoning, thinkingLevelMap: map } as Model<any>));
	const thinkingLabels: Partial<Record<ThinkingLevel, ThinkingLabel>> = {};
	for (const level of levels) {
		const label = spec ? thinkingLabel(spec, level) : level;
		if (label !== level) thinkingLabels[level] = label;
	}
	return { thinkingLevels: levels, thinkingLabels };
}

export async function buildSafeSettings(config: InnoConfig) {
	// Settings are available while Agent extensions are still initializing.
	const session = getSessionIfInitialized();
	const currentModel = session?.model;
	const rawConfiguredModels = Object.entries(config.providers).flatMap(([providerId, providerConfig]) =>
		providerConfig.models.map((model) => providerModelToRuntimeModel(model, providerId, providerConfig.baseUrl, providerConfig.api)),
	);
	const modelRank = new Map<string, number>();
	config.ui?.modelOrder?.forEach((key, index) => {
		if (!modelRank.has(key)) modelRank.set(key, index);
	});
	// Respect user-defined cross-provider modelOrder first, then fall back to
	// config.providers insertion order so picker and settings stay aligned.
	const configuredModels = modelRank.size > 0
		? rawConfiguredModels
			.map((model, index) => ({ model, index, rank: modelRank.get(`${model.provider}:${model.id}`) }))
			.sort((a, b) => {
				if (a.rank !== undefined && b.rank !== undefined) return a.rank - b.rank;
				if (a.rank !== undefined) return -1;
				if (b.rank !== undefined) return 1;
				return a.index - b.index;
			})
			.map((entry) => entry.model)
		: rawConfiguredModels;
	// Pin configured models to configuredModels order so cold-start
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
			// Prefer the configured display name from config.json so renamed models
			// cannot appear stale in the composer if the runtime registry lags.
			name: configured?.name || model.name,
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
	const effectiveDefaultProvider = hasConfigDefault ? (runtimeMatchesConfigured ? currentModel!.provider : config.defaultProvider) : "";
	const effectiveDefaultModel = hasConfigDefault ? (runtimeMatchesConfigured ? currentModel!.id : config.defaultModel) : "";
	let activeThinkingLevel: ModelThinkingLevel | undefined;
	if (hasConfigDefault) {
		if (session) {
			activeThinkingLevel = session.thinkingLevel;
		} else {
			// In worker-pool mode Master has no local AgentSession; mirror the
			// worker's effective startup/switch level (clamped DEFAULT_CHAT_THINKING_LEVEL)
			// so unconfigured reasoning models match what the worker actually runs.
			const defaultProviderConfig = config.providers[effectiveDefaultProvider];
			const defaultModelConfig = defaultProviderConfig?.models.find((m) => m.id === effectiveDefaultModel);
			if (defaultModelConfig?.reasoning) {
				const configuredLevel = resolveChatThinkingLevel(config, {
					provider: effectiveDefaultProvider,
					id: effectiveDefaultModel,
				});
				if (configuredLevel !== undefined) {
					activeThinkingLevel = configuredLevel;
				} else {
					const spec = resolveThinkingSpec(defaultModelConfig.id, defaultProviderConfig);
					const map = spec?.map ?? manualThinkingLevelMapFor(defaultModelConfig);
					activeThinkingLevel = clampThinkingLevel(
						{ reasoning: true, thinkingLevelMap: map } as Model<any>,
						DEFAULT_CHAT_THINKING_LEVEL,
					);
				}
			}
		}
	}

	return {
		...config,
		defaultProvider: effectiveDefaultProvider,
		defaultModel: effectiveDefaultModel,
		// The level the running session (or worker-pool target) uses before a per-model level is chosen.
		activeThinkingLevel,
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
		computerUse: {
			enabled: isComputerUseEnabled(config),
			explicit: config.plugins?.computerUse?.enabled ?? null,
			isDesktop: process.env.INNO_DESKTOP === "1",
		},
		codemode: {
			enabled: isCodemodeEnabled(config),
			readOnly: isCodemodeReadOnly(config),
		},
		smartCompact: await getSmartCompactSettingsViewAsync(config),
		// Overrides the raw config block so embedding/Semantic Scholar secrets
		// are never exposed by the top-level spread above.
		literatureReview: getLiteratureReviewSettingsView(config),
		executionMode: getAgentExecutor().mode,
	};
}

export function registerSettingsRoutes(app: HttpApp, ctx: SettingsRouteContext) {
	const { paths, configStore } = ctx;

	app.get("/api/settings", async (c) => {
		return honoJson(c, 200, await buildSafeSettings(configStore.get()));
	});

	// --- Channels Settings ---
	app.put("/api/settings/channels", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		let updatedConfig: InnoConfig;
		try {
			updatedConfig = await configStore.mutate((current) => {
				const next: InnoConfig = { ...current };
				if (body.feishu && typeof body.feishu === "object") {
					const feishuBody = body.feishu as Record<string, unknown>;
					const appId = typeof feishuBody.appId === "string" ? feishuBody.appId.trim() : "";
					const appSecret = typeof feishuBody.appSecret === "string" ? feishuBody.appSecret.trim() : "";
					if (appId) {
						next.feishu = {
							appId,
							appSecret: appSecret && !appSecret.startsWith("****")
								? appSecret
								: (current.feishu?.appSecret || ""),
						};
					}
				}
				let sidecarOriginChanged = false;
				if (body.channels && typeof body.channels === "object") {
					const channels = body.channels as Record<string, unknown>;
					const nextChannels: Record<string, unknown> = { ...(current.channels ?? {}) };
					for (const name of ["feishu", "qq", "wechat"] as const) {
						const ch = channels[name];
						if (ch && typeof ch === "object") {
							const chObj = ch as Record<string, unknown>;
							const prevSidecarUrl = (nextChannels[name] as { sidecarBaseUrl?: string } | undefined)?.sidecarBaseUrl?.trim() ?? "";
							let nextSidecarUrl: string | undefined;
							if (typeof chObj.sidecarBaseUrl === "string") {
								const trimmed = chObj.sidecarBaseUrl.trim();
								if (trimmed) assertSafeProbeUrl(trimmed, `${name}.sidecarBaseUrl`);
								if (trimmed && (!prevSidecarUrl || !sameHttpOrigin(prevSidecarUrl, trimmed))) {
									sidecarOriginChanged = true;
								}
								nextSidecarUrl = trimmed;
							}
							nextChannels[name] = {
								...(nextChannels[name] as object ?? {}),
								enabled: typeof chObj.enabled === "boolean" ? chObj.enabled : false,
								...(typeof chObj.personalOnly === "boolean" ? { personalOnly: chObj.personalOnly } : {}),
								...(Array.isArray(chObj.allowedUserIds) ? { allowedUserIds: chObj.allowedUserIds.filter((v: unknown) => typeof v === "string") } : {}),
								...(typeof chObj.mode === "string" ? { mode: chObj.mode } : {}),
								...(nextSidecarUrl !== undefined ? { sidecarBaseUrl: nextSidecarUrl } : {}),
							};
						}
					}
					next.channels = nextChannels as InnoConfig["channels"];
				}
				const incomingBridgeToken = body.bridge && typeof body.bridge === "object"
					&& typeof (body.bridge as Record<string, unknown>).token === "string"
					? ((body.bridge as Record<string, unknown>).token as string).trim()
					: "";
				const hasFreshBridgeToken = Boolean(incomingBridgeToken && !incomingBridgeToken.startsWith("****"));
				if (sidecarOriginChanged && current.bridge?.token && !hasFreshBridgeToken) {
					throw new Error("修改 sidecarBaseUrl 目标地址时请重新填写 Bridge Token，防止既有凭据跨域泄露");
				}
				if (hasFreshBridgeToken) {
					next.bridge = { token: incomingBridgeToken };
				}
				return next;
			});
		} catch (err) {
			logger.warn({ err }, "failed to update channel settings");
			return honoJson(c, 400, { error: err instanceof Error ? err.message : String(err) });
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

		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	// --- Memory Settings (L3 cross-conversation recall toggle) ---
	app.put("/api/settings/memory", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const keys = ["l1Enabled", "l2Enabled", "l3Enabled"] as const;
		if (keys.every((k) => typeof body[k] !== "boolean")) {
			return honoJson(c, 400, { error: "Provide at least one of l1Enabled / l2Enabled / l3Enabled (boolean)" });
		}
		for (const k of keys) {
			if (body[k] !== undefined && typeof body[k] !== "boolean") {
				return honoJson(c, 400, { error: `${k} must be a boolean` });
			}
		}
		const updatedConfig = await configStore.mutate((current) => {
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
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	app.put("/api/settings/computer-use", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		if (typeof body.enabled !== "boolean") {
			return honoJson(c, 400, { error: "enabled must be a boolean" });
		}
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			plugins: { ...current.plugins, computerUse: { enabled: body.enabled as boolean } },
		}));
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	app.put("/api/settings/subagents", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		if (typeof body.enabled !== "boolean") {
			return honoJson(c, 400, { error: "enabled must be a boolean" });
		}
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			subagents: { enabled: body.enabled as boolean },
		}));
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	app.put("/api/settings/codemode", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const hasEnabled = body.enabled !== undefined;
		const hasReadOnly = body.readOnly !== undefined;
		if (!hasEnabled && !hasReadOnly) {
			return honoJson(c, 400, { error: "Provide enabled (boolean) or readOnly (boolean)" });
		}
		if (hasEnabled && typeof body.enabled !== "boolean") {
			return honoJson(c, 400, { error: "enabled must be a boolean" });
		}
		if (hasReadOnly && typeof body.readOnly !== "boolean") {
			return honoJson(c, 400, { error: "readOnly must be a boolean" });
		}
		// Spread existing codemode settings so toggling enabled never wipes readOnly (and vice versa).
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			plugins: {
				...current.plugins,
				codemode: {
					...current.plugins?.codemode,
					...(hasEnabled ? { enabled: body.enabled as boolean } : {}),
					...(hasReadOnly ? { readOnly: body.readOnly as boolean } : {}),
				},
			},
		}));
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	app.put("/api/settings/smart-compact", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		if (body.enabled === undefined && body.preset === undefined) {
			return honoJson(c, 400, { error: "Provide enabled (boolean) or preset (150k, 300k, 500k)" });
		}
		if (body.enabled !== undefined && typeof body.enabled !== "boolean") {
			return honoJson(c, 400, { error: "enabled must be a boolean" });
		}
		if (body.preset !== undefined && !isSmartCompactPreset(body.preset)) {
			return honoJson(c, 400, { error: "preset must be one of: 150k, 300k, 500k" });
		}
		let updatedConfig = configStore.get();
		try {
			if (body.preset !== undefined) await updateSmartCompactPresetAsync(body.preset);
			if (typeof body.enabled === "boolean") {
				updatedConfig = await configStore.mutate((current) => ({
					...current,
					plugins: {
						...current.plugins,
						smartCompact: { ...current.plugins?.smartCompact, enabled: body.enabled as boolean },
					},
				}));
			}
		} catch (err) {
			logger.warn({ err }, "failed to update Smart Compact settings");
			return honoJson(c, 500, { error: "Failed to update Smart Compact settings" });
		}
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	app.put("/api/settings/permissions", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const hasEnabled = body.enabled !== undefined;
		const hasMode = body.mode !== undefined;
		if (!hasEnabled && !hasMode) {
			return honoJson(c, 400, { error: "Provide enabled (boolean) or mode (default, auto, yolo)" });
		}
		if (hasEnabled && typeof body.enabled !== "boolean") {
			return honoJson(c, 400, { error: "enabled must be a boolean" });
		}
		const mode = body.mode;
		if (hasMode && mode !== "default" && mode !== "auto" && mode !== "yolo") {
			return honoJson(c, 400, { error: "mode must be one of: default, auto, yolo" });
		}
		const selectedMode = hasMode ? mode as PermissionPolicyMode : undefined;
		let updatedConfig: InnoConfig;
		try {
			updatedConfig = await configStore.mutate((current) => ({
				...current,
				plugins: {
					...current.plugins,
					permissionSystem: {
						...current.plugins?.permissionSystem,
						...(hasEnabled ? { enabled: body.enabled as boolean } : {}),
						...(selectedMode ? { mode: selectedMode } : {}),
					},
				},
			}), selectedMode ? () => writePermissionPolicyConfigAsync(paths.configDir, selectedMode) : undefined);
		} catch {
			logger.warn("Failed to commit permission settings");
			return honoJson(c, 500, { error: "Failed to write permission policy config" });
		}
		if (selectedMode) ctx.scheduleSkillsReload();
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	app.put("/api/settings/smart-input", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const next = normalizeSmartInputConfig(body as Partial<InnoSmartInputConfig>);
		const updatedConfig = await configStore.mutate((current) => ({ ...current, smartInput: next }));
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	app.put("/api/settings/prompt-assist", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const next = normalizePromptAssistConfig(body as Partial<InnoPromptAssistConfig>);
		const updatedConfig = await configStore.mutate((current) => ({ ...current, promptAssist: next }));
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	app.put("/api/settings/mcp", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		if (typeof body.enabled !== "boolean") {
			return honoJson(c, 400, { error: "enabled must be a boolean" });
		}
		const updatedConfig = await configStore.mutate((current) => ({ ...current, mcp: { enabled: body.enabled as boolean } }));
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	app.put("/api/settings/github", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		if (typeof body.token !== "string") {
			return honoJson(c, 400, { error: "Missing token (string)" });
		}
		const incoming = body.token.trim();
		const updatedConfig = await configStore.mutate((current) => {
			const token = incoming.startsWith("****") ? (current.github?.token ?? "") : incoming;
			return { ...current, github: token ? { token } : undefined };
		});
		ctx.invalidateContentSource();
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	app.put("/api/settings/ocr", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		if (typeof body.token !== "string") {
			return honoJson(c, 400, { error: "Missing token (string)" });
		}
		const incoming = body.token.trim();
		const submittedBaseUrl = typeof body.baseUrl === "string" ? body.baseUrl.trim() : undefined;
		if (submittedBaseUrl) {
			try {
				assertSafeProbeUrl(submittedBaseUrl, "OCR Base URL");
			} catch (err) {
				return honoJson(c, 400, { error: err instanceof Error ? err.message : String(err) });
			}
		}
		const updatedConfig = await configStore.mutate((current) => {
			const prevBaseUrl = current.ocrApi?.baseUrl?.trim() || DEFAULT_OCR_BASE_URL;
			const nextBaseUrl = (submittedBaseUrl !== undefined ? submittedBaseUrl : current.ocrApi?.baseUrl?.trim()) || DEFAULT_OCR_BASE_URL;
			// Only preserve masked OCR token when the normalized endpoint origin is unchanged.
			const canPreserveToken = sameHttpOrigin(prevBaseUrl, nextBaseUrl);
			const token = incoming.startsWith("****")
				? (canPreserveToken ? (current.ocrApi?.token ?? "") : "")
				: incoming;
			const model = typeof body.model === "string" ? body.model.trim() : current.ocrApi?.model;
			const storedBaseUrl = submittedBaseUrl !== undefined ? submittedBaseUrl : current.ocrApi?.baseUrl;
			return {
				...current,
				ocrApi: !token
					? undefined
					: { token, model: model || undefined, baseUrl: storedBaseUrl || undefined },
			};
		});
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	app.put("/api/settings/tavily", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		if (typeof body.apiKey !== "string") {
			return honoJson(c, 400, { error: "Missing apiKey (string)" });
		}
		const incoming = body.apiKey.trim();
		const updatedConfig = await configStore.mutate((current) => {
			const apiKey = incoming.startsWith("****") ? (current.tavily?.apiKey ?? "") : incoming;
			return { ...current, tavily: apiKey ? { apiKey } : undefined };
		});
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	// --- Literature review settings. Extension registration reloads on new
	// worker sessions in `worker-pool` mode or after restart in `in-process` mode. ---
	app.post("/api/settings/literature-review/test", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema) as LiteratureReviewSettingsPatch;
		try {
			return honoJson(c, 200, await probeLiteratureReviewConnections(configStore.get(), body));
		} catch (err) {
			return honoJson(c, 400, { error: err instanceof Error ? err.message : String(err) });
		}
	});

	app.put("/api/settings/literature-review", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema) as LiteratureReviewSettingsPatch;
		try {
			const updatedConfig = await configStore.mutate((current) => applyLiteratureReviewSettingsPatch(current, body));
			return honoJson(c, 200, getLiteratureReviewSettingsView(updatedConfig));
		} catch (err) {
			return honoJson(c, 400, { error: err instanceof Error ? err.message : String(err) });
		}
	});

	// --- Web research settings (pi-web-access providers: web_research / source_check / fetch_content) ---
	app.get("/api/settings/web-access", async (c) => {
		return honoJson(c, 200, await getWebAccessSettingsViewAsync(paths.configDir));
	});

	app.put("/api/settings/web-access", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		if (body.provider !== undefined && typeof body.provider !== "string") {
			return honoJson(c, 400, { error: "provider must be a string" });
		}
		if (body.values !== undefined && (typeof body.values !== "object" || body.values === null || Array.isArray(body.values))) {
			return honoJson(c, 400, { error: "values must be an object keyed by provider id" });
		}
		try {
			const view = await updateWebAccessSettingsAsync(paths.configDir, {
				provider: body.provider as string | undefined,
				values: body.values as Record<string, string> | undefined,
			});
			return honoJson(c, 200, view);
		} catch (err) {
			return honoJson(c, 400, { error: err instanceof Error ? err.message : String(err) });
		}
	});

	app.put("/api/settings/content-hub", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		let updatedConfig: InnoConfig;
		try {
			updatedConfig = await configStore.mutate((current) => {
				const prevHub = current.contentHub ?? normalizeContentHubConfig(undefined, current.github?.token);
				const str = (key: string, fallback: string): string =>
					typeof body[key] === "string" ? (body[key] as string).trim() : fallback;
				const nextType = body.type === "bundle" ? "bundle" : "github";
				const nextBaseUrl = str("baseUrl", prevHub.baseUrl);
				if (nextType === "bundle" && nextBaseUrl) {
					assertSafeProbeUrl(nextBaseUrl, "contentHub.baseUrl");
				}
				const incomingToken = typeof body.token === "string" ? body.token.trim() : "";
				// Only preserve a masked token when the transport type and target origin
				// are unchanged; switching github -> bundle or changing bundle baseUrl
				// origin must never carry over an existing PAT or hub token.
				const canPreserveToken =
					prevHub.type === nextType
					&& (nextType === "github" || sameHttpOrigin(prevHub.baseUrl, nextBaseUrl));
				const token = incomingToken.startsWith("****")
					? (canPreserveToken ? prevHub.token : "")
					: incomingToken;
				return {
					...current,
					contentHub: normalizeContentHubConfig({
						type: nextType,
						owner: str("owner", prevHub.owner),
						repo: str("repo", prevHub.repo),
						ref: str("ref", prevHub.ref),
						skillsPath: str("skillsPath", prevHub.skillsPath),
						presetsPath: str("presetsPath", prevHub.presetsPath),
						baseUrl: nextBaseUrl,
						token,
					}),
				};
			});
		} catch (err) {
			return honoJson(c, 400, { error: err instanceof Error ? err.message : String(err) });
		}
		ctx.invalidateContentSource();
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});
}
