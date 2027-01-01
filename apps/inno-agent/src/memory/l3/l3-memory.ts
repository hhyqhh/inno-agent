/**
 * L3 cross-conversation memory store manager.
 *
 * Owns the lazily-opened L3 SQLite store and exposes:
 * - {@link L3Memory}: indexing, lexical search, and threshold-gated recall.
 * - {@link getL3Memory} / {@link closeL3Memory}: per-dir singleton lifecycle.
 *
 * Everything degrades to a no-op when node:sqlite is unavailable so the agent
 * keeps working on older runtimes.
 */

import { logger } from "../../logger.js";
import { openL3Store, type L3SearchHit, type L3Store } from "./sqlite-store.js";
import { indexAllSessions, indexSession } from "./indexer.js";
import { recall, formatRecallForPrompt, type RecallResult } from "./recall.js";
import { resolveContainedPathAsync } from "../../utils/path-safety.js";

export { formatRecallForPrompt };

/**
 * Holds the singleton store for a runtime. The store opens lazily on first use
 * so startup cost is only paid when L3 is actually exercised.
 */
export class L3Memory {
	private store: L3Store | null = null;
	private opening: Promise<L3Store | null> | null = null;
	private indexQueue: Promise<unknown> = Promise.resolve();
	private backfilled = false;
	private backfillPromise: Promise<void> | null = null;
	private lifecycleGen = 0;

	constructor(
		private readonly l3DataDir: string,
		private readonly sessionDir: string,
	) {}

	private async ensureStore(): Promise<L3Store | null> {
		if (this.store) return this.store;
		// Concurrent searches await the same open; clear `opening` on null/error
		// so a transient SQLITE_BUSY does not permanently disable L3 for the process.
		if (!this.opening) {
			const openGen = this.lifecycleGen;
			this.opening = openL3Store(this.l3DataDir).then(
				(store) => {
					if (openGen !== this.lifecycleGen) {
						store?.close();
						this.opening = null;
						return null;
					}
					this.store = store;
					if (!store) this.opening = null;
					return store;
				},
				(err) => {
					this.opening = null;
					logger.warn({ err }, "[L3] unexpected error opening sqlite store");
					return null;
				},
			);
		}
		return this.opening;
	}

	private enqueueIndex<T>(expectedGen: number, operation: () => Promise<T>, fallback: T): Promise<T> {
		const result = this.indexQueue.then(() =>
			expectedGen === this.lifecycleGen ? operation() : fallback,
		);
		this.indexQueue = result.catch(() => {});
		return result;
	}

	/** One-time backfill of all existing sessions (cheap: skips unchanged files). */
	async backfill(): Promise<void> {
		if (this.backfilled) return;
		if (this.backfillPromise) return this.backfillPromise;
		const gen = this.lifecycleGen;
		const run = (async () => {
			const store = await this.ensureStore();
			if (!store || gen !== this.lifecycleGen) return;
			try {
				const { sessions, chunks } = await this.enqueueIndex(
					gen,
					() => indexAllSessions(store, this.sessionDir),
					{ sessions: 0, chunks: 0 },
				);
				if (gen === this.lifecycleGen) this.backfilled = true;
				if (sessions > 0) logger.info(`[L3] indexed ${chunks} chunks from ${sessions} session(s).`);
			} catch (err) {
				logger.warn({ err }, `[L3] backfill failed: ${err instanceof Error ? err.message : String(err)}`);
			}
		})();
		this.backfillPromise = run;
		try {
			await run;
		} finally {
			if (this.backfillPromise === run) this.backfillPromise = null;
		}
	}

	/** Full-text UI search over the visible user/assistant conversation branch. */
	async searchLexical(query: string, limit = 40): Promise<L3SearchHit[] | null> {
		await this.backfill();
		const store = await this.ensureStore();
		return store ? store.searchLexical(query, limit, 1) : null;
	}

	/** Incrementally (re)index a single session file by id. */
	async indexById(sessionId: string): Promise<void> {
		if (!sessionId) return;
		const gen = this.lifecycleGen;
		const store = await this.ensureStore();
		if (!store || gen !== this.lifecycleGen) return;
		try {
			const path = await resolveContainedPathAsync(this.sessionDir, sessionId);
			if (path && gen === this.lifecycleGen) {
				await this.enqueueIndex(gen, () => indexSession(store, path), 0);
			}
		} catch (err) {
			logger.warn({ err }, `[L3] index ${sessionId} failed: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	/** Remove all indexed chunks and state for a deleted session. */
	async deleteSession(sessionId: string): Promise<void> {
		if (!sessionId) return;
		const gen = this.lifecycleGen;
		const store = await this.ensureStore();
		if (!store || gen !== this.lifecycleGen) return;
		try {
			await this.enqueueIndex(gen, async () => store.deleteSession(sessionId), undefined);
		} catch (err) {
			logger.warn({ err }, `[L3] delete ${sessionId} failed: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	/** Threshold-gated recall for prompt injection. */
	async recall(
		query: string,
		excludeSessionId?: string,
		opts?: { preferredSessionIds?: ReadonlySet<string> },
	): Promise<RecallResult[]> {
		const store = await this.ensureStore();
		if (!store) return [];
		return recall(store, query, { excludeSessionId, preferredSessionIds: opts?.preferredSessionIds });
	}

	/**
	 * Close the store and reset the lazy-init flags so the holder can be
	 * reused. Mainly needed by tests: on Windows an open sqlite handle keeps
	 * memory.db locked and temp-dir cleanup fails with EBUSY.
	 */
	close(): void {
		this.lifecycleGen += 1;
		this.store?.close();
		this.store = null;
		this.opening = null;
		this.indexQueue = Promise.resolve();
		this.backfilled = false;
		this.backfillPromise = null;
	}

	/** Wait for any in-flight queued L3 writes to settle before closing SQLite. */
	async closeAsync(): Promise<void> {
		this.lifecycleGen += 1;
		const pendingIndex = this.indexQueue;
		const pendingOpen = this.opening;
		await Promise.allSettled([pendingIndex, pendingOpen]);
		this.close();
	}
}

const registry = new Map<string, L3Memory>();

/** Per-dir singleton so the extension and tests share ONE handle within a process. */
export function getL3Memory(l3DataDir: string, sessionDir: string): L3Memory {
	let mem = registry.get(l3DataDir);
	if (!mem) {
		mem = new L3Memory(l3DataDir, sessionDir);
		registry.set(l3DataDir, mem);
	}
	return mem;
}

/**
 * Close and drop the per-dir singleton. Tests must call this before deleting
 * their temp data dir, otherwise the open sqlite handle keeps memory.db locked
 * on Windows and cleanup fails with EBUSY.
 */
export function closeL3Memory(l3DataDir: string): void {
	const mem = registry.get(l3DataDir);
	if (!mem) return;
	mem.close();
	registry.delete(l3DataDir);
}

/** Gracefully drain pending L3 indexing work and close the per-dir singleton. */
export async function closeL3MemoryAsync(l3DataDir: string): Promise<void> {
	const mem = registry.get(l3DataDir);
	if (!mem) return;
	registry.delete(l3DataDir);
	await mem.closeAsync();
}

/** Close and drop every open L3Memory singleton (e.g. worker shutdown). */
export function closeAllL3Memory(): void {
	for (const [dir, mem] of registry) {
		mem.close();
		registry.delete(dir);
	}
}
