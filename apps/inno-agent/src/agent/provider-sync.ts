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

function isManagedCopy(existing: PiModelsJson, config: InnoConfig, id: string): boolean {
	const entry = existing.providers[id];
	if (entry?.[INNO_MANAGED_MARKER] === true) return true;
	// Older files carried one marker for the entire document, which may also
	// contain user providers. Adopt only matching copies before removing them.
	const source = config.providers[id];
	return existing[INNO_MANAGED_MARKER] === true && Object.hasOwn(config.providers, id)
		&& entry?.baseUrl === source.baseUrl && entry.apiKey === source.apiKey;
}

async function updateSubagentModels(
	agentDir: string,
	update: (existing: PiModelsJson) => PiModelsJson | null,
): Promise<boolean> {
	const path = join(agentDir, "models.json");
	return withFileLockAsync(path, async () => {
		const existing = await readPiConfigObjectAsync<PiModelsJson>(path, { providers: {} });
		if (!existing || !existing.providers || typeof existing.providers !== "object" || Array.isArray(existing.providers)) return false;
		const next = update(existing);
		if (next) await writeTextAsync(path, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
		return true;
	});
}

/** Pre-commit revocation must never expose replacement credentials ahead of config.json. */
export function removeManagedProviderCopiesAsync(
	agentDir: string,
	previous: InnoConfig,
	ids: readonly string[],
): Promise<boolean> {
	return updateSubagentModels(agentDir, (existing) => {
		let removed = false;
		for (const id of ids) {
			if (!isManagedCopy(existing, previous, id)) continue;
			delete existing.providers[id];
			removed = true;
		}
		return removed ? existing : null;
	});
}

function addConfiguredProviders(next: PiModelsJson, config: InnoConfig): void {
	for (const [providerId, providerConfig] of Object.entries(config.providers)) {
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
}

/** Cross-process locked async variant for server/agent initialization. */
export async function syncProvidersForSubagentsAsync(
	config: InnoConfig,
	agentDir = getAgentDir(),
	enabled = true,
): Promise<boolean> {
	let removedDefault = false;
	let collision = false;
	const synced = await updateSubagentModels(agentDir, (existing) => {
		const managed = Object.keys(existing.providers).filter((id) => isManagedCopy(existing, config, id));
		if (!enabled && !managed.length) return null;
		removedDefault = !enabled && managed.includes(config.defaultProvider);
		for (const id of managed) delete existing.providers[id];
		delete existing[INNO_MANAGED_MARKER];
		// A user-owned provider with the same id can point at a different endpoint.
		// Keep its record, but never select it for a managed subagent session.
		collision = enabled && Object.keys(config.providers).some((id) => Object.hasOwn(existing.providers, id));
		if (collision) return managed.length ? existing : null;
		if (enabled) addConfiguredProviders(existing, config);
		return existing;
	});

	if (collision) return false;
	if (!synced || (!enabled && !removedDefault)) return synced;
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
	logger.info({ enabled }, "Subagent providers synced");
	return true;
}
