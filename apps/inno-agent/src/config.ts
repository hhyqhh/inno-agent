import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { chmodSync, readFileSync } from "node:fs";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { getFileRevision, getFileRevisionAsync, readJsonStrictAsync, updateJsonLockedAsync, writeJson } from "./storage/file-store.js";
import type { InnoConfig, InnoProviderConfig, LegacyInnoConfig } from "./config-types.js";
import { normalizeConfig, normalizeProviderConfig, normalizeUiConfig } from "./config-normalize.js";
import { sameHttpOrigin } from "./utils/network-safety.js";

export * from "./config-types.js";
export * from "./config-normalize.js";

/**
 * Load the inno-agent config from the resolved runtime config path.
 */
export function loadConfig(configPathOrDir: string): InnoConfig {
	const configPath = configPathOrDir.endsWith(".json")
		? configPathOrDir
		: join(configPathOrDir, "config.json");
	try {
		const raw = readFileSync(configPath, "utf-8");
		// Best-effort permission fix-up for configs written before saveConfig
		// started enforcing 0o600 — a config that is never re-saved would
		// otherwise stay world-readable forever.
		try {
			chmodSync(configPath, 0o600);
		} catch {
			// read-only FS / Windows — permissions are best-effort
		}
		return normalizeConfig(JSON.parse(raw) as LegacyInnoConfig);
	} catch (error) {
		throw new Error(
			`Failed to load Inno config from ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}

function resolveConfigFilePath(configPathOrDir: string): string {
	return configPathOrDir.endsWith(".json")
		? configPathOrDir
		: join(configPathOrDir, "config.json");
}

/**
 * Best-effort startup read of `server.host` from `config.json` without
 * triggering full config validation or permission/migration side effects
 * before lazy server bootstrap.
 */
export function readConfiguredServerHost(configPathOrDir: string): string | undefined {
	const configPath = resolveConfigFilePath(configPathOrDir);
	try {
		const parsed = JSON.parse(readFileSync(configPath, "utf-8")) as { server?: { host?: unknown } };
		const host = typeof parsed?.server?.host === "string" ? parsed.server.host.trim() : "";
		return host || undefined;
	} catch {
		return undefined;
	}
}

export function getConfigFileRevision(configPathOrDir: string): string {
	return getFileRevision(resolveConfigFilePath(configPathOrDir));
}

export function getConfigFileRevisionAsync(configPathOrDir: string): Promise<string> {
	return getFileRevisionAsync(resolveConfigFilePath(configPathOrDir));
}

/** Lazy HTTP bootstrap must not block on filesystem access, including permission repair. */
export async function loadConfigAsync(configPathOrDir: string): Promise<InnoConfig> {
	const path = resolveConfigFilePath(configPathOrDir);
	const raw = await readJsonStrictAsync<LegacyInnoConfig | undefined>(path, undefined);
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Missing or invalid Inno config");
	await chmod(path, 0o600).catch(() => { /* Read-only volume or Windows. */ });
	return normalizeConfig(raw);
}

export function saveConfig(configPathOrDir: string, config: InnoConfig): InnoConfig {
	const configPath = resolveConfigFilePath(configPathOrDir);
	const normalized = normalizeConfig(config);
	// Atomic write (unique tmp + rename): a crash mid-write must not leave a truncated
	// config.json — the server hot-rewrites this file on every model switch.
	// 0o600: the file carries plaintext provider API keys and the bridge token.
	writeJson(configPath, normalized, { mode: 0o600 });
	return normalized;
}

/**
 * Multi-process safe, serialized read-modify-write for `config.json`.
 * Acquires the per-file lock, re-reads the latest on-disk config (falling back
 * to `fallbackConfig` when the file does not yet exist), applies `mutator` to a
 * fresh normalized copy, and writes back atomically with mode 0o600.
 */
export async function updateConfigAsync(
	configPathOrDir: string,
	mutator: (current: InnoConfig) => InnoConfig | void | Promise<InnoConfig | void>,
	fallbackConfig?: InnoConfig,
): Promise<InnoConfig> {
	const configPath = resolveConfigFilePath(configPathOrDir);
	const fallbackRaw: LegacyInnoConfig = fallbackConfig ?? { providers: {} };
	return updateJsonLockedAsync<InnoConfig>(
		configPath,
		normalizeConfig(fallbackRaw),
		async (diskRaw) => {
			// Re-normalize raw disk JSON (which may come from an older schema or external process).
			const fresh = normalizeConfig(diskRaw as LegacyInnoConfig);
			const next = await mutator(fresh);
			return normalizeConfig((next ?? fresh) as LegacyInnoConfig);
		},
		{ mode: 0o600 },
	);
}

export function setDefaultModel(config: InnoConfig, provider: string, model: string): InnoConfig {
	const providerId = provider.trim();
	const modelId = model.trim();
	if (!providerId || !modelId) throw new Error("Provider and model are required");
	const providerConfig = config.providers[providerId];
	if (!providerConfig) throw new Error(`Provider ${providerId} not found`);
	if (!providerConfig.models.some((m) => m.id === modelId)) {
		throw new Error(`Model ${providerId}/${modelId} not found in config`);
	}
	config.defaultProvider = providerId;
	config.defaultModel = modelId;
	return normalizeConfig(config);
}

/**
 * Set the level a model's conversation turns use; `undefined` clears it back
 * to the default level. Returns a new config and leaves the input untouched,
 * so a caller that applies the level to the runtime before saving cannot end
 * up with a half-written config when the save fails.
 */
export function setChatThinkingLevel(
	config: InnoConfig,
	provider: string,
	model: string,
	level: ModelThinkingLevel | undefined,
): InnoConfig {
	const providerId = provider.trim();
	const modelId = model.trim();
	if (!providerId || !modelId) throw new Error("Provider and model are required");
	const providerConfig = config.providers[providerId];
	if (!providerConfig) throw new Error(`Provider ${providerId} not found`);
	if (!providerConfig.models.some((m) => m.id === modelId)) {
		throw new Error(`Model ${providerId}/${modelId} not found in config`);
	}
	const models = providerConfig.models.map((m) => {
		if (m.id !== modelId) return m;
		const next = { ...m };
		if (level === undefined) delete next.chatThinkingLevel;
		else next.chatThinkingLevel = level;
		return next;
	});
	return normalizeConfig({ ...config, providers: { ...config.providers, [providerId]: { ...providerConfig, models } } });
}

export function upsertProvider(
	config: InnoConfig,
	providerId: string,
	provider: InnoProviderConfig,
	options: {
		makeDefault?: boolean;
		preserveApiKey?: boolean;
		preserveHeaders?: boolean;
		previousProviderId?: string;
		renamedModel?: { from: string; to: string };
	} = {},
): InnoConfig {
	const id = providerId.trim();
	if (!id) throw new Error("Provider id is required");
	const prevId = options.previousProviderId?.trim();
	const isRename = Boolean(prevId && prevId !== id);
	if (isRename && config.providers[id]) {
		throw new Error(`Provider ${id} already exists`);
	}
	const existing = (isRename && prevId ? config.providers[prevId] : undefined) ?? config.providers[id];
	// Only preserve stored secrets (apiKey / masked headers) when the normalized
	// baseUrl origin is unchanged, so editing baseUrl to an untrusted host cannot
	// exfiltrate existing credentials via masked placeholder round-trips.
	const canPreserveSecrets = Boolean(existing && sameHttpOrigin(existing.baseUrl, provider.baseUrl));
	// Preserve untouched masked header values ("****...") so editing one header
	// never clobbers another secret header returned by GET /api/settings.
	const resolvedHeaders = options.preserveHeaders && canPreserveSecrets && existing && provider.headers === undefined
		? existing.headers
		: provider.headers
			? Object.fromEntries(
				Object.entries(provider.headers).flatMap(([key, value]): Array<[string, string]> => {
					if (!value.startsWith("****")) return [[key, value]];
					if (canPreserveSecrets && existing?.headers && Object.hasOwn(existing.headers, key)) {
						return [[key, existing.headers[key]]];
					}
					return [];
				}),
			)
			: provider.headers;
	const incomingApiKey = provider.apiKey ?? "";
	const resolvedApiKey = !incomingApiKey || incomingApiKey.startsWith("****")
		? (options.preserveApiKey && canPreserveSecrets && existing ? existing.apiKey : "")
		: incomingApiKey;
	const normalized = normalizeProviderConfig({
		...provider,
		headers: resolvedHeaders,
		apiKey: resolvedApiKey,
	});
	if (isRename && prevId && config.providers[prevId]) {
		// Rebuild providers in-place so renaming a custom provider keeps its list order.
		const nextProviders: Record<string, InnoProviderConfig> = {};
		for (const [key, value] of Object.entries(config.providers)) {
			nextProviders[key === prevId ? id : key] = key === prevId ? normalized : value;
		}
		config.providers = nextProviders;
		if (config.defaultProvider === prevId) {
			config.defaultProvider = id;
		}
		// Carry custom sort positions across a provider ID rename before normalizeConfig prunes old keys.
		const nextUi = normalizeUiConfig(config.ui);
		let uiChanged = false;
		if (nextUi.providerOrder) {
			nextUi.providerOrder = nextUi.providerOrder.map((entry) => (entry === prevId ? id : entry));
			uiChanged = true;
		}
		if (nextUi.modelOrder) {
			const oldPrefix = `${prevId}:`;
			nextUi.modelOrder = nextUi.modelOrder.map((entry) =>
				entry.startsWith(oldPrefix) ? `${id}:${entry.slice(oldPrefix.length)}` : entry,
			);
			uiChanged = true;
		}
		if (uiChanged) config.ui = nextUi;
	} else {
		config.providers[id] = normalized;
	}
	if (options.renamedModel) {
		const from = options.renamedModel.from.trim();
		const to = options.renamedModel.to.trim();
		if (from && to && from !== to && config.ui?.modelOrder) {
			const oldKey = `${id}:${from}`;
			const nextKey = `${id}:${to}`;
			config.ui = {
				...normalizeUiConfig(config.ui),
				modelOrder: config.ui.modelOrder.map((entry) => (entry === oldKey ? nextKey : entry)),
			};
		}
	}
	if (options.makeDefault) {
		config.defaultProvider = id;
		config.defaultModel = normalized.models[0].id;
	} else if (config.defaultProvider === id && !normalized.models.some((m) => m.id === config.defaultModel)) {
		config.defaultProvider = "";
		config.defaultModel = "";
	}
	return normalizeConfig(config);
}

/** Persist custom cross-provider model ordering and/or provider ordering in config.ui. */
export function setModelOrder(
	config: InnoConfig,
	update: { modelOrder?: string[]; providerOrder?: string[] },
): InnoConfig {
	const nextUi = { ...normalizeUiConfig(config.ui) };
	if (update.modelOrder !== undefined) {
		if (update.modelOrder.length === 0) delete nextUi.modelOrder;
		else nextUi.modelOrder = update.modelOrder;
	}
	if (update.providerOrder !== undefined) {
		if (update.providerOrder.length === 0) delete nextUi.providerOrder;
		else nextUi.providerOrder = update.providerOrder;
	}
	return normalizeConfig({ ...config, ui: nextUi });
}

export function deleteProvider(config: InnoConfig, providerId: string): InnoConfig {
	const id = providerId.trim();
	if (!id) throw new Error("Provider id is required");
	if (!config.providers[id]) throw new Error(`Provider ${id} not found`);
	delete config.providers[id];
	if (config.defaultProvider === id) {
		config.defaultProvider = "";
		config.defaultModel = "";
	}
	return normalizeConfig(config);
}

/**
 * Remove a single model from a provider. If the model was the provider's last
 * one, the provider itself is removed. Deleting the active default model clears
 * defaultProvider/defaultModel so the UI enters the unselected state.
 */
export function deleteModel(config: InnoConfig, providerId: string, modelId: string): InnoConfig {
	const id = providerId.trim();
	const mid = modelId.trim();
	if (!id) throw new Error("Provider id is required");
	if (!mid) throw new Error("Model id is required");
	const provider = config.providers[id];
	if (!provider) throw new Error(`Provider ${id} not found`);
	if (!provider.models.some((m) => m.id === mid)) throw new Error(`Model ${id}/${mid} not found`);
	if (id === config.defaultProvider && mid === config.defaultModel) {
		config.defaultProvider = "";
		config.defaultModel = "";
	}

	const remainingModels = provider.models.filter((m) => m.id !== mid);
	if (remainingModels.length === 0) {
		delete config.providers[id];
	} else {
		config.providers[id] = { ...provider, models: remainingModels };
	}
	return normalizeConfig(config);
}

/**
 * Computer-use gate. Desktop GUI control only makes sense on a local install:
 * default-on under the Electron desktop app (INNO_DESKTOP=1, set by
 * electron/main.js), default-off everywhere else (online deployments, plain
 * server/CLI). `plugins.computerUse.enabled` overrides in both directions.
 */
export function isComputerUseEnabled(config: InnoConfig): boolean {
	const explicit = config.plugins?.computerUse?.enabled;
	if (typeof explicit === "boolean") return explicit;
	return process.env.INNO_DESKTOP === "1";
}

/**
 * Codemode gate. Unlike todo/webAccess this is default-OFF everywhere
 * (including the desktop app): it changes how tool work appears in the web
 * trace timeline, so it is an explicit opt-in. `plugins.codemode.enabled`
 * is the only switch.
 */
export function isCodemodeEnabled(config: InnoConfig): boolean {
	return config.plugins?.codemode?.enabled === true;
}

export interface ResolvedGenerativeUiCapabilities {
	htmlView: boolean;
	externalMedia: boolean;
	forms: boolean;
}

/**
 * Generative UI gate. Like codemode this is default-OFF everywhere and only
 * injected in web sessions; model compatibility varies, so the Plugins UI
 * shows a notice when enabling it.
 */
export function isGenerativeUiEnabled(config: InnoConfig): boolean {
	return config.plugins?.generativeUi?.enabled === true;
}

/** Optional high-risk component groups inside `@openuidev/intelligent-ui-library`; all default off. */
export function getGenerativeUiCapabilities(config: InnoConfig): ResolvedGenerativeUiCapabilities {
	const caps = config.plugins?.generativeUi?.capabilities;
	return {
		htmlView: caps?.htmlView === true,
		externalMedia: caps?.externalMedia === true,
		forms: caps?.forms === true,
	};
}

/**
 * Codemode read-only guardrail switch. Defaults to `true` whenever codemode is
 * enabled so scripts can batch read-only inspections without silently mutating
 * workspace files or invoking bash inside a collapsed trace step. Set
 * `plugins.codemode.readOnly: false` explicitly to permit write/command calls.
 */
export function isCodemodeReadOnly(config: InnoConfig): boolean {
	return config.plugins?.codemode?.readOnly !== false;
}

/** Smart Compact is bundled and enabled unless explicitly opted out. */
export function isSmartCompactEnabled(config: InnoConfig): boolean {
	return config.plugins?.smartCompact?.enabled !== false;
}

/** Literature review is an explicit opt-in because synthesis needs an embeddings service. */
export function isLiteratureReviewEnabled(config: InnoConfig): boolean {
	return config.plugins?.literatureReview?.enabled === true;
}
