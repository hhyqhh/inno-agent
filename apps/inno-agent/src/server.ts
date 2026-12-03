import { warmWordPreviews, stopWordPreviews, closeWordPreviews } from "./office/word-preview.js";
import { killSharedUnoSidecar } from "./office/uno-sidecar.js";
// Register source-map-support so that compiled JS stack traces and
// pino-caller call sites map back to the original TS source locations.
import "source-map-support/register.js";

import { createServer, type IncomingMessage as HttpReq, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { getConfigFileRevision, loadConfig, setDefaultModel, updateConfigAsync, type InnoConfig } from "./config.js";
import { installFetchLogger } from "./utils/fetch-logger.js";
import { applyProviderProxyBypass } from "./utils/proxy-bypass.js";
import { ensureDir, flushAllJsonWrites, getFileRevision, getFileRevisionAsync, hasPendingJsonWrite, readJson, readJsonAsync, readText, scheduleJsonUpdate, updateJsonLockedAsync, writeJson, writeText } from "./storage/file-store.js";
import {
	createNewSession,
	getCurrentSessionId,
	getLoadedSkills,
	getSession,
	getActivePromptToken,
	initSession,
	syncConfig,
	refreshConfiguredProviders,
	switchModel,
	isQueueTaskCancelled,
	reloadResources,
	setPromptEventObserver,
	setWorkspaceCwdResolver,
} from "./agent/pi-runner.js";
import { completePromptOnce, runPromptSerialized, runPromptStreamingInSession, runPromptInSession, abortPromptForTurnToken, abortJobPromptInSession } from "./agent/pi-runner.js";
import { cancelAllDeferredRuns, configureDeferredRuns } from "./scheduler/deferred-runs.js";
import { ChannelRegistry } from "./channels/channel.js";
import type { ChannelStreamEvent } from "./channels/channel.js";
import { FeishuChannel } from "./channels/feishu/feishu-channel.js";
import { PersonalChannelDispatcher } from "./channels/personal-dispatcher.js";
import { BridgeChannel } from "./channels/bridge/bridge-channel.js";
import { WeChatChannel } from "./channels/wechat/wechat-channel.js";
import type { PersonalBridgeChannelConfig } from "./config.js";
import { JobStore } from "./scheduler/job-store.js";
import { createSchedulerTools } from "./scheduler/scheduler-tools.js";
import { CheckInStore } from "./checkins/check-in-store.js";
import { listBundledPresets, listRemotePresets } from "./presets/preset-store.js";
import { seedManagedMcpConfig } from "./mcp/mcp-config-store.js";
import { CronScheduler } from "./scheduler/cron-scheduler.js";
import { HttpError, json } from "./server/http-helpers.js";
import { serveStatic } from "./server/static-serve.js";
import { createRouteDispatcher, requiresAgent } from "./server/route-dispatch.js";
import {
	safeJoinReal,
	slugifySkillName,
} from "./utils/file-helpers.js";
import { extractFrontmatterFields } from "./shared/skill-frontmatter.js";
import {
	ensureSkillDocument,
	importWorkspaceZip as importWorkspaceZipArchive,
	installSkillFromExtractedDir,
	installSkillMarkdown as installSkillMarkdownArchive,
	installSkillZip as installSkillZipArchive,
} from "./server/archive-importer.js";
import { handleChannelsRoutes } from "./server/routes/channels.js";
import { handleJobsRoutes } from "./server/routes/jobs.js";
import { handleCheckInsRoutes } from "./server/routes/checkins.js";
import { handleSettingsRoutes } from "./server/routes/settings.js";
import { handleSkillsRoutes } from "./server/routes/skills.js";
import { capturePluginRuntimeBaseline, handlePluginsRoutes } from "./server/routes/plugins.js";
import { prependLibreOfficeToPath, setConfiguredLibreOfficePath, setManagedLibreOfficeDir } from "./office/engine-locator.js";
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
import { stripUploadedImagesPrefix } from "./server/upload-prefix.js";
import {
	mergeChannels,
	TOPIC_UPGRADE_MESSAGE_THRESHOLD,
	withoutPendingSessionQuestion,
	type SessionChannel,
	type SessionChannelMetadata,
	type SessionMessageSummary,
	type SessionQuestionMetadata,
	type SessionSummary,
	type SessionTopicMetadata,
} from "./shared/session-model.js";
import { logger } from "./logger.js";
import { applyRuntimeEnvironment, isEagerBootEnabled, parseRuntimeArgs, resolveRuntimePaths } from "./runtime.js";
import { createGracefulShutdownHandler, installProcessFallbacks } from "./utils/process-fallback.js";
import { resolveContainedPathAsync } from "./utils/path-safety.js";
import { questionBridge, type PersistedQuestion } from "./agent/question-bridge.js";
import { permissionBridge } from "./agent/permission-bridge.js";
import { streamRegistry } from "./chat/stream-registry.js";
import { DEFAULT_WORKSPACE_ID, WorkspaceRegistry } from "./workspace/workspace-registry.js";
import type { RemoteContentSource } from "./content-source/index.js";
import { ContentHubCatalog } from "./content-source/catalog-service.js";
import { RunRecordStore } from "./terminal/run-record-store.js";
import { writeRunFile } from "./terminal/run-file.js";
import { TerminalSessionManager } from "./terminal/terminal-session-manager.js";
import type { ClientTerminalEvent, ServerTerminalEvent } from "./terminal/terminal-types.js";
import { WebSocketServer, type WebSocket } from "ws";

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

// bodyTimeout: 15 min safety net for LLM provider requests. Provider-level
// timeout (retry.provider.timeoutMs, default 10 min) should fire first; this
// ensures a hung connection can't live longer than 15 minutes even if the
// provider timeout fails to abort.
// headersTimeout: keep undici's 300s default so a provider that never sends
// response headers cannot leave the route waiting indefinitely.
setGlobalDispatcher(new EnvHttpProxyAgent({ bodyTimeout: 900_000, headersTimeout: 300_000 }));
installFetchLogger();

const parsed = parseRuntimeArgs(process.argv.slice(2));
const paths = resolveRuntimePaths(parsed.options);
await applyRuntimeEnvironment(paths, { prepareEnvironment: prependLibreOfficeToPath });

// Port is resolved from CLI / env only — config.json is read lazily.
const port = parsed.options.port
	?? (process.env.INNO_PORT ? Number.parseInt(process.env.INNO_PORT, 10) : undefined)
	?? 3000;

// Config is loaded on first API request, not at startup.
let config!: InnoConfig;
let configRevision = "";
let configMutationChain: Promise<void> = Promise.resolve();

/**
 * Return the authoritative in-memory config, reloading from disk if another
 * process (e.g. CLI or Electron close-behavior fallback) updated config.json.
 */
function getFreshConfig(): InnoConfig {
	const diskRevision = getConfigFileRevision(paths.configPath);
	if (diskRevision !== "missing" && diskRevision !== configRevision) {
		try {
			config = loadConfig(paths.configPath);
			configRevision = diskRevision;
			syncConfig(config);
		} catch (err) {
			logger.warn({ err }, "[inno-server] failed to reload externally modified config.json; keeping cached copy");
		}
	}
	return config;
}

/**
 * Single serialized config writer for the server process. Re-reads the latest
 * on-disk config under a cross-process lock, applies `updater`, atomically
 * writes back with mode 0o600, and keeps both `config` and `configHolder` in sync.
 */
function mutateConfig(
	updater: (current: InnoConfig) => InnoConfig | void | Promise<InnoConfig | void>,
): Promise<InnoConfig> {
	const run = configMutationChain.then(async () => {
		const next = await updateConfigAsync(paths.configPath, updater, config);
		config = next;
		configRevision = getConfigFileRevision(paths.configPath);
		syncConfig(next);
		return next;
	});
	configMutationChain = run.then(() => undefined, () => undefined);
	return run;
}

// ---------------------------------------------------------------------------
// Lazy bootstrap — directories, stores, channels, and agent session are
// deferred until the first meaningful web request (not /health or static files).
// Before that, no INNO_HOME subdirectories or files are created.
// ---------------------------------------------------------------------------

const dataDir = paths.dataDir;
const l2DataDir = paths.l2DataDir;
const skillsDir = paths.skillsDir;
const skillDisplayCopyService = new SkillDisplayCopyService(
	join(dataDir, "skill-display-copy.json"),
	completePromptOnce,
);
const contentHubCatalog = new ContentHubCatalog({
	dataDir,
	paths,
	skillsDir,
	getConfig: () => config,
	listBundledPresets,
	listRemotePresets,
});

// All stateful services are declared with !: — they are guaranteed to be
// initialised before any API handler that uses them runs, because the HTTP
// handler calls ensureBootstrapped() before dispatching.
let jobStore!: JobStore;
let checkInStore!: CheckInStore;
let channelRegistry!: ChannelRegistry;
let workspaceRegistry!: WorkspaceRegistry;
let runRecordStore!: RunRecordStore;
let terminalManager!: TerminalSessionManager;
let feishuChannel: FeishuChannel | null = null;
let wechatChannel: WeChatChannel | null = null;
let dispatcher: PersonalChannelDispatcher | null = null;
let scheduler: CronScheduler | null = null;

let bootstrapped = false;
let bootstrapPromise: Promise<void> | null = null;
let agentReadyPromise: Promise<void> | null = null;
const eagerBoot = isEagerBootEnabled(parsed.options);

/** Convert a raw PI SDK event to a ChannelStreamEvent for channel streaming replies. */
function piEventToChannelStreamEvent(event: any): ChannelStreamEvent | null {
	switch (event.type) {
		case "message_update": {
			const ev = event.assistantMessageEvent;
			if (ev.type === "text_delta") return { type: "text_delta", delta: ev.delta };
			if (ev.type === "thinking_delta") return { type: "thinking_delta", delta: ev.delta };
			if (ev.type === "error") return { type: "error", message: ev.error?.errorMessage || "LLM API error" };
			return null;
		}
		case "message_end": {
			const msg = event.message;
			if (msg && typeof msg === "object" && "stopReason" in msg && msg.stopReason === "error") {
				return { type: "error", message: msg.errorMessage || "The model request failed." };
			}
			return null;
		}
		case "tool_execution_start":
			return { type: "tool_start", toolCallId: event.toolCallId, toolName: event.toolName };
		case "tool_execution_end": {
			const summary = typeof event.result === "string" ? event.result.slice(0, 80) : undefined;
			return { type: "tool_end", toolCallId: event.toolCallId, toolName: event.toolName, isError: event.isError, summary };
		}
		default:
			return null;
	}
}

/**
 * One-shot lazy bootstrap. Idempotent — concurrent requests while the first
 * bootstrap is still in-flight all await the same promise.
 */
async function ensureBootstrapped(): Promise<void> {
	if (bootstrapped) return;
	if (bootstrapPromise) return bootstrapPromise;

	bootstrapPromise = (async () => {
		logger.info("[inno-server] first meaningful request — bootstrapping...");

		// ---- config (loaded lazily, not at process start) ----
		config = loadConfig(paths.configPath);
		configRevision = getConfigFileRevision(paths.configPath);
		capturePluginRuntimeBaseline(config);
		setManagedLibreOfficeDir(getManagedLibreOfficeRoot(dataDir));
		setConfiguredLibreOfficePath(config.plugins?.officeEngine?.path);
		applyProviderProxyBypass(config);

		// First-run MCP template: seeds <configDir>/mcp-adapter.json with a disabled
		// reference server when the file doesn't exist yet. No-op afterwards.
		seedManagedMcpConfig(paths);

		// ---- data directories ----
		ensureDir(paths.learnerDataDir);
		ensureDir(paths.sessionDir);
		ensureDir(paths.jobsDir);
		ensureDir(paths.skillsDir);
		ensureDir(paths.workspaceDir);

		// ---- stores ----
		jobStore = new JobStore(paths.jobsDir, config.scheduler?.timezone);
		jobStore.normalizePersistedJobs();
		checkInStore = new CheckInStore(dataDir, config.scheduler?.timezone, jobStore);

		channelRegistry = new ChannelRegistry(join(dataDir, "channels", "default-targets.json"));

		workspaceRegistry = new WorkspaceRegistry(paths.workspaceDir, dataDir);
		workspaceRegistry.ensureBootstrapped();
		try {
			const sessionFiles = existsSync(paths.sessionDir)
				? readdirSync(paths.sessionDir).filter((f) => f.endsWith(".jsonl"))
				: [];
			workspaceRegistry.migrateUnboundSessions(sessionFiles, DEFAULT_WORKSPACE_ID);
		} catch (err) {
			logger.warn({ err }, "[sessions] unbound-session migration failed");
		}

		runRecordStore = new RunRecordStore(join(dataDir, "runs"));
		terminalManager = new TerminalSessionManager(workspaceRegistry, runRecordStore);

		// Resolve agent cwd per session based on its workspace binding.
		setWorkspaceCwdResolver((sessionPath: string) => {
			const id = basename(sessionPath);
			const workspaceId = workspaceRegistry.getSessionWorkspaceId(id);
			return workspaceRegistry.resolveWorkspaceDir(workspaceId);
		});
		setPromptEventObserver((event, sessionPath) => {
			if (event.type !== "tool_execution_start" && event.type !== "tool_execution_update") return;
			// Progress events normally omit args; the start event is the source of
			// truth in that case, so do not turn a harmless update into an
			// incomplete-tracking warning.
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

		migrateLegacyPiSkills();

		// ---- channels ----
		function migrateReminderChannels(): void {
			const defaultFeishuTarget = channelRegistry.getDefaultTarget("feishu");
			if (!defaultFeishuTarget) return;
			for (const job of jobStore.list()) {
				if (job.taskType !== "push_reminder") continue;
				if (job.channel) continue;
				jobStore.update(job.id, {
					channel: "feishu",
					target: defaultFeishuTarget,
				});
			}
		}

		if (config.feishu?.appId && config.channels?.feishu?.enabled) {
			feishuChannel = new FeishuChannel(config.feishu, dataDir, config.channels.feishu);
			channelRegistry.register(feishuChannel);
		}

		const initialBridgeToken = config.bridge?.token;
		if (initialBridgeToken) {
			const qqConfig = config.channels?.qq as PersonalBridgeChannelConfig | undefined;
			if (qqConfig?.enabled && qqConfig.sidecarBaseUrl) {
				channelRegistry.register(new BridgeChannel("qq", qqConfig.sidecarBaseUrl, initialBridgeToken));
			}
			const wechatConfigBridge = config.channels?.wechat;
			if (wechatConfigBridge?.enabled && "sidecarBaseUrl" in wechatConfigBridge && (wechatConfigBridge as PersonalBridgeChannelConfig).mode === "bridge") {
				channelRegistry.register(new BridgeChannel("wechat", (wechatConfigBridge as PersonalBridgeChannelConfig).sidecarBaseUrl, initialBridgeToken));
			}
		}

		const wechatCfg = config.channels?.wechat;
		if (wechatCfg?.enabled && (!("mode" in wechatCfg) || (wechatCfg as { mode?: string }).mode !== "bridge")) {
			wechatChannel = new WeChatChannel(dataDir, wechatCfg);
			channelRegistry.register(wechatChannel);
		}
		migrateReminderChannels();

		// Passive APIs need stores, not extension/MCP session_start hooks. Publish
		// application readiness before starting the Agent on the next event loop.
		bootstrapped = true;
		logger.info("[inno-server] application bootstrap complete");
		void contentHubCatalog.warm();
		void ensureAgentReady().catch((err) => {
			logger.warn({ err }, "[inno-server] background agent initialization failed");
		});
	})().catch((err) => {
		logger.error({ err }, "[inno-server] application bootstrap failed");
		bootstrapPromise = null;
		throw err;
	});
	return bootstrapPromise;
}

/** Only runtime operations wait here; failed Agent startup leaves data APIs usable. */
function ensureAgentReady(): Promise<void> {
	if (agentReadyPromise) return agentReadyPromise;
	agentReadyPromise = (async () => {
		await new Promise<void>((resolve) => setImmediate(resolve));
		await ensureBootstrapped();
		// ---- agent session ----
		logger.info("[inno-server] initializing agent session...");
		const initialConfig = config;
		await initSession(initialConfig, paths, channelRegistry, {
			sandbox: parsed.options.sandbox,
			extensionDeps: {
				workspaceRegistry,
				runRecordStore,
				extraTools: createSchedulerTools(jobStore, channelRegistry, checkInStore),
				getCurrentSessionId,
				recordChannelInteraction: (channel) => recordCurrentSessionChannel(channel as SessionChannel),
				onSkillsChanged: scheduleSkillsReload,
				persistDefaultModel: async (provider, model) => {
					await mutateConfig((current) => setDefaultModel(current, provider, model));
				},
			},
		});

		// Settings can change while session_start hooks are still pending.
		syncConfig(config);
		if (config !== initialConfig) {
			await refreshConfiguredProviders(config);
			const activeModel = getSession().model;
			if (activeModel?.provider !== config.defaultProvider || activeModel?.id !== config.defaultModel) {
				await switchModel(config.defaultProvider, config.defaultModel);
			}
		}

		// ---- post-init: dispatcher, channels, cron ----
		const channelsDataDir = join(dataDir, "channels");
		ensureDir(channelsDataDir);
		dispatcher = new PersonalChannelDispatcher({
			channelRegistry,
			runPrompt: runPromptSerialized,
			runPromptInSession,
			runPromptStreamingInSession: (sessionPath, prompt, onEvent, images) => {
				return runPromptStreamingInSession(sessionPath, prompt, (piEvent: any) => {
					const channelEvent = piEventToChannelStreamEvent(piEvent);
					if (channelEvent) onEvent(channelEvent);
				}, images);
			},
			createNewSession,
			getCurrentSessionId,
			recordSessionChannel: (ch, sid?) => recordCurrentSessionChannel(ch as SessionChannel, sid, { setOriginIfEmpty: true }),
			maybeAutoGenerateTopic,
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

		if (feishuChannel) {
			feishuChannel.onMessage((msg) => dispatcher!.handle(feishuChannel!, msg));
			feishuChannel.start();

			// Auto-discover default target on first boot if none persisted
			if (!channelRegistry.getDefaultTarget("feishu")) {
				feishuChannel.discoverDefaultTarget().then((target) => {
					if (target) {
						channelRegistry.setDefaultTarget(target);
						logger.info({ chatId: target.chatId }, "[feishu] auto-set default target from chat list");
					}
				}).catch((err) => {
					logger.warn({ err }, "[feishu] initial target discovery failed");
				});
			}
		}
		if (wechatChannel) {
			wechatChannel.onMessage((msg) => dispatcher!.handle(wechatChannel!, msg));
			wechatChannel.start();
		}

		scheduler = new CronScheduler(jobStore, channelRegistry, checkInStore);
		configureDeferredRuns({
			jobStore,
			channelRegistry,
			checkInStore,
			// Deferred auto-execution always runs in a fresh, scheduler-born
			// conversation bound to the job's configured workspace (or default).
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
					recordCurrentSessionChannel("scheduler", id, { setOriginIfEmpty: true });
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
		logger.info({ jobCount: jobStore.list().length }, "[inno-server] jobs loaded");

		logger.info("[inno-server] agent initialization complete");
	})().catch((err) => {
		agentReadyPromise = null; // Retry runtime operations without recreating stores.
		throw err;
	});
	return agentReadyPromise;
}

// ---------------------------------------------------------------------------
// Channel hot-reload
// ---------------------------------------------------------------------------

/**
 * Stop the current Feishu channel (if any) and reinitialize it from the
 * current in-memory config. Called after PUT /api/settings/channels so that
 * new credentials take effect without a server restart.
 */
async function reloadFeishuChannel(): Promise<void> {
	// Tear down existing instance and remove it from the registry so disabling
	// Feishu actually unregisters it from /api/channels and agent tools.
	if (feishuChannel) {
		try { await feishuChannel.stop(); } catch { /* best effort */ }
		feishuChannel = null;
	}
	channelRegistry.unregister("feishu");

	const currentConfig = getFreshConfig();
	// If feishu is now configured and enabled, create a new instance
	if (!currentConfig.feishu?.appId || !currentConfig.channels?.feishu?.enabled) {
		logger.info("[feishu] channel disabled or not configured, skipping reload");
		return;
	}

	feishuChannel = new FeishuChannel(currentConfig.feishu, dataDir, currentConfig.channels.feishu);
	channelRegistry.register(feishuChannel);

	if (dispatcher) {
		feishuChannel.onMessage((msg) => dispatcher!.handle(feishuChannel!, msg));
		feishuChannel.start();
	}
	logger.info("[feishu] channel hot-reloaded with new credentials");

	// Auto-discover default target if none exists yet (fixes first-time setup
	// chicken-and-egg: user had to send FROM Feishu before agent could send TO it)
	if (!channelRegistry.getDefaultTarget("feishu")) {
		const target = await feishuChannel.discoverDefaultTarget();
		if (target) {
			channelRegistry.setDefaultTarget(target);
			logger.info({ chatId: target.chatId }, "[feishu] auto-set default target from chat list");
		}
	}
}

/**
 * Reconcile all channels (Feishu, QQ bridge, WeChat iLink/bridge) against the
 * current config after `PUT /api/settings/channels`.
 */
async function reloadChannels(): Promise<void> {
	await reloadFeishuChannel();

	const currentConfig = getFreshConfig();
	const currentBridgeToken = currentConfig.bridge?.token;

	// Reconcile QQ bridge channel
	channelRegistry.unregister("qq");
	const qqConfig = currentConfig.channels?.qq as PersonalBridgeChannelConfig | undefined;
	if (currentBridgeToken && qqConfig?.enabled && qqConfig.sidecarBaseUrl) {
		channelRegistry.register(new BridgeChannel("qq", qqConfig.sidecarBaseUrl, currentBridgeToken));
	}

	// Reconcile WeChat channel (iLink or bridge)
	if (wechatChannel) {
		try { await wechatChannel.stop(); } catch { /* best effort */ }
		wechatChannel = null;
	}
	channelRegistry.unregister("wechat");

	const wechatCfg = currentConfig.channels?.wechat;
	if (wechatCfg?.enabled) {
		const isBridge = "sidecarBaseUrl" in wechatCfg && (wechatCfg as PersonalBridgeChannelConfig).mode === "bridge";
		if (isBridge) {
			const sidecarBaseUrl = (wechatCfg as PersonalBridgeChannelConfig).sidecarBaseUrl;
			if (currentBridgeToken && sidecarBaseUrl) {
				channelRegistry.register(new BridgeChannel("wechat", sidecarBaseUrl, currentBridgeToken));
			}
		} else {
			wechatChannel = new WeChatChannel(dataDir, wechatCfg);
			channelRegistry.register(wechatChannel);
			if (dispatcher) {
				wechatChannel.onMessage((msg) => dispatcher!.handle(wechatChannel!, msg));
				wechatChannel.start();
			}
		}
	}
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function sessionRevision(filePath: string): string {
	try {
		const stat = statSync(filePath);
		return `${stat.size}:${stat.mtimeMs}`;
	} catch {
		return "missing";
	}
}


// ---------------------------------------------------------------------------
// Static file serving (web/dist/)
// ---------------------------------------------------------------------------

const webDistDir = paths.webDistDir;

// ---------------------------------------------------------------------------
// Local data helpers
// ---------------------------------------------------------------------------

function sessionFileFromId(sessionDir: string, id: string): string | null {
	const fileName = basename(id);
	if (fileName !== id || !fileName.endsWith(".jsonl")) return null;
	return safeJoinReal(sessionDir, fileName);
}

function installSkillZip(fileName: string, data: Buffer, targetRoot: string = skillsDir) {
	return installSkillZipArchive(fileName, data, targetRoot);
}

function installSkillMarkdown(fileName: string, data: Buffer, targetRoot: string = skillsDir) {
	return installSkillMarkdownArchive(fileName, data, targetRoot);
}

function importWorkspaceZip(fileName: string, data: Buffer, name?: string) {
	return importWorkspaceZipArchive(workspaceRegistry, fileName, data, name);
}

// ---------------------------------------------------------------------------
// Remote content hub (skill library + preset workspaces)
//
// Backed by a RemoteContentSource (GitHub repo by default, or a self-hosted
// bundle service). The source is created lazily from config.contentHub and
// recreated whenever the hub config changes, so settings edits take effect
// without a restart.
// ---------------------------------------------------------------------------
/** Get (or rebuild) the content source for the current config.contentHub. */
function getContentSource(): RemoteContentSource {
	return contentHubCatalog.getSource();
}

/** Drop the source so the next call rebuilds it (and its cache) from config. */
function invalidateContentSource(): void {
	contentHubCatalog.invalidate();
}

function listSkillLibrary(forceRefresh = false) {
	return contentHubCatalog.listSkillLibrary(forceRefresh);
}

function listPresetLibrary(forceRefresh = false) {
	return contentHubCatalog.listPresetLibrary(forceRefresh);
}

/**
 * Import a skill from the remote library into the global skills directory.
 * Downloads the item's files into a temp dir, then installs through the same
 * path as a zip upload (validates SKILL.md, normalizes frontmatter).
 */
const librarySkillContentCache = new Map<string, string>();

async function getSkillLibraryContent(skillName: string): Promise<string> {
	const cached = librarySkillContentCache.get(skillName);
	if (cached !== undefined) return cached;
	const source = getContentSource();
	const tempRoot = join(tmpdir(), `inno-libskill-preview-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	const extractDir = join(tempRoot, "extract");
	await mkdir(extractDir, { recursive: true });
	try {
		await source.downloadItem("skills", skillName, extractDir);
		const content = await readFile(join(extractDir, "SKILL.md"), "utf-8");
		librarySkillContentCache.set(skillName, content);
		return content;
	} finally {
		await rm(tempRoot, { recursive: true, force: true });
	}
}

async function importSkillFromLibrary(skillName: string): Promise<{ name: string; filePath: string }> {
	const source = getContentSource();
	const tempRoot = join(tmpdir(), `inno-libskill-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	const extractDir = join(tempRoot, "extract");
	await mkdir(extractDir, { recursive: true });
	try {
		await source.downloadItem("skills", skillName, extractDir);
		return await installSkillFromExtractedDir(extractDir, slugifySkillName(skillName), skillsDir);
	} finally {
		await rm(tempRoot, { recursive: true, force: true });
	}
}

function migrateLegacyPiSkills(): void {
	const legacySkillsDir = join(paths.workspaceDir, ".pi", "skills");
	if (!existsSync(legacySkillsDir)) return;
	ensureDir(skillsDir);
	for (const entry of readdirSync(legacySkillsDir, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const legacySkillDir = join(legacySkillsDir, entry.name);
		const legacySkillFile = join(legacySkillDir, "SKILL.md");
		if (!existsSync(legacySkillFile)) continue;
		const content = readText(legacySkillFile);
		const skill = ensureSkillDocument(content, entry.name);
		const targetDir = join(skillsDir, skill.name);
		if (!existsSync(targetDir)) {
			ensureDir(targetDir);
			cpSync(legacySkillDir, targetDir, { recursive: true });
			writeText(join(targetDir, "SKILL.md"), skill.content);
		}
	}
}

interface SkillRegistry {
	disabled: string[];
}

function skillRegistryPath(): string {
	return join(paths.configDir, "skills.json");
}

function readSkillRegistry(): SkillRegistry {
	const registry = readJson<Partial<SkillRegistry>>(skillRegistryPath(), {});
	return {
		disabled: Array.isArray(registry.disabled)
			? registry.disabled.filter((item): item is string => typeof item === "string")
			: [],
	};
}

function writeSkillRegistry(registry: SkillRegistry): void {
	ensureDir(paths.configDir);
	writeJson(skillRegistryPath(), registry);
}

function disabledSkillNames(): Set<string> {
	return new Set(readSkillRegistry().disabled);
}

function setSkillEnabled(name: string, enabled: boolean): void {
	const registry = readSkillRegistry();
	const disabled = new Set(registry.disabled);
	if (enabled) {
		disabled.delete(name);
	} else {
		disabled.add(name);
	}
	writeSkillRegistry({ disabled: Array.from(disabled).sort() });
	writeDisabledSkillsIgnoreFile(disabled);
}

function writeDisabledSkillsIgnoreFile(disabled: Set<string>): void {
	const lines = Array.from(disabled)
		.sort()
		.map((name) => `${name}/`);
	writeText(join(skillsDir, ".ignore"), lines.length > 0 ? `${lines.join("\n")}\n` : "");
}

function listProjectSkills(): unknown[] {
	ensureDir(skillsDir);
	const disabled = disabledSkillNames();
	const loaded = getLoadedSkills();
	const loadedByPath = new Map(loaded.skills.map((skill) => [resolve(skill.filePath), skill]));
	const diagnosticsByPath = new Map<string, string[]>();
	for (const diagnostic of loaded.diagnostics) {
		if (!diagnostic.path) continue;
		const diagnosticPath = resolve(diagnostic.path);
		const list = diagnosticsByPath.get(diagnosticPath) ?? [];
		list.push(diagnostic.message);
		diagnosticsByPath.set(diagnosticPath, list);
	}

	return readdirSync(skillsDir, { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.map((entry) => {
			const name = entry.name;
			const filePath = join(skillsDir, name, "SKILL.md");
			const content = existsSync(filePath) ? readText(filePath) : "";
			const stat = existsSync(filePath) ? statSync(filePath) : statSync(join(skillsDir, name));
			const loadedSkill = loadedByPath.get(resolve(filePath));
			const fields = extractFrontmatterFields(content);
			return {
				name,
				description: fields.description,
				category: fields.category || undefined,
				enabled: !disabled.has(name),
				loaded: Boolean(loadedSkill),
				filePath: relative(paths.workspaceDir, filePath),
				size: existsSync(filePath) ? stat.size : 0,
				updatedAt: stat.mtime.toISOString(),
				diagnostics: diagnosticsByPath.get(resolve(filePath)) ?? [],
			};
		})
		.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Refresh the agent's in-memory skills in the background.
 *
 * Skill listings (`listProjectSkills`) read from disk, so callers can respond
 * immediately without waiting for the agent runtime to reload. Awaiting the
 * reload inside a request handler could block the HTTP response indefinitely
 * (the reload is serialized behind the agent prompt queue), which left the
 * upload UI stuck on "uploading". Fire-and-forget keeps the request snappy.
 */
function scheduleSkillsReload(): void {
	void ensureAgentReady().then(() => reloadResources()).catch((err) => {
		logger.warn({ err }, "[inno-server] skills reload failed");
	});
}

function sessionTopicMetadataPath(): string {
	return join(dataDir, "sessions", "meta.json");
}

let topicMetadataCache: SessionTopicMetadata | null = null;
let topicMetadataRevision = "";

function readSessionTopicMetadata(): SessionTopicMetadata {
	const path = sessionTopicMetadataPath();
	const diskRev = getFileRevision(path);
	if (topicMetadataCache === null || (!hasPendingJsonWrite(path) && diskRev !== topicMetadataRevision)) {
		topicMetadataCache = readJson<SessionTopicMetadata>(path, {});
		topicMetadataRevision = diskRev;
	}
	return topicMetadataCache;
}

function writeSessionTopic(id: string, topic: string, generated = false, extra?: { upgraded?: boolean }): void {
	const path = sessionTopicMetadataPath();
	const entry = { topic, generated, updatedAt: new Date().toISOString(), ...(extra?.upgraded ? { upgraded: true } : {}) };
	const metadata = { ...readSessionTopicMetadata(), [id]: entry };
	topicMetadataCache = metadata;
	// Merge onto latest on-disk meta.json before persisting so concurrent
	// server instances cannot overwrite each other's session topics.
	void scheduleJsonUpdate<SessionTopicMetadata>(
		path,
		{},
		(disk) => ({ ...disk, [id]: entry }),
		(merged) => {
			topicMetadataCache = merged;
			topicMetadataRevision = getFileRevision(path);
		},
	);
}

function deleteSessionTopic(id: string): void {
	const path = sessionTopicMetadataPath();
	const metadata = readSessionTopicMetadata();
	if (id in metadata) {
		const next = { ...metadata };
		delete next[id];
		topicMetadataCache = next;
	}
	void scheduleJsonUpdate<SessionTopicMetadata>(
		path,
		{},
		(disk) => {
			if (!(id in disk)) return disk;
			const next = { ...disk };
			delete next[id];
			return next;
		},
		(merged) => {
			topicMetadataCache = merged;
			topicMetadataRevision = getFileRevision(path);
		},
	);
}

function parseSessionFile(filePath: string): ParsedSession | null {
	try {
		return parseSessionContent(filePath, readText(filePath), statSync(filePath).mtime.toISOString(),
			(messages) => mergeSessionAgentCommands(dataDir, basename(filePath), messages));
	} catch {
		return null;
	}
}

function sessionChannelMetadataPath(): string {
	return join(dataDir, "sessions", "channels.json");
}

// --- Pending question persistence (survives process restart) ---
async function sessionQuestionMetadataPath(): Promise<string> {
	const path = await resolveContainedPathAsync(dataDir, "sessions/questions.json");
	if (!path) throw new Error("Invalid session questionnaire metadata path");
	return path;
}

/** HTTP handlers and the live bridge must use the same serialized writer so
 *  a cancellation cannot overwrite a concurrently parked question. */
let questionMetadataCache: SessionQuestionMetadata | null = null;
let questionMetadataRevision = "";
let questionMetadataWrites: Promise<void> = Promise.resolve();

function normalizeQuestionMetadata(
	stored: Record<string, SessionQuestionMetadata[string] | PersistedQuestion>,
): SessionQuestionMetadata {
	return Object.fromEntries(Object.entries(stored).map(([id, question]) => [
		id, "questionId" in question ? { pending: question } : question,
	]));
}

async function loadSessionQuestionMetadata(): Promise<SessionQuestionMetadata> {
	const path = await sessionQuestionMetadataPath();
	const diskRev = await getFileRevisionAsync(path);
	if (questionMetadataCache !== null && diskRev === questionMetadataRevision) {
		return questionMetadataCache;
	}
	const stored = await readJsonAsync<Record<string, SessionQuestionMetadata[string] | PersistedQuestion>>(path, {});
	const normalized = normalizeQuestionMetadata(stored);
	questionMetadataCache = normalized;
	questionMetadataRevision = diskRev;
	return normalized;
}

function readSessionQuestionMetadata(): Promise<SessionQuestionMetadata> {
	return questionMetadataWrites.then(loadSessionQuestionMetadata);
}

function updateSessionQuestionMetadata(update: (metadata: SessionQuestionMetadata) => SessionQuestionMetadata): Promise<void> {
	const write = questionMetadataWrites.then(async () => {
		const path = await sessionQuestionMetadataPath();
		const saved = await updateJsonLockedAsync<Record<string, SessionQuestionMetadata[string] | PersistedQuestion>>(
			path,
			{},
			(disk) => {
				const current = normalizeQuestionMetadata(disk);
				return update(current);
			},
		);
		questionMetadataCache = normalizeQuestionMetadata(saved);
		questionMetadataRevision = await getFileRevisionAsync(path);
	});
	questionMetadataWrites = write.catch(() => {});
	return write;
}

let channelMetadataCache: SessionChannelMetadata | null = null;
let channelMetadataRevision = "";

function readSessionChannelMetadata(): SessionChannelMetadata {
	const path = sessionChannelMetadataPath();
	const diskRev = getFileRevision(path);
	if (channelMetadataCache === null || (!hasPendingJsonWrite(path) && diskRev !== channelMetadataRevision)) {
		channelMetadataCache = readJson<SessionChannelMetadata>(path, {});
		channelMetadataRevision = diskRev;
	}
	return channelMetadataCache;
}

function deleteSessionChannel(id: string): void {
	const path = sessionChannelMetadataPath();
	const metadata = readSessionChannelMetadata();
	if (id in metadata) {
		const next = { ...metadata };
		delete next[id];
		channelMetadataCache = next;
	}
	void scheduleJsonUpdate<SessionChannelMetadata>(
		path,
		{},
		(disk) => {
			if (!(id in disk)) return disk;
			const next = { ...disk };
			delete next[id];
			return next;
		},
		(merged) => {
			channelMetadataCache = merged;
			channelMetadataRevision = getFileRevision(path);
		},
	);
}

function recordCurrentSessionChannel(
	channel: SessionChannel,
	explicitSessionId?: string,
	options?: { setOriginIfEmpty?: boolean },
): void {
	const id = explicitSessionId || (() => {
		const sessionFile = getSession().sessionFile;
		return sessionFile ? basename(sessionFile) : "";
	})();
	if (!id) return;
	const path = sessionChannelMetadataPath();
	const updatedAt = new Date().toISOString();
	const mergeEntry = (prev: SessionChannelMetadata[string] | undefined) => ({
		channels: mergeChannels(prev?.channels ?? [], [channel]),
		// origin is the immutable birthplace of the session: set once and never
		// overwritten. Interaction tagging (e.g. a web session pushing a file to
		// feishu) must NOT change origin, so it omits setOriginIfEmpty.
		origin: prev?.origin ?? (options?.setOriginIfEmpty ? channel : undefined),
		updatedAt,
	});
	const metadata = { ...readSessionChannelMetadata() };
	metadata[id] = mergeEntry(metadata[id]);
	channelMetadataCache = metadata;
	// Merge onto latest on-disk channels.json before persisting so a stale
	// in-memory cache (e.g. from another server process) cannot wipe newer
	// session origins and cause them to fall back to "cli".
	void scheduleJsonUpdate<SessionChannelMetadata>(
		path,
		{},
		(disk) => ({ ...disk, [id]: mergeEntry(disk[id]) }),
		(merged) => {
			channelMetadataCache = merged;
			channelMetadataRevision = getFileRevision(path);
		},
	);
}

/**
 * A manual "run now" job always happens in a conversation created for it, so
 * the session's birthplace IS the scheduler. Override the "web" origin that
 * POST /api/sessions stamped at creation time so the sidebar can badge it.
 */
function recordJobRunSession(sessionId: string): void {
	if (!sessionId) return;
	const path = sessionChannelMetadataPath();
	const updatedAt = new Date().toISOString();
	const mergeEntry = (prev: SessionChannelMetadata[string] | undefined) => ({
		channels: mergeChannels(prev?.channels ?? [], ["scheduler"]),
		origin: "scheduler" as SessionChannel,
		updatedAt,
	});
	const metadata = { ...readSessionChannelMetadata() };
	metadata[sessionId] = mergeEntry(metadata[sessionId]);
	channelMetadataCache = metadata;
	void scheduleJsonUpdate<SessionChannelMetadata>(
		path,
		{},
		(disk) => ({ ...disk, [sessionId]: mergeEntry(disk[sessionId]) }),
		(merged) => {
			channelMetadataCache = merged;
			channelMetadataRevision = getFileRevision(path);
		},
	);
}

function cleanGeneratedTopic(raw: string): string {
	return raw
		.replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, "")
		.replace(/^标题[:：]\s*/i, "")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 32);
}

/** Strip machine-injected prefixes (e.g. the image-upload hint prepended to
 *  user prompts) so titles reflect the user's actual words. */
function stripInjectedPrefix(content: string): string {
	return stripUploadedImagesPrefix(content);
}

function fallbackTopicFromMessages(messages: SessionMessageSummary[], summary: SessionSummary): string {
	const source = stripInjectedPrefix(messages.find((message) => message.role === "user")?.content || "") || summary.preview || summary.name;
	const cleaned = source.replace(/\s+/g, " ").trim();
	return cleaned ? (cleaned.length > 28 ? `${cleaned.slice(0, 28)}...` : cleaned) : "New conversation";
}

/** Build the dialogue excerpt for topic generation: first 2 + last 4 usable
 *  messages (the opening states the goal, the tail captures where the
 *  conversation actually went), consecutive duplicates dropped (scheduler
 *  nudges repeat), machine prefixes stripped, ~2400 chars. */
function buildTopicExcerpt(messages: SessionMessageSummary[]): string {
	const usable = messages
		.map((message) => ({
			role: message.role,
			content: stripInjectedPrefix(message.content).replace(/\s+/g, " ").trim(),
		}))
		.filter((message) => message.content)
		.filter((message, index, all) => index === 0 || message.content !== all[index - 1].content);
	const picked = usable.length <= 6 ? usable : [...usable.slice(0, 2), ...usable.slice(-4)];
	return picked
		.map((message) => `${message.role === "user" ? "用户" : "助手"}: ${message.content}`)
		.join("\n")
		.slice(0, 2400);
}

async function generateSessionTopic(summary: SessionSummary, messages: SessionMessageSummary[]): Promise<string> {
	const excerpt = buildTopicExcerpt(messages);

	if (!excerpt) return fallbackTopicFromMessages(messages, summary);

	const prompt = `请用一句简短的中文短语概括下面学习对话中用户的学习目标或任务。
要求：
- 只输出标题本身，不要解释
- 8 到 16 个中文字符
- 聚焦用户想学的内容或要做的任务，忽略寒暄、客套话和系统提示
- 不要使用引号、句号或冒号

示例一：
对话：
用户: 你好
助手: 你好！今天想学点什么？
用户: 我一直搞不清贝叶斯定理，能举个生活中的例子讲讲吗
标题：贝叶斯定理入门

示例二：
对话：
用户: 帮我把这份教案改成 45 分钟公开课的版本
助手: 好的，我先看看教案的结构……
标题：教案改编公开课版

对话：
${excerpt}
标题：`;

	try {
		// A title is throwaway metadata: run it at the model's lowest thinking
		// level so a reasoning model cannot spend the budget on a thinking block.
		// 1024 tokens still leave room for models that cannot turn thinking off.
		const generated = cleanGeneratedTopic(await completePromptOnce(prompt, 1024, 20_000, "lowest"));
		return generated || fallbackTopicFromMessages(messages, summary);
	} catch (err) {
		return fallbackTopicFromMessages(messages, summary);
	}
}

/**
 * Auto-generate a topic for a session if it doesn't already have one.
 * Runs asynchronously — fire and forget.
 *
 * Two passes, both guarded by `_pendingAutoTopics`:
 * 1. First pass: no topic recorded yet and ≥2 messages (the first exchange).
 *    Ask the model for a useful title as soon as the first reply is available;
 *    fall back to the user's first-message preview if generation fails.
 * 2. Upgrade pass: the existing preview is auto-generated (never a manual
 *    rename), hasn't been upgraded yet, and the conversation has grown to
 *    TOPIC_UPGRADE_MESSAGE_THRESHOLD messages — generate a richer summary
 *    once there is enough context.
 */
const _pendingAutoTopics = new Set<string>();

function maybeAutoGenerateTopic(sessionId: string): void {
	if (!sessionId || _pendingAutoTopics.has(sessionId)) return;
	const existing = readSessionTopicMetadata()[sessionId];
	if (existing && (!existing.generated || existing.upgraded)) return;

	const sessionPath = sessionFileFromId(join(dataDir, "sessions"), sessionId);
	if (!sessionPath) return;

	_pendingAutoTopics.add(sessionId);
	void (async () => {
		try {
			const parsed = await parseSessionFileAsync(dataDir, sessionPath);
			if (!parsed || parsed.messages.length < 2) return;
			if (existing && parsed.messages.length < TOPIC_UPGRADE_MESSAGE_THRESHOLD) return;
			const topic = await generateSessionTopic(parsed.summary, parsed.messages);
			writeSessionTopic(sessionId, topic, true, existing ? { upgraded: true } : undefined);
			logger.info(`[auto-topic] ${sessionId} → ${topic}${existing ? " (upgraded)" : ""}`);
		} catch (err) {
			logger.warn({ err }, `auto-topic generation failed for ${sessionId}`);
		} finally {
			_pendingAutoTopics.delete(sessionId);
		}
	})();
}

// ---------------------------------------------------------------------------
// HTTP Server
// ---------------------------------------------------------------------------

/**
 * The prompt currently holding the shared serial queue, if any. Only prompts
 * hold queue slots for a meaningful duration; switch/create are instant.
 */
function getQueueBlocker(): { sessionId: string; turnId: string; questionPending: boolean } | null {
	const token = getActivePromptToken();
	if (!token) return null;
	const state = streamRegistry.getByTurn(token);
	if (!state || (state.status !== "queued" && state.status !== "running")) return null;
	const pending = questionBridge.pendingInfo();
	const pendingPermission = permissionBridge.pendingInfo();
	return {
		sessionId: state.sessionId,
		turnId: state.turnId,
		// A permission card parks the agent loop exactly like a question card.
		questionPending: pending?.turnId === state.turnId || pendingPermission?.turnId === state.turnId,
	};
}

/**
 * Session-retention policy (issue #124): a turn parked on a question card can
 * never progress without the user, yet it holds the shared prompt queue for
 * up to the 30-minute question timeout — blocking every session switch /
 * creation behind it. Navigating to a DIFFERENT session implicitly abandons
 * the card, so abort that turn to release the queue. Turns that are actively
 * generating are left alone (they end on their own; the user can still stop
 * them explicitly via the scoped abort endpoint).
 *
 * Mirrors the scoped abort route: cancel the registry state, resolve the
 * parked question (session.abort() alone cannot wake it), then abort.
 */
function releaseQueueFromQuestionBlockedTurn(targetSessionId: string): void {
	const blocker = getQueueBlocker();
	if (!blocker || !blocker.questionPending || blocker.sessionId === targetSessionId) return;
	const state = streamRegistry.getByTurn(blocker.turnId);
	if (!state) return;
	logger.info({ blockedSession: blocker.sessionId, turnId: blocker.turnId, targetSessionId }, "auto-aborting question-blocked turn to release the prompt queue");
	streamRegistry.requestCancel(state);
	questionBridge.unbindTurn({ sessionId: state.sessionId, turnId: state.turnId, reason: "switched_away" });
	permissionBridge.unbindTurn({ sessionId: state.sessionId, turnId: state.turnId, reason: "switched_away" });
	if (state.status === "running") void abortPromptForTurnToken(state.turnId);
}

/**
 * Run an enqueue-backed operation with a hard wait bound. If the queue is
 * held by a long turn the caller gets a 409 with blocker details instead of
 * hanging for minutes; a client disconnect cancels the still-queued task so
 * it never executes out from under a user who already gave up.
 */
async function runQueueOpWithTimeout<T>(
	_req: HttpReq,
	res: ServerResponse,
	op: (signal: AbortSignal) => Promise<T>,
	timeoutMs = 8_000,
): Promise<T | null> {
	const aborter = new AbortController();
	// res "close" with the response unfinished = the client went away. (req
	// "close" is unusable here: it fires as soon as the request body is fully
	// received, long before we answer.)
	res.on("close", () => { if (!res.writableFinished) aborter.abort(); });
	const timer = setTimeout(() => aborter.abort(), timeoutMs);
	try {
		return await op(aborter.signal);
	} catch (err) {
		if (isQueueTaskCancelled(err)) {
			if (!res.writableFinished && !res.destroyed) {
				json(res, 409, { error: "session_busy", blocking: getQueueBlocker() ?? undefined });
			}
			return null;
		}
		throw err;
	} finally {
		clearTimeout(timer);
	}
}

const { dispatch: dispatchRoutes } = createRouteDispatcher({
	// --- Check-ins API ---
	checkins: (req, res, method, url) => handleCheckInsRoutes(req, res, method, url, { checkInStore, jobStore }),

	// --- Jobs CRUD (extracted to server/routes/jobs.ts) ---
	jobs: (req, res, method, url) => handleJobsRoutes(req, res, method, url, {
		jobStore,
		channelRegistry,
		checkInStore,
		resolveSessionPath: (sessionId) => {
			const sessionPath = sessionFileFromId(paths.sessionDir, sessionId);
			return sessionPath && existsSync(sessionPath) ? sessionPath : null;
		},
		workspaceExists: (workspaceId) => Boolean(workspaceRegistry.getWorkspace(workspaceId)),
		recordJobRunSession,
		abortJobRun: async (sessionId) => {
			const sessionPath = sessionFileFromId(paths.sessionDir, sessionId);
			if (!sessionPath || !existsSync(sessionPath)) return false;
			return abortJobPromptInSession(sessionPath);
		},
	}),

	// --- Channels + bridge (extracted to server/routes/channels.ts) ---
	channels: (req, res, method, url) => handleChannelsRoutes(req, res, method, url, {
		channelRegistry,
		dataDir,
		configPath: paths.configPath,
		getConfig: getFreshConfig,
		setConfig: (next) => { config = next; configRevision = getConfigFileRevision(paths.configPath); syncConfig(next); },
		mutateConfig,
		getDispatcher: () => dispatcher,
		getBridgeToken: () => getFreshConfig().bridge?.token,
		reloadFeishuChannel,
		getWechatChannel: () => wechatChannel,
		setWechatChannel: (channel) => { wechatChannel = channel; },
	}),

	// --- Skills API ---
	skills: (req, res, method, url) => handleSkillsRoutes(req, res, method, url, {
		skillsDir,
		scheduleSkillsReload,
		listProjectSkills,
		setSkillEnabled,
		installSkillZip,
		installSkillMarkdown,
		listSkillLibrary,
		getSkillLibraryContent,
		importSkillFromLibrary,
		polishSkills: (items) => skillDisplayCopyService.getCopies(items),
	}),

	// --- Sessions API (extracted to server/routes/sessions.ts) ---
	sessions: (req, res, method, url) => handleSessionsRoutes(req, res, method, url, {
		workspaceRegistry, dataDir, paths, getContentSource,
		getCachedPresetAvailability: (presetId) => contentHubCatalog.getCachedPresetAvailability(presetId),
		parseSessionFile,
		parseSessionFileAsync: (filePath) => parseSessionFileAsync(dataDir, filePath),
		parseSessionSummaryAsync: (filePath) => parseSessionSummaryCachedAsync(dataDir, filePath),
		sessionRevision,
		sessionRevisionAsync,
		readSessionChannelMetadata, sessionChannelMetadataPath, deleteSessionChannel,
		readSessionTopicMetadata, sessionTopicMetadataPath, writeSessionTopic, deleteSessionTopic,
		readSessionQuestionMetadata, updateSessionQuestionMetadata,
		recordCurrentSessionChannel, generateSessionTopic,
		sessionFileFromId, releaseQueueFromQuestionBlockedTurn, runQueueOpWithTimeout,
	}),

	// --- Unified local search API ---
	search: (req, res, method, url) => handleSearchRoutes(req, res, method, url, {
		dataDir, paths, workspaceRegistry,
	}),

	// --- Wiki + L2 raw upload API (extracted to server/routes/wiki.ts) ---
	wiki: (req, res, method, url) => handleWikiRoutes(req, res, method, url, { l2DataDir }),

	// --- Learner profile API (extracted to server/routes/learner.ts) ---
	learner: (req, res, method, url) => handleLearnerRoutes(req, res, method, url, { paths, completePromptOnce }),

	// --- Workspace API + registry + session binding (extracted to server/routes/workspaces.ts) ---
	workspaces: (req, res, method, url) => handleWorkspacesRoutes(req, res, method, url, {
		workspaceRegistry, dataDir, paths,
		installSkillZip, installSkillMarkdown, scheduleSkillsReload, importWorkspaceZip, listSkillLibrary,
		sessionFileFromId,
		releaseQueueFromQuestionBlockedTurn, runQueueOpWithTimeout,
	}),

	// --- Presets API (extracted to server/routes/presets.ts) ---
	presets: (req, res, method, url) => handlePresetsRoutes(req, res, method, url, { paths, listPresetLibrary }),

	// --- Terminal sessions + Runs (extracted to server/routes/practice.ts) ---
	practice: (req, res, method, url) => handlePracticeRoutes(req, res, method, url, {
		workspaceRegistry, l2DataDir, terminalManager, runRecordStore,
	}),

	// --- Plugins API (extracted to server/routes/plugins.ts) ---
	plugins: (req, res, method, url) => handlePluginsRoutes(req, res, method, url, {
		paths,
		getConfig: getFreshConfig,
		setConfig: (next) => { config = next; configRevision = getConfigFileRevision(paths.configPath); syncConfig(next); },
		mutateConfig,
		scheduleSkillsReload,
	}),

	// --- Settings + MCP API (extracted to server/routes/settings.ts) ---
	settings: (req, res, method, url) => handleSettingsRoutes(req, res, method, url, {
		paths,
		getConfig: getFreshConfig,
		setConfig: (next) => { config = next; configRevision = getConfigFileRevision(paths.configPath); syncConfig(next); },
		mutateConfig,
		reloadFeishuChannel,
		reloadChannels,
		scheduleSkillsReload,
		invalidateContentSource,
	}),

	// --- Slash commands API (extracted to server/routes/commands.ts) ---
	commands: (req, res, method, url) => handleCommandsRoutes(req, res, method, url),

	// --- Btw side-question API (extracted to server/routes/btw.ts) ---
	btw: (req, res, method, url) => handleBtwRoutes(req, res, method, url, {
		dataDir, paths, workspaceRegistry, sessionFileFromId, parseSessionFile,
	}),

	// --- Chat API (extracted to server/routes/chat.ts) ---
	chat: (req, res, method, url) => handleChatRoutes(req, res, method, url, {
		workspaceRegistry, dataDir, paths,
		sessionFileFromId, releaseQueueFromQuestionBlockedTurn, getQueueBlocker,
		updateSessionQuestionMetadata,
		recordCurrentSessionChannel, maybeAutoGenerateTopic,
		parseSessionFile,
		parseSessionFileAsync: (filePath) => parseSessionFileAsync(dataDir, filePath),
		parseSessionSummaryAsync: (filePath) => parseSessionSummaryCachedAsync(dataDir, filePath),
		sessionRevision,
		sessionRevisionAsync,
	}),
});

const requestIdSymbol = Symbol("requestId");
const server = createServer(async (req, response) => {
	const startedAt = performance.now();
	const requestId = randomUUID();
	const res = Object.assign(response, { [requestIdSymbol]: requestId });
	res.setHeader("x-request-id", requestId);
	const url = req.url ?? "/";
	const method = req.method ?? "GET";
	const path = url.split("?", 1)[0];
	const logLevel = path.startsWith("/api/") && path !== "/api/health" ? "info" : "debug";

	// Defensive only: response stream errors must have a listener.
	res.once("error", (err) => logger.debug({ err, requestId }, "HTTP response stream error"));
	let accessLogged = false;
	const logAccess = () => {
		// Normal responses emit close after finish; disconnected SSE may only emit close.
		if (accessLogged) return;
		accessLogged = true;
		logger[logLevel]({
			method,
			path,
			statusCode: res.statusCode,
			durationMs: Math.round(performance.now() - startedAt),
			requestId,
			outcome: res.writableFinished ? "finished" : "disconnected",
		}, "HTTP request");
	};
	res.once("finish", logAccess);
	res.once("close", logAccess);

	try {
		// --- Health check (no bootstrap needed) ---
		if (method === "GET" && (url === "/health" || url === "/api/health")) {
			json(res, 200, { status: "ok" });
			return;
		}

		// --- Lazy bootstrap on first API request ---
		// Data APIs only need application stores. Agent hooks must not block
		// history, file previews, settings, search, or terminal access.
		// Static files and SPA fallback skip this so no directories are
		// created until the user actually interacts with the web UI.
		if (url.startsWith("/api/")) {
			await ensureBootstrapped();
			if (requiresAgent(method, url)) await ensureAgentReady();
			if (res.destroyed) return;
		}

		if (await dispatchRoutes(req, res, method, url)) return;

		// --- Static files / SPA fallback ---
		if (method === "GET" || method === "HEAD") {
			const urlPath = decodeURIComponent(url.split("?")[0]);
			const staticPath = safeJoinReal(webDistDir, urlPath.replace(/^\/+/, ""));
			const sendBody = method === "GET";
			// Try exact file in web/dist
			if (staticPath && await serveStatic(req, res, staticPath, sendBody, webDistDir)) return;
			// Never route an asset miss through the SPA fallback. Returning
			// index.html with a 200 status for a stale hashed JS/CSS URL makes the
			// browser report an opaque dynamic-import failure instead of exposing
			// the real missing asset and prevents a panel retry from recovering.
			const isAssetRequest = urlPath === "/assets" || urlPath.startsWith("/assets/");
			// SPA fallback: serve index.html for non-API, non-asset paths only. An
			// unmatched /api/* route must fall through to the JSON 404 — returning
			// HTML with a 200 status breaks API client error handling.
			if (!isAssetRequest && urlPath !== "/api" && !urlPath.startsWith("/api/") && await serveStatic(req, res, join(webDistDir, "index.html"), sendBody, webDistDir)) return;
		}

		// --- 404 ---
		json(res, 404, { error: "Not found" });
	} catch (err) {
		logger.error({ err, requestId }, "unhandled error in HTTP handler");
		// SSE/streaming responses have already sent headers — calling json()
		// here would throw ERR_HTTP_HEADERS_SENT from inside this catch block
		// and kill the process. The only safe move is to end the stream.
		if (res.headersSent) {
			try { res.end(); } catch { /* best effort */ }
			return;
		}
		// readBody failures carry a client-facing status (400/413); anything
		// else is an internal error and must not leak details.
		if (err instanceof HttpError) {
			if (err.statusCode === 413) {
				// The oversized body was never consumed, so this connection is
				// unsafe for keep-alive — Node closes it after the response.
				res.setHeader("Connection", "close");
			}
			json(res, err.statusCode, { error: err.message });
			return;
		}
		json(res, 500, { error: "Internal server error" });
	}
});

// ---------------------------------------------------------------------------
// Terminal WebSocket setup (the bindTerminalWs helper references the lazy
// terminalManager, but the upgrade handler only fires AFTER the first successful
// bootstrap — terminal WebSocket connections can't happen before then).
// ---------------------------------------------------------------------------

const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
	const url = req.url ?? "";
		if (!bootstrapped) { socket.destroy(); return; }
	const m = /^\/api\/terminal\/sessions\/([^/?]+)\/ws$/.exec(url.split("?")[0]);
	if (!m) {
		socket.destroy();
		return;
	}
	const terminalId = decodeURIComponent(m[1]);
	const ts = terminalManager.get(terminalId);
	if (!ts) {
		socket.destroy();
		return;
	}
	wss.handleUpgrade(req, socket, head, (ws) => {
		bindTerminalWs(ws, terminalId);
	});
});

function sendTerminal(ws: WebSocket, event: ServerTerminalEvent): void {
	if (ws.readyState === ws.OPEN) {
		ws.send(JSON.stringify(event));
	}
}

function bindTerminalWs(ws: WebSocket, terminalId: string): void {
	const ts = terminalManager.get(terminalId);
	if (!ts) {
		sendTerminal(ws, { type: "error", message: "Terminal not found" });
		ws.close();
		return;
	}

	sendTerminal(ws, { type: "ready", sessionId: ts.sessionId, cwd: ts.cwd, workspaceId: ts.workspaceId });

	const offData = ts.pty.onData((chunk: string) => {
		const { cleaned, finishedRun } = terminalManager.processOutput(ts, chunk);
		if (cleaned) {
			terminalManager.recordOutput(ts, cleaned);
			sendTerminal(ws, { type: "output", data: cleaned });
		}
		if (finishedRun) {
			const run = terminalManager.finishActiveRun(ts, finishedRun.exitCode);
			sendTerminal(ws, { type: "exit", code: finishedRun.exitCode, runId: run?.id });
		}
	});
	const offExit = ts.pty.onExit(({ exitCode, signal }) => {
		const run = terminalManager.finishActiveRun(ts, exitCode, signal ? String(signal) : undefined);
		sendTerminal(ws, { type: "exit", code: exitCode, signal: signal ? String(signal) : undefined, runId: run?.id });
		ws.close();
	});

	ws.on("message", (raw) => {
		let event: ClientTerminalEvent;
		try {
			event = JSON.parse(raw.toString()) as ClientTerminalEvent;
		} catch (err) {
			sendTerminal(ws, { type: "error", message: "Invalid JSON" });
			return;
		}
		switch (event.type) {
			case "input":
				if (typeof event.data === "string") ts.pty.write(event.data);
				break;
			case "resize":
				if (typeof event.cols === "number" && typeof event.rows === "number") {
					ts.pty.resize(event.cols, event.rows);
				}
				break;
			case "run": {
				if (typeof event.command !== "string" || !event.command.trim()) break;
				if (event.command.length > 4096) {
					sendTerminal(ws, { type: "error", message: "Command too long" });
					break;
				}
				// Long sources (e.g. a model-generated code block) travel as file
				// content instead of an inlined command, which would hit the 4096
				// limit above. The file lands in the terminal's cwd before the run.
				if (typeof event.content === "string" && event.content && event.sourceFile) {
					try {
						writeRunFile(ts.cwd, event.sourceFile, event.content);
					} catch (err) {
						sendTerminal(ws, { type: "error", message: err instanceof Error ? err.message : "Failed to write run file" });
						break;
					}
				}
				const record = terminalManager.startRun(ts, event.command, event.sourceFile);
				sendTerminal(ws, { type: "run_started", runId: record.id, command: event.command });
				break;
			}
			case "close":
				ws.close();
				break;
		}
	});

	ws.on("close", () => {
		offData();
		offExit();
		terminalManager.finishActiveRun(ts, null);
	});
}

// ---------------------------------------------------------------------------
// Start listening immediately — /health and static files work right away.
// All other endpoints call ensureBootstrapped() lazily on first request.
// ---------------------------------------------------------------------------

// Inject persistence callbacks into questionBridge so pending question cards
// survive a full process restart.
questionBridge.setPersistence({
	save: (sessionId, question) => updateSessionQuestionMetadata((meta) => ({
		...meta, [sessionId]: { ...meta[sessionId], pending: question },
	})).catch(() => logger.warn("Failed to persist pending question")),
	remove: (sessionId) => {
		void updateSessionQuestionMetadata((meta) => meta[sessionId]?.pending
			? withoutPendingSessionQuestion(meta, sessionId)
			: meta).catch(() => logger.warn("Failed to clear pending question"));
	},
});

// Process-level last resort: a stray rejection or an exception escaping a
// catch block would otherwise kill the process silently (or via a secondary
// ERR_HTTP_HEADERS_SENT from the catch-all). Log at fatal level, close the
// HTTP/WS servers so clients see a clean close, then exit — after an
// uncaught exception the process state is untrustworthy, so we do not
// attempt to continue serving.
installProcessFallbacks({
	onFatal: () => {
		try { server.close(); } catch { /* best effort */ }
		try { wss.close(); } catch { /* best effort */ }
	},
});

const gracefulShutdown = createGracefulShutdownHandler({
	server,
	wss,
	// Align desktop shutdown deadline with Electron's before-quit wait window
	// (4.5s) while keeping Docker's 8s budget for standalone deployments.
	exitTimeoutMs: process.env.INNO_DESKTOP === "1" ? 2_500 : 8_000,
	// Stop schedulers, channel timers, PTYs, idle keep-alive sockets, and the
	// UNO sidecar synchronously before the servers finish draining.
	cleanup: () => {
		try { scheduler?.stop(); } catch { /* best effort */ }
		try { cancelAllDeferredRuns(); } catch { /* best effort */ }
		try { dispatcher?.stop(); } catch { /* best effort */ }
		try { if (bootstrapped) terminalManager.closeAll(); } catch { /* best effort */ }
		try { server.closeIdleConnections?.(); } catch { /* best effort */ }
		killSharedUnoSidecar();
	},
	exit: (code) => {
		// Stop realtime channels, resident word preview renderer, and flush queued
		// async JSON sidecar writes before exiting within a bounded deadline.
		const deadline = setTimeout(() => process.exit(code), 1_500);
		deadline.unref();
		const asyncCleanups: Promise<unknown>[] = [closeWordPreviews(), flushAllJsonWrites()];
		if (feishuChannel) asyncCleanups.push(feishuChannel.stop());
		if (wechatChannel) asyncCleanups.push(wechatChannel.stop());
		void Promise.allSettled(asyncCleanups).finally(() => process.exit(code));
	},
});
process.once("exit", stopWordPreviews);
process.on("SIGTERM", gracefulShutdown);
process.on("SIGINT", gracefulShutdown);

server.listen(port, () => {
	// Prewarm outside the request path; the HTTP server remains immediately usable.
	void warmWordPreviews(paths.dataDir).catch(() => logger.debug("Word preview engine not prewarmed"));
	logger.info({ port, eagerBoot }, `[inno-server] listening on http://localhost:${port}`);
	if (eagerBoot) {
		void ensureBootstrapped().catch((err) => {
			logger.warn({ err }, "[inno-server] eager bootstrap failed");
		});
	}
});
