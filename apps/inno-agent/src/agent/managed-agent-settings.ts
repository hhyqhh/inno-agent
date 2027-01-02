import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isCodemodeEnabled, isLiteratureReviewEnabled, isSmartCompactEnabled, type InnoConfig } from "../config.js";
import { logger } from "../logger.js";
import type { RuntimePaths } from "../runtime.js";
import { isLiteratureReviewRuntimeSupported } from "./literature-review-config.js";
import { syncLiteratureReviewConfigAsync } from "./literature-review-extension.js";
import { applyDefaultProviderTimeoutAsync, syncProgressiveDefaultToolsAsync } from "./pi-settings-sync.js";
import { removeManagedProviderCopiesAsync, syncProvidersForSubagentsAsync } from "./provider-sync.js";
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

/** Revoke old copies under the primary config lock. A failed revocation leaves
 * the primary revision unchanged, so the same settings request can be retried. */
export async function revokeManagedProvidersAsync(
	next: InnoConfig,
	paths: RuntimePaths,
	previous: InnoConfig,
): Promise<void> {
	if (!previous.subagents?.enabled) return;
	const disabled = !next.subagents?.enabled;
	const revoked = Object.keys(previous.providers).filter((id) => {
		const old = previous.providers[id];
		const current = next.providers[id];
		return !current || old.apiKey !== current.apiKey || old.baseUrl !== current.baseUrl
			|| old.authHeader !== current.authHeader || !isDeepStrictEqual(old.headers, current.headers);
	});
	if (!disabled && !revoked.length) return;
	const removed = disabled
		? syncProvidersForSubagentsAsync(previous, paths.configDir, false)
		: removeManagedProviderCopiesAsync(paths.configDir, previous, revoked);
	// Never forward parser messages, provider headers, or the old key to the HTTP client.
	if (!await removed.catch(() => false)) throw new Error("Failed to revoke managed subagent providers");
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
		const synced = await syncProvidersForSubagentsAsync(config, dir, enabled).catch(() => false);
		if (!synced) {
			// An external edit has already committed. Disable just this plugin in
			// the published snapshot and let the user repair and re-enable it.
			if (enabled) config.subagents = { enabled: false };
			logger.warn({ enabled }, "Could not synchronize subagent providers, check PI models.json before re-enabling subagents");
		}
	}
}
