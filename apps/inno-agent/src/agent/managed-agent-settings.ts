import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isCodemodeEnabled, isLiteratureReviewEnabled, isSmartCompactEnabled, type InnoConfig } from "../config.js";
import { logger } from "../logger.js";
import type { RuntimePaths } from "../runtime.js";
import { isLiteratureReviewRuntimeSupported } from "./literature-review-config.js";
import { syncLiteratureReviewConfigAsync } from "./literature-review-extension.js";
import { applyDefaultProviderTimeoutAsync, syncProgressiveDefaultToolsAsync } from "./pi-settings-sync.js";
import { syncProvidersForSubagentsAsync } from "./provider-sync.js";
import { isSmartCompactRuntimeSupported, syncSmartCompactDefaultsAsync } from "./smart-compact-extension.js";
import { ensureWebAccessConfigAsync } from "./web-access-config.js";

async function syncOptionalSetting(setting: string, apply: () => Promise<void>): Promise<void> {
	try {
		await apply();
	} catch (err) {
		// Optional plugin defaults cannot prevent other settings or the server
		// from loading. Permission policy is validated separately, fail-closed.
		logger.warn({ err, setting }, "Could not synchronize managed PI settings");
	}
}

/** Called by Master's serialized config publication before Workers see a new snapshot. */
export async function syncManagedAgentSettingsAsync(
	config: InnoConfig,
	paths: RuntimePaths,
	previous?: InnoConfig,
): Promise<void> {
	const dir = paths.configDir;
	if (!previous) {
		await syncOptionalSetting("providerTimeout", () => applyDefaultProviderTimeoutAsync(dir, 600_000));
	}
	const codemode = isCodemodeEnabled(config);
	if (!previous || isCodemodeEnabled(previous) !== codemode) {
		await syncOptionalSetting("defaultTools", () => syncProgressiveDefaultToolsAsync(dir, { codemode, toolSearch: true }));
	}
	if (isSmartCompactEnabled(config) && (!previous || !isSmartCompactEnabled(previous)) && isSmartCompactRuntimeSupported()) {
		await syncOptionalSetting("smartCompact", () => syncSmartCompactDefaultsAsync(join(dir, "settings.json")));
	}
	if (config.plugins?.webAccess?.enabled !== false && (!previous || previous.plugins?.webAccess?.enabled === false)) {
		await ensureWebAccessConfigAsync(dir);
	}
	if (isLiteratureReviewEnabled(config) && isLiteratureReviewRuntimeSupported()
		&& (!previous || !isLiteratureReviewEnabled(previous) || !isDeepStrictEqual(previous.literatureReview, config.literatureReview))) {
		await syncOptionalSetting("literatureReview", () => syncLiteratureReviewConfigAsync(config, paths));
	}
	const enabled = config.subagents?.enabled === true;
	if (!previous || enabled !== (previous.subagents?.enabled === true) || (enabled && (
		previous.defaultProvider !== config.defaultProvider || previous.defaultModel !== config.defaultModel
		|| !isDeepStrictEqual(previous.providers, config.providers)
	))) {
		await syncOptionalSetting("subagents", () => syncProvidersForSubagentsAsync(config, dir, enabled));
	}
}
