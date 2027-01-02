import { DEFAULT_SCHEDULER_TIMEZONE } from "./shared/scheduler-defaults.js";
import { parseThinkingLevel } from "./shared/thinking-settings.js";
import {
	DEFAULT_CONTENT_HUB,
	DEFAULT_MAX_CONCURRENT_SESSIONS,
	DEFAULT_SMART_INPUT_RULES,
	type InnoCloseBehavior,
	type InnoConfig,
	type InnoContentHubConfig,
	type InnoHomeShortcutCard,
	type InnoMcpConfig,
	type InnoMemoryConfig,
	type InnoModelConfig,
	type InnoModelRoutingConfig,
	type InnoPromptAssistConfig,
	type InnoProviderConfig,
	type InnoRecentWorkspaceFile,
	type InnoSchedulerConfig,
	type InnoSidebarState,
	type InnoSmartInputConfig,
	type InnoSmartInputRule,
	type InnoUiConfig,
	type LegacyInnoConfig,
	type MaxConcurrentSessions,
	type ModelRouteRef,
} from "./config-types.js";

const DEFAULT_SMART_INPUT_RULE_IDS = new Set(DEFAULT_SMART_INPUT_RULES.map((rule) => rule.id));
const LEGACY_OPENAI_PROVIDER_ID = "openai-custom";

function firstConfiguredModel(providers: Record<string, InnoProviderConfig>): { provider: string; model: string } | undefined {
	for (const [provider, providerConfig] of Object.entries(providers)) {
		const model = providerConfig.models[0];
		if (model) return { provider, model: model.id };
	}
	return undefined;
}

export function normalizeModelConfig(model: Partial<InnoModelConfig> & { id: string }): InnoModelConfig {
	const id = model.id.trim();
	if (!id) throw new Error("Model id is required");
	const contextWindow = model.contextWindow;
	const maxTokens = model.maxTokens;
	// Vision support is controlled by the optional `input` array. For legacy
	// configs that predate this field, preserve the historical behavior
	// (text+image) instead of silently downgrading vision-capable models
	// (Claude/GPT-4o) to text-only. Only configs that explicitly set `input`
	// without "image" are treated as text-only.
	const hasInputField = "input" in model;
	const supportsImages = hasInputField
		? Array.isArray(model.input) && model.input.includes("image")
		: true;
	return {
		id,
		name: (model.name?.trim() || id),
		reasoning: Boolean(model.reasoning),
		...(model.thinkingLevel !== undefined ? { thinkingLevel: parseThinkingLevel(model.thinkingLevel) } : {}),
		...(model.chatThinkingLevel !== undefined ? { chatThinkingLevel: parseThinkingLevel(model.chatThinkingLevel) } : {}),
		input: supportsImages ? ["text", "image"] : ["text"],
		contextWindow: contextWindow !== undefined && Number.isFinite(contextWindow) && contextWindow > 0 ? Math.trunc(contextWindow) : 128000,
		maxTokens: maxTokens !== undefined && Number.isFinite(maxTokens) && maxTokens > 0 ? Math.trunc(maxTokens) : 8192,
	};
}

function normalizeProviderHeaders(headers: InnoProviderConfig["headers"] | undefined): Record<string, string> | undefined {
	if (!headers || typeof headers !== "object" || Array.isArray(headers)) return undefined;
	const normalized = Object.fromEntries(
		Object.entries(headers)
			.map(([key, value]) => [key.trim(), value] as const)
			.filter(([key, value]) => key.length > 0 && typeof value === "string"),
	);
	return Object.keys(normalized).length > 0 ? normalized : undefined;
}

export function normalizeProviderConfig(provider: Partial<InnoProviderConfig>): InnoProviderConfig {
	const baseUrl = provider.baseUrl?.trim() ?? "";
	if (!baseUrl) throw new Error("Provider baseUrl is required");
	const models = (provider.models ?? []).map((model) => normalizeModelConfig(model));
	if (models.length === 0) throw new Error("Provider must include at least one model");
	const headers = normalizeProviderHeaders(provider.headers);
	return {
		baseUrl,
		apiKey: provider.apiKey ?? "",
		api: provider.api?.trim() || "openai-completions",
		...(headers ? { headers } : {}),
		...(provider.authHeader === true ? { authHeader: true } : {}),
		...(provider.bypassProxy === true ? { bypassProxy: true } : {}),
		models,
	};
}

function normalizeMemoryConfig(memory: Partial<InnoMemoryConfig> | undefined): InnoMemoryConfig {
	// All three memory layers default to ON; only an explicit `false` disables one.
	return {
		l1Enabled: memory?.l1Enabled !== false,
		l2Enabled: memory?.l2Enabled !== false,
		l3Enabled: memory?.l3Enabled !== false,
	};
}

/** Normalize one extension: lowercase, strip whitespace, ensure a leading dot. */
export function normalizeSmartInputExtension(raw: string): string | null {
	const trimmed = raw.trim().toLowerCase();
	if (!trimmed) return null;
	const withDot = trimmed.startsWith(".") ? trimmed : `.${trimmed}`;
	// Must contain at least one letter beyond the dot to be a real extension.
	if (!/^\.[a-z0-9][a-z0-9]*$/.test(withDot)) return null;
	return withDot;
}

/**
 * Normalize smart-input rules: trim keywords, drop empty/duplicate keywords
 * (system presets win duplicate keywords), normalize/dedupe allowed and
 * excluded extensions, backfill stable ids for rules saved without one, and
 * restore any missing built-in rules. A rule with no allowed extensions is
 * valid but matches nothing until the user either adds one or enables
 * all-formats mode.
 */
export function normalizeSmartInputConfig(
	smartInput: Partial<InnoSmartInputConfig> | undefined,
): InnoSmartInputConfig {
	const seenKeywords = new Set<string>();
	const seenIds = new Set<string>();
	const normalizeExtensions = (values: unknown): string[] => Array.from(new Set(
		(Array.isArray(values) ? values : [])
			.map((ext) => normalizeSmartInputExtension(String(ext)))
			.filter((ext): ext is string => ext !== null),
	));
	const configuredRules = Array.isArray(smartInput?.rules);
	const isPresetCandidate = (rule: InnoSmartInputRule): boolean =>
		rule.isPreset === true || (typeof rule.id === "string" && DEFAULT_SMART_INPUT_RULE_IDS.has(rule.id));
	// A user-created rule may have the same keyword as a built-in rule in an
	// older or hand-edited config. Process presets first so the built-in rule
	// survives normalization and remains the preferred bubble keyword.
	const rawRules = configuredRules
		? [...(smartInput?.rules ?? [])].sort((a, b) => Number(isPresetCandidate(b)) - Number(isPresetCandidate(a)))
		: [];
	const rules: InnoSmartInputRule[] = [];
	for (const rule of rawRules) {
		const keyword = (rule.keyword ?? "").trim();
		if (!keyword || seenKeywords.has(keyword)) continue;
		const extensions = normalizeExtensions(rule.extensions);
		const excludeExtensions = normalizeExtensions(rule.excludeExtensions);
		let id = typeof rule.id === "string" && rule.id.trim() ? rule.id.trim() : "";
		if (!id || seenIds.has(id)) id = `smart-rule-${keyword}`;
		if (seenIds.has(id)) id = `smart-rule-${keyword}-${rules.length}`;
		// Older configs do not carry isPreset. Recognize the stable built-in
		// ids during migration, while treating other rules as user-created.
		const isPreset = rule.isPreset === true || DEFAULT_SMART_INPUT_RULE_IDS.has(id);
		seenKeywords.add(keyword);
		seenIds.add(id);
		rules.push({
			id,
			isPreset,
			keyword,
			extensions,
			allExtensions: rule.allExtensions === true,
			excludeExtensions,
			enabled: rule.enabled !== false,
		});
	}
	const configuredPresets = new Map(
		rules
			.filter((rule) => DEFAULT_SMART_INPUT_RULE_IDS.has(rule.id))
			.map((rule) => [rule.id, rule] as const),
	);
	const presetRules = DEFAULT_SMART_INPUT_RULES.map((preset) => {
		const configured = configuredPresets.get(preset.id);
		return configured ?? {
			...preset,
			extensions: [...preset.extensions],
			excludeExtensions: [...preset.excludeExtensions],
		};
	});
	const presetIds = new Set(presetRules.map((rule) => rule.id));
	const presetKeywords = new Set(presetRules.map((rule) => rule.keyword));
	const customRules = rules.filter((rule) =>
		!presetIds.has(rule.id) && !presetKeywords.has(rule.keyword));

	return {
		// Default ON; only an explicit false opts out.
		enabled: smartInput?.enabled !== false,
		allowDrag: smartInput?.allowDrag !== false,
		allowRightClick: smartInput?.allowRightClick !== false,
		// Default ON; only an explicit false opts out.
		allowAgentCommands: smartInput?.allowAgentCommands !== false,
		// Default ON; only an explicit false opts out.
		allowMcpKeywords: smartInput?.allowMcpKeywords !== false,
		rules: [...presetRules, ...customRules],
	};
}

function normalizeMcpConfig(mcp: Partial<InnoMcpConfig> | undefined): InnoMcpConfig {
	// MCP defaults OFF; only an explicit `true` enables it.
	return {
		enabled: mcp?.enabled === true,
	};
}

function normalizeSchedulerConfig(scheduler: Partial<InnoSchedulerConfig> | undefined): InnoSchedulerConfig {
	const timezone = typeof scheduler?.timezone === "string" && scheduler.timezone.trim()
		? scheduler.timezone.trim()
		: DEFAULT_SCHEDULER_TIMEZONE;
	return { timezone };
}

function normalizeMaxConcurrentSessions(raw: unknown): MaxConcurrentSessions {
	if (raw === 1 || raw === 3 || raw === 5 || raw === "unlimited") return raw;
	return DEFAULT_MAX_CONCURRENT_SESSIONS;
}

export function resolveMaxWorkersLimit(setting: MaxConcurrentSessions | undefined): number {
	const normalized = normalizeMaxConcurrentSessions(setting);
	return normalized === "unlimited" ? Number.POSITIVE_INFINITY : normalized;
}

export function normalizeHomeShortcuts(raw: unknown): InnoHomeShortcutCard[] {
	if (!Array.isArray(raw)) return [];
	const keys = new Set<string>();
	const result: InnoHomeShortcutCard[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const rec = item as Record<string, unknown>;
		const key = rec.key;
		const size = rec.size;
		if (
			typeof key !== "string"
			|| !/^(reminders|(?:workspace|reminder|skill|chat):.+)$/.test(key)
			|| (size !== "standard" && size !== "wide")
			|| keys.has(key)
		) continue;
		keys.add(key);
		result.push({ key, size });
	}
	return result;
}

const MAX_HOME_QUICK_SKILLS = 4;

const UNSAFE_RECORD_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function normalizeHomeQuickSkillList(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const result: string[] = [];
	for (const entry of raw) {
		if (typeof entry !== "string") continue;
		const trimmed = entry.trim();
		if (!trimmed || seen.has(trimmed)) continue;
		seen.add(trimmed);
		result.push(trimmed);
		if (result.length >= MAX_HOME_QUICK_SKILLS) break;
	}
	return result;
}

export function normalizeHomeQuickSkills(raw: unknown): Record<string, string[]> | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const out: Record<string, string[]> = {};
	let count = 0;
	for (const [rawKey, rawValue] of Object.entries(raw as Record<string, unknown>)) {
		const key = rawKey.trim();
		if (!key || UNSAFE_RECORD_KEYS.has(key) || !Array.isArray(rawValue)) continue;
		out[key] = normalizeHomeQuickSkillList(rawValue);
		count += 1;
		if (count >= 200) break;
	}
	return count > 0 ? out : undefined;
}

export function normalizeRecentFiles(raw: unknown): InnoRecentWorkspaceFile[] {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const result: InnoRecentWorkspaceFile[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const rec = item as Record<string, unknown>;
		const workspaceId = rec.workspaceId;
		const path = rec.path;
		const name = rec.name;
		const openedAt = rec.openedAt;
		if (
			(workspaceId !== null && typeof workspaceId !== "string")
			|| typeof path !== "string" || path.length === 0
			|| path.startsWith("/") || /^[A-Za-z]:/.test(path) || path.split(/[\\/]/).includes("..")
			|| typeof name !== "string"
			|| typeof openedAt !== "number" || !Number.isFinite(openedAt)
		) continue;
		const dedupeKey = `${workspaceId ?? ""}::${path}`;
		if (seen.has(dedupeKey)) continue;
		seen.add(dedupeKey);
		result.push({ workspaceId, path, name, openedAt });
		if (result.length >= 40) break;
	}
	return result;
}

export function normalizeSidebarState(raw: unknown): InnoSidebarState | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const rec = raw as Record<string, unknown>;
	const out: InnoSidebarState = {};
	if (Array.isArray(rec.collapsedGroups)) {
		out.collapsedGroups = [...new Set(rec.collapsedGroups.filter((id): id is string => typeof id === "string"))];
	}
	if (rec.collapsedSections && typeof rec.collapsedSections === "object") {
		const sec = rec.collapsedSections as Record<string, unknown>;
		out.collapsedSections = {
			pinned: sec.pinned === true,
			projects: sec.projects === true,
			recent: sec.recent === true,
		};
	}
	return out.collapsedGroups !== undefined || out.collapsedSections !== undefined ? out : undefined;
}

function normalizeStringOrder(raw: unknown): string[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const seen = new Set<string>();
	const out: string[] = [];
	for (const entry of raw) {
		if (typeof entry !== "string") continue;
		const trimmed = entry.trim();
		if (!trimmed || seen.has(trimmed)) continue;
		seen.add(trimmed);
		out.push(trimmed);
	}
	return out.length > 0 ? out : undefined;
}

export function normalizeUiConfig(ui: Partial<InnoUiConfig> | undefined): InnoUiConfig {
	const theme = typeof ui?.theme === "string" && ui.theme.trim() ? ui.theme.trim() : "light";
	const closeBehavior: InnoCloseBehavior = ui?.closeBehavior === "hide" || ui?.closeBehavior === "quit"
		? ui.closeBehavior
		: "ask";
	const normalized: InnoUiConfig = {
		theme,
		closeBehavior,
		mathSingleDollar: ui?.mathSingleDollar === true,
		...(ui?.narrowWindowPanelMode === "direct" ? { narrowWindowPanelMode: "direct" } : {}),
		...(ui?.rememberWindowBounds === false ? { rememberWindowBounds: false } : {}),
		...(ui?.uiScale === "compact" ? { uiScale: "compact" } : {}),
		...(ui?.reduceMotion === "on" || ui?.reduceMotion === "off" ? { reduceMotion: ui.reduceMotion } : {}),
		...(ui?.taskProcessDisplay === "expanded" || ui?.taskProcessDisplay === "collapsed" ? { taskProcessDisplay: ui.taskProcessDisplay } : {}),
		...(ui?.interactionBehavior === "steer" ? { interactionBehavior: "steer" } : {}),
		...(ui?.sendKeyBehavior === "mod-enter" ? { sendKeyBehavior: "mod-enter" } : {}),
		...(ui?.skipUpdateCheck === true ? { skipUpdateCheck: true } : {}),
	};
	if (Array.isArray(ui?.homeShortcuts)) {
		normalized.homeShortcuts = normalizeHomeShortcuts(ui.homeShortcuts);
	}
	const homeQuickSkills = normalizeHomeQuickSkills(ui?.homeQuickSkills);
	if (homeQuickSkills) {
		normalized.homeQuickSkills = homeQuickSkills;
	}
	if (Array.isArray(ui?.recentFiles)) {
		normalized.recentFiles = normalizeRecentFiles(ui.recentFiles);
	}
	const sidebarState = normalizeSidebarState(ui?.sidebarState);
	if (sidebarState) {
		normalized.sidebarState = sidebarState;
	}
	const modelOrder = normalizeStringOrder(ui?.modelOrder);
	if (modelOrder) {
		normalized.modelOrder = modelOrder;
	}
	const providerOrder = normalizeStringOrder(ui?.providerOrder);
	if (providerOrder) {
		normalized.providerOrder = providerOrder;
	}
	return normalized;
}

/**
 * Normalize the Content Hub config, filling missing fields from the built-in
 * public-hub defaults. `legacyGithubToken` lets us migrate the older
 * `config.github.token` (which only fed the skill library) into the hub token
 * so existing users keep their rate-limit credential with zero changes.
 */
export function normalizeContentHubConfig(
	hub: Partial<InnoContentHubConfig> | undefined,
	legacyGithubToken?: string,
): InnoContentHubConfig {
	const type = hub?.type === "bundle" ? "bundle" : "github";
	const trimmed = (v: string | undefined, fallback: string) => (v?.trim() ? v.trim() : fallback);
	return {
		type,
		owner: trimmed(hub?.owner, DEFAULT_CONTENT_HUB.owner),
		repo: trimmed(hub?.repo, DEFAULT_CONTENT_HUB.repo),
		ref: trimmed(hub?.ref, DEFAULT_CONTENT_HUB.ref),
		skillsPath: trimmed(hub?.skillsPath, DEFAULT_CONTENT_HUB.skillsPath),
		presetsPath: trimmed(hub?.presetsPath, DEFAULT_CONTENT_HUB.presetsPath),
		baseUrl: hub?.baseUrl?.trim() ?? "",
		// Prefer an explicit hub token; otherwise inherit the legacy github token.
		token: (hub?.token?.trim() || legacyGithubToken?.trim()) ?? "",
	};
}

function normalizeModelRouteRef(raw: unknown): ModelRouteRef | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const obj = raw as Record<string, unknown>;
	const provider = typeof obj.provider === "string" ? obj.provider.trim() : "";
	const model = typeof obj.model === "string" ? obj.model.trim() : "";
	if (!provider || !model) return undefined;
	return { provider, model };
}

function normalizeModelRoutingConfig(raw: unknown): InnoModelRoutingConfig | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const obj = raw as Record<string, unknown>;
	const fastSide = normalizeModelRouteRef(obj.fastSide);
	const compaction = normalizeModelRouteRef(obj.compaction);
	const memory = normalizeModelRouteRef(obj.memory);
	if (!fastSide && !compaction && !memory) return undefined;
	return {
		...(fastSide ? { fastSide } : {}),
		...(compaction ? { compaction } : {}),
		...(memory ? { memory } : {}),
	};
}

/**
 * Normalize prompt-assist settings: prediction and optimization both default ON,
 * and explicit model/thinking selections are validated and pruned when empty or invalid.
 */
function safeParseThinkingLevel(raw: unknown) {
	if (raw === undefined || raw === null) return undefined;
	try {
		return parseThinkingLevel(raw);
	} catch {
		return undefined;
	}
}

export function normalizePromptAssistConfig(
	raw: Partial<InnoPromptAssistConfig> | undefined,
): InnoPromptAssistConfig {
	const predictModel = normalizeModelRouteRef(raw?.predictModel);
	const optimizeModel = normalizeModelRouteRef(raw?.optimizeModel);
	const predictThinkingLevel = safeParseThinkingLevel(raw?.predictThinkingLevel);
	const optimizeThinkingLevel = safeParseThinkingLevel(raw?.optimizeThinkingLevel);
	return {
		predictEnabled: raw?.predictEnabled !== false,
		...(predictModel ? { predictModel } : {}),
		...(predictThinkingLevel !== undefined ? { predictThinkingLevel } : {}),
		optimizeEnabled: raw?.optimizeEnabled !== false,
		...(optimizeModel ? { optimizeModel } : {}),
		...(optimizeThinkingLevel !== undefined ? { optimizeThinkingLevel } : {}),
	};
}

/** Resolve the configured model ref for a given role, or undefined to fall back to active/default model. */
export function resolveModelRoute(
	config: Pick<InnoConfig, "modelRouting"> | null | undefined,
	role: keyof InnoModelRoutingConfig,
): ModelRouteRef | undefined {
	return normalizeModelRouteRef(config?.modelRouting?.[role]);
}

export function normalizeConfig(config: LegacyInnoConfig): InnoConfig {
	const providers: Record<string, InnoProviderConfig> = {};
	for (const [providerId, providerConfig] of Object.entries(config.providers ?? {})) {
		const id = providerId.trim();
		if (!id) continue;
		providers[id] = normalizeProviderConfig(providerConfig);
	}

	if (Object.keys(providers).length === 0 && config.openai) {
		providers[LEGACY_OPENAI_PROVIDER_ID] = normalizeProviderConfig(config.openai);
	}

	const fallback = firstConfiguredModel(providers);
	const rawDefaultProvider = config.defaultProvider;
	const rawDefaultModel = config.defaultModel;
	// Preserve an explicit empty selection ("") so deleting the active model
	// leaves the user in an unselected state instead of silently switching.
	const explicitlyUnselected = rawDefaultProvider === "" && rawDefaultModel === "";
	const defaultProvider = explicitlyUnselected ? "" : (rawDefaultProvider?.trim() || fallback?.provider || "");
	const defaultModel = explicitlyUnselected ? "" : (rawDefaultModel?.trim() || fallback?.model || "");
	const defaultProviderConfig = defaultProvider ? providers[defaultProvider] : undefined;
	const hasDefaultModel = Boolean(defaultProviderConfig?.models.some((model) => model.id === defaultModel));

	const ui = normalizeUiConfig(config.ui);
	if (ui.modelOrder) {
		const validModelKeys = new Set<string>();
		for (const [providerId, providerConfig] of Object.entries(providers)) {
			for (const model of providerConfig.models) {
				validModelKeys.add(`${providerId}:${model.id}`);
			}
		}
		const prunedModels = ui.modelOrder.filter((key) => validModelKeys.has(key));
		if (prunedModels.length > 0) ui.modelOrder = prunedModels;
		else delete ui.modelOrder;
	}
	if (ui.providerOrder) {
		const prunedProviders = ui.providerOrder.filter((providerId) => Object.hasOwn(providers, providerId));
		if (prunedProviders.length > 0) ui.providerOrder = prunedProviders;
		else delete ui.providerOrder;
	}

	return {
		defaultProvider: hasDefaultModel ? defaultProvider : "",
		defaultModel: hasDefaultModel ? defaultModel : "",
		providers,
		modelRouting: normalizeModelRoutingConfig(config.modelRouting),
		server: config.server,
		feishu: config.feishu,
		channels: config.channels,
		bridge: config.bridge,
		github: config.github,
		contentHub: normalizeContentHubConfig(config.contentHub, config.github?.token),
		subagents: config.subagents,
		memory: normalizeMemoryConfig(config.memory),
		smartInput: normalizeSmartInputConfig(config.smartInput),
		promptAssist: normalizePromptAssistConfig(config.promptAssist),
		mcp: normalizeMcpConfig(config.mcp),
		ui,
		maxConcurrentSessions: normalizeMaxConcurrentSessions(config.maxConcurrentSessions),
		scheduler: normalizeSchedulerConfig(config.scheduler),
		ocrApi: config.ocrApi,
		tavily: config.tavily,
		literatureReview: config.literatureReview,
		plugins: config.plugins,
	} as InnoConfig;
}
