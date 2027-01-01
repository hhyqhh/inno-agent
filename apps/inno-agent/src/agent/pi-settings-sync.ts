import { join } from "node:path";
import { logger } from "../logger.js";
import { readJsonStrictAsync, withFileLockAsync, writeTextAsync } from "../storage/file-store.js";

function computeManagedToolUpdate(
	settings: Record<string, unknown>,
	toggles: { codemode?: boolean; toolSearch?: boolean },
): Record<string, unknown> | null {
	const current = Array.isArray(settings.defaultTools)
		? (settings.defaultTools as unknown[]).filter((e): e is string => typeof e === "string")
		: undefined;
	const entries: Array<{ name: string; enabled: boolean | undefined }> = [
		{ name: "codemode", enabled: toggles.codemode },
		{ name: "tool_search", enabled: toggles.toolSearch },
	];
	let next = current ? [...current] : undefined;
	let dirty = false;

	for (const { name, enabled } of entries) {
		if (enabled === undefined) continue;
		const plusName = `+${name}`;
		if (enabled) {
			if (next === undefined) {
				next = [plusName];
				dirty = true;
			} else if (!next.some((e) => e === plusName || e === name)) {
				const isAdjustForm = next.every((e) => e.startsWith("+") || e.startsWith("-"));
				next.push(isAdjustForm ? plusName : name);
				dirty = true;
			}
		} else if (next !== undefined) {
			const filtered = next.filter((e) => e !== plusName && e !== name);
			if (filtered.length !== next.length) {
				next = filtered;
				dirty = true;
			}
		}
	}

	if (!dirty) return null;
	const updated = { ...settings };
	if (next !== undefined && next.length > 0) {
		updated.defaultTools = next;
	} else {
		delete updated.defaultTools;
	}
	return updated;
}

/** Missing settings may be initialized. An unreadable or malformed PI file must never be replaced. */
export async function readPiConfigObjectAsync<T extends object>(path: string, initial: T): Promise<T | null> {
	try {
		const parsed = await readJsonStrictAsync(path, initial);
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
		logger.warn({ path }, "PI configuration must be an object, skipping synchronization");
	} catch (err) {
		logger.warn({ path, err }, "Cannot read PI configuration, skipping synchronization");
	}
	return null;
}

/**
 * Sync managed `+codemode` and `+tool_search` entries in PI's settings.json
 * `defaultTools` without disrupting unrelated user tool preferences.
 */
export async function syncProgressiveDefaultToolsAsync(
	agentDir: string,
	toggles: { codemode?: boolean; toolSearch?: boolean },
): Promise<void> {
	const settingsPath = join(agentDir, "settings.json");
	await withFileLockAsync(settingsPath, async () => {
		const settings = await readPiConfigObjectAsync<Record<string, unknown>>(settingsPath, {});
		if (!settings) return;
		const updated = computeManagedToolUpdate(settings, toggles);
		if (!updated) return;
		await writeTextAsync(settingsPath, JSON.stringify(updated, null, 2) + "\n");
		logger.info({ toggles, path: settingsPath }, "progressive defaultTools synced");
	});
}

function applyTimeoutIfMissing(settings: Record<string, unknown>, defaultMs: number): boolean {
	const retry = (settings.retry ??= {}) as Record<string, unknown>;
	const provider = (retry.provider ??= {}) as Record<string, unknown>;
	if (provider.timeoutMs === undefined) {
		provider.timeoutMs = defaultMs;
		return true;
	}
	return false;
}

/** Cross-process locked async variant for server initialization. */
export async function applyDefaultProviderTimeoutAsync(agentDir: string, defaultMs: number): Promise<void> {
	const settingsPath = join(agentDir, "settings.json");
	await withFileLockAsync(settingsPath, async () => {
		const settings = await readPiConfigObjectAsync<Record<string, unknown>>(settingsPath, {});
		if (!settings) return;
		if (applyTimeoutIfMissing(settings, defaultMs)) {
			await writeTextAsync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
			logger.info(
				{ timeoutMs: defaultMs, path: settingsPath },
				"provider retry timeoutMs set to default",
			);
		}
	});
}
