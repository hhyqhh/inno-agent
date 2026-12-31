import type { SubagentRpcMethod, SubagentRpcResult } from "../shared/subagent-protocol.js";
import type { WorkerRecord } from "./worker-pool-types.js";

/**
 * Route a session-scoped subagent RPC preferring the worker currently running
 * `sessionId`'s turn so live inspection/steer/stop never blocks on the turn queue.
 */
export async function dispatchWorkerPoolSubagentRpc(
	workers: Iterable<WorkerRecord>,
	sessionId: string,
	sessionPath: string,
	method: SubagentRpcMethod,
	params: Record<string, unknown> | undefined,
	timeoutMs: number,
	acquire: () => Promise<WorkerRecord>,
	release: (worker: WorkerRecord) => void,
): Promise<SubagentRpcResult> {
	for (const worker of workers) {
		if (!worker.exited && worker.ready && worker.activeTurn?.sessionId === sessionId) {
			return worker.subagentRpc(sessionId, sessionPath, method, params, timeoutMs);
		}
	}
	try {
		const worker = await acquire();
		try {
			return await worker.subagentRpc(sessionId, sessionPath, method, params, timeoutMs);
		} finally {
			release(worker);
		}
	} catch (err) {
		return { ok: false, error: { code: "worker_unavailable", message: err instanceof Error ? err.message : String(err) } };
	}
}
