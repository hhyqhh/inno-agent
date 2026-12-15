import { AsyncLocalStorage } from "node:async_hooks";
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import type { WebSocketServer } from "ws";
import { warmWordPreviews, closeWordPreviews } from "./office/word-preview.js";
import { getSharedUnoSidecarDiagnostics, killSharedUnoSidecar } from "./office/uno-sidecar.js";
import { setDefaultModel } from "./config.js";
import { applyProviderProxyBypass } from "./utils/proxy-bypass.js";
import { flushAllJsonWrites, readText } from "./storage/file-store.js";
import { closeStateDb, openStateDb, type StateDb } from "./storage/state-db.js";
import {
	completePromptOnce,
	createNewSession,
	getCurrentSessionId,
	getLoadedSkills,
	getSession,
	getSessionIfInitialized,
	initSession,
	initStandaloneRuntime,
	refreshConfiguredProviders,
	reloadResources,
	runPromptSerialized,
	setPromptEventObserver,
	setWorkspaceCwdResolver,
	switchModel,
	syncConfig,
} from "./agent/pi-runner.js";
import { getAgentExecutor, InProcessAgentExecutor, resolveExecutionMode, setAgentExecutor } from "./agent/executor.js";
import { getTurnOrchestrator } from "./agent/turn-orchestrator.js";
import { WorkerPoolExecutor } from "./agent/worker-pool.js";
import type { RemoteToolDescriptor, TurnWorkspaceSnapshot } from "./agent/worker-protocol.js";
import { piEventToChannelStreamEvent } from "./agent/turn-events.js";
import { permissionBridge, type AuthorizerVerdict, type PermissionDecision } from "./agent/permission-bridge.js";
import { questionBridge, type QuestionBridgeResult } from "./agent/question-bridge.js";
import { streamRegistry, type PendingQuestionSnapshot, type TurnLedgerAdapter, type TurnLedgerRecord } from "./chat/stream-registry.js";
import { cancelAllDeferredRuns, configureDeferredRuns } from "./scheduler/deferred-runs.js";
import { ChannelRegistry } from "./channels/channel.js";
import { createChannelTools, createStateDbChannelOutbox } from "./channels/channel-tools.js";
import { PersonalChannelDispatcher } from "./channels/personal-dispatcher.js";
import { JobStore } from "./scheduler/job-store.js";
import { createSchedulerTools } from "./scheduler/scheduler-tools.js";
import { CheckInStore } from "./checkins/check-in-store.js";
import { listBundledPresets, listRemotePresets } from "./presets/preset-store.js";
import { seedManagedMcpConfig } from "./mcp/mcp-config-store.js";
import { PiMcpAdapterHub, type McpHub } from "./mcp/mcp-hub.js";
import { CronScheduler } from "./scheduler/cron-scheduler.js";
import { HttpError, json } from "./server/http-helpers.js";
import { isLoopbackHost, validateApiToken, validateHttpRequestSecurity } from "./server/http-security.js";
import { serveStatic } from "./server/static-serve.js";
import { createRouteDispatcher, requiresAgent } from "./server/route-dispatch.js";
import {
	buildDiagnosticsSnapshot,
	EventLoopDelayMonitor,
	type DiagnosticsSnapshot,
	type ReadinessSnapshot,
} from "./server/diagnostics.js";
import { incCounter, observeMs, renderPrometheus } from "./utils/metrics.js";
import { ContainedFileEscapeError } from "./utils/path-safety.js";
import { safeJoinReal } from "./utils/file-helpers.js";
import {
	importWorkspaceZip as importWorkspaceZipArchive,
	installSkillMarkdown as installSkillMarkdownArchive,
	installSkillZip as installSkillZipArchive,
} from "./server/archive-importer.js";
import { createChannelLifecycle } from "./server/channel-lifecycle.js";
import { createFileConfigStore } from "./server/config-store.js";
import { getQueueBlocker, releaseQueueFromQuestionBlockedTurn, runQueueOpWithTimeout } from "./server/queue-guard.js";
import { createSessionMetadataStore } from "./server/session-metadata-store.js";
import { createSkillRegistry } from "./server/skill-registry.js";
import { attachTerminalWebSocket } from "./server/terminal-ws.js";
import { handleChannelsRoutes } from "./server/routes/channels.js";
import { handleJobsRoutes } from "./server/routes/jobs.js";
import { handleCheckInsRoutes } from "./server/routes/checkins.js";
import { handleMcpRoutes } from "./server/routes/mcp.js";
import { handleSettingsRoutes } from "./server/routes/settings.js";
import { handleSkillsRoutes } from "./server/routes/skills.js";
import { capturePluginRuntimeBaseline, handlePluginsRoutes } from "./server/routes/plugins.js";
import { setConfiguredLibreOfficePath, setManagedLibreOfficeDir } from "./office/engine-locator.js";
import { getManagedLibreOfficeRoot } from "./office/libreoffice-installer.js";
import { handleWorkspacesRoutes } from "./server/routes/workspaces.js";
import { handleSessionsRoutes } from "./server/routes/sessions.js";
import { handleSearchRoutes } from "./server/routes/search.js";
import { handleLearnerRoutes } from "./server/routes/learner.js";
import { handleWikiRoutes } from "./server/routes/wiki.js";
import { handlePresetsRoutes } from "./server/routes/presets.js";
import { handlePracticeRoutes } from "./server/routes/practice.js";
import { handleChatRoutes } from "./server/routes/chat.js";
import { handleCommandsRoutes } from "./server/routes/commands.js";
import { handleBtwRoutes } from "./server/routes/btw.js";
import { SkillDisplayCopyService } from "./server/skill-display-copy.js";
import {
	parseSessionContent,
	parseSessionFileAsync,
	parseSessionSummaryCachedAsync,
	sessionRevisionAsync,
	type ParsedSession,
} from "./shared/session-parser.js";
import { mergeSessionAgentCommands } from "./shared/agent-command-store.js";
import { recordToolWorkspaceActivity } from "./server/workspace-activity-store.js";
import { withoutPendingSessionQuestion, type SessionChannel } from "./shared/session-model.js";
import { logger, runWithLogContext, sanitizeHomePath } from "./logger.js";
import type { RuntimePaths } from "./runtime.js";
import { DEFAULT_WORKSPACE_ID, WorkspaceRegistry } from "./workspace/workspace-registry.js";
import { ContentHubCatalog } from "./content-source/catalog-service.js";
import { RunRecordStore } from "./terminal/run-record-store.js";
import { TerminalSessionManager } from "./terminal/terminal-session-manager.js";

export interface ServerAppOptions {
	paths: RuntimePaths;
	host: string;
	port: number;
	sandbox?: boolean;
	eagerBoot?: boolean;
	apiToken?: string;
	/** Skip kicking off background `ensureAgentReady()` right after bootstrap (useful for hermetic tests). */
	disableBackgroundAgentInit?: boolean;
	/** Skip remote ContentHub catalog warming during bootstrap. */
	disableCatalogWarm?: boolean;
	/** Skip LibreOffice Word preview warming on `listen()`. */
	disableWordPreviewWarm?: boolean;
}

export interface ServerApp {
	readonly server: Server;
	readonly wss: WebSocketServer;
	readonly host: string;
	readonly port: number;
	readonly loopbackOnly: boolean;
	ensureBootstrapped(): Promise<void>;
	ensureAgentReady(): Promise<void>;
	getReadiness(strict?: boolean): ReadinessSnapshot;
	getDiagnostics(): DiagnosticsSnapshot;
	listen(): Promise<{ host: string; port: number }>;
	/** Synchronous teardown invoked during signal-driven shutdown. */
	cleanupSync(): void;
	/** Async resource teardown invoked before process exit or test teardown. */
	cleanupAsync(): Promise<void>;
	/** Full graceful close for tests and programmatic callers (does not call `process.exit`). */
	close(): Promise<void>;
}

const PPTIST_CSP = [
	"default-src 'self'",
	"script-src 'self'",
	"style-src 'self' 'unsafe-inline'",
	"img-src 'self' data: blob:",
	"font-src 'self' data:",
	"connect-src 'self' data: blob:",
	"worker-src 'self' blob:",
	"object-src 'none'",
	"base-uri 'none'",
	"form-action 'none'",
	"frame-ancestors 'self'",
].join("; ");

const requestIdSymbol = Symbol("requestId");

/**
 * Side-effect-free HTTP/WS server factory.
 *
 * Does not parse CLI args, attach process signal handlers, mutate global fetch
 * dispatchers, or call `server.listen()`/`process.exit()`, enabling hermetic
 * in-process integration tests alongside the thin `server.ts` entrypoint.
 */
export function createServerApp(options: ServerAppOptions): ServerApp {
	const {
		paths,
		host,
		port,
		sandbox = false,
		eagerBoot = false,
		apiToken,
		disableBackgroundAgentInit = false,
		disableCatalogWarm = false,
		disableWordPreviewWarm = false,
	} = options;
	const loopbackOnly = isLoopbackHost(host);
	const { dataDir, l2DataDir, skillsDir, webDistDir } = paths;

	const eventLoopMonitor = new EventLoopDelayMonitor(20);
	eventLoopMonitor.start();

	let mcpHub: McpHub | null = null;
	let ownedWorkerPool: WorkerPoolExecutor | null = null;
	let lastMcpEnabled: boolean | undefined;

	const configStore = createFileConfigStore(paths.configPath, {
		onSync: (next) => {
			syncConfig(next);
			const executor = getAgentExecutor();
			if (executor.mode === "worker-pool") executor.syncConfig(next);
			const nextMcpEnabled = next.mcp?.enabled === true;
			if (mcpHub && ownedWorkerPool && lastMcpEnabled !== undefined && nextMcpEnabled !== lastMcpEnabled) {
				lastMcpEnabled = nextMcpEnabled;
				const hub = mcpHub;
				const pool = ownedWorkerPool;
				void hub.reload().then((changed) => {
					if (changed && ownedWorkerPool === pool) pool.markWorkersStale();
				}).catch((err) => {
					logger.warn({ err }, "[inno-server] Master McpHub config-sync reload failed");
				});
			}
		},
	});

	function sessionRevision(filePath: string): string {
		try {
			const stat = statSync(filePath);
			return `${stat.size}:${stat.mtimeMs}`;
		} catch {
			return "missing";
		}
	}

	function sessionFileFromId(sessionDir: string, id: string): string | null {
		const fileName = basename(id);
		if (fileName !== id || !fileName.endsWith(".jsonl")) return null;
		return safeJoinReal(sessionDir, fileName);
	}

	function parseSessionFile(filePath: string): ParsedSession | null {
		try {
			return parseSessionContent(
				filePath,
				readText(filePath),
				statSync(filePath).mtime.toISOString(),
				(messages) => mergeSessionAgentCommands(dataDir, basename(filePath), messages),
			);
		} catch {
			return null;
		}
	}

	const skillDisplayCopyService = new SkillDisplayCopyService(
		join(dataDir, "skill-display-copy.json"),
		completePromptOnce,
	);
	const contentHubCatalog = new ContentHubCatalog({
		dataDir,
		paths,
		skillsDir,
		getConfig: () => configStore.get(),
		listBundledPresets,
		listRemotePresets,
	});
	const skillRegistry = createSkillRegistry({
		paths,
		getLoadedSkills,
		getContentSource: () => contentHubCatalog.getSource(),
	});
	const sessionMetaStore = createSessionMetadataStore({
		dataDir,
		getActiveSessionFile: () => getSessionIfInitialized()?.sessionFile,
		resolveSessionFile: sessionFileFromId,
		completePromptOnce,
	});

	let jobStore!: JobStore;
	let checkInStore!: CheckInStore;
	let channelRegistry!: ChannelRegistry;
	let workspaceRegistry!: WorkspaceRegistry;
	let runRecordStore!: RunRecordStore;
	let terminalManager!: TerminalSessionManager;

	// Long-lived Master L3 SQLite handle reused across worker turn_done indexing
	// instead of reopening/closing the database on every completed turn.
	let masterL3StorePromise: Promise<import("./memory/l3/sqlite-store.js").L3Store | null> | null = null;
	function getMasterL3Store(): Promise<import("./memory/l3/sqlite-store.js").L3Store | null> {
		if (!masterL3StorePromise) {
			masterL3StorePromise = import("./memory/l3/sqlite-store.js")
				.then(({ openL3Store }) => openL3Store(paths.l3DataDir))
				.catch((err) => {
					masterL3StorePromise = null;
					logger.warn({ err }, "[inno-server] failed to open Master L3 store");
					return null;
				});
		}
		return masterL3StorePromise;
	}
	async function closeMasterL3Store(): Promise<void> {
		const pending = masterL3StorePromise;
		masterL3StorePromise = null;
		if (!pending) return;
		const store = await pending.catch(() => null);
		store?.close();
	}

	let scheduler: CronScheduler | null = null;

	const channelLifecycle = createChannelLifecycle({
		dataDir,
		configStore,
		getChannelRegistry: () => channelRegistry,
	});

	let bootstrapped = false;
	let agentReady = false;
	let bootstrapError: string | undefined;
	let agentError: string | undefined;
	let bootstrapPromise: Promise<void> | null = null;
	let agentReadyPromise: Promise<void> | null = null;
	let stateDb: StateDb | null = null;
	let turnLedgerAdapter: TurnLedgerAdapter | null = null;
	let interruptedOnBootCount = 0;

	function createTurnLedgerAdapter(db: StateDb): TurnLedgerAdapter {
		return {
			recordCreated: (state) => {
				db.upsertTurnCreated({
					turnId: state.turnId,
					sessionId: state.sessionId,
					clientRequestId: state.clientRequestId,
					workspaceId: state.workspaceId,
					createdAt: state.createdAt,
					promptPreview: state.inputSnapshot.prompt.trim().slice(0, 200),
				});
			},
			recordRunning: (state) => {
				db.markTurnRunning(state.turnId, state.startedAt ?? new Date().toISOString());
			},
			recordPendingQuestion: (state) => {
				if (state.pendingQuestion) {
					db.updateTurnPendingQuestion(
						state.turnId,
						state.pendingQuestion.questionId,
						JSON.stringify(state.pendingQuestion),
					);
				} else {
					db.updateTurnPendingQuestion(state.turnId, null, null);
				}
			},
			recordFinished: (state) => {
				if (state.status === "queued" || state.status === "running") return;
				db.markTurnFinished({
					turnId: state.turnId,
					status: state.status,
					finishedAt: state.finishedAt ?? new Date().toISOString(),
					terminalReason: state.terminalReason,
					persisted: state.persisted,
					finalMessageCount: state.finalMessageCount,
					finalSessionRevision: state.finalSessionRevision,
				});
			},
			getLatestInterruptedForSession: (sessionId): TurnLedgerRecord | null => {
				const row = db.getLatestInterruptedTurn(sessionId);
				if (!row) return null;
				let pendingQuestion: PendingQuestionSnapshot | undefined;
				if (row.pendingQuestionJson) {
					try {
						pendingQuestion = JSON.parse(row.pendingQuestionJson) as PendingQuestionSnapshot;
					} catch {
						// Ignore malformed snapshot JSON.
					}
				}
				return {
					turnId: row.turnId,
					sessionId: row.sessionId,
					clientRequestId: row.clientRequestId,
					workspaceId: row.workspaceId,
					status: row.status,
					createdAt: row.createdAt,
					...(row.startedAt ? { startedAt: row.startedAt } : {}),
					...(row.finishedAt ? { finishedAt: row.finishedAt } : {}),
					promptPreview: row.promptPreview,
					...(row.pendingQuestionId ? { pendingQuestionId: row.pendingQuestionId } : {}),
					...(pendingQuestion ? { pendingQuestion } : {}),
					...(row.terminalReason ? { terminalReason: row.terminalReason } : {}),
					persisted: row.persisted,
					...(row.finalMessageCount !== undefined ? { finalMessageCount: row.finalMessageCount } : {}),
					...(row.finalSessionRevision ? { finalSessionRevision: row.finalSessionRevision } : {}),
				};
			},
		};
	}

	function scheduleSkillsReload(): void {
		void ensureAgentReady().then(async () => {
			if (ownedWorkerPool) {
				await reloadResources().catch((err) => {
					logger.warn({ err }, "[inno-server] standalone skills reload failed");
				});
				if (mcpHub) {
					const toolsChanged = await mcpHub.reload().catch((err) => {
						logger.warn({ err }, "[inno-server] Master McpHub reload failed");
						return false;
					});
					if (toolsChanged) {
						ownedWorkerPool.markWorkersStale();
					}
				}
			}
			await getAgentExecutor().reloadResources();
		}).catch((err) => {
			logger.warn({ err }, "[inno-server] skills reload failed");
		});
	}

	/**
	 * One-shot lazy bootstrap. Idempotent — concurrent requests while the first
	 * bootstrap is still in-flight all await the same promise.
	 */
	async function ensureBootstrapped(): Promise<void> {
		if (bootstrapped) return;
		if (bootstrapPromise) return bootstrapPromise;

		bootstrapError = undefined;
		bootstrapPromise = (async () => {
			logger.info("[inno-server] first meaningful request — bootstrapping...");

			const config = configStore.load();
			capturePluginRuntimeBaseline(config);
			setManagedLibreOfficeDir(getManagedLibreOfficeRoot(dataDir));
			setConfiguredLibreOfficePath(config.plugins?.officeEngine?.path);
			applyProviderProxyBypass(config);
			await seedManagedMcpConfig(paths);

			await Promise.all([
				mkdir(paths.learnerDataDir, { recursive: true }),
				mkdir(paths.sessionDir, { recursive: true }),
				mkdir(paths.jobsDir, { recursive: true }),
				mkdir(paths.skillsDir, { recursive: true }),
				mkdir(paths.workspaceDir, { recursive: true }),
			]);

			// Open unified local state.db before stores & routes run, auto-importing
			// legacy JSON sidecars once and reconciling stale turns left by crashes.
			stateDb = await openStateDb(dataDir, {
				onWarn: (message, err) => logger.warn({ err }, message),
			});
			if (stateDb) {
				try {
					const recovered = stateDb.recoverInterruptedTurns();
					interruptedOnBootCount = recovered.count;
					if (recovered.count > 0) {
						incCounter("inno_turns_interrupted_on_boot_total", recovered.count);
						logger.warn(
							{
								count: recovered.count,
								sessions: [...new Set(recovered.turns.map((t) => t.sessionId))],
							},
							"[inno-server] marked stale in-flight turns as interrupted after restart",
						);
					}
					stateDb.pruneOldTurns(1_000);
					// Retain completed operation ledger rows for 30 days; pending rows are never age-pruned.
					const thirtyDaysAgoIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
					stateDb.pruneCompletedOperations(thirtyDaysAgoIso);
					turnLedgerAdapter = createTurnLedgerAdapter(stateDb);
					streamRegistry.setLedger(turnLedgerAdapter);
				} catch (err) {
					logger.warn({ err }, "[inno-server] turn ledger startup recovery failed (non-fatal)");
				}
			}

			jobStore = new JobStore(paths.jobsDir, config.scheduler?.timezone);
			await jobStore.normalizePersistedJobsAsync();
			checkInStore = new CheckInStore(dataDir, config.scheduler?.timezone, jobStore);
			channelRegistry = new ChannelRegistry(join(dataDir, "channels", "default-targets.json"));
			workspaceRegistry = new WorkspaceRegistry(paths.workspaceDir, dataDir);
			workspaceRegistry.ensureBootstrapped();
			try {
				const sessionFiles = await readdir(paths.sessionDir)
					.then((entries) => entries.filter((f) => f.endsWith(".jsonl")))
					.catch(() => [] as string[]);
				workspaceRegistry.migrateUnboundSessions(sessionFiles, DEFAULT_WORKSPACE_ID);
			} catch (err) {
				logger.warn({ err }, "[sessions] unbound-session migration failed");
			}

			runRecordStore = new RunRecordStore(join(dataDir, "runs"));
			terminalManager = new TerminalSessionManager(workspaceRegistry, runRecordStore);

			setWorkspaceCwdResolver((sessionPath: string) => {
				const id = basename(sessionPath);
				const workspaceId = workspaceRegistry.getSessionWorkspaceId(id);
				return workspaceRegistry.resolveWorkspaceDir(workspaceId);
			});
			setPromptEventObserver((event, sessionPath) => {
				if (event.type !== "tool_execution_start" && event.type !== "tool_execution_update") return;
				if (event.type === "tool_execution_update" && event.args === undefined) return;
				const sessionId = sessionPath ? basename(sessionPath) : getCurrentSessionId();
				if (!sessionId) return;
				const workspaceId = workspaceRegistry.getSessionWorkspaceId(sessionId);
				const workspaceRoot = workspaceRegistry.resolveWorkspaceDir(workspaceId);
				if (!workspaceRoot) return;
				recordToolWorkspaceActivity(dataDir, {
					sessionId,
					workspaceId,
					workspaceRoot,
					toolName: event.toolName,
					args: event.args,
				});
			});

			await skillRegistry.migrateLegacyPiSkills();
			channelLifecycle.initializeFromConfig();

			// Backfill legacy push_reminder jobs with the persisted default Feishu target.
			const defaultFeishuTarget = channelRegistry.getDefaultTarget("feishu");
			if (defaultFeishuTarget) {
				for (const job of await jobStore.listAsync()) {
					if (job.taskType !== "push_reminder" || job.channel) continue;
					await jobStore.mutate(job.id, () => ({ channel: "feishu", target: defaultFeishuTarget }));
				}
			}

			bootstrapped = true;
			logger.info("[inno-server] application bootstrap complete");
			if (!disableCatalogWarm) {
				void contentHubCatalog.warm();
			}
			if (!disableBackgroundAgentInit) {
				void ensureAgentReady().catch((err) => {
					logger.warn({ err }, "[inno-server] background agent initialization failed");
				});
			}
		})().catch((err) => {
			const rawMsg = err instanceof Error ? err.message : String(err);
			bootstrapError = sanitizeHomePath(rawMsg.split("\n", 1)[0]).slice(0, 200);
			logger.error({ err }, "[inno-server] application bootstrap failed");
			bootstrapPromise = null;
			throw err;
		});
		return bootstrapPromise;
	}

	/** Only runtime operations wait here; failed Agent startup leaves data APIs usable. */
	function ensureAgentReady(): Promise<void> {
		if (agentReadyPromise) return agentReadyPromise;
		agentError = undefined;
		agentReadyPromise = (async () => {
			await new Promise<void>((resolve) => setImmediate(resolve));
			await ensureBootstrapped();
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
				await mcpHub.start();

				const isDesktop = process.env.INNO_DESKTOP === "1";
				// Bind the calling Worker turn's sessionId per async HostRpc execution so
				// concurrent sessions invoking `send_file_to_channel` never cross-contaminate.
				const hostToolSessionStorage = new AsyncLocalStorage<string>();
				const masterHostTools = [
					...createSchedulerTools(jobStore, channelRegistry, checkInStore),
					...createChannelTools({
						channelRegistry,
						workspaceRegistry,
						getCurrentSessionId: () => hostToolSessionStorage.getStore() || getCurrentSessionId(),
						workspaceDir: paths.workspaceDir,
						recordChannelInteraction: (channel) => {
							const sid = hostToolSessionStorage.getStore() || undefined;
							sessionMetaStore.recordCurrentSessionChannel(channel as SessionChannel, sid);
						},
						outbox: createStateDbChannelOutbox(() => stateDb),
					}),
				];
				const masterHostToolByName = new Map(masterHostTools.map((tool) => [tool.name, tool]));
				const remoteToolDescriptors: RemoteToolDescriptor[] = masterHostTools.map((tool) => ({
					name: tool.name,
					label: tool.label ?? tool.name,
					description: tool.description,
					parameters: tool.parameters as unknown as Record<string, unknown>,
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
						onHostToolCall: async (toolName, params, meta) => {
							const tool = masterHostToolByName.get(toolName);
							if (!tool) throw new Error(`Unknown Master host tool: ${toolName}`);
							return hostToolSessionStorage.run(meta?.sessionId ?? "", () =>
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
							const { indexSession } = await import("./memory/l3/indexer.js");
							const filePath = sessionFileFromId(paths.sessionDir, sessionId);
							if (filePath) await indexSession(store, filePath);
						} catch (err) {
							logger.warn({ err, sessionId }, "[inno-server] Master L3 turn_done indexing failed (non-fatal)");
						}
					},
				});
				ownedWorkerPool = pool;
				setAgentExecutor(pool);
				pool.warmUp();
				logger.info("[inno-server] multi-process WorkerPoolExecutor enabled (Master standalone + shared McpHub)");
			} else {
				await initSession(initialConfig, paths, channelRegistry, {
					sandbox,
					extensionDeps: {
						workspaceRegistry,
						runRecordStore,
						extraTools: createSchedulerTools(jobStore, channelRegistry, checkInStore),
						getCurrentSessionId,
						recordChannelInteraction: (channel) => sessionMetaStore.recordCurrentSessionChannel(channel as SessionChannel),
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

			const channelsDataDir = join(dataDir, "channels");
			await mkdir(channelsDataDir, { recursive: true });
			const dispatcher = new PersonalChannelDispatcher({
				channelRegistry,
				runPrompt: runPromptSerialized,
				runPromptInSession: (sessionPath, prompt, images) => {
					const sid = basename(sessionPath);
					const wsId = workspaceRegistry.getSessionWorkspaceId(sid);
					const wsRoot = workspaceRegistry.resolveWorkspaceDir(wsId) ?? paths.workspaceDir;
					return getTurnOrchestrator().runManagedTurn({
						source: "channel",
						sessionPath,
						prompt,
						images,
						workspaceId: wsId,
						workspaceRoot: wsRoot,
					});
				},
				runPromptStreamingInSession: (sessionPath, prompt, onEvent, images) => {
					const sid = basename(sessionPath);
					const wsId = workspaceRegistry.getSessionWorkspaceId(sid);
					const wsRoot = workspaceRegistry.resolveWorkspaceDir(wsId) ?? paths.workspaceDir;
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
				createNewSession,
				getCurrentSessionId,
				recordSessionChannel: (ch, sid?) => sessionMetaStore.recordCurrentSessionChannel(ch as SessionChannel, sid, { setOriginIfEmpty: true }),
				maybeAutoGenerateTopic: sessionMetaStore.maybeAutoGenerateTopic,
				onSessionCreated: (sessionId, channel) => {
					try {
						const ws = workspaceRegistry.ensureChannelWorkspace(channel);
						workspaceRegistry.bindSession(sessionId, ws.id);
					} catch (err) {
						logger.warn({ err }, `[sessions] failed to bind channel session ${sessionId}`);
					}
				},
				channelsDataDir,
				sessionDir: join(dataDir, "sessions"),
			});
			channelLifecycle.attachDispatcher(dispatcher);

			scheduler = new CronScheduler(jobStore, channelRegistry, checkInStore);
			configureDeferredRuns({
				jobStore,
				channelRegistry,
				checkInStore,
				createSession: async (job) => {
					const requestedWorkspaceId = typeof job.workspaceId === "string" ? job.workspaceId.trim() : "";
					if (requestedWorkspaceId && !workspaceRegistry.getWorkspace(requestedWorkspaceId)) {
						throw new Error(`指定的工作区（${requestedWorkspaceId}）已不存在，请在定时任务设置中重新选择工作区。`);
					}
					try {
						const id = await createNewSession({});
						const targetWorkspaceId = requestedWorkspaceId
							|| (workspaceRegistry.getWorkspace(DEFAULT_WORKSPACE_ID) ? DEFAULT_WORKSPACE_ID : "");
						if (targetWorkspaceId) {
							workspaceRegistry.bindSession(id, targetWorkspaceId);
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

			agentReady = true;
			logger.info({ channels: channelRegistry.all().map((c) => c.name).join(", ") || "none" }, "[inno-server] channels");
			logger.info({ jobCount: (await jobStore.listAsync()).length }, "[inno-server] jobs loaded");
			logger.info("[inno-server] agent initialization complete");
		})().catch((err) => {
			// Roll back partially started worker-pool/McpHub resources on init failure
			// so a subsequent retry never leaks orphaned workers or MCP subprocesses.
			const failedHub = mcpHub;
			const failedPool = ownedWorkerPool;
			mcpHub = null;
			ownedWorkerPool = null;
			lastMcpEnabled = undefined;
			if (failedPool && getAgentExecutor() === failedPool) {
				setAgentExecutor(new InProcessAgentExecutor());
			}
			if (failedPool) void failedPool.shutdown().catch(() => {});
			if (failedHub) void failedHub.shutdown().catch(() => {});

			const rawMsg = err instanceof Error ? err.message : String(err);
			agentError = sanitizeHomePath(rawMsg.split("\n", 1)[0]).slice(0, 200);
			agentReadyPromise = null;
			throw err;
		});
		return agentReadyPromise;
	}

	function getReadiness(strict = false): ReadinessSnapshot {
		const executionMode = getAgentExecutor().mode;
		const ready = bootstrapped
			&& !bootstrapError
			&& !agentError
			&& (!strict || agentReady);
		return {
			ready,
			bootstrapped,
			agentReady,
			eagerBoot,
			executionMode,
			...(bootstrapError ? { bootstrapError } : {}),
			...(agentError ? { agentError } : {}),
		};
	}

	function getDiagnostics(): DiagnosticsSnapshot {
		const executor = getAgentExecutor();
		return buildDiagnosticsSnapshot({
			readiness: getReadiness(false),
			eventLoopMonitor,
			streamRegistry,
			questionBridge,
			permissionBridge,
			workerPoolStats: executor.getStats ? executor.getStats() : null,
			mcpHub: mcpHub ? mcpHub.getDiagnostics() : null,
			unoSidecar: getSharedUnoSidecarDiagnostics(),
			stateDb,
			interruptedOnBootCount,
		});
	}

	const installSkillZip = (fileName: string, data: Buffer, targetRoot: string = skillsDir) =>
		installSkillZipArchive(fileName, data, targetRoot);
	const installSkillMarkdown = (fileName: string, data: Buffer, targetRoot: string = skillsDir) =>
		installSkillMarkdownArchive(fileName, data, targetRoot);
	const importWorkspaceZip = (fileName: string, data: Buffer, name?: string) =>
		importWorkspaceZipArchive(workspaceRegistry, fileName, data, name);

	const { dispatch: dispatchRoutes } = createRouteDispatcher({
		checkins: (req, res, method, url) => handleCheckInsRoutes(req, res, method, url, { checkInStore, jobStore }),
		jobs: (req, res, method, url) => handleJobsRoutes(req, res, method, url, {
			jobStore,
			channelRegistry,
			checkInStore,
			resolveSessionPath: (sessionId) => {
				const sessionPath = sessionFileFromId(paths.sessionDir, sessionId);
				return sessionPath && existsSync(sessionPath) ? sessionPath : null;
			},
			workspaceExists: (workspaceId) => Boolean(workspaceRegistry.getWorkspace(workspaceId)),
			recordJobRunSession: sessionMetaStore.recordJobRunSession,
			abortJobRun: async (sessionId) => {
				const sessionPath = sessionFileFromId(paths.sessionDir, sessionId);
				if (!sessionPath || !existsSync(sessionPath)) return false;
				return getAgentExecutor().abortJobPromptInSession(sessionPath);
			},
		}),
		channels: (req, res, method, url) => handleChannelsRoutes(req, res, method, url, {
			channelRegistry,
			dataDir,
			configPath: paths.configPath,
			configStore,
			getDispatcher: channelLifecycle.getDispatcher,
			getBridgeToken: () => configStore.get().bridge?.token,
			reloadFeishuChannel: channelLifecycle.reloadFeishuChannel,
			getWechatChannel: channelLifecycle.getWechatChannel,
			setWechatChannel: channelLifecycle.setWechatChannel,
		}),
		skills: (req, res, method, url) => handleSkillsRoutes(req, res, method, url, {
			skillsDir,
			scheduleSkillsReload,
			listProjectSkills: skillRegistry.listProjectSkills,
			setSkillEnabled: skillRegistry.setSkillEnabled,
			installSkillZip,
			installSkillMarkdown,
			listSkillLibrary: (forceRefresh?: boolean) => contentHubCatalog.listSkillLibrary(forceRefresh),
			getSkillLibraryContent: skillRegistry.getSkillLibraryContent,
			importSkillFromLibrary: skillRegistry.importSkillFromLibrary,
			polishSkills: (items) => skillDisplayCopyService.getCopies(items),
		}),
		sessions: (req, res, method, url) => handleSessionsRoutes(req, res, method, url, {
			workspaceRegistry, dataDir, paths,
			getContentSource: () => contentHubCatalog.getSource(),
			getCachedPresetAvailability: (presetId) => contentHubCatalog.getCachedPresetAvailability(presetId),
			parseSessionFile,
			parseSessionFileAsync: (filePath) => parseSessionFileAsync(dataDir, filePath),
			parseSessionSummaryAsync: (filePath) => parseSessionSummaryCachedAsync(dataDir, filePath),
			sessionRevision,
			sessionRevisionAsync,
			readSessionChannelMetadata: sessionMetaStore.readSessionChannelMetadata,
			readSessionChannelMetadataAsync: sessionMetaStore.readSessionChannelMetadataAsync,
			sessionChannelMetadataPath: sessionMetaStore.sessionChannelMetadataPath,
			deleteSessionChannel: sessionMetaStore.deleteSessionChannel,
			readSessionTopicMetadata: sessionMetaStore.readSessionTopicMetadata,
			readSessionTopicMetadataAsync: sessionMetaStore.readSessionTopicMetadataAsync,
			sessionTopicMetadataPath: sessionMetaStore.sessionTopicMetadataPath,
			writeSessionTopic: sessionMetaStore.writeSessionTopic,
			deleteSessionTopic: sessionMetaStore.deleteSessionTopic,
			readSessionQuestionMetadata: sessionMetaStore.readSessionQuestionMetadata,
			updateSessionQuestionMetadata: sessionMetaStore.updateSessionQuestionMetadata,
			readSessionArchiveMetadataAsync: sessionMetaStore.readSessionArchiveMetadataAsync,
			setSessionArchivedAsync: sessionMetaStore.setSessionArchivedAsync,
			deleteSessionArchiveAsync: sessionMetaStore.deleteSessionArchiveAsync,
			deleteSessionOperations: (sessionId) => {
				try {
					if (stateDb && !stateDb.isClosed()) {
						stateDb.deleteOperationsForSession(sessionId);
					}
				} catch (err) {
					logger.warn({ err, sessionId }, "[inno-server] failed to delete session operation ledger rows");
				}
			},
			recordCurrentSessionChannel: sessionMetaStore.recordCurrentSessionChannel,
			generateSessionTopic: sessionMetaStore.generateSessionTopic,
			sessionFileFromId,
			releaseQueueFromQuestionBlockedTurn,
			runQueueOpWithTimeout,
		}),
		search: (req, res, method, url) => handleSearchRoutes(req, res, method, url, { dataDir, paths, workspaceRegistry }),
		wiki: (req, res, method, url) => handleWikiRoutes(req, res, method, url, { l2DataDir }),
		learner: (req, res, method, url) => handleLearnerRoutes(req, res, method, url, { paths, completePromptOnce }),
		workspaces: (req, res, method, url) => handleWorkspacesRoutes(req, res, method, url, {
			workspaceRegistry, dataDir, paths,
			installSkillZip, installSkillMarkdown, scheduleSkillsReload, importWorkspaceZip,
			listSkillLibrary: (forceRefresh?: boolean) => contentHubCatalog.listSkillLibrary(forceRefresh),
			sessionFileFromId,
			releaseQueueFromQuestionBlockedTurn,
			runQueueOpWithTimeout,
		}),
		presets: (req, res, method, url) => handlePresetsRoutes(req, res, method, url, {
			paths,
			listPresetLibrary: (forceRefresh) => contentHubCatalog.listPresetLibrary(forceRefresh),
		}),
		practice: (req, res, method, url) => handlePracticeRoutes(req, res, method, url, {
			workspaceRegistry, l2DataDir, terminalManager, runRecordStore,
		}),
		plugins: (req, res, method, url) => handlePluginsRoutes(req, res, method, url, {
			paths, configStore, scheduleSkillsReload,
		}),
		settings: (req, res, method, url) => handleSettingsRoutes(req, res, method, url, {
			paths,
			configStore,
			reloadFeishuChannel: channelLifecycle.reloadFeishuChannel,
			reloadChannels: channelLifecycle.reloadChannels,
			scheduleSkillsReload,
			invalidateContentSource: () => {
				contentHubCatalog.invalidate();
				skillRegistry.invalidateLibraryContentCache();
			},
		}),
		mcp: (req, res, method, url) => handleMcpRoutes(req, res, method, url, {
			paths, configStore, scheduleSkillsReload,
		}),
		commands: (_req, res, method, url) => handleCommandsRoutes(res, method, url),
		btw: (req, res, method, url) => handleBtwRoutes(req, res, method, url, {
			dataDir, paths, workspaceRegistry, sessionFileFromId, parseSessionFile,
			parseSessionFileAsync: (filePath) => parseSessionFileAsync(dataDir, filePath),
		}),
		chat: (req, res, method, url) => handleChatRoutes(req, res, method, url, {
			workspaceRegistry, dataDir, paths,
			sessionFileFromId, releaseQueueFromQuestionBlockedTurn, getQueueBlocker,
			updateSessionQuestionMetadata: sessionMetaStore.updateSessionQuestionMetadata,
			recordCurrentSessionChannel: sessionMetaStore.recordCurrentSessionChannel,
			maybeAutoGenerateTopic: sessionMetaStore.maybeAutoGenerateTopic,
			parseSessionFile,
			parseSessionFileAsync: (filePath) => parseSessionFileAsync(dataDir, filePath),
			parseSessionSummaryAsync: (filePath) => parseSessionSummaryCachedAsync(dataDir, filePath),
			sessionRevision,
			sessionRevisionAsync,
		}),
	});

	const server = createServer((req, response) => {
		const startedAt = performance.now();
		const requestId = randomUUID();
		return runWithLogContext({ requestId }, async () => {
			const res = Object.assign(response, { [requestIdSymbol]: requestId });
			res.setHeader("x-request-id", requestId);
			const url = req.url ?? "/";
			const method = req.method ?? "GET";
			const path = url.split("?", 1)[0];
			const isProbe = path === "/health" || path === "/healthz" || path === "/readyz" || path === "/api/health";
			const logLevel = path.startsWith("/api/") && !isProbe ? "info" : "debug";

			res.once("error", (err) => logger.debug({ err, requestId }, "HTTP response stream error"));
			let accessLogged = false;
			const logAccess = () => {
				if (accessLogged) return;
				accessLogged = true;
				const durationMs = performance.now() - startedAt;
				if (path.startsWith("/api/") && !isProbe) {
					incCounter("inno_http_api_requests_total");
					observeMs("inno_http_api_duration_ms", durationMs);
					if (res.statusCode >= 500) {
						incCounter("inno_http_api_errors_total");
					}
				}
				logger[logLevel]({
					method,
					path,
					statusCode: res.statusCode,
					durationMs: Math.round(durationMs),
					requestId,
					outcome: res.writableFinished ? "finished" : "disconnected",
				}, "HTTP request");
			};
			res.once("finish", logAccess);
			res.once("close", logAccess);

			try {
				// Liveness probes: zero-blocking, zero auth, never trigger bootstrap.
				if (method === "GET" && (path === "/health" || path === "/healthz")) {
					json(res, 200, { status: "ok" });
					return;
				}

				const securityCheck = validateHttpRequestSecurity(req, { loopbackOnly });
				if (!securityCheck.ok) {
					json(res, securityCheck.statusCode ?? 403, { error: securityCheck.error ?? "Forbidden" });
					return;
				}

				// Readiness probe: pure read-only status check without forcing cold boot,
				// kept after host/origin security checks so untrusted cross-origin pages
				// cannot probe readiness error details while local/container probes pass.
				if (method === "GET" && path === "/readyz") {
					const strict = new URL(url, "http://localhost").searchParams.get("strict") === "1";
					const snapshot = getReadiness(strict);
					json(res, snapshot.ready ? 200 : 503, snapshot);
					return;
				}

				if (method === "GET" && path === "/api/health") {
					json(res, 200, { status: "ok" });
					return;
				}

				if (url.startsWith("/api/")) {
					const authCheck = validateApiToken(req, apiToken);
					if (!authCheck.ok) {
						json(res, authCheck.statusCode ?? 401, { error: authCheck.error ?? "Unauthorized" });
						return;
					}
					// Diagnostics endpoint stays reachable even before bootstrap or when
					// agent initialization fails, without triggering cold startup.
					if (method === "GET" && path === "/api/diagnostics") {
						const format = new URL(url, "http://localhost").searchParams.get("format");
						if (format === "prometheus") {
							const body = renderPrometheus();
							res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" });
							res.end(body);
							return;
						}
						json(res, 200, getDiagnostics());
						return;
					}
					await ensureBootstrapped();
					if (requiresAgent(method, url)) await ensureAgentReady();
					if (res.destroyed) return;
				}

				if (await dispatchRoutes(req, res, method, url)) return;

				if (method === "GET" || method === "HEAD") {
					const urlPath = decodeURIComponent(url.split("?")[0]);
					const staticPath = safeJoinReal(webDistDir, urlPath.replace(/^\/+/, ""));
					const sendBody = method === "GET";
					const pptistHeaders = urlPath.startsWith("/pptist/") && urlPath.endsWith(".html")
						? { "Content-Security-Policy": PPTIST_CSP, "X-Content-Type-Options": "nosniff" }
						: undefined;
					if (staticPath && await serveStatic(req, res, staticPath, sendBody, webDistDir, pptistHeaders)) return;
					const isAssetRequest = urlPath === "/assets" || urlPath.startsWith("/assets/");
					if (!isAssetRequest && urlPath !== "/api" && !urlPath.startsWith("/api/") && await serveStatic(req, res, join(webDistDir, "index.html"), sendBody, webDistDir)) return;
				}

				json(res, 404, { error: "Not found" });
			} catch (err) {
				if (err instanceof ContainedFileEscapeError) {
					logger.warn({ err, requestId }, "blocked TOCTOU path containment escape");
					if (!res.headersSent) {
						json(res, 403, { error: "Path outside allowed directory" });
					}
					return;
				}
				logger.error({ err, requestId }, "unhandled error in HTTP handler");
				if (res.headersSent) {
					try { res.end(); } catch { /* best effort */ }
					return;
				}
				if (err instanceof HttpError) {
					if (err.statusCode === 413) res.setHeader("Connection", "close");
					json(res, err.statusCode, { error: err.message });
					return;
				}
				json(res, 500, { error: "Internal server error" });
			}
		});
	});

	server.headersTimeout = 30_000;
	server.keepAliveTimeout = 65_000;

	const { wss } = attachTerminalWebSocket(server, () => (bootstrapped ? terminalManager : null), { loopbackOnly, apiToken });

	questionBridge.setPersistence({
		save: (sessionId, question) => sessionMetaStore.updateSessionQuestionMetadata((meta) => ({
			...meta, [sessionId]: { ...meta[sessionId], pending: question },
		})).catch(() => logger.warn("Failed to persist pending question")),
		remove: (sessionId) => {
			void sessionMetaStore.updateSessionQuestionMetadata((meta) => meta[sessionId]?.pending
				? withoutPendingSessionQuestion(meta, sessionId)
				: meta).catch(() => logger.warn("Failed to clear pending question"));
		},
		getDecision: (sessionId, operationId) => {
			if (!stateDb || stateDb.isClosed()) return null;
			const row = stateDb.getOperation("question", sessionId, operationId);
			if (!row || row.status === "pending" || !row.resultJson) return null;
			try {
				return JSON.parse(row.resultJson) as QuestionBridgeResult;
			} catch {
				return null;
			}
		},
		recordDecision: (entry) => {
			if (!stateDb || stateDb.isClosed()) return;
			stateDb.completeOperation({
				kind: "question",
				sessionId: entry.sessionId,
				operationId: entry.operationId,
				status: entry.result.cancelled ? "cancelled" : "completed",
				payloadJson: JSON.stringify({
					turnId: entry.turnId,
					questionId: entry.questionId,
					...(entry.toolCallId ? { toolCallId: entry.toolCallId } : {}),
				}),
				resultJson: JSON.stringify(entry.result),
			});
		},
	});

	permissionBridge.setPersistence({
		getDecision: (sessionId, operationId) => {
			if (!stateDb || stateDb.isClosed()) return null;
			const row = stateDb.getOperation("permission", sessionId, operationId);
			if (!row || row.status === "pending" || !row.resultJson) return null;
			try {
				const parsed = JSON.parse(row.resultJson) as { decision?: PermissionDecision; verdict?: AuthorizerVerdict };
				return parsed.verdict ? { decision: parsed.decision, verdict: parsed.verdict } : null;
			} catch {
				return null;
			}
		},
		recordPending: (entry) => {
			if (!stateDb || stateDb.isClosed()) return;
			stateDb.upsertOperationPending({
				kind: "permission",
				sessionId: entry.sessionId,
				operationId: entry.operationId,
				payloadJson: JSON.stringify({
					turnId: entry.turnId,
					requestId: entry.requestId,
					toolName: entry.details.toolName ?? null,
					surface: entry.details.surface ?? null,
				}),
			});
		},
		recordDecision: (entry) => {
			if (!stateDb || stateDb.isClosed()) return;
			stateDb.completeOperation({
				kind: "permission",
				sessionId: entry.sessionId,
				operationId: entry.operationId,
				status: entry.verdict.kind === "allow" ? "completed" : "cancelled",
				payloadJson: JSON.stringify({
					turnId: entry.turnId,
					requestId: entry.requestId,
				}),
				resultJson: JSON.stringify({
					...(entry.decision ? { decision: entry.decision } : {}),
					verdict: entry.verdict,
				}),
			});
		},
	});

	function cleanupSync(): void {
		eventLoopMonitor.stop();
		setWorkspaceCwdResolver(null);
		setPromptEventObserver(null);
		questionBridge.setPersistence(null);
		permissionBridge.setPersistence(null);
		try { scheduler?.stop(); } catch { /* best effort */ }
		try { cancelAllDeferredRuns(); } catch { /* best effort */ }
		channelLifecycle.stopDispatcher();
		try { if (bootstrapped) terminalManager.closeAll(); } catch { /* best effort */ }
		try { server.closeIdleConnections?.(); } catch { /* best effort */ }
		killSharedUnoSidecar();
	}

	async function cleanupAsync(): Promise<void> {
		const activeHub = mcpHub;
		mcpHub = null;
		lastMcpEnabled = undefined;
		const poolToReset = ownedWorkerPool;
		ownedWorkerPool = null;

		const asyncCleanups: Promise<unknown>[] = [
			getAgentExecutor().shutdown(),
			...(activeHub ? [activeHub.shutdown()] : []),
			closeMasterL3Store(),
			closeWordPreviews(),
			flushAllJsonWrites(),
			...channelLifecycle.stopRealtimeChannels(),
		];
		await Promise.allSettled(asyncCleanups);
		if (poolToReset && getAgentExecutor() === poolToReset) {
			setAgentExecutor(new InProcessAgentExecutor());
		}
		// Detach the turn ledger only after executor shutdown finishes so
		// gracefully aborted turns can still record their terminal state.
		streamRegistry.clearLedgerIf(turnLedgerAdapter);
		turnLedgerAdapter = null;
		// Always invoke closeStateDb(dataDir) so an in-flight openStateDb()
		// racing with shutdown also observes the close generation and closes cleanly.
		closeStateDb(dataDir);
		stateDb = null;
	}

	function listen(): Promise<{ host: string; port: number }> {
		return new Promise((resolve, reject) => {
			const onError = (err: Error) => {
				server.removeListener("listening", onListening);
				reject(err);
			};
			const onListening = () => {
				server.removeListener("error", onError);
				const addr = server.address();
				const boundPort = addr && typeof addr === "object" ? addr.port : port;
				const boundHost = addr && typeof addr === "object" ? addr.address : host;
				const displayHost = boundHost.includes(":") ? `[${boundHost}]` : boundHost;
				if (!disableWordPreviewWarm) {
					void warmWordPreviews(paths.dataDir).catch(() => logger.debug("Word preview engine not prewarmed"));
				}
				logger.info({ host: boundHost, port: boundPort, eagerBoot }, `[inno-server] listening on http://${displayHost}:${boundPort}`);
				if (!isLoopbackHost(boundHost)) {
					if (apiToken) {
						logger.info({ host: boundHost, port: boundPort }, "[inno-server] listening on a non-loopback address with INNO_API_TOKEN authentication enabled");
					} else {
						logger.warn(
							{ host: boundHost, port: boundPort },
							"[inno-server] listening on a non-loopback address without authentication; set INNO_API_TOKEN or protect access with a firewall, VPN, or authenticated reverse proxy",
						);
					}
				}
				if (eagerBoot) {
					void ensureBootstrapped().catch((err) => {
						logger.warn({ err }, "[inno-server] eager bootstrap failed");
					});
				}
				resolve({ host: boundHost, port: boundPort });
			};
			server.once("error", onError);
			server.once("listening", onListening);
			server.listen(port, host);
		});
	}

	let closePromise: Promise<void> | null = null;
	function close(): Promise<void> {
		if (closePromise) return closePromise;
		closePromise = (async () => {
			cleanupSync();
			await new Promise<void>((resolve) => {
				try {
					wss.close(() => resolve());
				} catch {
					resolve();
				}
			});
			if (server.listening) {
				await new Promise<void>((resolve) => {
					try {
						server.close(() => resolve());
					} catch {
						resolve();
					}
				});
			}
			await cleanupAsync();
		})();
		return closePromise;
	}

	return {
		server,
		wss,
		host,
		port,
		loopbackOnly,
		ensureBootstrapped,
		ensureAgentReady,
		getReadiness,
		getDiagnostics,
		listen,
		cleanupSync,
		cleanupAsync,
		close,
	};
}
