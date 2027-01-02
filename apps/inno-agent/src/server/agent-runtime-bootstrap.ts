/**
 * Agent runtime initialization helper extracted from `server-app.ts`:
 * - Standalone Master runtime + shared `PiMcpAdapterHub` + HostRpc + `WorkerPoolExecutor`
 * - Shared post-init wiring: `PersonalChannelDispatcher` + `CronScheduler`
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import {
	getAgentExecutor,
	resetAgentExecutor,
	setAgentExecutor,
} from "../agent/executor.js";
import {
	createEmptySessionFile,
	initStandaloneRuntime,
	refreshConfiguredProviders,
	syncConfig,
} from "../agent/pi-runner.js";
import { piEventToChannelStreamEvent } from "../agent/turn-events.js";
import { getTurnOrchestrator } from "../agent/turn-orchestrator.js";
import { permissionBridge } from "../agent/permission-bridge.js";
import { WorkerPoolExecutor } from "../agent/worker-pool.js";
import type { RemoteToolDescriptor, TurnWorkspaceSnapshot } from "../agent/worker-protocol.js";
import type { ChannelRegistry, OutboundTargetAuthorizer } from "../channels/channel.js";
import { createChannelTools, createStateDbChannelOutbox } from "../channels/channel-tools.js";
import { PersonalChannelDispatcher } from "../channels/personal-dispatcher.js";
import { consumeDisableGenerativeUi } from "../chat/stream-registry.js";
import type { CheckInStore } from "../checkins/check-in-store.js";
import { setDefaultModel } from "../config.js";
import { logger } from "../logger.js";
import { PiMcpAdapterHub, type McpHub } from "../mcp/mcp-hub.js";
import { getL2Memory } from "../memory/l2/l2-memory.js";
import type { L3Memory } from "../memory/l3/l3-memory.js";
import type { RuntimePaths } from "../runtime.js";
import { CronScheduler } from "../scheduler/cron-scheduler.js";
import { configureDeferredRuns } from "../scheduler/deferred-runs.js";
import { configureJobSessionCreator } from "../scheduler/job-runner.js";
import type { JobStore } from "../scheduler/job-store.js";
import { createSchedulerTools } from "../scheduler/scheduler-tools.js";
import type { ChannelName } from "../channels/types.js";
import type {
	SubagentEventHint,
	SubagentEventKind,
} from "../shared/subagent-protocol.js";
import type { SessionContextUsage } from "../shared/context-usage.js";
import type { SessionChannel, SessionChannelMetadata } from "../shared/session-model.js";
import { extractSessionTrace, isCurrentTraceSession } from "../skill-generator/trace.js";
import type { StateDb } from "../storage/state-db.js";
import type { RunRecordStore } from "../terminal/run-record-store.js";
import { DEFAULT_WORKSPACE_ID, TEMP_WORKSPACE_ID, type WorkspaceRegistry } from "../workspace/workspace-registry.js";
import type { ConfigStore } from "./config-store.js";

export interface AgentRuntimeBootstrapDeps {
	paths: RuntimePaths;
	dataDir: string;
	sandbox: boolean;
	configStore: ConfigStore;
	getStateDb: () => StateDb | null;
	jobStore: JobStore;
	checkInStore: CheckInStore;
	channelRegistry: ChannelRegistry;
	workspaceRegistry: WorkspaceRegistry;
	runRecordStore: RunRecordStore;
	sessionMetaStore: {
		recordCurrentSessionChannel: (
			channel: SessionChannel,
			explicitSessionId?: string,
			options?: { setOriginIfEmpty?: boolean },
		) => void;
		maybeAutoGenerateTopic: (sessionPath: string) => void;
		readSessionChannel?: (id: string) => SessionChannelMetadata[string] | undefined;
		readSessionChannelMetadata: () => SessionChannelMetadata;
		writeSessionContextUsage?: (usage: SessionContextUsage, modelKey?: string) => void;
		deleteSessionContextUsage?: (id: string) => void;
	};
	channelLifecycle: {
		attachDispatcher: (dispatcher: PersonalChannelDispatcher) => void;
	};
	scheduleSkillsReload: () => void;
	getMasterL3Memory: () => L3Memory;
	sessionFileFromId: (sessionDir: string, id: string) => string | null;
	onSubagentEvent?: (sessionId: string, eventType: SubagentEventKind, hint: SubagentEventHint) => void;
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
	scheduler: CronScheduler;
}

export async function initializeAgentRuntime(
	deps: AgentRuntimeBootstrapDeps,
): Promise<AgentRuntimeBootstrapResult> {
	const {
		paths,
		dataDir,
		sandbox,
		configStore,
		getStateDb,
		jobStore,
		checkInStore,
		channelRegistry,
		workspaceRegistry,
		runRecordStore,
		sessionMetaStore,
		channelLifecycle,
		scheduleSkillsReload,
		getMasterL3Memory,
		sessionFileFromId,
		onSubagentEvent,
		onHandlesChanged,
	} = deps;

	let mcpHub: McpHub | null = null;
	let lastMcpEnabled: boolean | undefined;
	let ownedWorkerPool: WorkerPoolExecutor | null = null;

	try {
		logger.info("[inno-server] initializing agent runtime (worker-pool)...");
		const initialConfig = configStore.get();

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

		const isDesktop = process.env.INNO_DESKTOP === "1";
		// Bind the calling Worker turn's (sessionId, turnId) per async HostRpc execution so
		// concurrent sessions invoking Master host tools never cross-contaminate approval or outbox scope.
		const hostToolTurnStorage = new AsyncLocalStorage<{ sessionId: string; turnId: string }>();
		const authorizeOutboundTarget: OutboundTargetAuthorizer = async ({ toolName, channel, chatId }) => {
			const scope = hostToolTurnStorage.getStore();
			if (!scope?.sessionId || !scope?.turnId) {
				return {
					allowed: false,
					reason: `目标会话「${chatId}」不在「${channel}」已授权白名单内，且当前非交互式 Web 回合，已拒绝执行。`,
				};
			}
			const verdict = await permissionBridge.authorizeForTurn(
				{ sessionId: scope.sessionId, turnId: scope.turnId },
				{
					toolName,
					surface: "channel_target",
					target: `${channel}:${chatId}`,
					value: `${channel}:${chatId}`,
					toolInputPreview: `${toolName} -> ${channel}:${chatId}`,
				},
			);
			return verdict.kind === "allow"
				? { allowed: true }
				: { allowed: false, reason: verdict.kind === "deny" ? verdict.reason : undefined };
		};
		const resolveSchedulerSessionChannel = (): ChannelName | undefined => {
			const sid = hostToolTurnStorage.getStore()?.sessionId;
			if (!sid) return undefined;
			const db = getStateDb();
			const record = db && !db.isClosed()
				? db.getSessionChannel(sid)
				: (sessionMetaStore.readSessionChannel?.(sid) ?? sessionMetaStore.readSessionChannelMetadata()[sid]);
			if (!record) return undefined;
			const candidates = [...record.channels].reverse();
			if (record.origin) candidates.push(record.origin);
			for (const ch of candidates) {
				if (ch === "feishu" || ch === "wechat" || ch === "qq" || ch === "wecom") {
					return ch;
				}
			}
			return undefined;
		};
		const masterHostTools = [
			...createSchedulerTools(jobStore, channelRegistry, checkInStore, {
				resolveSessionChannel: resolveSchedulerSessionChannel,
				authorizeOutboundTarget,
			}),
			...createChannelTools({
				channelRegistry,
				workspaceRegistry,
				getCurrentSessionId: () => hostToolTurnStorage.getStore()?.sessionId ?? "",
				workspaceDir: paths.workspaceDir,
				recordChannelInteraction: (channel) => {
					const sid = hostToolTurnStorage.getStore()?.sessionId || undefined;
					sessionMetaStore.recordCurrentSessionChannel(channel as SessionChannel, sid);
				},
				outbox: createStateDbChannelOutbox(getStateDb),
				authorizeOutboundTarget,
			}),
		];
		const masterHostToolByName = new Map(masterHostTools.map((tool) => [tool.name, tool]));
		const remoteToolDescriptors: RemoteToolDescriptor[] = masterHostTools.map((tool) => ({
			name: tool.name,
			label: tool.label ?? tool.name,
			description: tool.description,
			parameters: tool.parameters as unknown as Record<string, unknown>,
			...(tool.exposure && tool.exposure !== "hidden" ? { exposure: tool.exposure } : {}),
			...(tool.namespace ? { namespace: tool.namespace } : {}),
		}));

		const pool = new WorkerPoolExecutor({
			getConfig: () => configStore.get(),
			paths,
			sandbox,
			shutdownGraceMs: isDesktop ? 1_200 : 2_000,
			disableLocalMcp: true,
			remoteTools: remoteToolDescriptors,
			mcpTools: () => mcpHub?.getRemoteToolDescriptors() ?? [],
			onRefreshMasterProviders: (nextConfig) => refreshConfiguredProviders(nextConfig),
			resolveWorkspaceSnapshot: async (sessionId, _sessionPath, cwdOverride): Promise<TurnWorkspaceSnapshot> => {
				const wsContext = await workspaceRegistry.getSessionWorkspaceContext(sessionId);
				const workspaceId = wsContext?.workspace.id ?? await workspaceRegistry.getSessionWorkspaceIdAsync(sessionId);
				const resolvedDir = cwdOverride
					?? (wsContext ? await workspaceRegistry.resolveWorkspaceDirAsync(wsContext.workspace) : null)
					?? await workspaceRegistry.resolveWorkspaceDirByIdAsync(workspaceId)
					?? paths.workspaceDir;
				let latestRunSummary: string | undefined;
				try {
					const last = await runRecordStore.getLatestForSession(sessionId);
					if (last) {
						const tail = await runRecordStore.getOutputTail(last, 80);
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
					isTemp: wsContext?.workspace.isTemp,
					purpose: wsContext?.workspace.purpose,
					skillNames: wsContext?.workspace.skillNames,
					skillScope: wsContext?.workspace.skillScope,
					linkedWorkspaces,
					relatedSessionIds: wsContext?.relatedSessionIds ?? [],
					hasLinkedWorkspaces: Boolean(wsContext?.workspace.linkedWorkspaceIds?.length || linkedWorkspaces.length),
					// Session metadata is written by this process, so a single-row read
					// here stays consistent while avoiding full-table channel scans.
					origin: (sessionMetaStore.readSessionChannel
						? sessionMetaStore.readSessionChannel(sessionId)
						: sessionMetaStore.readSessionChannelMetadata()[sessionId])?.origin,
					...(consumeDisableGenerativeUi(sessionId) ? { disableGenerativeUi: true } : {}),
					...(latestRunSummary ? { latestRunSummary } : {}),
				};
			},
			hostRpcDeps: {
				onHostToolCall: async (toolName, params, meta) => {
					const tool = masterHostToolByName.get(toolName);
					if (!tool) throw new Error(`Unknown Master host tool: ${toolName}`);
					return hostToolTurnStorage.run({ sessionId: meta?.sessionId ?? "", turnId: meta?.turnId ?? "" }, () =>
						tool.execute(randomUUID(), (params ?? {}) as never, meta?.signal, undefined, undefined as never),
					);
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
				onSkillsCall: async (method, params, meta) => {
					if (method === "extractSessionTrace") {
						if (typeof params?.sessionId !== "string") throw new Error("Missing sessionId");
						// Recheck the live privacy setting even if a worker still has an older config.
						if (configStore.get().memory?.l3Enabled === false && !isCurrentTraceSession(params.sessionId, meta?.sessionId)) return null;
						// Presentation parsing resolves command sidecars from Master's StateDb.
						return extractSessionTrace(dataDir, paths.sessionDir, params.sessionId);
					}
					if (method === "notifyChanged") {
						scheduleSkillsReload();
						return { ok: true };
					}
					throw new Error(`Unknown skills HostRpc method: ${method}`);
				},
				onL3Call: async (method, params) => {
					if (method !== "recall" && method !== "searchLexical") throw new Error(`Unknown L3 HostRpc method: ${method}`);
					if (configStore.get().memory?.l3Enabled === false) return [];
					if (typeof params?.query !== "string" || !params.query.trim()) throw new Error("Missing query");
					const memory = getMasterL3Memory();
					if (method === "searchLexical") {
						const limit = params.limit;
						if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 40) {
							throw new Error("Invalid search limit");
						}
						return memory.searchLexical(params.query, limit);
					}
					const ids = params.preferredSessionIds;
					if (ids !== undefined && (!Array.isArray(ids) || !ids.every((id) => typeof id === "string"))) {
						throw new Error("Invalid preferredSessionIds");
					}
					return memory.recall(
						params.query,
						typeof params.excludeSessionId === "string" ? params.excludeSessionId : undefined,
						ids ? { preferredSessionIds: new Set<string>(ids) } : undefined,
					);
				},
				onL2Call: async (method, params) => {
					const l2 = getL2Memory(paths.l2DataDir);
					if (method === "search") {
						if (configStore.get().memory?.l2Enabled === false) return [];
						if (typeof params?.query !== "string" || !params.query.trim()) throw new Error("Missing query");
						return l2.search(params.query, 5);
					}
					if (method === "indexPageByPath") {
						const wikiPath = typeof params?.wikiPath === "string" ? params.wikiPath.trim() : "";
						if (!wikiPath) throw new Error("Missing wikiPath");
						await l2.indexPageByPath(wikiPath);
						return { ok: true };
					}
					if (method === "reconcile") {
						return { ok: await l2.reconcile() };
					}
					throw new Error(`Unknown L2 HostRpc method: ${method}`);
				},
			},
			onContextUsageUpdated: (_sessionId, usage, modelKey) => {
				sessionMetaStore.writeSessionContextUsage?.(usage, modelKey);
			},
			onContextUsageInvalidated: (sessionId) => {
				sessionMetaStore.deleteSessionContextUsage?.(sessionId);
			},
			onSubagentEvent,
			onTurnFinished: async (sessionId) => {
				if (configStore.get().memory?.l3Enabled === false) return;
				try {
					await getMasterL3Memory().indexById(sessionId);
				} catch (err) {
					logger.warn({ err, sessionId }, "[inno-server] Master L3 turn_done indexing failed (non-fatal)");
				}
			},
		});
		ownedWorkerPool = pool;
		onHandlesChanged?.({ ownedWorkerPool: pool });
		setAgentExecutor(pool);
		pool.warmUp();
		// Master owns one-time startup L2/L3 index backfill so workers never
		// contend on SQLite WAL writes during boot.
		void getL2Memory(paths.l2DataDir).backfill();
		void getMasterL3Memory().backfill();
		logger.info("[inno-server] multi-process WorkerPoolExecutor enabled (Master standalone + shared McpHub)");

		const channelsDataDir = join(dataDir, "channels");
		await mkdir(channelsDataDir, { recursive: true });
		const dispatcher = new PersonalChannelDispatcher({
			channelRegistry,
			runPromptInSession: async (sessionPath, prompt, images) => {
				const sid = basename(sessionPath);
				const wsId = await workspaceRegistry.getSessionWorkspaceIdAsync(sid);
				const wsRoot = await workspaceRegistry.resolveWorkspaceDirByIdAsync(wsId) ?? paths.workspaceDir;
				return getTurnOrchestrator().runManagedTurn({
					source: "channel",
					sessionPath,
					prompt,
					images,
					workspaceId: wsId,
					workspaceRoot: wsRoot,
				});
			},
			runPromptStreamingInSession: async (sessionPath, prompt, onEvent, images) => {
				const sid = basename(sessionPath);
				const wsId = await workspaceRegistry.getSessionWorkspaceIdAsync(sid);
				const wsRoot = await workspaceRegistry.resolveWorkspaceDirByIdAsync(wsId) ?? paths.workspaceDir;
				return getTurnOrchestrator().runManagedTurn({
					source: "channel",
					sessionPath,
					prompt,
					images,
					workspaceId: wsId,
					workspaceRoot: wsRoot,
					onPiEvent: (piEvent) => {
						const channelEvent = piEventToChannelStreamEvent(piEvent);
						if (channelEvent) onEvent(channelEvent);
					},
				});
			},
			createNewSession: () => createEmptySessionFile({ sessionDir: paths.sessionDir, cwd: paths.workspaceDir }),
			recordSessionChannel: (ch, sid?) => sessionMetaStore.recordCurrentSessionChannel(ch as SessionChannel, sid, { setOriginIfEmpty: true }),
			maybeAutoGenerateTopic: sessionMetaStore.maybeAutoGenerateTopic,
			onSessionCreated: async (sessionId, channel) => {
				try {
					const ws = await workspaceRegistry.ensureChannelWorkspaceAsync(channel);
					await workspaceRegistry.bindSessionAsync(sessionId, ws.id);
				} catch (err) {
					logger.warn({ err }, `[sessions] failed to bind channel session ${sessionId}`);
				}
			},
			dataDir,
			channelsDataDir,
			sessionDir: join(dataDir, "sessions"),
		});
		channelLifecycle.attachDispatcher(dispatcher);

		configureJobSessionCreator(async (job) => {
			const requestedWorkspaceId = typeof job.workspaceId === "string" ? job.workspaceId.trim() : "";
			if (requestedWorkspaceId && !(await workspaceRegistry.getWorkspaceAsync(requestedWorkspaceId))) {
				throw new Error(`指定的工作区（${requestedWorkspaceId}）已不存在，请在定时任务设置中重新选择工作区。`);
			}
			const targetWorkspaceId = requestedWorkspaceId
				|| ((await workspaceRegistry.getWorkspaceAsync(DEFAULT_WORKSPACE_ID)) ? DEFAULT_WORKSPACE_ID : TEMP_WORKSPACE_ID);
			const cwd = await workspaceRegistry.resolveWorkspaceDirByIdAsync(targetWorkspaceId) ?? paths.workspaceDir;
			const sessionId = await createEmptySessionFile({ sessionDir: paths.sessionDir, cwd });
			await workspaceRegistry.bindSessionAsync(sessionId, targetWorkspaceId);
			sessionMetaStore.recordCurrentSessionChannel("scheduler", sessionId, { setOriginIfEmpty: true });
			return resolve(join(paths.sessionDir, sessionId));
		});

		const scheduler = new CronScheduler(jobStore, channelRegistry, checkInStore);
		configureDeferredRuns({
			jobStore,
			channelRegistry,
			checkInStore,
			createSession: async (job) => {
				const requestedWorkspaceId = typeof job.workspaceId === "string" ? job.workspaceId.trim() : "";
				if (requestedWorkspaceId && !(await workspaceRegistry.getWorkspaceAsync(requestedWorkspaceId))) {
					throw new Error(`指定的工作区（${requestedWorkspaceId}）已不存在，请在定时任务设置中重新选择工作区。`);
				}
				try {
					const id = await createEmptySessionFile({ sessionDir: paths.sessionDir, cwd: paths.workspaceDir });
					const targetWorkspaceId = requestedWorkspaceId
						|| ((await workspaceRegistry.getWorkspaceAsync(DEFAULT_WORKSPACE_ID)) ? DEFAULT_WORKSPACE_ID : "");
					if (targetWorkspaceId) {
						await workspaceRegistry.bindSessionAsync(id, targetWorkspaceId);
					}
					sessionMetaStore.recordCurrentSessionChannel("scheduler", id, { setOriginIfEmpty: true });
					const sessionPath = sessionFileFromId(paths.sessionDir, id);
					return sessionPath && existsSync(sessionPath) ? sessionPath : null;
				} catch (err) {
					logger.error({ err }, "deferred run session creation failed");
					return null;
				}
			},
		});
		scheduler.start();

		logger.info({ channels: channelRegistry.all().map((c) => c.name).join(", ") || "none" }, "[inno-server] channels");
		logger.info({ jobCount: (await jobStore.listAsync()).length }, "[inno-server] jobs loaded");
		logger.info("[inno-server] agent initialization complete");

		return { mcpHub, lastMcpEnabled, ownedWorkerPool, scheduler };
	} catch (err) {
		configureJobSessionCreator(null);
		// Roll back partially started worker-pool/McpHub resources on init failure
		// so a subsequent retry never leaks orphaned workers or MCP subprocesses.
		const failedHub = mcpHub;
		const failedPool = ownedWorkerPool;
		onHandlesChanged?.({ mcpHub: null, lastMcpEnabled: undefined, ownedWorkerPool: null });
		if (failedPool && getAgentExecutor() === failedPool) {
			resetAgentExecutor();
		}
		if (failedPool) void failedPool.shutdown().catch(() => {});
		if (failedHub) void failedHub.shutdown().catch(() => {});
		throw err;
	}
}
