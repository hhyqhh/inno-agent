import type { Server } from "node:http";
import { statSync } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import type { WebSocketServer } from "ws";
import { closeWordPreviews } from "./office/word-preview.js";
import { prependLibreOfficeToPath } from "./office/engine-locator.js";
import { disposeSharedUnoSidecar, getSharedUnoSidecarDiagnostics } from "./office/uno-sidecar.js";
import { applyProviderProxyBypass } from "./utils/proxy-bypass.js";
import { flushAllJsonWrites, readText } from "./storage/file-store.js";
import { closeStateDb, openStateDb, type StateDb } from "./storage/state-db.js";
import { closeL2MemoryAsync } from "./memory/l2/l2-memory.js";
import { closeL3MemoryAsync, getL3Memory } from "./memory/l3/l3-memory.js";
import {
	completePromptOnce,
	getLoadedSkills,
	getSessionIfInitialized,
} from "./agent/pi-runner.js";
import { getAgentExecutor, resetAgentExecutor } from "./agent/executor.js";
import type { WorkerPoolExecutor } from "./agent/worker-pool.js";
import { permissionBridge } from "./agent/permission-bridge.js";
import { questionBridge } from "./agent/question-bridge.js";
import { streamRegistry, type TurnLedgerAdapter } from "./chat/stream-registry.js";
import { cancelAllDeferredRuns } from "./scheduler/deferred-runs.js";
import { configureJobSessionCreator } from "./scheduler/job-runner.js";
import { ChannelRegistry } from "./channels/channel.js";
import { JobStore } from "./scheduler/job-store.js";
import { CheckInStore } from "./checkins/check-in-store.js";
import { listRemotePresets } from "./presets/preset-store.js";
import { seedManagedMcpConfig } from "./mcp/mcp-config-store.js";
import type { McpHub } from "./mcp/mcp-hub.js";
import type { CronScheduler } from "./scheduler/cron-scheduler.js";
import { createHttpApp } from "./server/http-app.js";
import { closeWebSocketServer, createInstrumentedHttpServer } from "./server/http-server-factory.js";
import { isLoopbackHost } from "./server/http-security.js";
import {
	buildDiagnosticsSnapshot,
	EventLoopDelayMonitor,
	type DiagnosticsSnapshot,
	type ReadinessSnapshot,
} from "./server/diagnostics.js";
import { initializeAgentRuntime } from "./server/agent-runtime-bootstrap.js";
import {
	createPermissionBridgePersistence,
	createQuestionBridgePersistence,
	createTurnLedgerAdapter,
} from "./server/state-bridges.js";
import { incCounter } from "./telemetry/local-telemetry.js";
import { resolveContainedPathAsync } from "./utils/path-safety.js";
import { safeJoinReal } from "./utils/file-helpers.js";
import {
	importWorkspaceZip as importWorkspaceZipArchive,
	installSkillMarkdown as installSkillMarkdownArchive,
	installSkillZip as installSkillZipArchive,
} from "./server/archive-importer.js";
import { createChannelLifecycle } from "./server/channel-lifecycle.js";
import { createFileConfigStore } from "./server/config-store.js";
import { prepareMasterSettings } from "./server/managed-settings.js";
import { revokeManagedProvidersAsync } from "./agent/managed-agent-settings.js";
import { createSessionMetadataStore } from "./server/session-metadata-store.js";
import { createSkillRegistry } from "./server/skill-registry.js";
import { attachTerminalWebSocket } from "./server/terminal-ws.js";
import { fileExistsAsync } from "./server/chat-helpers.js";
import type { JobsRouteContext } from "./server/routes/jobs.js";
import { buildSafeSettings } from "./server/routes/settings.js";
import { capturePluginRuntimeBaseline } from "./server/routes/plugins.js";
import { createSkillsReloadScheduler, createWorkerConfigSyncTracker } from "./server/worker-config-sync.js";
import { setConfiguredLibreOfficePath, setManagedLibreOfficeDir } from "./office/engine-locator.js";
import { cancelLibreOfficeInstall, getManagedLibreOfficeRoot, shutdownLibreOfficeInstall } from "./office/libreoffice-installer.js";
import type { WorkspacesRouteContext } from "./server/routes/workspaces.js";
import type { ChatRouteContext } from "./server/routes/chat.js";
import type { BtwRouteContext } from "./server/routes/btw.js";
import { registerRoutes } from "./server/routes/index.js";
import { SubagentEventHub } from "./server/subagent-event-hub.js";
import { SkillDisplayCopyService } from "./server/skill-display-copy.js";
import {
	parseSessionContent,
	parseSessionFileAsync,
	parseSessionSummaryCachedAsync,
	sessionRevisionAsync,
	type ParsedSession,
} from "./shared/session-parser.js";
import { mergeSessionAgentCommands } from "./shared/agent-command-store.js";
import { flushAllLoggers, logger, sanitizeHomePath } from "./logger.js";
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
	apiToken?: string; desktopGrantSecret?: string; bootNonce?: string;
	/** Explicit opt-in allowing non-loopback binds without `apiToken` (e.g. behind host loopback mapping or authenticated reverse proxy). */
	allowUnauthenticatedNonLoopback?: boolean;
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

export { closeWebSocketServer };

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
		allowUnauthenticatedNonLoopback = false,
		disableBackgroundAgentInit = false,
		disableCatalogWarm = false,
		disableWordPreviewWarm = false,
	} = options;
	const loopbackOnly = isLoopbackHost(host);
	const { dataDir, l2DataDir, skillsDir, webDistDir } = paths;

	const eventLoopMonitor = new EventLoopDelayMonitor(20);
	eventLoopMonitor.start();

	const subagentEventHub = new SubagentEventHub();
	let mcpHub: McpHub | null = null;
	let ownedWorkerPool: WorkerPoolExecutor | null = null;
	const workerConfigSync = createWorkerConfigSyncTracker({
		getMcpHub: () => mcpHub,
		getWorkerPool: () => ownedWorkerPool,
		disableLocalMcp: true,
	});

	const configStore = createFileConfigStore(paths.configPath, {
		beforeCommit: (next, previous) => revokeManagedProvidersAsync(next, paths, previous),
		beforePublish: (next, previous) => prepareMasterSettings(paths, next, previous),
		onSync: (next) => workerConfigSync.onConfigSync(next),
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

	async function sessionFileFromIdAsync(sessionDir: string, id: string): Promise<string | null> {
		if (basename(id) !== id || !id.endsWith(".jsonl")) return null;
		return resolveContainedPathAsync(sessionDir, id);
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
		skillsDir,
		getConfig: () => configStore.get(),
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

	const getMasterL3Memory = () => getL3Memory(paths.l3DataDir, paths.sessionDir);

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

	const skillsReloader = createSkillsReloadScheduler({
		ensureAgentReady,
		getMcpHub: () => mcpHub,
		getWorkerPool: () => ownedWorkerPool,
	});
	const scheduleSkillsReload = () => skillsReloader.schedule();

	/**
	 * One-shot lazy bootstrap. Idempotent — concurrent requests while the first
	 * bootstrap is still in-flight all await the same promise.
	 */
	async function ensureBootstrapped(): Promise<void> {
		if (bootstrapped) {
			await configStore.load();
			return;
		}
		if (bootstrapPromise) return bootstrapPromise;

		bootstrapError = undefined;
		bootstrapPromise = (async () => {
			logger.info("[inno-server] first meaningful request — bootstrapping...");

			const config = await configStore.load();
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
			await workspaceRegistry.ensureBootstrappedAsync();
			try {
				const sessionFiles = await readdir(paths.sessionDir)
					.then((entries) => entries.filter((f) => f.endsWith(".jsonl")))
					.catch(() => [] as string[]);
				await workspaceRegistry.migrateUnboundSessionsAsync(sessionFiles, DEFAULT_WORKSPACE_ID);
			} catch (err) {
				logger.warn({ err }, "[sessions] unbound-session migration failed");
			}

			runRecordStore = new RunRecordStore(join(dataDir, "runs"));
			terminalManager = new TerminalSessionManager(workspaceRegistry, runRecordStore);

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
			const runtime = await initializeAgentRuntime({
				paths,
				dataDir,
				sandbox,
				configStore,
				getStateDb: () => stateDb,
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
				onSubagentEvent: (sessionId, eventType, hint) => {
					subagentEventHub.publish(sessionId, eventType, hint);
				},
				onHandlesChanged: (handles) => {
					if ("mcpHub" in handles) mcpHub = handles.mcpHub ?? null;
					if ("lastMcpEnabled" in handles) workerConfigSync.setMcpEnabledBaseline(handles.lastMcpEnabled);
					if ("ownedWorkerPool" in handles) {
						ownedWorkerPool = handles.ownedWorkerPool ?? null;
						workerConfigSync.setPoolExtensionBaseline(configStore.get(), Boolean(ownedWorkerPool));
					}
				},
			});
			mcpHub = runtime.mcpHub;
			ownedWorkerPool = runtime.ownedWorkerPool;
			workerConfigSync.setMcpEnabledBaseline(runtime.lastMcpEnabled);
			if (ownedWorkerPool) {
				workerConfigSync.setPoolExtensionBaseline(configStore.get(), true);
			}
			scheduler = runtime.scheduler;
			agentReady = true;
		})().catch((err) => {
			mcpHub = null;
			ownedWorkerPool = null;
			workerConfigSync.reset();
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

	const workspaceRoutes: WorkspacesRouteContext = {
		get workspaceRegistry() { return workspaceRegistry; },
		dataDir, paths,
		installSkillZip, installSkillMarkdown, scheduleSkillsReload, importWorkspaceZip,
		listSkillLibrary: (forceRefresh?: boolean) => contentHubCatalog.listSkillLibrary(forceRefresh),
		sessionFileFromId: sessionFileFromIdAsync, desktopGrantSecret: options.desktopGrantSecret,
	};
	const jobsCtx: JobsRouteContext = {
		get jobStore() { return jobStore; },
		get channelRegistry() { return channelRegistry; },
		get checkInStore() { return checkInStore; },
		resolveSessionPath: async (sessionId) => {
			const sessionPath = await sessionFileFromIdAsync(paths.sessionDir, sessionId);
			return sessionPath && await fileExistsAsync(sessionPath) ? sessionPath : null;
		},
		workspaceExists: async (workspaceId) => Boolean(await workspaceRegistry.getWorkspaceAsync(workspaceId)),
		recordJobRunSession: sessionMetaStore.recordJobRunSession,
		turnSessionDeps: {
			get workspaceRegistry() { return workspaceRegistry; },
			dataDir,
			maybeAutoGenerateTopic: sessionMetaStore.maybeAutoGenerateTopic,
			parseSessionFile,
			parseSessionFileAsync: (filePath) => parseSessionFileAsync(dataDir, filePath),
			parseSessionSummaryAsync: (filePath) => parseSessionSummaryCachedAsync(dataDir, filePath),
			sessionRevision,
			sessionRevisionAsync,
		},
	};
	const btwCtx: BtwRouteContext = {
		dataDir, paths,
		get workspaceRegistry() { return workspaceRegistry; },
		sessionFileFromId: sessionFileFromIdAsync, parseSessionFile,
		parseSessionFileAsync: (filePath) => parseSessionFileAsync(dataDir, filePath),
	};
	const chatCtx: ChatRouteContext = {
		get workspaceRegistry() { return workspaceRegistry; },
		dataDir, paths,
		sessionFileFromId: sessionFileFromIdAsync,
		updateSessionQuestionMetadata: sessionMetaStore.updateSessionQuestionMetadata,
		recordCurrentSessionChannel: sessionMetaStore.recordCurrentSessionChannel,
		maybeAutoGenerateTopic: sessionMetaStore.maybeAutoGenerateTopic,
		parseSessionFile,
		parseSessionFileAsync: (filePath) => parseSessionFileAsync(dataDir, filePath),
		parseSessionSummaryAsync: (filePath) => parseSessionSummaryCachedAsync(dataDir, filePath),
		sessionRevision,
		sessionRevisionAsync,
	};
	const skillsCtx = {
		skillsDir,
		scheduleSkillsReload,
		listProjectSkills: skillRegistry.listProjectSkills,
		setSkillEnabled: skillRegistry.setSkillEnabled,
		installSkillZip,
		installSkillMarkdown,
		listSkillLibrary: (forceRefresh?: boolean) => {
			if (forceRefresh) skillRegistry.invalidateLibraryContentCache();
			return contentHubCatalog.listSkillLibrary(forceRefresh);
		},
		getSkillLibraryContent: skillRegistry.getSkillLibraryContent,
		importSkillFromLibrary: skillRegistry.importSkillFromLibrary,
		polishSkills: (items: Parameters<typeof skillDisplayCopyService.getCopies>[0]) => skillDisplayCopyService.getCopies(items),
	};
	const wikiCtx = { l2DataDir };

	const httpApp = createHttpApp({
		loopbackOnly, apiToken, bootNonce: options.bootNonce, webDistDir, logDir: join(dataDir, "log"),
		getReadiness, getDiagnostics, getConfig: () => configStore.load(),
		ensureBootstrapped, ensureAgentReady,
		registerRoutes(app) {
			// Lazy getters defer store access until after `ensureBootstrapped()` runs on first request.
			registerRoutes(app, {
				presets: {
					paths,
					listPresetLibrary: (refresh) => contentHubCatalog.listPresetLibrary(refresh),
				},
				mcp: { paths, configStore, scheduleSkillsReload },
				settingsUi: { configStore, buildSafeSettings },
				settingsProviders: { configStore, buildSafeSettings },
				settings: {
					paths,
					configStore,
					reloadFeishuChannel: channelLifecycle.reloadFeishuChannel,
					reloadChannels: channelLifecycle.reloadChannels,
					scheduleSkillsReload,
					invalidateContentSource: () => {
						contentHubCatalog.invalidate();
						skillRegistry.invalidateLibraryContentCache();
					},
				},
				sessions: {
					get workspaceRegistry() { return workspaceRegistry; },
					dataDir, paths,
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
					deleteSessionStateAtomic: (sessionId) => {
						if (!stateDb || stateDb.isClosed()) return false;
						stateDb.deleteSessionStateAtomic(sessionId);
						return true;
					},
					deleteSessionOperations: (sessionId) => {
						try { if (stateDb && !stateDb.isClosed()) stateDb.deleteOperationsForSession(sessionId); }
						catch (err) { logger.warn({ err, sessionId }, "[inno-server] failed to delete session operation ledger rows"); }
					},
					deleteSessionL3Index: (sessionId) => getMasterL3Memory().deleteSession(sessionId),
					readSessionContextUsage: sessionMetaStore.readSessionContextUsage,
					deleteSessionContextUsage: sessionMetaStore.deleteSessionContextUsage,
					getCurrentModelKey: () => {
						const cfg = configStore.get();
						return cfg.defaultProvider && cfg.defaultModel ? `${cfg.defaultProvider}:${cfg.defaultModel}` : undefined;
					},
					recordCurrentSessionChannel: sessionMetaStore.recordCurrentSessionChannel,
					generateSessionTopic: sessionMetaStore.generateSessionTopic,
					sessionFileFromId: sessionFileFromIdAsync,
				},
				workspaces: workspaceRoutes,
				practice: {
					l2DataDir,
					get workspaceRegistry() { return workspaceRegistry; },
					get terminalManager() { return terminalManager; },
					get runRecordStore() { return runRecordStore; },
				},
				learner: { paths, completePromptOnce },
				checkIns: {
					get checkInStore() { return checkInStore; },
					get jobStore() { return jobStore; },
				},
				channels: {
					get channelRegistry() { return channelRegistry; },
					dataDir, configPath: paths.configPath, configStore,
					getDispatcher: channelLifecycle.getDispatcher,
					getBridgeToken: () => configStore.get().bridge?.token,
					reloadFeishuChannel: channelLifecycle.reloadFeishuChannel,
					getWechatChannel: channelLifecycle.getWechatChannel,
					setWechatChannel: channelLifecycle.setWechatChannel,
				},
				search: {
					dataDir, paths,
					get workspaceRegistry() { return workspaceRegistry; },
					readSessionArchiveMetadataAsync: sessionMetaStore.readSessionArchiveMetadataAsync,
				},
				jobs: jobsCtx,
				plugins: {
					paths, configStore, scheduleSkillsReload,
					get workspaceRegistry() { return workspaceRegistry; },
					getExecutionMode: () => getAgentExecutor().mode,
				},
				btw: btwCtx,
				chat: chatCtx,
				skills: skillsCtx,
				subagents: {
					sessionDir: paths.sessionDir,
					configStore,
					eventHub: subagentEventHub,
					sessionFileFromId: sessionFileFromIdAsync,
				},
				wiki: wikiCtx,
			});
		},
	});
	const server = createInstrumentedHttpServer(httpApp);

	const { wss } = attachTerminalWebSocket(server, () => (bootstrapped ? terminalManager : null), { loopbackOnly, apiToken });

	questionBridge.setPersistence(createQuestionBridgePersistence({
		getStateDb: () => stateDb,
		updateSessionQuestionMetadata: sessionMetaStore.updateSessionQuestionMetadata,
	}));

	permissionBridge.setPersistence(createPermissionBridgePersistence(() => stateDb));

	function cleanupSync(): void {
		subagentEventHub.clear();
		skillsReloader.cancel();
		eventLoopMonitor.stop();
		questionBridge.setPersistence(null);
		permissionBridge.setPersistence(null);
		try { scheduler?.stop(); } catch { /* best effort */ }
		try { cancelAllDeferredRuns(); } catch { /* best effort */ }
		try { cancelLibreOfficeInstall(); } catch { /* best effort */ }
		configureJobSessionCreator(null);
		channelLifecycle.stopDispatcher();
		try { if (bootstrapped) terminalManager.closeAll(); } catch { /* best effort */ }
		try { server.closeIdleConnections?.(); } catch { /* best effort */ }
	}

	async function cleanupAsync(): Promise<void> {
		const activeHub = mcpHub;
		mcpHub = null;
		workerConfigSync.reset();
		const poolToReset = ownedWorkerPool;
		ownedWorkerPool = null;

		const asyncCleanups: Promise<unknown>[] = [
			getAgentExecutor().shutdown(), ...(activeHub ? [activeHub.shutdown()] : []),
			disposeSharedUnoSidecar(), closeWordPreviews(), shutdownLibreOfficeInstall(),
			...(bootstrapped && runRecordStore ? [runRecordStore.flush()] : []),
			...channelLifecycle.stopRealtimeChannels(),
		];
		await Promise.allSettled(asyncCleanups);
		if (poolToReset && getAgentExecutor() === poolToReset) resetAgentExecutor();
		// Detach the turn ledger only after executor shutdown finishes so
		// gracefully aborted turns can still record their terminal state.
		streamRegistry.clearLedgerIf(turnLedgerAdapter);
		turnLedgerAdapter = null;
		// Always invoke closeStateDb(dataDir) so an in-flight openStateDb()
		// racing with shutdown also observes the close generation and closes cleanly.
		// A final turn:done may still need the same index while Workers are draining.
		await Promise.allSettled([closeL2MemoryAsync(l2DataDir), closeL3MemoryAsync(paths.l3DataDir), flushAllJsonWrites()]);
		closeStateDb(dataDir);
		stateDb = null;
		await flushAllLoggers();
	}

	function nonLoopbackAuthError(targetHost: string): Error {
		return new Error(
			`Refusing to listen on non-loopback host "${targetHost}" without INNO_API_TOKEN. ` +
			"Set INNO_API_TOKEN, bind to a loopback host (127.0.0.1), or set " +
			"INNO_ALLOW_UNAUTHENTICATED_NON_LOOPBACK=1 only when protected by host loopback mapping, VPN, firewall, or an authenticated reverse proxy.",
		);
	}

	function listen(): Promise<{ host: string; port: number }> {
		if (!loopbackOnly && !apiToken && !allowUnauthenticatedNonLoopback) {
			return Promise.reject(nonLoopbackAuthError(host));
		}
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
				// Re-check resolved bind address so a hostname resolving outside loopback cannot bypass fail-closed auth.
				if (!isLoopbackHost(boundHost) && !apiToken && !allowUnauthenticatedNonLoopback) {
					try { server.close(); } catch { /* best effort */ }
					reject(nonLoopbackAuthError(boundHost));
					return;
				}
				const displayHost = boundHost.includes(":") ? `[${boundHost}]` : boundHost;
				if (!disableWordPreviewWarm) {
					// Defer LibreOffice PATH discovery until after initial renderer hydration so
					// startup CPU/IO is not contested. Do not prewarm a resident soffice process
					// at boot: .docx/.pptx default to client-side rendering, so PDF conversion
					// starts lazily on the first /api/workspace/word-preview request.
					const officePathTimer = setTimeout(() => {
						void prependLibreOfficeToPath()
							.catch(() => logger.debug("LibreOffice PATH discovery skipped"));
					}, 2_500);
					officePathTimer.unref?.();
				}
				logger.info({ host: boundHost, port: boundPort, eagerBoot }, `[inno-server] listening on http://${displayHost}:${boundPort}`);
				if (!isLoopbackHost(boundHost)) {
					if (apiToken) {
						logger.info({ host: boundHost, port: boundPort }, "[inno-server] listening on a non-loopback address with INNO_API_TOKEN authentication enabled");
					} else {
						logger.warn(
							{ host: boundHost, port: boundPort },
							"[inno-server] listening on a non-loopback address without authentication because INNO_ALLOW_UNAUTHENTICATED_NON_LOOPBACK is enabled; keep access restricted via host loopback mapping, firewall, VPN, or an authenticated reverse proxy",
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
			await closeWebSocketServer(wss);
			if (server.listening) {
				await new Promise<void>((resolve) => {
					try {
						server.close(() => resolve());
						// Active SSE or keep-alive streams can hold server.close() open
						// indefinitely after WebSockets have drained.
						try { server.closeAllConnections?.(); } catch { /* best effort */ }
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
