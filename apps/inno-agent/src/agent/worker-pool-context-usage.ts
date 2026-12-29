import { logger } from "../logger.js";
import type { SessionContextUsage } from "../shared/context-usage.js";
import { sendDirectWorkerSessionOp } from "./worker-pool-ipc.js";
import { waitForWorkerReady } from "./worker-pool-maintenance.js";
import { modelKeyFromTarget, type WorkerRecord } from "./worker-pool-types.js";
import type { TurnTargetModel } from "./worker-protocol.js";

export interface ContextUsageInspectHost {
	isShuttingDown: () => boolean;
	isSessionQuiesced: (sessionId: string) => boolean;
	hasSessionInFlight: (sessionId: string) => boolean;
	hasActiveTurnForSession: (sessionId: string) => boolean;
	pickImmediateWorkerForInspect: (sessionId: string, allowSpawn: boolean) => WorkerRecord | null;
	markBusy: (worker: WorkerRecord, sessionId: string) => void;
	releaseWorker: (worker: WorkerRecord) => void;
	resolveTargetModelForSession: (sessionId: string) => TurnTargetModel | undefined;
	trackSessionFlight: <T>(sessionId: string, promise: Promise<T>) => Promise<T>;
}

/**
 * Bounded Master-side cache and non-blocking on-demand inspector for per-session
 * context usage snapshots reported by Agent Workers.
 */
export class SessionContextUsageCache {
	private readonly entries = new Map<string, { usage: SessionContextUsage; modelKey?: string }>();
	private readonly pendingInspections = new Map<string, Promise<SessionContextUsage | null>>();
	private readonly generations = new Map<string, number>();
	private generationSeq = 0;

	constructor(
		private readonly onUpdated?: (sessionId: string, usage: SessionContextUsage, modelKey?: string) => void,
		private readonly onInvalidated?: (sessionId: string) => void,
	) {}

	private bumpGeneration(sessionId: string): number {
		const next = ++this.generationSeq;
		this.generations.set(sessionId, next);
		if (this.generations.size > 1_000) {
			const oldestKey = this.generations.keys().next().value;
			if (oldestKey) this.generations.delete(oldestKey);
		}
		return next;
	}

	cache(sessionId: string, usage: SessionContextUsage, modelKey?: string, persist = true): void {
		if (usage.status !== "ready" && usage.status !== "pending") return;
		this.bumpGeneration(sessionId);
		this.entries.set(sessionId, { usage, modelKey });
		if (this.entries.size > 500) {
			const oldestKey = this.entries.keys().next().value;
			if (oldestKey) this.entries.delete(oldestKey);
		}
		if (persist && this.onUpdated) {
			try {
				this.onUpdated(sessionId, usage, modelKey);
			} catch (err) {
				logger.warn({ err, sessionId }, "onContextUsageUpdated callback failed (non-fatal)");
			}
		}
	}

	get(sessionId: string, currentModelKey?: string): SessionContextUsage | null {
		const entry = this.entries.get(sessionId);
		if (!entry) return null;
		if (currentModelKey && entry.modelKey && entry.modelKey !== currentModelKey) {
			return null;
		}
		return entry.usage;
	}

	seed(sessionId: string, usage: SessionContextUsage, modelKey?: string): void {
		this.cache(sessionId, usage, modelKey, false);
	}

	clear(sessionId: string): void {
		this.bumpGeneration(sessionId);
		this.entries.delete(sessionId);
	}

	invalidate(sessionId: string): void {
		this.bumpGeneration(sessionId);
		this.entries.delete(sessionId);
		try {
			this.onInvalidated?.(sessionId);
		} catch (err) {
			logger.warn({ err, sessionId }, "onContextUsageInvalidated callback failed (non-fatal)");
		}
	}

	/**
	 * On-demand fallback for worker-pool sessions without a live or persisted
	 * snapshot (e.g. legacy sessions created before snapshot persistence, or
	 * after switching models / editing history). Uses only an immediately
	 * available worker so HTTP polling never queues behind or interrupts turns.
	 */
	inspect(
		sessionId: string,
		sessionPath: string,
		host: ContextUsageInspectHost,
		opts?: { signal?: AbortSignal; allowSpawn?: boolean },
	): Promise<SessionContextUsage | null> {
		if (host.isShuttingDown() || host.isSessionQuiesced(sessionId) || opts?.signal?.aborted) {
			return Promise.resolve(null);
		}
		const targetModel = host.resolveTargetModelForSession(sessionId);
		const modelKey = modelKeyFromTarget(targetModel);
		const cached = this.get(sessionId, modelKey);
		if (cached) return Promise.resolve(cached);

		const existing = this.pendingInspections.get(sessionId);
		if (existing) return existing;

		// Never race with an active turn or queued session op on the same session.
		if (host.hasSessionInFlight(sessionId) || host.hasActiveTurnForSession(sessionId)) {
			return Promise.resolve(null);
		}

		const worker = host.pickImmediateWorkerForInspect(sessionId, opts?.allowSpawn !== false);
		if (!worker) return Promise.resolve(null);

		host.markBusy(worker, sessionId);
		const startGen = this.generations.get(sessionId) ?? 0;

		const task = (async (): Promise<SessionContextUsage | null> => {
			try {
				await waitForWorkerReady(worker, opts?.signal);
				if (host.isShuttingDown() || worker.exited || opts?.signal?.aborted) return null;
				const usage = await sendDirectWorkerSessionOp<SessionContextUsage | null>(
					worker,
					"context_usage",
					{ sessionId, ...(targetModel ? { targetModel } : {}) },
					8_000,
					sessionPath,
				);
				// Drop stale inspection results if cache was mutated/invalidated, a turn started, or target model changed.
				const latestModelKey = modelKeyFromTarget(host.resolveTargetModelForSession(sessionId));
				if (
					host.isShuttingDown()
					|| host.isSessionQuiesced(sessionId)
					|| opts?.signal?.aborted
					|| host.hasActiveTurnForSession(sessionId)
					|| (this.generations.get(sessionId) ?? 0) !== startGen
					|| latestModelKey !== modelKey
				) {
					return null;
				}
				if (usage && usage.sessionId === sessionId && (usage.status === "ready" || usage.status === "pending")) {
					this.cache(sessionId, usage, modelKey, true);
					return usage;
				}
				return null;
			} catch (err) {
				logger.debug({ err, sessionId, workerId: worker.id }, "worker context_usage inspection failed");
				return null;
			} finally {
				host.releaseWorker(worker);
			}
		})();

		this.pendingInspections.set(sessionId, task);
		const tracked = host.trackSessionFlight(sessionId, task);
		const cleanup = () => {
			if (this.pendingInspections.get(sessionId) === task) {
				this.pendingInspections.delete(sessionId);
			}
		};
		tracked.then(cleanup, cleanup);
		return tracked;
	}
}
