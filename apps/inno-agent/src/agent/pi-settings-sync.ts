import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { logger } from "../logger.js";
import { readTextAsync, withFileLockAsync, writeJson, writeTextAsync } from "../storage/file-store.js";

function computeCodemodeUpdate(
	settings: Record<string, unknown>,
	enabled: boolean,
): Record<string, unknown> | null {
	const current = Array.isArray(settings.defaultTools)
		? (settings.defaultTools as unknown[]).filter((e): e is string => typeof e === "string")
		: undefined;
	let next: string[] | undefined;
	if (enabled) {
		if (current === undefined) {
			next = ["+codemode"];
		} else if (current.some((e) => e === "+codemode" || e === "codemode")) {
			return null; // already active — leave the file untouched
		} else {
			const isAdjustForm = current.every((e) => e.startsWith("+") || e.startsWith("-"));
			next = [...current, isAdjustForm ? "+codemode" : "codemode"];
		}
	} else {
		if (current === undefined) return null; // nothing to remove
		next = current.filter((e) => e !== "+codemode" && e !== "codemode");
		if (next.length === current.length) return null; // not present — untouched
	}
	const updated = { ...settings };
	if (next !== undefined && next.length > 0) {
		updated.defaultTools = next;
	} else {
		delete updated.defaultTools;
	}
	return updated;
}

/**
 * Sync the managed `+codemode` entry in PI's settings.json `defaultTools`
 * with the `plugins.codemode.enabled` toggle. Codemode registers its tool
 * inactive; `defaultTools` is the activation mechanism for both entry points
 * (server sessions resolve the loadout from SettingsManager, CLI `main()`
 * reads the same settings.json), so this one key covers both modes.
 *
 * Rules:
 * - enabled: append `+codemode` to an all-`+/-` list (or create the key);
 *   append plain `codemode` to a plain-name list (the two forms cannot be
 *   mixed per pi's `--tools` semantics).
 * - disabled: remove the `+codemode`/`codemode` entries we manage; if the
 *   list becomes empty the key is deleted.
 *
 * Called from both server (initSession) and CLI (cli.ts) bootstrap, before
 * SettingsManager is constructed.
 */
export function syncCodemodeDefaultTools(agentDir: string, enabled: boolean): void {
	const settingsPath = join(agentDir, "settings.json");
	let settings: Record<string, unknown> = {};
	if (existsSync(settingsPath)) {
		try {
			settings = JSON.parse(readFileSync(settingsPath, "utf-8")) as Record<string, unknown>;
		} catch {
			// corrupt file — start from an empty object below
			settings = {};
		}
	}
	const updated = computeCodemodeUpdate(settings, enabled);
	if (!updated) return;
	writeJson(settingsPath, updated);
	logger.info({ enabled, path: settingsPath }, "codemode defaultTools synced");
}

/** Cross-process locked async variant for server/CLI initialization. */
export async function syncCodemodeDefaultToolsAsync(agentDir: string, enabled: boolean): Promise<void> {
	const settingsPath = join(agentDir, "settings.json");
	await withFileLockAsync(settingsPath, async () => {
		const raw = await readTextAsync(settingsPath, "");
		let settings: Record<string, unknown> = {};
		if (raw.trim()) {
			try {
				const parsed = JSON.parse(raw) as Record<string, unknown>;
				if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
					settings = parsed;
				}
			} catch {
				settings = {};
			}
		}
		const updated = computeCodemodeUpdate(settings, enabled);
		if (!updated) return;
		await writeTextAsync(settingsPath, JSON.stringify(updated, null, 2) + "\n");
		logger.info({ enabled, path: settingsPath }, "codemode defaultTools synced");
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
