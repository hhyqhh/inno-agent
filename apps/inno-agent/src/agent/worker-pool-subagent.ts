import type { SubagentRpcMethod, SubagentRpcResult } from "../shared/subagent-protocol.js";
import type { WorkerLease, WorkerRecord } from "./worker-pool-types.js";

/**
 * Route a session-scoped subagent RPC preferring the worker currently running
 * `sessionId`'s turn so live inspection/steer/stop never blocks on the turn queue.
 */
export async function dispatchWorkerPoolSubagentRpc(
	active: WorkerRecord | undefined,
	sessionId: string,
	sessionPath: string,
	method: SubagentRpcMethod,
	params: Record<string, unknown> | undefined,
	timeoutMs: number,
	acquire: () => Promise<WorkerLease>,
): Promise<SubagentRpcResult> {
	if (active) return active.subagentRpc(sessionId, sessionPath, method, params, timeoutMs);
	try {
		const lease = await acquire();
		try {
			return await lease.worker.subagentRpc(sessionId, sessionPath, method, params, timeoutMs);
		} finally {
			lease.release();
		}
	} catch (err) {
		return { ok: false, error: { code: "worker_unavailable", message: err instanceof Error ? err.message : String(err) } };
	}
}
