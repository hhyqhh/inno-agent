/**
 * HostRpc bridge between Agent Workers and Master-owned shared services.
 *
 * Keeps heavy or single-owner resources (LibreOffice UNO sidecar, L3 SQLite
 * writes, IM channel connections, aggregated MCP status) in the Master process
 * while exposing clean typed proxies to Worker subprocesses.
 */
import { randomUUID } from "node:crypto";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { UnoCallResult } from "../office/uno-sidecar.js";
import { getUnoSidecar } from "../office/uno-sidecar.js";
import { logger } from "../logger.js";
import type { UnoCaller } from "./office-tools.js";
import type { L2IndexWriter } from "./tools/l2-tools.js";
import type { WorkerHostServices } from "./capabilities.js";
import type {
	HostRpcService,
	MasterToWorkerMessage,
	RemoteToolDescriptor,
	WorkerToMasterMessage,
} from "./worker-protocol.js";

const DEFAULT_RPC_TIMEOUT_MS = 90_000;

export interface HostRpcCallMeta {
	sessionId?: string;
	turnId?: string;
	/** Per-turn cancellation signal aborted when the calling turn aborts or exits. */
	signal?: AbortSignal;
}

export type HostRpcDispatchFn = (
	service: HostRpcService,
	method: string,
	params?: Record<string, unknown>,
	meta?: HostRpcCallMeta,
) => Promise<unknown>;

export interface MasterHostRpcDeps {
	unoCaller?: UnoCaller;
	onChannelCall?: (method: string, params?: Record<string, unknown>, meta?: HostRpcCallMeta) => Promise<unknown>;
	onHostToolCall?: (toolName: string, params?: Record<string, unknown>, meta?: HostRpcCallMeta) => Promise<unknown>;
	onMcpCall?: (toolName: string, params?: Record<string, unknown>, meta?: HostRpcCallMeta) => Promise<unknown>;
	onConfigCall?: (method: string, params?: Record<string, unknown>, meta?: HostRpcCallMeta) => Promise<unknown>;
	onSkillsCall?: (method: string, params?: Record<string, unknown>, meta?: HostRpcCallMeta) => Promise<unknown>;
	onL2Call?: (method: string, params?: Record<string, unknown>, meta?: HostRpcCallMeta) => Promise<unknown>;
	onL3Call?: (method: string, params?: Record<string, unknown>, meta?: HostRpcCallMeta) => Promise<unknown>;
	onMcpStatusCall?: (method: string, params?: Record<string, unknown>, meta?: HostRpcCallMeta) => Promise<unknown>;
}

/** Master-side dispatcher handling `host_rpc:call` messages from any Worker. */
export function createMasterHostRpcDispatcher(deps: MasterHostRpcDeps = {}): HostRpcDispatchFn {
	return async (service, method, params, meta) => {
		switch (service) {
			case "uno": {
				const uno = deps.unoCaller ?? getUnoSidecar();
				return uno.call(method, params);
			}
			case "channel": {
				if (!deps.onChannelCall) throw new Error("Channel HostRpc handler not configured");
				return deps.onChannelCall(method, params, meta);
			}
			case "host_tool": {
				if (!deps.onHostToolCall) throw new Error(`Host tool RPC handler not configured (${method})`);
				return deps.onHostToolCall(method, params, meta);
			}
			case "mcp": {
				if (!deps.onMcpCall) throw new Error(`MCP HostRpc handler not configured (${method})`);
				return deps.onMcpCall(method, params, meta);
			}
			case "config": {
				if (!deps.onConfigCall) throw new Error(`Config HostRpc handler not configured (${method})`);
				return deps.onConfigCall(method, params, meta);
			}
			case "skills": {
				if (!deps.onSkillsCall) return { ok: true };
				return deps.onSkillsCall(method, params, meta);
			}
			case "l2": {
				if (!deps.onL2Call) throw new Error("L2 HostRpc handler not configured");
				return deps.onL2Call(method, params, meta);
			}
			case "l3": {
				if (!deps.onL3Call) throw new Error("L3 HostRpc handler not configured");
				return deps.onL3Call(method, params, meta);
			}
			case "mcp_status": {
				if (!deps.onMcpStatusCall) return { ok: true };
				return deps.onMcpStatusCall(method, params, meta);
			}
			default:
				throw new Error(`Unknown HostRpc service: ${String(service)}`);
		}
	};
}

export function createRemoteWorkerHost(client: WorkerHostRpcClient): WorkerHostServices {
	return {
		l2: {
			...createRemoteL2IndexWriter(client),
			search: (query, limit = 5) => client.call("l2", "search", { query, limit }),
		},
		l3: {
			recall: (query, excludeSessionId, options) => client.call("l3", "recall", {
				query,
				excludeSessionId,
				preferredSessionIds: options?.preferredSessionIds ? [...options.preferredSessionIds] : undefined,
			}),
			searchLexical: (query, limit = 40) => client.call("l3", "searchLexical", { query, limit }),
		},
		extractSessionTrace: (sessionId) => client.call("skills", "extractSessionTrace", { sessionId }),
	};
}

export interface WorkerHostRpcCallOptions {
	timeoutMs?: number;
	signal?: AbortSignal;
}

export interface WorkerHostRpcClient {
	call<T = unknown>(
		service: HostRpcService,
		method: string,
		params?: Record<string, unknown>,
		timeoutOrOptions?: number | WorkerHostRpcCallOptions,
	): Promise<T>;
	handleResult(msg: Extract<MasterToWorkerMessage, { type: "host_rpc:result" }>): void;
	failTurn?(turnId: string, reason: string): void;
	failAll(reason: string): void;
}

/** Worker-side RPC client that sends `host_rpc:call` over IPC and awaits `host_rpc:result`. */
export function createWorkerHostRpcClient(
	send: (msg: WorkerToMasterMessage) => void,
	getCallMeta?: () => HostRpcCallMeta | undefined,
): WorkerHostRpcClient {
	const pending = new Map<string, {
		turnId?: string;
		resolve: (value: unknown) => void;
		reject: (err: Error) => void;
		cleanup: () => void;
	}>();

	return {
		call<T = unknown>(
			service: HostRpcService,
			method: string,
			params?: Record<string, unknown>,
			timeoutOrOptions?: number | WorkerHostRpcCallOptions,
		): Promise<T> {
			const timeoutMs = typeof timeoutOrOptions === "number"
				? timeoutOrOptions
				: (timeoutOrOptions?.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS);
			const signal = typeof timeoutOrOptions === "object" ? timeoutOrOptions?.signal : undefined;
			if (signal?.aborted) {
				return Promise.reject(new Error(`HostRpc aborted: ${service}.${method}`));
			}
			const rpcId = randomUUID();
			const meta = getCallMeta?.();
			return new Promise<T>((resolve, reject) => {
				const onAbort = () => {
					const entry = pending.get(rpcId);
					if (!entry) return;
					pending.delete(rpcId);
					entry.cleanup();
					reject(new Error(`HostRpc aborted: ${service}.${method}`));
				};
				const timer = setTimeout(() => {
					const entry = pending.get(rpcId);
					if (!entry) return;
					pending.delete(rpcId);
					entry.cleanup();
					reject(new Error(`HostRpc timed out: ${service}.${method}`));
				}, timeoutMs);
				timer.unref?.();
				const cleanup = () => {
					clearTimeout(timer);
					signal?.removeEventListener("abort", onAbort);
				};
				signal?.addEventListener("abort", onAbort, { once: true });
				pending.set(rpcId, {
					turnId: meta?.turnId,
					resolve: (value) => resolve(value as T),
					reject,
					cleanup,
				});
				send({
					type: "host_rpc:call",
					rpcId,
					service,
					method,
					params,
					...(meta?.sessionId ? { sessionId: meta.sessionId } : {}),
					...(meta?.turnId ? { turnId: meta.turnId } : {}),
				});
			});
		},
		handleResult(msg) {
			const entry = pending.get(msg.rpcId);
			if (!entry) return;
			pending.delete(msg.rpcId);
			entry.cleanup();
			if (msg.ok) entry.resolve(msg.data);
			else entry.reject(new Error(msg.error || "HostRpc call failed"));
		},
		failTurn(turnId, reason) {
			for (const [id, entry] of pending) {
				if (entry.turnId !== turnId) continue;
				pending.delete(id);
				entry.cleanup();
				entry.reject(new Error(reason));
			}
		},
		failAll(reason) {
			for (const [id, entry] of pending) {
				pending.delete(id);
				entry.cleanup();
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

/**
 * Adapt a `WorkerHostRpcClient` into an `L2IndexWriter` proxied to Master so
 * workers never write `index.db` directly. `reconcile()` stays non-throwing to
 * match `L2Memory.reconcile()`.
 */
export function createRemoteL2IndexWriter(client: WorkerHostRpcClient): L2IndexWriter {
	return {
		async indexPageByPath(wikiPath: string): Promise<void> {
			await client.call("l2", "indexPageByPath", { wikiPath });
		},
		async reconcile(): Promise<boolean> {
			try {
				const result = await client.call<{ ok?: boolean }>("l2", "reconcile");
				return Boolean(result?.ok);
			} catch (err) {
				logger.warn({ err }, "remote L2 reconcile HostRpc failed");
				return false;
			}
		},
	};
}

/**
 * Project Master-owned tool descriptors (scheduler, channel file send, or
 * shared Master `McpHub` tools) into thin Worker-side PI tools backed by
 * `host_rpc`. Keeps `agent/` strictly decoupled from `scheduler/`, `channels/`,
 * and Master-only MCP transport lifecycles.
 */
export function createRemoteHostTools(
	descriptors: readonly RemoteToolDescriptor[],
	client: WorkerHostRpcClient,
	service: "host_tool" | "mcp" = "host_tool",
): ToolDefinition[] {
	return descriptors.map((desc) => ({
		name: desc.name,
		label: desc.label,
		description: desc.description,
		parameters: desc.parameters as ToolDefinition["parameters"],
		...(desc.exposure ? { exposure: desc.exposure } : {}),
		...(desc.namespace ? { namespace: desc.namespace } : {}),
		async execute(_toolCallId, params, signal) {
			try {
				const result = await client.call<{
					content?: Array<{ type: "text"; text: string }>;
					details?: Record<string, unknown>;
				}>(service, desc.name, (params ?? {}) as Record<string, unknown>, { signal });
				if (result && Array.isArray(result.content)) {
					return {
						content: result.content,
						details: result.details ?? {},
					};
				}
				return {
					content: [{ type: "text" as const, text: typeof result === "string" ? result : JSON.stringify(result ?? null) }],
					details: {},
				};
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				return {
					content: [{ type: "text" as const, text: `工具 ${desc.name} 调用失败：${message}` }],
					details: { error: message },
				};
			}
		},
	}) as ToolDefinition);
}
