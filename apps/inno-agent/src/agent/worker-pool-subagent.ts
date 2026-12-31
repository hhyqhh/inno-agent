import { randomUUID } from "node:crypto";
import type {
	SubagentEventHint,
	SubagentEventKind,
	SubagentRpcMethod,
	SubagentRpcResult,
} from "../shared/subagent-protocol.js";
import type { WorkerRecord } from "./worker-pool-types.js";
import type { MasterToWorkerMessage, WorkerToMasterMessage } from "./worker-protocol.js";

/** Send a tracked `subagent:rpc` IPC call to a specific worker with bounded timeout. */
function sendWorkerSubagentRpc(
	worker: WorkerRecord,
	sessionId: string,
	sessionPath: string | undefined,
	method: SubagentRpcMethod,
	params: Record<string, unknown> | undefined,
	timeoutMs: number,
	send: (worker: WorkerRecord, msg: MasterToWorkerMessage) => boolean,
): Promise<SubagentRpcResult> {
	const reqId = randomUUID();
	const msg: MasterToWorkerMessage = {
		type: "subagent:rpc",
		reqId,
		sessionId,
		...(sessionPath ? { sessionPath } : {}),
		method,
		...(params ? { params } : {}),
	};
	return new Promise<SubagentRpcResult>((resolve) => {
		const timer = setTimeout(() => {
			if (worker.pendingOps.delete(reqId)) {
				resolve({ ok: false, error: { code: "timeout", message: `Subagent RPC '${method}' timed out` } });
			}
		}, timeoutMs);
		timer.unref?.();
		worker.pendingOps.set(reqId, {
			resolve: (data) => {
				clearTimeout(timer);
				resolve(data as SubagentRpcResult);
			},
			reject: (err) => {
				clearTimeout(timer);
				resolve({ ok: false, error: { code: "worker_error", message: err.message } });
			},
		});
		if (!send(worker, msg)) {
			clearTimeout(timer);
			worker.pendingOps.delete(reqId);
			resolve({ ok: false, error: { code: "ipc_send_failed", message: "Failed to send subagent RPC to worker" } });
		}
	});
}

/** Handle `subagent:rpc_result` / `subagent:event` messages coming from a worker. */
export function handleWorkerSubagentMessage(
	worker: WorkerRecord,
	msg: Extract<WorkerToMasterMessage, { type: "subagent:rpc_result" | "subagent:event" }>,
	onSubagentEvent?: (sessionId: string, eventType: SubagentEventKind, hint: SubagentEventHint) => void,
): void {
	if (msg.type === "subagent:rpc_result") {
		const op = worker.pendingOps.get(msg.reqId);
		if (!op) return;
		worker.pendingOps.delete(msg.reqId);
		op.resolve(
			msg.ok
				? { ok: true, data: msg.data }
				: { ok: false, error: msg.error ?? { code: "rpc_error", message: "Subagent RPC failed" } },
		);
		return;
	}
	try {
		onSubagentEvent?.(msg.sessionId, msg.eventType, msg.hint);
	} catch {
		// Observer failures must not disrupt worker message processing.
	}
}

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
	send: (worker: WorkerRecord, msg: MasterToWorkerMessage) => boolean,
): Promise<SubagentRpcResult> {
	for (const worker of workers) {
		if (!worker.exited && worker.ready && worker.activeTurn?.sessionId === sessionId) {
			return sendWorkerSubagentRpc(worker, sessionId, sessionPath, method, params, timeoutMs, send);
		}
	}
	try {
		const worker = await acquire();
		try {
			return await sendWorkerSubagentRpc(worker, sessionId, sessionPath, method, params, timeoutMs, send);
		} finally {
			release(worker);
		}
	} catch (err) {
		return { ok: false, error: { code: "worker_unavailable", message: err instanceof Error ? err.message : String(err) } };
	}
}
