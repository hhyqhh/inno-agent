import {
	getConfigFileRevision,
	loadConfig,
	updateConfigAsync,
	type InnoConfig,
} from "../config.js";
import { logger } from "../logger.js";

export type ConfigUpdater = (
	current: InnoConfig,
) => InnoConfig | void | Promise<InnoConfig | void>;

/**
 * Single authoritative owner of InnoConfig reads and serialized writes within
 * the server process. Eliminates ad-hoc `let config` + `setConfig` overrides
 * across routes so concurrent async handlers cannot clobber each other.
 */
export interface ConfigStore {
	/** Load the initial config from backing storage (called once at bootstrap). */
	load(): InnoConfig;
	/** Return the current config, reloading from disk if modified externally. */
	get(): InnoConfig;
	/**
	 * Apply `updater` strictly after all prior mutations, under a cross-process
	 * file lock on disk-backed stores, and sync the resulting config to runtime.
	 */
	mutate(updater: ConfigUpdater): Promise<InnoConfig>;
}

export interface FileConfigStoreOptions {
	onSync?: (config: InnoConfig) => void;
}

export function createFileConfigStore(
	configPath: string,
	options: FileConfigStoreOptions = {},
): ConfigStore {
	let cached!: InnoConfig;
	let loaded = false;
	let revision = "";
	let mutationChain: Promise<void> = Promise.resolve();

	const sync = (next: InnoConfig) => {
		options.onSync?.(next);
	};

	return {
		load(): InnoConfig {
			cached = loadConfig(configPath);
			revision = getConfigFileRevision(configPath);
			loaded = true;
			return cached;
		},

		get(): InnoConfig {
			if (!loaded) {
				return this.load();
			}
			const diskRevision = getConfigFileRevision(configPath);
			if (diskRevision !== "missing" && diskRevision !== revision) {
				try {
					cached = loadConfig(configPath);
					revision = diskRevision;
					sync(cached);
				} catch (err) {
					logger.warn({ err }, "[config-store] failed to reload externally modified config.json; keeping cached copy");
				}
			}
			return cached;
		},

		mutate(updater: ConfigUpdater): Promise<InnoConfig> {
			const run = mutationChain.then(async () => {
				const fallback = loaded ? cached : undefined;
				const next = await updateConfigAsync(configPath, updater, fallback);
				cached = next;
				loaded = true;
				revision = getConfigFileRevision(configPath);
				sync(next);
				return next;
			});
			mutationChain = run.then(() => undefined, () => undefined);
			return run;
		},
	};
}

/**
 * In-memory serialized ConfigStore for unit tests. Preserves the same single-
 * writer async queue semantics as `createFileConfigStore` without disk I/O.
 */
export function createMemoryConfigStore(
	initial: InnoConfig,
	options: FileConfigStoreOptions = {},
): ConfigStore {
	let current = initial;
	let mutationChain: Promise<void> = Promise.resolve();

	return {
		load: () => current,
		get: () => current,
		mutate(updater: ConfigUpdater): Promise<InnoConfig> {
			const run = mutationChain.then(async () => {
				const draft = await updater(current);
				current = draft ?? current;
				options.onSync?.(current);
				return current;
			});
			mutationChain = run.then(() => undefined, () => undefined);
			return run;
		},
	};
}
