/**
 * Sync Inno provider config to PI's standard models.json so that
 * subagent child processes (which are plain `pi` CLI invocations)
 * can use the same providers as the parent agent.
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { InnoConfig } from "../config.js";
import { logger } from "../logger.js";
import { readTextAsync, withFileLockAsync, writeJson, writeTextAsync } from "../storage/file-store.js";
import { toSdkModel, type SdkModelConfig } from "./model-registration.js";

const INNO_MANAGED_MARKER = "__inno_managed";

function getAgentDir(): string {
	const configured = process.env.PI_CODING_AGENT_DIR;
	if (configured === "~") return homedir();
	if (configured?.startsWith("~/")) return join(homedir(), configured.slice(2));
	return configured || join(homedir(), ".pi", "agent");
}

interface PiModelsJson {
	[INNO_MANAGED_MARKER]?: boolean;
	providers: Record<string, {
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
	const next: PiModelsJson = { ...existing, providers: { ...(existing.providers ?? {}) } };
	for (const [providerId, providerConfig] of Object.entries(config.providers)) {
		next.providers[providerId] = {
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
	next[INNO_MANAGED_MARKER] = true;
	return next;
}

/**
 * Write Inno's configured providers into `~/.pi/agent/models.json`
 * and set default provider/model in `~/.pi/agent/settings.json`.
 *
 * Only overwrites provider entries that came from Inno — leaves
 * any manually-added providers untouched. Leaves corrupt global files untouched.
 */
export function syncProvidersForSubagents(config: InnoConfig): void {
	const agentDir = getAgentDir();
	mkdirSync(agentDir, { recursive: true });

	// --- models.json ---
	const modelsPath = join(agentDir, "models.json");
	let existing: PiModelsJson | null = { providers: {} };
	if (existsSync(modelsPath)) {
		try {
			existing = JSON.parse(readFileSync(modelsPath, "utf-8")) as PiModelsJson;
			if (!existing || typeof existing !== "object" || Array.isArray(existing)) existing = null;
			else if (!existing.providers) existing.providers = {};
		} catch (err) {
			logger.warn({ err }, "Failed to parse existing models.json; leaving untouched");
			existing = null;
		}
	}

	let providerCount = 0;
	if (existing) {
		const merged = buildSyncedModels(existing, config);
		writeJson(modelsPath, merged, { mode: 0o600 });
		providerCount = Object.keys(merged.providers).length;
	}

	// --- settings.json (merge defaultProvider/defaultModel only) ---
	const settingsPath = join(agentDir, "settings.json");
	let settings: PiSettingsJson | null = {};
	if (existsSync(settingsPath)) {
		try {
			settings = JSON.parse(readFileSync(settingsPath, "utf-8")) as PiSettingsJson;
			if (!settings || typeof settings !== "object" || Array.isArray(settings)) settings = null;
		} catch (err) {
			logger.warn({ err }, "Failed to parse existing settings.json; leaving untouched");
			settings = null;
		}
	}

	if (settings) {
		settings.defaultProvider = config.defaultProvider;
		settings.defaultModel = config.defaultModel;
		writeJson(settingsPath, settings);
	}

	logger.info({ providerCount, agentDir }, "Subagent providers synced");
}

/** Cross-process locked async variant for server/agent initialization. */
export async function syncProvidersForSubagentsAsync(config: InnoConfig): Promise<void> {
	const agentDir = getAgentDir();
	const modelsPath = join(agentDir, "models.json");
	let providerCount = 0;

	await withFileLockAsync(modelsPath, async () => {
		const raw = await readTextAsync(modelsPath, "");
		let existing: PiModelsJson | null = { providers: {} };
		if (raw.trim()) {
			try {
				const parsed = JSON.parse(raw) as PiModelsJson;
				existing = parsed && typeof parsed === "object" && !Array.isArray(parsed)
					? { ...parsed, providers: parsed.providers ?? {} }
					: null;
			} catch (err) {
				logger.warn({ err }, "Failed to parse existing models.json; leaving untouched");
				existing = null;
			}
		}
		if (!existing) return;
		const merged = buildSyncedModels(existing, config);
		const serialized = `${JSON.stringify(merged, null, 2)}\n`;
		if (serialized !== raw) {
			await writeTextAsync(modelsPath, serialized, { mode: 0o600 });
		}
		providerCount = Object.keys(merged.providers).length;
	});

	const settingsPath = join(agentDir, "settings.json");
	await withFileLockAsync(settingsPath, async () => {
		const raw = await readTextAsync(settingsPath, "");
		let settings: PiSettingsJson | null = {};
		if (raw.trim()) {
			try {
				const parsed = JSON.parse(raw) as PiSettingsJson;
				settings = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
			} catch (err) {
				logger.warn({ err }, "Failed to parse existing settings.json; leaving untouched");
				settings = null;
			}
		}
		if (!settings) return;
		settings.defaultProvider = config.defaultProvider;
		settings.defaultModel = config.defaultModel;
		const serialized = `${JSON.stringify(settings, null, 2)}\n`;
		if (serialized !== raw) {
			await writeTextAsync(settingsPath, serialized);
		}
	});

	logger.info({ providerCount, agentDir }, "Subagent providers synced");
}
