/**
 * Sync Inno provider config to PI's standard models.json so that
 * subagent child processes (which are plain `pi` CLI invocations)
 * can use the same providers as the parent agent.
 */

import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import type { InnoConfig } from "../config.js";
import { logger } from "../logger.js";
import { withFileLockAsync, writeTextAsync } from "../storage/file-store.js";
import { readPiConfigObjectAsync } from "./pi-settings-sync.js";
import { toSdkModel, type SdkModelConfig } from "./model-registration.js";

const INNO_MANAGED_MARKER = "__inno_managed";

interface PiModelsJson {
	[INNO_MANAGED_MARKER]?: boolean;
	providers: Record<string, {
		[INNO_MANAGED_MARKER]?: boolean;
		baseUrl?: string;
		apiKey?: string;
		api?: string;
		headers?: Record<string, string>;
		authHeader?: boolean;
		models?: Array<Omit<SdkModelConfig, "cost">>
	}>;
}

interface PiSettingsJson {
	[key: string]: unknown;
	defaultProvider?: string;
	defaultModel?: string;
}

function buildSyncedModels(existing: PiModelsJson, config: InnoConfig): PiModelsJson {
	const next: PiModelsJson = { ...existing, providers: { ...existing.providers } };
	// The legacy file-wide marker also covered manually configured providers.
	// Only adopt a matching legacy copy. Never delete unmarked user entries.
	delete next[INNO_MANAGED_MARKER];
	for (const [id, previous] of Object.entries(existing.providers)) {
		if (previous?.[INNO_MANAGED_MARKER] === true) delete next.providers[id];
	}
	for (const [providerId, providerConfig] of Object.entries(config.providers)) {
		const previous = next.providers[providerId];
		if (Object.hasOwn(next.providers, providerId) && !(
			existing[INNO_MANAGED_MARKER] === true
			&& previous?.baseUrl === providerConfig.baseUrl
			&& previous.apiKey === providerConfig.apiKey
		)) continue;
		next.providers[providerId] = {
			[INNO_MANAGED_MARKER]: true,
			baseUrl: providerConfig.baseUrl,
			apiKey: providerConfig.apiKey,
			api: providerConfig.api,
			headers: providerConfig.headers,
			authHeader: providerConfig.authHeader,
			models: providerConfig.models.map((m) => {
				// Subagents are plain pi processes: they need the same thinking
				// levels and request shape as the parent runtime.
				const { cost: _cost, ...model } = toSdkModel(m, providerConfig);
				return model;
			}),
		};
	}
	return next;
}

/** Cross-process locked async variant for server/agent initialization. */
export async function syncProvidersForSubagentsAsync(
	config: InnoConfig,
	agentDir = getAgentDir(),
	enabled = true,
): Promise<void> {
	const modelsPath = join(agentDir, "models.json");
	let providerCount = 0;
	let removedDefault = false;
	await withFileLockAsync(modelsPath, async () => {
		const existing = await readPiConfigObjectAsync<PiModelsJson>(modelsPath, { providers: {} });
		if (!existing || !existing.providers || typeof existing.providers !== "object" || Array.isArray(existing.providers)) return;
		if (!enabled && !Object.values(existing.providers).some((item) => item?.[INNO_MANAGED_MARKER] === true)) return;
		const merged = buildSyncedModels(existing, enabled ? config : { ...config, providers: {} });
		removedDefault = !enabled && existing.providers[config.defaultProvider]?.[INNO_MANAGED_MARKER] === true;
		await writeTextAsync(modelsPath, JSON.stringify(merged, null, 2) + "\n", { mode: 0o600 });
		providerCount = Object.keys(merged.providers).length;
	});

	if (!enabled && !removedDefault) return;
	const settingsPath = join(agentDir, "settings.json");
	await withFileLockAsync(settingsPath, async () => {
		const settings = await readPiConfigObjectAsync<PiSettingsJson>(settingsPath, {});
		if (!settings) return;
		if (enabled) {
			if (settings.defaultProvider === config.defaultProvider && settings.defaultModel === config.defaultModel) return;
			settings.defaultProvider = config.defaultProvider;
			settings.defaultModel = config.defaultModel;
		} else {
			if (settings.defaultProvider !== config.defaultProvider || settings.defaultModel !== config.defaultModel) return;
			delete settings.defaultProvider;
			delete settings.defaultModel;
		}
		await writeTextAsync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
	});
	logger.info({ providerCount }, "Subagent providers synced");
}
