/**
 * Agent runtime initialization helper extracted from `server-app.ts`:
 * - `worker-pool` mode: standalone Master runtime + shared `PiMcpAdapterHub`
 *   + HostRpc + `WorkerPoolExecutor`
 * - `in-process` mode: single-process `initSession`
 */

import { basename } from "node:path";
import {
	getAgentExecutor,
	InProcessAgentExecutor,
	resolveExecutionMode,
	setAgentExecutor,
} from "../agent/executor.js";
import {
	getCurrentSessionId,
	getSession,
	initSession,
	initStandaloneRuntime,
	refreshConfiguredProviders,
	switchModel,
	syncConfig,
} from "../agent/pi-runner.js";
import { WorkerPoolExecutor } from "../agent/worker-pool.js";
import type { TurnWorkspaceSnapshot } from "../agent/worker-protocol.js";
import { setDefaultModel } from "../config.js";
import { logger } from "../logger.js";
import { PiMcpAdapterHub, type McpHub } from "../mcp/mcp-hub.js";
import type { L3Store } from "../memory/l3/sqlite-store.js";
import type { RuntimePaths } from "../runtime.js";
import type { RunRecordStore } from "../terminal/run-record-store.js";
import type { WorkspaceRegistry } from "../workspace/workspace-registry.js";
import type { ConfigStore } from "./config-store.js";

export interface AgentRuntimeBootstrapDeps {
	paths: RuntimePaths;
	sandbox: boolean;
	configStore: ConfigStore;
	workspaceRegistry: WorkspaceRegistry;
	runRecordStore: RunRecordStore;
	scheduleSkillsReload: () => void;
	getMasterL3Store: () => Promise<L3Store | null>;
	sessionFileFromId: (sessionDir: string, id: string) => string | null;
	/** Publish partially created handles immediately so concurrent `app.close()` can clean them up. */
	onHandlesChanged?: (handles: {
		mcpHub?: McpHub | null;
		lastMcpEnabled?: boolean | undefined;
		ownedWorkerPool?: WorkerPoolExecutor | null;
	}) => void;
}

export interface AgentRuntimeBootstrapResult {
	mcpHub: McpHub | null;
	lastMcpEnabled: boolean | undefined;
	ownedWorkerPool: WorkerPoolExecutor | null;
}

export async function initializeAgentRuntime(
	deps: AgentRuntimeBootstrapDeps,
): Promise<AgentRuntimeBootstrapResult> {
	const {
		paths,
		sandbox,
		configStore,
		workspaceRegistry,
		runRecordStore,
		scheduleSkillsReload,
		getMasterL3Store,
		sessionFileFromId,
		onHandlesChanged,
	} = deps;

	let mcpHub: McpHub | null = null;
	let lastMcpEnabled: boolean | undefined;
	let ownedWorkerPool: WorkerPoolExecutor | null = null;

	try {
		logger.info("[inno-server] initializing agent session...");
		const initialConfig = configStore.get();
		const executionMode = resolveExecutionMode();

		if (executionMode === "worker-pool") {
			// Worker-pool Master skips full PI AgentSession startup: initialize only
			// the lightweight session-less ModelRuntimeProvider + shared Master McpHub.
			await initStandaloneRuntime(initialConfig, paths);
			const latestConfig = configStore.get();
			syncConfig(latestConfig);
			if (latestConfig !== initialConfig) {
				await refreshConfiguredProviders(latestConfig);
			}

			mcpHub = new PiMcpAdapterHub({
				getConfig: () => configStore.get(),
				paths,
			});
			lastMcpEnabled = configStore.get().mcp?.enabled === true;
			onHandlesChanged?.({ mcpHub, lastMcpEnabled });
			await mcpHub.start();

			const isDesktop = process.env.INNOAGENT_BASE_DESKTOP === "1";

			const pool = new WorkerPoolExecutor({
				getConfig: () => configStore.get(),
				paths,
				sandbox,
				shutdownGraceMs: isDesktop ? 1_200 : 2_000,
				disableLocalMcp: true,
				remoteTools: [],
				mcpTools: () => mcpHub?.getRemoteToolDescriptors() ?? [],
				onRefreshMasterProviders: (nextConfig) => refreshConfiguredProviders(nextConfig),
				resolveCwd: (sessionPath) => {
					const sessionId = basename(sessionPath);
					const wsId = workspaceRegistry.getSessionWorkspaceId(sessionId);
					return workspaceRegistry.resolveWorkspaceDir(wsId) ?? null;
				},
				resolveWorkspaceSnapshot: async (sessionId, _sessionPath, cwdOverride): Promise<TurnWorkspaceSnapshot> => {
					const wsContext = await workspaceRegistry.getSessionWorkspaceContext(sessionId);
					const workspaceId = wsContext?.workspace.id ?? workspaceRegistry.getSessionWorkspaceId(sessionId);
					const resolvedDir = cwdOverride
						?? (wsContext ? await workspaceRegistry.resolveWorkspaceDirAsync(wsContext.workspace) : null)
						?? workspaceRegistry.resolveWorkspaceDir(workspaceId)
						?? paths.workspaceDir;
					let latestRunSummary: string | undefined;
					try {
						const last = runRecordStore.getLatestForSession(sessionId);
						if (last) {
							const tail = runRecordStore.getOutputTail(last, 80);
							latestRunSummary = [
								"[最近一次代码运行]",
								`命令: ${last.command}`,
								`目录: ${last.cwd}`,
								`开始: ${last.startedAt}`,
								last.endedAt ? `结束: ${last.endedAt}` : "结束: (运行中或异常退出)",
								last.exitCode !== undefined ? `exit: ${last.exitCode}` : "exit: ?",
								last.sourceFile ? `源文件: ${last.sourceFile}` : "",
								"输出 (tail 80 行):",
								"```",
								tail || "(空)",
								"```",
							].filter(Boolean).join("\n");
						}
					} catch (err) {
						logger.warn({ err, sessionId }, "[inno-server] failed to snapshot latest run record (non-fatal)");
					}
					const linkedWorkspaces = wsContext?.linkedWorkspaces ?? [];
					return {
						workspaceId,
						workspaceDir: resolvedDir,
						purpose: wsContext?.workspace.purpose,
						skillNames: wsContext?.workspace.skillNames,
						linkedWorkspaces,
						relatedSessionIds: wsContext?.relatedSessionIds ?? [],
						hasLinkedWorkspaces: Boolean(wsContext?.workspace.linkedWorkspaceIds?.length || linkedWorkspaces.length),
						...(latestRunSummary ? { latestRunSummary } : {}),
					};
				},
				hostRpcDeps: {
					onHostToolCall: async (toolName) => {
						throw new Error(`Unknown Master host tool: ${toolName}`);
					},
					onMcpCall: async (toolName, params, meta) => {
						if (!mcpHub) throw new Error("Master McpHub is not initialized");
						return mcpHub.executeTool(toolName, params, meta?.signal);
					},
					onConfigCall: async (method, params) => {
						if (method === "persistDefaultModel") {
							const provider = typeof params?.provider === "string" ? params.provider : "";
							const model = typeof params?.model === "string" ? params.model : "";
							if (!provider || !model) throw new Error("Missing provider or model");
							await configStore.mutate((current) => setDefaultModel(current, provider, model));
							return { ok: true };
						}
						throw new Error(`Unknown config HostRpc method: ${method}`);
					},
					onSkillsCall: async (method) => {
						if (method === "notifyChanged") {
							scheduleSkillsReload();
							return { ok: true };
						}
						throw new Error(`Unknown skills HostRpc method: ${method}`);
					},
				},
				onTurnFinished: async (sessionId) => {
					if (configStore.get().memory?.l3Enabled === false) return;
					try {
						const store = await getMasterL3Store();
						if (!store) return;
						const { indexSession } = await import("../memory/l3/indexer.js");
						const filePath = sessionFileFromId(paths.sessionDir, sessionId);
						if (filePath) await indexSession(store, filePath);
					} catch (err) {
						logger.warn({ err, sessionId }, "[inno-server] Master L3 turn_done indexing failed (non-fatal)");
					}
				},
			});
			ownedWorkerPool = pool;
			onHandlesChanged?.({ ownedWorkerPool: pool });
			setAgentExecutor(pool);
			pool.warmUp();
			logger.info("[inno-server] multi-process WorkerPoolExecutor enabled (Master standalone + shared McpHub)");
		} else {
			await initSession(initialConfig, paths, {
				sandbox,
				extensionDeps: {
					workspaceRegistry,
					runRecordStore,
					getCurrentSessionId,
					onSkillsChanged: scheduleSkillsReload,
					persistDefaultModel: async (provider, model) => {
						await configStore.mutate((current) => setDefaultModel(current, provider, model));
					},
				},
			});

			const latestConfig = configStore.get();
			syncConfig(latestConfig);
			if (latestConfig !== initialConfig) {
				await refreshConfiguredProviders(latestConfig);
				const activeModel = getSession().model;
				if (activeModel?.provider !== latestConfig.defaultProvider || activeModel?.id !== latestConfig.defaultModel) {
					await switchModel(latestConfig.defaultProvider, latestConfig.defaultModel);
				}
			}
		}

		logger.info("[inno-server] agent initialization complete");
		return { mcpHub, lastMcpEnabled, ownedWorkerPool };
	} catch (err) {
		const failedHub = mcpHub;
		const failedPool = ownedWorkerPool;
		onHandlesChanged?.({ mcpHub: null, lastMcpEnabled: undefined, ownedWorkerPool: null });
		if (failedPool && getAgentExecutor() === failedPool) {
			setAgentExecutor(new InProcessAgentExecutor());
		}
		if (failedPool) void failedPool.shutdown().catch(() => {});
		if (failedHub) void failedHub.shutdown().catch(() => {});
		throw err;
	}
}
