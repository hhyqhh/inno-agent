/**
 * Shared TypeScript-plugin loader (`jiti`).
 *
 * Bundled TS-only PI extensions (`rpiv-todo`, `pi-permission-system`,
 * `pi-computer-use`, `pi-mcp-adapter`, `pi-sandbox`, `pi-literature-review`,
 * `rpiv-ask-user-question`) previously each created a fresh
 * `createJiti(..., { moduleCache: false })` instance on every boot. In
 * multi-worker mode that multiplies TS transpilation latency and memory.
 *
 * This module centralizes `jiti` creation into cached instances keyed by alias
 * profile (while still allowing `fresh: true` for explicit cache-busting).
 */

type JitiInstance = {
	import: (id: string, opts?: { default?: boolean }) => Promise<unknown>;
};

export interface PluginImportOptions {
	/** Unwrap default export (matches `jiti.import(specifier, { default: true })`). */
	default?: boolean;
	/** Optional module aliases passed to jiti. */
	alias?: Record<string, string>;
	/** Bypass the shared jiti module cache (for tests or forced reloads). */
	fresh?: boolean;
}

const sharedLoaders = new Map<string, Promise<JitiInstance>>();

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
	const alias = options.alias && Object.keys(options.alias).length > 0 ? options.alias : undefined;
	if (options.fresh) return createLoader(alias, false);
	const key = aliasCacheKey(alias);
	let pending = sharedLoaders.get(key);
	if (!pending) {
		pending = createLoader(alias, true).catch((err) => {
			sharedLoaders.delete(key);
			throw err;
		});
		sharedLoaders.set(key, pending);
	}
	return pending;
}

/**
 * Clear cached shared `jiti` loaders so an explicit `/reload` or
 * `reloadResources()` re-evaluates TS-source plugin modules cleanly instead of
 * retaining stale module-level singletons.
 */
export function clearSharedPluginLoaderCache(): void {
	sharedLoaders.clear();
}

/** Import a TS-source plugin module via the shared `jiti` loader. */
export async function importTsPlugin<T = unknown>(specifier: string, options: PluginImportOptions = {}): Promise<T> {
	const loader = await getSharedPluginLoader({ alias: options.alias, fresh: options.fresh });
	const mod = options.default
		? await loader.import(specifier, { default: true })
		: await loader.import(specifier);
	return mod as T;
}
