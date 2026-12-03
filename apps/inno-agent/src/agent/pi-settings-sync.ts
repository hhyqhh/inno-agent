import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { logger } from "../logger.js";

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
	const current = Array.isArray(settings.defaultTools)
		? (settings.defaultTools as unknown[]).filter((e): e is string => typeof e === "string")
		: undefined;
	let next: string[] | undefined;
	if (enabled) {
		if (current === undefined) {
			next = ["+codemode"];
		} else if (current.some((e) => e === "+codemode" || e === "codemode")) {
			return; // already active — leave the file untouched
		} else {
			const isAdjustForm = current.every((e) => e.startsWith("+") || e.startsWith("-"));
			next = [...current, isAdjustForm ? "+codemode" : "codemode"];
		}
	} else {
		if (current === undefined) return; // nothing to remove
		next = current.filter((e) => e !== "+codemode" && e !== "codemode");
		if (next.length === current.length) return; // not present — untouched
	}
	if (next !== undefined && next.length > 0) {
		settings.defaultTools = next;
	} else {
		delete settings.defaultTools;
	}
	writeFileSync(settingsPath, JSON.stringify(settings, null, 2), "utf-8");
	logger.info({ enabled, path: settingsPath }, "codemode defaultTools synced");
}

/**
 * Write a default `retry.provider.timeoutMs` into the PI SDK settings file when
 * none is configured yet so stalled LLM connections have a hard deadline.
 * Existing explicit values are left untouched.
 */
export function applyDefaultProviderTimeout(agentDir: string, defaultMs: number): void {
	const settingsPath = join(agentDir, "settings.json");
	let settings: Record<string, unknown> = {};
	if (existsSync(settingsPath)) {
		try {
			settings = JSON.parse(readFileSync(settingsPath, "utf-8")) as Record<string, unknown>;
		} catch {
			// corrupt file — overwrite below
		}
	}
	const retry = (settings.retry ??= {}) as Record<string, unknown>;
	const provider = (retry.provider ??= {}) as Record<string, unknown>;
	if (provider.timeoutMs === undefined) {
		provider.timeoutMs = defaultMs;
		writeFileSync(settingsPath, JSON.stringify(settings, null, 2), "utf-8");
		logger.info(
			{ timeoutMs: defaultMs, path: settingsPath },
			"provider retry timeoutMs set to default",
		);
	}
}
