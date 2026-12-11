/**
 * Shared TypeScript-plugin loader (`jiti`).
 *
 * Bundled TS-only PI extensions (`pi-subagents`, `rpiv-todo`, `pi-web-access`,
 * `pi-permission-system`, `pi-computer-use`, `pi-mcp-adapter`, `pi-sandbox`,
 * `pi-literature-review`, `rpiv-ask-user-question`) previously each created a
 * fresh `createJiti(..., { moduleCache: false })` instance on every boot. In
 * multi-worker mode that multiplies TS transpilation latency and memory.
 *
 * This module centralizes `jiti` creation into cached instances keyed by alias
 * profile (while still allowing `fresh: true` for explicit cache-busting).
 */
import { resolvePiAiJitiAliases } from "./web-access-config.js";

type JitiInstance = {
	import: (id: string, opts?: { default?: boolean }) => Promise<unknown>;
};

export interface PluginImportOptions {
	/** Unwrap default export (matches `jiti.import(specifier, { default: true })`). */
	default?: boolean;
	/** Additional module aliases merged on top of the pi-ai monorepo aliases. */
	alias?: Record<string, string>;
	/** Bypass the shared jiti module cache (for tests or forced reloads). */
	fresh?: boolean;
}

const sharedLoaders = new Map<string, Promise<JitiInstance>>();

function buildMergedAliases(extraAlias?: Record<string, string>): Record<string, string> | undefined {
	const base = resolvePiAiJitiAliases(import.meta.url);
	if (!base && !extraAlias) return undefined;
	return { ...(base ?? {}), ...(extraAlias ?? {}) };
}

function aliasCacheKey(alias?: Record<string, string>): string {
	if (!alias) return "__default__";
	return Object.keys(alias)
		.sort()
		.map((k) => `${k}=${alias[k]}`)
		.join("|");
}

async function createLoader(alias?: Record<string, string>, moduleCache = true): Promise<JitiInstance> {
	const { createJiti } = await import("jiti/static");
	return createJiti(import.meta.url, {
		moduleCache,
		...(alias ? { alias } : {}),
	}) as unknown as JitiInstance;
}

/** Return a shared `jiti` loader for the given alias profile. */
export function getSharedPluginLoader(options: { alias?: Record<string, string>; fresh?: boolean } = {}): Promise<JitiInstance> {
	const merged = buildMergedAliases(options.alias);
	if (options.fresh) return createLoader(merged, false);
	const key = aliasCacheKey(merged);
	let pending = sharedLoaders.get(key);
	if (!pending) {
		pending = createLoader(merged, true).catch((err) => {
			sharedLoaders.delete(key);
			throw err;
		});
		sharedLoaders.set(key, pending);
	}
	return pending;
}

/** Import a TS-source plugin module via the shared `jiti` loader. */
export async function importTsPlugin<T = unknown>(specifier: string, options: PluginImportOptions = {}): Promise<T> {
	const loader = await getSharedPluginLoader({ alias: options.alias, fresh: options.fresh });
	const mod = options.default
		? await loader.import(specifier, { default: true })
		: await loader.import(specifier);
	return mod as T;
}

/** Reset cached loaders (primarily for tests). */
export function resetPluginLoaderCache(): void {
	sharedLoaders.clear();
}
