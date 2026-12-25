import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import type { WebSocketServer } from "ws";
import { closeWordPreviews } from "./office/word-preview.js";
import { prependLibreOfficeToPath } from "./office/engine-locator.js";
import { getSharedUnoSidecarDiagnostics, killSharedUnoSidecar } from "./office/uno-sidecar.js";
import { applyProviderProxyBypass } from "./utils/proxy-bypass.js";
import { flushAllJsonWrites, readText } from "./storage/file-store.js";
import { closeStateDb, openStateDb, type StateDb } from "./storage/state-db.js";
import {
	completePromptOnce,
	getCurrentSessionId,
	getLoadedSkills,
	getSessionIfInitialized,
	reloadResources,
	setPromptEventObserver,
	setWorkspaceCwdResolver,
	syncConfig,
} from "./agent/pi-runner.js";
import { getAgentExecutor, InProcessAgentExecutor, setAgentExecutor } from "./agent/executor.js";
import type { WorkerPoolExecutor } from "./agent/worker-pool.js";
import { permissionBridge } from "./agent/permission-bridge.js";
import { questionBridge } from "./agent/question-bridge.js";
import { streamRegistry, type TurnLedgerAdapter } from "./chat/stream-registry.js";
import { cancelAllDeferredRuns } from "./scheduler/deferred-runs.js";
import { ChannelRegistry } from "./channels/channel.js";
import { JobStore } from "./scheduler/job-store.js";
import { CheckInStore } from "./checkins/check-in-store.js";
import { listBundledPresets, listRemotePresets } from "./presets/preset-store.js";
import { seedManagedMcpConfig } from "./mcp/mcp-config-store.js";
import type { McpHub } from "./mcp/mcp-hub.js";
import type { CronScheduler } from "./scheduler/cron-scheduler.js";
import { getRequestListener } from "@hono/node-server";
import { createHttpApp } from "./server/http-app.js";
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
import { incCounter, observeMs } from "./utils/metrics.js";
import { resolveContainedPathAsync } from "./utils/path-safety.js";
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
import { registerChannelsRoutes } from "./server/routes/channels.js";
import { fileExistsAsync } from "./server/chat-helpers.js";
import { registerJobsRoutes, type JobsRouteContext } from "./server/routes/jobs.js";
import { registerCheckInsRoutes } from "./server/routes/checkins.js";
import { registerMcpRoutes } from "./server/routes/mcp.js";
import { registerFontRoutes } from "./server/routes/fonts.js";
import { registerSettingsProviderRoutes } from "./server/routes/settings-providers.js";
import { registerSettingsUiRoutes } from "./server/routes/settings-ui.js";
import { buildSafeSettings, registerSettingsRoutes } from "./server/routes/settings.js";
import { registerSkillsRoutes } from "./server/routes/skills.js";
import { capturePluginRuntimeBaseline, registerPluginsRoutes } from "./server/routes/plugins.js";
import { setConfiguredLibreOfficePath, setManagedLibreOfficeDir } from "./office/engine-locator.js";
import { getManagedLibreOfficeRoot } from "./office/libreoffice-installer.js";
import { registerWorkspacesRoutes, type WorkspacesRouteContext } from "./server/routes/workspaces.js";
import { registerSessionsRoutes } from "./server/routes/sessions.js";
import { registerSearchRoutes } from "./server/routes/search.js";
import { registerLearnerRoutes } from "./server/routes/learner.js";
import { registerWikiRoutes } from "./server/routes/wiki.js";
import { registerPresetsRoutes } from "./server/routes/presets.js";
import { registerPracticeRoutes } from "./server/routes/practice.js";
import { registerChatRoutes, type ChatRouteContext } from "./server/routes/chat.js";
import { registerChatStreamRoutes } from "./server/routes/chat-stream.js";
import { registerCommandsRoutes } from "./server/routes/commands.js";
import { registerBtwRoutes, type BtwRouteContext } from "./server/routes/btw.js";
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
import { flushAllLoggers, logger, runWithLogContext, sanitizeHomePath } from "./logger.js";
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

const WEBSOCKET_DRAIN_TIMEOUT_MS = 250;

export async function closeWebSocketServer(wss: WebSocketServer): Promise<void> {
	for (const client of wss.clients) {
		// server.close() does not converge upgraded WebSockets; send a Going Away
		// frame with a short drain window, then terminate remaining sockets.
		try {
			client.close(1001, "Server shutting down");
		} catch { /* best effort */ }
	}
	const deadline = Date.now() + WEBSOCKET_DRAIN_TIMEOUT_MS;
	while (wss.clients.size > 0 && Date.now() < deadline) {
		await new Promise<void>((resolve) => setTimeout(resolve, 10));
	}
	for (const client of wss.clients) {
		try {
			client.terminate();
		} catch { /* best effort */ }
	}
	await new Promise<void>((resolve) => {
		try {
			wss.close(() => resolve());
		} catch {
			resolve();
		}
	});
}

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
				getMasterL3Store,
				sessionFileFromId,
				onHandlesChanged: (handles) => {
					if ("mcpHub" in handles) mcpHub = handles.mcpHub ?? null;
					if ("lastMcpEnabled" in handles) lastMcpEnabled = handles.lastMcpEnabled;
					if ("ownedWorkerPool" in handles) ownedWorkerPool = handles.ownedWorkerPool ?? null;
				},
			});
			mcpHub = runtime.mcpHub;
			lastMcpEnabled = runtime.lastMcpEnabled;
			ownedWorkerPool = runtime.ownedWorkerPool;
			scheduler = runtime.scheduler;
			agentReady = true;
		})().catch((err) => {
			mcpHub = null;
			ownedWorkerPool = null;
			lastMcpEnabled = undefined;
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
		sessionFileFromId: sessionFileFromIdAsync,
		releaseQueueFromQuestionBlockedTurn,
		runQueueOpWithTimeout,
	};
	const jobsCtx: JobsRouteContext = {
		get jobStore() { return jobStore; },
		get channelRegistry() { return channelRegistry; },
		get checkInStore() { return checkInStore; },
		resolveSessionPath: async (sessionId) => {
			const sessionPath = await sessionFileFromIdAsync(paths.sessionDir, sessionId);
			return sessionPath && await fileExistsAsync(sessionPath) ? sessionPath : null;
		},
		workspaceExists: (workspaceId) => Boolean(workspaceRegistry.getWorkspace(workspaceId)),
		recordJobRunSession: sessionMetaStore.recordJobRunSession,
		abortJobRun: async (sessionId) => {
			const sessionPath = await sessionFileFromIdAsync(paths.sessionDir, sessionId);
			if (!sessionPath || !await fileExistsAsync(sessionPath)) return false;
			return getAgentExecutor().abortJobPromptInSession(sessionPath);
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
		sessionFileFromId: sessionFileFromIdAsync, releaseQueueFromQuestionBlockedTurn, getQueueBlocker,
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
		loopbackOnly, apiToken, webDistDir, logDir: join(dataDir, "log"),
		getReadiness, getDiagnostics, getConfig: () => configStore.get(),
		ensureBootstrapped, ensureAgentReady,
		registerRoutes(app) {
			registerFontRoutes(app);
			registerCommandsRoutes(app);
			registerPresetsRoutes(app, {
				paths, listPresetLibrary: (refresh) => contentHubCatalog.listPresetLibrary(refresh),
			});
			registerMcpRoutes(app, { paths, configStore, scheduleSkillsReload });
			registerSettingsUiRoutes(app, { configStore, buildSafeSettings });
			registerSettingsProviderRoutes(app, { configStore, buildSafeSettings });
			registerSettingsRoutes(app, {
				paths,
				configStore,
				reloadFeishuChannel: channelLifecycle.reloadFeishuChannel,
				reloadChannels: channelLifecycle.reloadChannels,
				scheduleSkillsReload,
				invalidateContentSource: () => {
					contentHubCatalog.invalidate();
					skillRegistry.invalidateLibraryContentCache();
				},
			});
			registerSessionsRoutes(app, {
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
				deleteSessionOperations: (sessionId) => {
					try {
						if (stateDb && !stateDb.isClosed()) {
							stateDb.deleteOperationsForSession(sessionId);
						}
					} catch (err) {
						logger.warn({ err, sessionId }, "[inno-server] failed to delete session operation ledger rows");
					}
				},
				readSessionContextUsage: sessionMetaStore.readSessionContextUsage,
				deleteSessionContextUsage: sessionMetaStore.deleteSessionContextUsage,
				getCurrentModelKey: () => {
					const cfg = configStore.get();
					return cfg.defaultProvider && cfg.defaultModel ? `${cfg.defaultProvider}:${cfg.defaultModel}` : undefined;
				},
				recordCurrentSessionChannel: sessionMetaStore.recordCurrentSessionChannel,
				generateSessionTopic: sessionMetaStore.generateSessionTopic,
				sessionFileFromId: sessionFileFromIdAsync,
				releaseQueueFromQuestionBlockedTurn,
				runQueueOpWithTimeout,
			});
			registerWorkspacesRoutes(app, workspaceRoutes);
			registerPracticeRoutes(app, {
				l2DataDir,
				get workspaceRegistry() { return workspaceRegistry; },
				get terminalManager() { return terminalManager; },
				get runRecordStore() { return runRecordStore; },
			});
			registerLearnerRoutes(app, { paths, completePromptOnce });
			// The stores are created on first authenticated request, after route registration.
			registerCheckInsRoutes(app, {
				get checkInStore() { return checkInStore; },
				get jobStore() { return jobStore; },
			});
			registerChannelsRoutes(app, {
				get channelRegistry() { return channelRegistry; },
				dataDir, configPath: paths.configPath, configStore,
				getDispatcher: channelLifecycle.getDispatcher,
				getBridgeToken: () => configStore.get().bridge?.token,
				reloadFeishuChannel: channelLifecycle.reloadFeishuChannel,
				getWechatChannel: channelLifecycle.getWechatChannel,
				setWechatChannel: channelLifecycle.setWechatChannel,
			});
			registerSearchRoutes(app, {
				dataDir, paths,
				get workspaceRegistry() { return workspaceRegistry; },
			});
			registerJobsRoutes(app, jobsCtx);
			registerPluginsRoutes(app, { paths, configStore, scheduleSkillsReload });
			registerBtwRoutes(app, btwCtx);
			registerChatRoutes(app, chatCtx);
			registerChatStreamRoutes(app, chatCtx);
			registerSkillsRoutes(app, skillsCtx);
			registerWikiRoutes(app, wikiCtx);
		},
	});
	// The adapter defaults to patching global fetch constructors, also used by the Agent SDK.
	const listener = getRequestListener(httpApp.fetch, { overrideGlobalObjects: false });
	const server = createServer((req, res) => {
		const startedAt = performance.now();
		const requestId = randomUUID();
		return runWithLogContext({ requestId }, () => {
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

			return listener(req, res);
		});
	});

	server.headersTimeout = 30_000;
	server.keepAliveTimeout = 65_000;

	const { wss } = attachTerminalWebSocket(server, () => (bootstrapped ? terminalManager : null), { loopbackOnly, apiToken });

	questionBridge.setPersistence(createQuestionBridgePersistence({
		getStateDb: () => stateDb,
		updateSessionQuestionMetadata: sessionMetaStore.updateSessionQuestionMetadata,
	}));

	permissionBridge.setPersistence(createPermissionBridgePersistence(() => stateDb));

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
