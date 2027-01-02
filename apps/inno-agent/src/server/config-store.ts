import {
	getConfigFileRevisionAsync,
	loadConfigAsync,
	updateConfigAsync,
	type InnoConfig,
} from "../config.js";

type ConfigUpdater = (current: InnoConfig) => InnoConfig | void | Promise<InnoConfig | void>;
type PrepareCommit = () => Promise<void | (() => Promise<void>)>;

export interface ConfigStore {
	/** Read or refresh the authoritative snapshot before entering request handlers. */
	load(): Promise<InnoConfig>;
	/** A synchronous snapshot, with no filesystem access. */
	get(): InnoConfig;
	/** Prepare any dependent policy within the same queue and roll it back if config commit fails. */
	mutate(updater: ConfigUpdater, prepare?: PrepareCommit): Promise<InnoConfig>;
}

export interface FileConfigStoreOptions {
	beforeCommit?: (next: InnoConfig, previous: InnoConfig) => Promise<void>;
	beforePublish?: (next: InnoConfig, previous?: InnoConfig) => Promise<void>;
	onSync?: (config: InnoConfig) => void;
}

export function createFileConfigStore(
	configPath: string,
	options: FileConfigStoreOptions = {},
): ConfigStore {
	let cached: InnoConfig | undefined;
	let revision = "";
	let chain = Promise.resolve();
	let loading: Promise<InnoConfig> | undefined;

	function enqueue(run: () => Promise<InnoConfig>) {
		const promise = chain.then(run);
		chain = promise.then(() => undefined, () => undefined);
		return promise;
	}

	async function publish(next: InnoConfig, nextRevision: string, notify: boolean) {
		await options.beforePublish?.(next, cached);
		cached = next;
		revision = nextRevision;
		if (notify) options.onSync?.(next);
		return next;
	}

	return {
		load() {
			if (loading) return loading;
			const pending = enqueue(async () => {
				const diskRevision = await getConfigFileRevisionAsync(configPath);
				if (cached && (diskRevision === revision || diskRevision === "missing")) return cached;
				const next = await loadConfigAsync(configPath);
				return publish(next, diskRevision, Boolean(cached));
			}).finally(() => {
				if (loading === pending) loading = undefined;
			});
			loading = pending;
			return pending;
		},
		get() {
			if (!cached) throw new Error("Configuration has not been loaded");
			return cached;
		},
		mutate(updater, prepare) {
			loading = undefined;
			return enqueue(async () => {
				let rollback: (() => Promise<void>) | undefined;
				let next: InnoConfig;
				try {
					next = await updateConfigAsync(configPath, async (current) => {
						// Some mutators edit providers in place. Revocation must compare
						// against the locked disk snapshot, including external changes.
						const previous = options.beforeCommit && structuredClone(current);
						const draft = await updater(current);
						if (previous) await options.beforeCommit?.(draft ?? current, previous);
						rollback = (await prepare?.()) || undefined;
						return draft;
					}, cached);
				} catch (err) {
					await rollback?.();
					throw err;
				}
				return publish(next, await getConfigFileRevisionAsync(configPath), true);
			});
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
		load: async () => current,
		get: () => current,
		mutate(updater: ConfigUpdater, prepare?: PrepareCommit): Promise<InnoConfig> {
			const run = mutationChain.then(async () => {
				const copy = structuredClone(current);
				const draft = (await updater(copy)) ?? copy;
				await options.beforeCommit?.(draft, current);
				await prepare?.();
				await options.beforePublish?.(draft, current);
				current = draft;
				options.onSync?.(current);
				return current;
			});
			mutationChain = run.then(() => undefined, () => undefined);
			return run;
		},
	};
}
