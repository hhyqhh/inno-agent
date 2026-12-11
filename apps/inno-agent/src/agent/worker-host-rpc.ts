/**
 * HostRpc bridge between Agent Workers and Master-owned shared services.
 *
 * Keeps heavy or single-owner resources (LibreOffice UNO sidecar, L3 SQLite
 * writes, IM channel connections, aggregated MCP status) in the Master process
 * while exposing clean typed proxies to Worker subprocesses.
 */
import { randomUUID } from "node:crypto";
import type { UnoCallResult } from "../office/uno-sidecar.js";
import { getUnoSidecar } from "../office/uno-sidecar.js";
import type { UnoCaller } from "./office-tools.js";
import type {
	HostRpcService,
	MasterToWorkerMessage,
	WorkerToMasterMessage,
} from "./worker-protocol.js";

const DEFAULT_RPC_TIMEOUT_MS = 90_000;

export type HostRpcDispatchFn = (
	service: HostRpcService,
	method: string,
	params?: Record<string, unknown>,
) => Promise<unknown>;

export interface MasterHostRpcDeps {
	unoCaller?: UnoCaller;
	onChannelCall?: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
	onL3Call?: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
	onMcpStatusCall?: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
}

/** Master-side dispatcher handling `host_rpc:call` messages from any Worker. */
export function createMasterHostRpcDispatcher(deps: MasterHostRpcDeps = {}): HostRpcDispatchFn {
	return async (service, method, params) => {
		switch (service) {
			case "uno": {
				const uno = deps.unoCaller ?? getUnoSidecar();
				return uno.call(method, params);
			}
			case "channel": {
				if (!deps.onChannelCall) throw new Error("Channel HostRpc handler not configured");
				return deps.onChannelCall(method, params);
			}
			case "l3": {
				if (!deps.onL3Call) throw new Error("L3 HostRpc handler not configured");
				return deps.onL3Call(method, params);
			}
			case "mcp_status": {
				if (!deps.onMcpStatusCall) return { ok: true };
				return deps.onMcpStatusCall(method, params);
			}
			default:
				throw new Error(`Unknown HostRpc service: ${String(service)}`);
		}
	};
}

export interface WorkerHostRpcClient {
	call<T = unknown>(service: HostRpcService, method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
	handleResult(msg: Extract<MasterToWorkerMessage, { type: "host_rpc:result" }>): void;
	failAll(reason: string): void;
}

/** Worker-side RPC client that sends `host_rpc:call` over IPC and awaits `host_rpc:result`. */
export function createWorkerHostRpcClient(
	send: (msg: WorkerToMasterMessage) => void,
): WorkerHostRpcClient {
	const pending = new Map<string, {
		resolve: (value: unknown) => void;
		reject: (err: Error) => void;
		timer: ReturnType<typeof setTimeout>;
	}>();

	return {
		call<T = unknown>(
			service: HostRpcService,
			method: string,
			params?: Record<string, unknown>,
			timeoutMs = DEFAULT_RPC_TIMEOUT_MS,
		): Promise<T> {
			const rpcId = randomUUID();
			return new Promise<T>((resolve, reject) => {
				const timer = setTimeout(() => {
					pending.delete(rpcId);
					reject(new Error(`HostRpc timed out: ${service}.${method}`));
				}, timeoutMs);
				timer.unref?.();
				pending.set(rpcId, {
					resolve: (value) => resolve(value as T),
					reject,
					timer,
				});
				send({ type: "host_rpc:call", rpcId, service, method, params });
			});
		},
		handleResult(msg) {
			const entry = pending.get(msg.rpcId);
			if (!entry) return;
			clearTimeout(entry.timer);
			pending.delete(msg.rpcId);
			if (msg.ok) entry.resolve(msg.data);
			else entry.reject(new Error(msg.error || "HostRpc call failed"));
		},
		failAll(reason) {
			for (const [id, entry] of pending) {
				clearTimeout(entry.timer);
				pending.delete(id);
				entry.reject(new Error(reason));
			}
		},
	};
}

/** Adapt a `WorkerHostRpcClient` into the `UnoCaller` interface expected by `office-tools.ts`. */
export function createRemoteUnoCaller(client: WorkerHostRpcClient): UnoCaller {
	return {
		async call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<UnoCallResult<T>> {
			try {
				return await client.call<UnoCallResult<T>>("uno", method, params);
			} catch (err) {
				return { ok: false, error: err instanceof Error ? err.message : String(err) };
			}
		},
	};
}
