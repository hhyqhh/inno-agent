import { logger } from "../logger.js";
import { QueueTaskCancelledError } from "./prompt-queue.js";
import { sendDirectWorkerSessionOp, sendWorkerMessage } from "./worker-pool-ipc.js";
import { killWorkerProcessTree, sessionIdFromPath, type WorkerRecord, type WorkerWaiter } from "./worker-pool-types.js";
import type { SessionOpKind } from "./worker-protocol.js";

export interface PoolMaintenanceHost {
	markBusy: (worker: WorkerRecord) => void;
	releaseWorker: (worker: WorkerRecord) => void;
	terminateWorker: (worker: WorkerRecord, reason: string) => void;
}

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

/**
 * Dispatch a maintenance operation (`config:sync`, `reloadResources`) to ready
 * idle workers under `markBusy` + `releaseWorker` serialization, while marking
 * busy or initializing (`!ready`) workers stale and retiring unready idle ones.
 */
export function dispatchPoolMaintenance(
	workers: Iterable<WorkerRecord>,
	host: PoolMaintenanceHost,
	runReadyOp: (worker: WorkerRecord) => Promise<unknown>,
	label: string,
): Array<Promise<void>> {
	const tasks: Array<Promise<void>> = [];
	for (const worker of [...workers]) {
		if (worker.exited) continue;
		if (worker.busy || !worker.ready) {
			worker.stale = true;
			if (!worker.busy && !worker.ready) {
				host.terminateWorker(worker, "stale_config");
			}
			continue;
		}
		host.markBusy(worker);
		const task = Promise.resolve(runReadyOp(worker))
			.then(() => undefined)
			.catch((err) => {
				logger.warn({ err, workerId: worker.id }, `worker ${label} failed; marking stale`);
				worker.stale = true;
			})
			.finally(() => {
				host.releaseWorker(worker);
			});
		tasks.push(task);
	}
	return tasks;
}

export interface WorkerRescueHost {
	workers: Iterable<WorkerRecord>;
	isShuttingDown: () => boolean;
	isInsideSessionQueue: (sessionId: string) => boolean;
	acquireWorker: (sessionId: string) => Promise<WorkerRecord>;
	releaseWorker: (worker: WorkerRecord) => void;
	markBusy: (worker: WorkerRecord, sessionId?: string) => void;
	runSessionOp: <T>(sessionPath: string | undefined, op: SessionOpKind, payload?: Record<string, unknown>) => Promise<T>;
	enqueueSessionTask: <T>(sessionId: string, fn: () => Promise<T>) => Promise<T>;
}

/**
 * Persist a crashed or queue-cancelled user turn without deadlocking when invoked
 * re-entrantly from inside `executePoolTurn`'s `onFinish` callback.
 */
export async function executeWorkerRescueOp(
	host: WorkerRescueHost,
	expectedSessionId: string | undefined,
	sessionPath: string | undefined,
	op: "persist_pending" | "persist_cancelled",
	payload: Record<string, unknown>,
): Promise<boolean> {
	if (host.isShuttingDown()) return false;
	const sessionId = sessionPath ? sessionIdFromPath(sessionPath) : expectedSessionId;
	try {
		if (sessionPath && sessionId) {
			if (host.isInsideSessionQueue(sessionId)) {
				const worker = await host.acquireWorker(sessionId);
				try {
					return Boolean(await sendDirectWorkerSessionOp<boolean>(worker, op, payload, 15_000, sessionPath));
				} finally {
					host.releaseWorker(worker);
				}
			}
			return Boolean(await host.runSessionOp<boolean>(sessionPath, op, payload));
		}
		const hasCandidate = [...host.workers].some(
			(w) => (!expectedSessionId || w.lastSessionId === expectedSessionId) && !w.exited && w.child.connected,
		);
		if (!hasCandidate) return false;
		const targetSessionId = sessionId ?? "__global__";
		const execOnCandidate = async (): Promise<boolean> => {
			const target = [...host.workers].find(
				(w) => (!expectedSessionId || w.lastSessionId === expectedSessionId) && !w.busy && !w.exited && w.child.connected,
			);
			if (!target) return false;
			host.markBusy(target, expectedSessionId ?? target.lastSessionId ?? undefined);
			try {
				return Boolean(await sendDirectWorkerSessionOp<boolean>(target, op, payload, 5_000));
			} finally {
				host.releaseWorker(target);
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

export async function shutdownWorkerRecords(
	workers: Iterable<WorkerRecord>,
	shutdownGraceMs: number,
): Promise<void> {
	const live: WorkerRecord[] = [];
	for (const worker of workers) {
		if (worker.activeTurn && !worker.activeTurn.abortController.signal.aborted) {
			worker.activeTurn.abortController.abort("pool_shutdown");
		}
		if (!worker.exited) live.push(worker);
	}
	if (live.length === 0) return;

	await Promise.all(
		live.map(
			(worker) =>
				new Promise<void>((resolve) => {
					if (worker.exited) {
						resolve();
						return;
					}
					const done = () => {
						clearTimeout(timer);
						resolve();
					};
					worker.child.once("exit", done);
					const timer = setTimeout(() => {
						if (!worker.exited) {
							killWorkerProcessTree(worker.child);
						}
						resolve();
					}, shutdownGraceMs);
					timer.unref?.();
					sendWorkerMessage(worker, { type: "worker:shutdown", reason: "master_shutdown" });
				}),
		),
	);
}

/** Pick an idle non-stale worker, preferring one with session affinity. */
export function pickIdleWorker(workers: Iterable<WorkerRecord>, sessionId: string): WorkerRecord | null {
	let fallback: WorkerRecord | null = null;
	for (const w of workers) {
		if (w.busy || w.exited || w.stale) continue;
		if (w.lastSessionId === sessionId) return w;
		if (!fallback) fallback = w;
	}
	return fallback;
}

/** Await a worker's ready handshake while honoring an optional AbortSignal. */
export function waitForWorkerReady(worker: WorkerRecord, signal?: AbortSignal): Promise<void> {
	if (signal?.aborted) {
		return Promise.reject(new QueueTaskCancelledError("Worker startup wait cancelled"));
	}
	if (worker.ready) return Promise.resolve();
	if (!signal) return worker.readyPromise;
	return new Promise<void>((resolve, reject) => {
		const onAbort = () => {
			reject(new QueueTaskCancelledError("Worker startup wait cancelled"));
		};
		signal.addEventListener("abort", onAbort, { once: true });
		worker.readyPromise.then(
			() => {
				signal.removeEventListener("abort", onAbort);
				if (signal.aborted) {
					reject(new QueueTaskCancelledError("Worker startup wait cancelled"));
				} else {
					resolve();
				}
			},
			(err) => {
				signal.removeEventListener("abort", onAbort);
				reject(err);
			},
		);
	});
}

/** Enqueue a worker pool waiter and remove it immediately if its AbortSignal fires. */
export function waitForAvailableWorker(
	waiters: WorkerWaiter[],
	sessionId: string,
	turnId?: string,
	signal?: AbortSignal,
): Promise<WorkerRecord> {
	if (signal?.aborted) {
		return Promise.reject(new QueueTaskCancelledError("Worker acquisition cancelled"));
	}
	return new Promise<WorkerRecord>((resolve, reject) => {
		let settled = false;
		const cleanup = () => {
			signal?.removeEventListener("abort", onAbort);
		};
		const entry: WorkerWaiter = {
			sessionId,
			turnId,
			resolve: (worker) => {
				if (settled) return;
				settled = true;
				cleanup();
				resolve(worker);
			},
			reject: (err) => {
				if (settled) return;
				settled = true;
				cleanup();
				reject(err);
			},
		};
		const onAbort = () => {
			const idx = waiters.indexOf(entry);
			if (idx !== -1) waiters.splice(idx, 1);
			entry.reject(new QueueTaskCancelledError("Worker acquisition cancelled"));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
		waiters.push(entry);
	});
}
