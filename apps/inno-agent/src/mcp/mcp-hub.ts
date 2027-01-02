/**
 * Master-owned shared MCP Hub (`McpHub`).
 *
 * Keeps all MCP server connections and stdio child processes in a single
 * Master-side pool so multi-process Worker Pools never spawn N duplicate MCP
 * server trees or race on OAuth/file locks.
 *
 * Domain boundary (inspired by minimax-code's protocol/runtime separation):
 * - Consumers (WorkerPoolExecutor, HostRpc, diagnostics, server-app) depend
 *   only on the `McpHub` interface (`start`, `reload`, `shutdown`,
 *   `getRemoteToolDescriptors`, `executeTool`, `getStatusSnapshot`,
 *   `getDiagnostics`).
 * - The default implementation (`PiMcpAdapterHub`) hosts a single headless
 *   `pi-mcp-adapter` instance so `worker-pool` mode stays 100% consistent with
 *   `in-process` mode (6-layer config merge, OAuth/Bearer, HTTP->SSE fallback,
 *   metadata cache, compact `mcp` gateway tool, and `MCP_STATUS_EVENT`).
 */
import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import {
	loadMcpAdapterExtension,
	MCP_STATUS_EVENT,
	setMcpAdapterLoaded,
	setMcpStatusSnapshot,
	type McpStatusSnapshot,
} from "../agent/mcp-extension.js";
import type { InnoConfig } from "../config.js";
import { logger } from "../logger.js";
import type { RuntimePaths } from "../runtime.js";
import { incCounter, timedAsync } from "../telemetry/local-telemetry.js";

import type { RemoteToolExposure, RemoteToolNamespace } from "../agent/worker-protocol.js";

const hubLogger = logger.child({ module: "mcp-hub" });

// Keep strictly below server.ts desktop exitDeadlineMs (2.2s) so cleanupAsync()
// settles before the forced process.exit() deadline.
const HUB_SHUTDOWN_TIMEOUT_MS = 1_400;

export interface McpHubToolDescriptor {
	name: string;
	label: string;
	description: string;
	parameters: Record<string, unknown>;
	exposure?: RemoteToolExposure;
	namespace?: RemoteToolNamespace;
}

export interface McpHubToolResult {
	content: Array<{ type: string; text?: string; [key: string]: unknown }>;
	details?: Record<string, unknown>;
	isError?: boolean;
}

export interface McpHubDiagnostics {
	enabled: boolean;
	started: boolean;
	toolCount: number;
	connectedServers: number;
	totalServers: number;
	disabledServers: number;
}

export interface McpHub {
	start(): Promise<void>;
	/** Reload MCP configuration; resolves to `true` when the exposed tool surface changed. */
	reload(): Promise<boolean>;
	shutdown(): Promise<void>;
	getRemoteToolDescriptors(): McpHubToolDescriptor[];
	hasTool(name: string): boolean;
	executeTool(
		name: string,
		params?: Record<string, unknown>,
		signal?: AbortSignal,
	): Promise<McpHubToolResult>;
	getStatusSnapshot(): McpStatusSnapshot | null;
	getDiagnostics(): McpHubDiagnostics;
}

interface RegisteredAdapterTool {
	name: string;
	label?: string;
	description?: string;
	parameters?: Record<string, unknown>;
	exposure?: string;
	namespace?: RemoteToolNamespace;
	execute: (
		toolCallId: string,
		params: Record<string, unknown>,
		signal: AbortSignal | undefined,
		onUpdate: ((update: unknown) => void) | undefined,
		ctx: unknown,
	) => Promise<McpHubToolResult>;
}

type EventHandler = (event: unknown, ctx: unknown) => unknown | Promise<unknown>;

export interface PiMcpAdapterHubOptions {
	getConfig: () => InnoConfig;
	paths: RuntimePaths;
	/** Optional override for tests to inject a deterministic adapter factory. */
	adapterFactoryLoader?: (config: InnoConfig, paths: RuntimePaths) => Promise<ExtensionFactory | null>;
	/** Whether to mirror snapshots into module-level `mcp-extension.ts` state (default true). */
	publishGlobalStatus?: boolean;
	/** Optional timeout for `session_shutdown` cleanup (default 5s). */
	shutdownTimeoutMs?: number;
}

function combineSignals(a: AbortSignal, b?: AbortSignal): AbortSignal {
	if (!b) return a;
	if (typeof AbortSignal.any === "function") {
		return AbortSignal.any([a, b]);
	}
	const controller = new AbortController();
	const onAbort = () => controller.abort();
	if (a.aborted || b.aborted) {
		controller.abort();
		return controller.signal;
	}
	a.addEventListener("abort", onAbort, { once: true });
	b.addEventListener("abort", onAbort, { once: true });
	return controller.signal;
}

function toJsonSchemaObject(parameters: unknown): Record<string, unknown> {
	if (!parameters || typeof parameters !== "object") {
		return { type: "object", properties: {} };
	}
	try {
		return JSON.parse(JSON.stringify(parameters)) as Record<string, unknown>;
	} catch {
		return { type: "object", properties: {} };
	}
}

function normalizeToolResult(raw: unknown): McpHubToolResult {
	if (raw && typeof raw === "object") {
		const record = raw as Record<string, unknown>;
		if (Array.isArray(record.content)) {
			return {
				content: record.content as McpHubToolResult["content"],
				...(record.details && typeof record.details === "object"
					? { details: record.details as Record<string, unknown> }
					: {}),
				...(typeof record.isError === "boolean" ? { isError: record.isError } : {}),
			};
		}
	}
	return {
		content: [{ type: "text", text: typeof raw === "string" ? raw : JSON.stringify(raw ?? null) }],
		details: {},
	};
}

/**
 * Default `McpHub` backed by a single headless `pi-mcp-adapter` instance in the
 * Master process.
 */
export class PiMcpAdapterHub implements McpHub {
	private readonly getConfig: () => InnoConfig;
	private readonly paths: RuntimePaths;
	private readonly adapterFactoryLoader: (config: InnoConfig, paths: RuntimePaths) => Promise<ExtensionFactory | null>;
	private readonly publishGlobalStatus: boolean;
	private readonly shutdownTimeoutMs: number;

	private started = false;
	private lifetimeController: AbortController | null = null;
	private toolsByName = new Map<string, RegisteredAdapterTool>();
	private activeTools = new Set<string>();
	private eventHandlers = new Map<string, EventHandler[]>();
	private busListeners = new Map<string, Set<(data: unknown) => void>>();
	private ctxShim: Record<string, unknown> | null = null;
	private lastSnapshot: McpStatusSnapshot | null = null;
	private retiring: Promise<unknown> | null = null;
	private shutdownGeneration = 0;
	private lifecycleChain: Promise<unknown> = Promise.resolve();

	constructor(options: PiMcpAdapterHubOptions) {
		this.getConfig = options.getConfig;
		this.paths = options.paths;
		this.adapterFactoryLoader = options.adapterFactoryLoader ?? loadMcpAdapterExtension;
		this.publishGlobalStatus = options.publishGlobalStatus !== false;
		this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? HUB_SHUTDOWN_TIMEOUT_MS;
	}

	private updateSnapshot(snapshot: McpStatusSnapshot | null): void {
		this.lastSnapshot = snapshot;
		if (this.publishGlobalStatus) {
			setMcpStatusSnapshot(snapshot);
		}
	}

	private updateAdapterLoaded(loaded: boolean): void {
		if (this.publishGlobalStatus) {
			setMcpAdapterLoaded(loaded);
		}
	}

	private createHeadlessHost(): { pi: ExtensionAPI; ctx: Record<string, unknown> } {
		const toolsByName = this.toolsByName;
		const activeTools = this.activeTools;
		const eventHandlers = this.eventHandlers;
		const busListeners = this.busListeners;

		const events = {
			on: (channel: string, listener: (data: unknown) => void) => {
				let set = busListeners.get(channel);
				if (!set) {
					set = new Set();
					busListeners.set(channel, set);
				}
				set.add(listener);
				return () => {
					set?.delete(listener);
				};
			},
			emit: (channel: string, data: unknown) => {
				const set = busListeners.get(channel);
				if (!set) return;
				for (const listener of [...set]) {
					try {
						listener(data);
					} catch (err) {
						hubLogger.warn({ err, channel }, "MCP hub event listener failed");
					}
				}
			},
		};

		// Listen to adapter status snapshots and mirror them to `/api/mcp`.
		events.on(MCP_STATUS_EVENT, (data) => {
			const snapshot = data as McpStatusSnapshot | null;
			this.updateSnapshot(snapshot && Array.isArray(snapshot.servers) ? snapshot : null);
		});

		const piShim = {
			events,
			on: (eventName: string, handler: EventHandler) => {
				const list = eventHandlers.get(eventName) ?? [];
				list.push(handler);
				eventHandlers.set(eventName, list);
			},
			registerTool: (tool: RegisteredAdapterTool) => {
				if (!tool || typeof tool.name !== "string" || typeof tool.execute !== "function") return;
				toolsByName.set(tool.name, tool);
				// Match PI SDK's ToolExposure semantics: only direct/model-only tools
				// start active; `codemode` and `deferred` tools stay progressive for
				// `tool_search` and `codemode` without polluting upfront context.
				if (!tool.exposure || tool.exposure === "direct" || tool.exposure === "model-only") {
					activeTools.add(tool.name);
				}
			},
			registerCommand: (_name: string, _def: unknown) => {
				// Master hub does not expose TUI commands.
			},
			registerFlag: (_name: string, _def: unknown) => {
				// Master hub does not register CLI flags.
			},
			getFlag: (_name: string) => undefined,
			registerShortcut: (_key: string, _def: unknown) => {
				// Master hub is headless (no TUI shortcuts).
			},
			sendUserMessage: () => {},
			sendMessage: () => {},
			appendEntry: () => {},
			getAllTools: () =>
				Array.from(toolsByName.values()).map((tool) => ({
					name: tool.name,
					description: tool.description ?? "",
					parameters: tool.parameters ?? {},
					...(tool.exposure ? { exposure: tool.exposure } : {}),
					...(tool.namespace ? { namespace: tool.namespace } : {}),
					sourceInfo: { source: "pi-mcp-adapter", path: "pi-mcp-adapter" },
				})),
			getActiveTools: () => Array.from(activeTools),
			setActiveTools: (names: string[]) => {
				activeTools.clear();
				for (const name of names) {
					if (typeof name === "string") activeTools.add(name);
				}
			},
		} as unknown as ExtensionAPI;

		const signal = this.lifetimeController?.signal ?? new AbortController().signal;
		const ctx = {
			cwd: this.paths.workspaceDir,
			hasUI: false,
			mode: "print",
			ui: undefined,
			signal,
			sessionManager: {
				getBranch: () => [],
				getEntries: () => [],
				getSessionId: () => "master-mcp-hub",
			},
		};

		return { pi: piShim, ctx };
	}

	private descriptorFingerprint(): string {
		const descriptors = this.getRemoteToolDescriptors().sort((a, b) => a.name.localeCompare(b.name));
		return JSON.stringify(descriptors);
	}

	private async startInternal(): Promise<void> {
		if (this.started || this.retiring) return;
		const config = this.getConfig();
		if (config.mcp?.enabled !== true) {
			this.updateAdapterLoaded(false);
			this.updateSnapshot(null);
			return;
		}

		const controller = new AbortController();
		this.lifetimeController = controller;
		const timeout = setTimeout(() => controller.abort("mcp_start_timeout"), 30_000);
		timeout.unref?.();
		let interrupt!: () => void;
		const cancelled = new Promise<never>((_, reject) => {
			interrupt = () => reject(new Error("MCP startup interrupted"));
			controller.signal.addEventListener("abort", interrupt, { once: true });
		});
		try {
			const factory = await Promise.race([this.adapterFactoryLoader(config, this.paths), cancelled]);
			if (!factory) {
				this.updateAdapterLoaded(false);
				this.updateSnapshot(null);
				return;
			}

			this.toolsByName = new Map();
			this.activeTools = new Set();
			this.eventHandlers = new Map();
			this.busListeners = new Map();

			const { pi, ctx } = this.createHeadlessHost();
			this.ctxShim = ctx;
			factory(pi);

			const startHandlers = this.eventHandlers.get("session_start") ?? [];
			for (const handler of startHandlers) {
				controller.signal.throwIfAborted();
				await Promise.race([handler({ type: "session_start" }, ctx), cancelled]);
			}

			controller.signal.throwIfAborted();
			this.started = true;
			this.updateAdapterLoaded(true);
			hubLogger.info(
				{ toolCount: this.getRemoteToolDescriptors().length },
				"Master McpHub started",
			);
		} catch (err) {
			hubLogger.warn({ err }, "Master McpHub failed to start — continuing without shared MCP");
			await this.shutdownInternal();
		} finally {
			clearTimeout(timeout);
			controller.signal.removeEventListener("abort", interrupt);
		}
	}

	private async shutdownInternal(): Promise<void> {
		const hadState = this.started || this.lifetimeController !== null || this.toolsByName.size > 0;
		const controller = this.lifetimeController;
		const shutdownHandlers = this.eventHandlers.get("session_shutdown") ?? [];
		const ctx = this.ctxShim;

		this.started = false;
		this.lifetimeController = null;
		this.toolsByName = new Map();
		this.activeTools = new Set();
		this.eventHandlers = new Map();
		// The retired adapter still holds the old event bus through its closure.
		this.busListeners.clear();
		this.busListeners = new Map();
		this.ctxShim = null;

		if (controller && !controller.signal.aborted) {
			controller.abort("mcp_hub_shutdown");
		}

		if (shutdownHandlers.length > 0) {
			const runHandlers = Promise.allSettled(
				shutdownHandlers.map((handler) => Promise.resolve().then(() => handler({ type: "session_shutdown" }, ctx))),
			);
			let timer: ReturnType<typeof setTimeout> | undefined;
			const timeout = new Promise<void>((resolve) => {
				timer = setTimeout(resolve, this.shutdownTimeoutMs);
				timer.unref?.();
			});
			await Promise.race([runHandlers, timeout]);
			// A timeout bounds shutdown, but does not mean the old processes have stopped.
			this.retiring = runHandlers;
			void runHandlers.then(() => { if (this.retiring === runHandlers) this.retiring = null; });
			if (timer) clearTimeout(timer);
		}

		if (hadState) {
			this.updateAdapterLoaded(false);
			this.updateSnapshot(null);
		}
	}

	start(): Promise<void> {
		const generation = this.shutdownGeneration;
		const op = this.lifecycleChain.then(() => generation === this.shutdownGeneration ? this.startInternal() : undefined);
		this.lifecycleChain = op.catch(() => {});
		return op;
	}

	reload(): Promise<boolean> {
		const generation = this.shutdownGeneration;
		const op = this.lifecycleChain.then(async () => {
			const before = this.descriptorFingerprint();
			await this.shutdownInternal();
			if (generation === this.shutdownGeneration) await this.startInternal();
			const after = this.descriptorFingerprint();
			return before !== after;
		});
		this.lifecycleChain = op.catch(() => false);
		return op;
	}

	shutdown(): Promise<void> {
		this.shutdownGeneration++;
		this.lifetimeController?.abort("mcp_hub_shutdown");
		const op = this.lifecycleChain.then(() => this.shutdownInternal());
		this.lifecycleChain = op.catch(() => {});
		return op;
	}

	getRemoteToolDescriptors(): McpHubToolDescriptor[] {
		if (!this.started) return [];
		const descriptors: McpHubToolDescriptor[] = [];
		for (const tool of this.toolsByName.values()) {
			if (tool.exposure === "hidden") continue;
			const isActive = this.activeTools.has(tool.name);
			let exposure: RemoteToolExposure | undefined;
			if (isActive) {
				exposure = tool.exposure === "model-only" ? "model-only" : "direct";
			} else if (tool.exposure === "codemode" || tool.exposure === "deferred") {
				exposure = tool.exposure;
			} else {
				continue;
			}
			descriptors.push({
				name: tool.name,
				label: tool.label || tool.name,
				description: tool.description || "",
				parameters: toJsonSchemaObject(tool.parameters),
				...(exposure !== "direct" ? { exposure } : {}),
				...(tool.namespace ? { namespace: tool.namespace } : {}),
			});
		}
		return descriptors;
	}

	hasTool(name: string): boolean {
		return this.started && this.toolsByName.has(name);
	}

	async executeTool(
		name: string,
		params?: Record<string, unknown>,
		signal?: AbortSignal,
	): Promise<McpHubToolResult> {
		if (!this.started) {
			throw new Error(`Master McpHub is not running (tool: ${name})`);
		}
		const tool = this.toolsByName.get(name);
		if (!tool) {
			throw new Error(`Unknown Master McpHub tool: ${name}`);
		}
		const combinedSignal = this.lifetimeController
			? combineSignals(this.lifetimeController.signal, signal)
			: signal;
		incCounter("inno_mcp_tool_calls_total");
		try {
			const raw = await timedAsync("inno_mcp_tool_duration_ms", () => tool.execute(
				randomUUID(),
				params ?? {},
				combinedSignal,
				undefined,
				this.ctxShim,
			));
			return normalizeToolResult(raw);
		} catch (err) {
			incCounter("inno_mcp_tool_errors_total");
			throw err;
		}
	}

	getStatusSnapshot(): McpStatusSnapshot | null {
		return this.lastSnapshot;
	}

	getDiagnostics(): McpHubDiagnostics {
		const enabled = this.getConfig().mcp?.enabled === true;
		const snapshot = this.lastSnapshot;
		return {
			enabled,
			started: this.started,
			toolCount: this.getRemoteToolDescriptors().length,
			connectedServers: snapshot?.connectedCount ?? 0,
			totalServers: snapshot?.servers.length ?? 0,
			disabledServers: snapshot?.disabledCount ?? 0,
		};
	}
}
