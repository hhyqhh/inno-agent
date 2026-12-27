import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { logger } from "../logger.js";
import { readTextAsync, withFileLockAsync, writeJson, writeTextAsync } from "../storage/file-store.js";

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

function readSettingsRecordSync(settingsPath: string): Record<string, unknown> {
	if (!existsSync(settingsPath)) return {};
	try {
		const parsed = JSON.parse(readFileSync(settingsPath, "utf-8")) as unknown;
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

async function readSettingsRecordAsync(settingsPath: string): Promise<Record<string, unknown>> {
	const raw = await readTextAsync(settingsPath, "");
	if (!raw.trim()) return {};
	try {
		const parsed = JSON.parse(raw) as unknown;
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

export function syncCodemodeDefaultTools(agentDir: string, enabled: boolean): void {
	const settingsPath = join(agentDir, "settings.json");
	const updated = computeManagedToolUpdate(readSettingsRecordSync(settingsPath), { codemode: enabled });
	if (!updated) return;
	writeJson(settingsPath, updated);
	logger.info({ enabled, path: settingsPath }, "codemode defaultTools synced");
}

/** Cross-process locked async variant for server/CLI initialization. */
export async function syncCodemodeDefaultToolsAsync(agentDir: string, enabled: boolean): Promise<void> {
	await syncProgressiveDefaultToolsAsync(agentDir, { codemode: enabled });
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
		const updated = computeManagedToolUpdate(await readSettingsRecordAsync(settingsPath), toggles);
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

/**
 * Write a default `retry.provider.timeoutMs` into the PI SDK settings file when
 * none is configured yet so stalled LLM connections have a hard deadline.
 * Existing explicit values and malformed user files are left untouched.
 */
export function applyDefaultProviderTimeout(agentDir: string, defaultMs: number): void {
	const settingsPath = join(agentDir, "settings.json");
	let settings: Record<string, unknown> = {};
	if (existsSync(settingsPath)) {
		try {
			const parsed = JSON.parse(readFileSync(settingsPath, "utf-8")) as Record<string, unknown>;
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
			settings = parsed;
		} catch {
			logger.warn({ path: settingsPath }, "corrupt settings.json; skipping default provider timeout write");
			return;
		}
	}
	if (applyTimeoutIfMissing(settings, defaultMs)) {
		writeJson(settingsPath, settings);
		logger.info(
			{ timeoutMs: defaultMs, path: settingsPath },
			"provider retry timeoutMs set to default",
		);
	}
}

/** Cross-process locked async variant for server initialization. */
export async function applyDefaultProviderTimeoutAsync(agentDir: string, defaultMs: number): Promise<void> {
	const settingsPath = join(agentDir, "settings.json");
	await withFileLockAsync(settingsPath, async () => {
		const raw = await readTextAsync(settingsPath, "");
		let settings: Record<string, unknown> = {};
		if (raw.trim()) {
			try {
				const parsed = JSON.parse(raw) as Record<string, unknown>;
				if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
				settings = parsed;
			} catch {
				logger.warn({ path: settingsPath }, "corrupt settings.json; skipping default provider timeout write");
				return;
			}
		}
		if (applyTimeoutIfMissing(settings, defaultMs)) {
			await writeTextAsync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
			logger.info(
				{ timeoutMs: defaultMs, path: settingsPath },
				"provider retry timeoutMs set to default",
			);
		}
	});
}
