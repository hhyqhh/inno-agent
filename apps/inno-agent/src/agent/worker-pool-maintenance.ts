import { logger } from "../logger.js";
import type { WorkerPool } from "./worker/worker-pool.js";
import { sessionIdFromPath } from "./worker-pool-types.js";
import type { SessionOpKind } from "./worker-protocol.js";

/**
 * Serializes pool-level maintenance operations (`config:sync`,
 * `refreshConfiguredProviders`, `reloadResources`) so back-to-back mutations
 * (such as `configStore.mutate` firing `syncConfig` microseconds before
 * `refreshConfiguredProviders`) wait for idle workers to release instead of
 * misclassifying them as busy and wiping the entire warm pool.
 */
export interface PoolMaintenanceQueue {
	enqueue(run: () => Promise<void>): Promise<void>;
	enqueueLatestSync(run: () => Promise<void>): Promise<void>;
}

export function createPoolMaintenanceQueue(): PoolMaintenanceQueue {
	let tail: Promise<void> = Promise.resolve();
	let latestSyncToken = 0;

	const chain = (fn: () => Promise<void>): Promise<void> => {
		const next = tail.then(fn, fn);
		tail = next.then(() => undefined, () => undefined);
		return next;
	};

	return {
		enqueue(run) {
			// Supersede any queued (not yet started) plain syncConfig before a full
			// refresh/reload runs.
			latestSyncToken += 1;
			return chain(run);
		},
		enqueueLatestSync(run) {
			const token = ++latestSyncToken;
			return chain(async () => {
				if (token !== latestSyncToken) return;
				await run();
			});
		},
	};
}

export interface WorkerRescueHost {
	pool: Pick<WorkerPool, "closed" | "acquire" | "hasResident" | "tryAcquireResident">;
	isInsideSessionQueue: (sessionId: string) => boolean;
	runSessionOp: <T>(sessionPath: string | undefined, op: SessionOpKind, payload?: Record<string, unknown>) => Promise<T>;
	enqueueSessionTask: <T>(sessionId: string, fn: () => Promise<T>) => Promise<T>;
}

/**
 * Persist a crashed or queue-cancelled user turn without deadlocking when invoked
 * re-entrantly from the turn's `onFinish` callback.
 */
export async function executeWorkerRescueOp(
	host: WorkerRescueHost,
	expectedSessionId: string | undefined,
	sessionPath: string | undefined,
	op: "persist_pending" | "persist_cancelled",
	payload: Record<string, unknown>,
): Promise<boolean> {
	if (host.pool.closed) return false;
	const sessionId = sessionPath ? sessionIdFromPath(sessionPath) : expectedSessionId;
	try {
		if (sessionPath && sessionId) {
			if (host.isInsideSessionQueue(sessionId)) {
				const lease = await host.pool.acquire(sessionId, { exemptFromQueueLimit: true });
				try {
					return Boolean(await lease.worker.sessionOp<boolean>(op, payload, 15_000, sessionPath));
				} finally {
					lease.release();
				}
			}
			return Boolean(await host.runSessionOp<boolean>(sessionPath, op, payload));
		}
		if (!host.pool.hasResident(expectedSessionId)) return false;
		const targetSessionId = sessionId ?? "__global__";
		const execOnCandidate = async (): Promise<boolean> => {
			const lease = host.pool.tryAcquireResident(expectedSessionId);
			if (!lease) return false;
			try {
				return Boolean(await lease.worker.sessionOp<boolean>(op, payload, 5_000));
			} finally {
				lease.release();
			}
		};
		if (host.isInsideSessionQueue(targetSessionId)) {
			return await execOnCandidate();
		}
		return await host.enqueueSessionTask(targetSessionId, execOnCandidate);
	} catch (err) {
		logger.debug({ err, sessionId, op }, `worker ${op} failed (best effort)`);
		return false;
	}
}
