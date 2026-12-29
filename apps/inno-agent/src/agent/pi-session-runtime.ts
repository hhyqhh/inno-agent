import {
	createAgentSessionFromServices,
	createAgentSessionRuntime,
	createAgentSessionServices,
	getAgentDir,
	initTheme,
	loadSkillsFromDir,
	ModelRegistry,
	type ModelRuntime,
	SessionManager,
	SettingsManager,
	type AgentSession,
	type AgentSessionEvent,
	type AgentSessionRuntime,
	type AgentSessionRuntimeDiagnostic,
	type SessionStartEvent,
} from "@earendil-works/pi-coding-agent";
import type { ImageContent, Model, UserMessage } from "@earendil-works/pi-ai";
import { basename, resolve } from "node:path";
import { existsSync, statSync, writeFileSync } from "node:fs";
import type { ChannelRegistry } from "../channels/channel.js";
import type { InnoConfig } from "../config.js";
import { logger, runWithLogContext } from "../logger.js";
import { telemetry } from "../telemetry/local-telemetry.js";
import type { RuntimePaths } from "../runtime.js";
import {
	COMPACT_NOW_COMMAND,
	expandInnoSlashCommand,
	INNO_SLASH_COMMANDS,
	INNO_WEB_SAFE_COMMAND_NAMES,
} from "../shared/inno-slash-commands.js";
import { DEFAULT_CHAT_THINKING_LEVEL, resolveChatThinkingLevel } from "../shared/thinking-settings.js";
import { ensureDir } from "../storage/file-store.js";
import { runManualCompactionWithDeps } from "./compaction-runner.js";
import type { ConfigHolder } from "./config-holder.js";
import { assembleSessionExtensionFactories } from "./extensions/session-extensions.js";
import type { InnoExtensionDeps } from "./inno-extension.js";
import { LLMReplyLoopGuard, llmReplyLoopMessage } from "./llm-reply-loop-guard.js";
import { StreamIdleWatchdog, streamIdleTimeoutMessage } from "./stream-idle-watchdog.js";
import { ModelRuntimeProvider } from "./model-runtime-provider.js";
import {
	eventErrorMessage,
	isNativeImagePayloadError,
	nativeImagesForSession,
	promptWithNativeImageFallback,
	withAttachmentContext,
} from "./native-image-fallback.js";
import { TurnSteerTracker } from "./steer-queue.js";
import { createPromptObserver, obsLogger } from "./observability-extension.js";
import { applyDefaultProviderTimeoutAsync, syncProgressiveDefaultToolsAsync } from "./pi-settings-sync.js";
import {
	createPromptQueue,
	finalizePromptRun,
	type PromptRunLifecycle,
	type PromptRunOutcome,
} from "./prompt-queue.js";
import {
	SessionEditError,
	buildAssistantNotificationMessage,
	buildInterruptedAssistantPlaceholder,
	createEmptySessionFileAt,
} from "./session-file-ops.js";
import {
	createSideCompletionRunner,
	type SideQuestionInput,
	type SideQuestionResult,
	type SideQuestionStreamCallbacks,
	type SideThinking,
} from "./side-completion.js";

export type RuntimeChannelHint = "web" | "feishu" | "wechat" | "qq" | "scheduler" | "cli" | "unknown";

export interface SlashCommandItem {
	/** Command name without the leading slash. Skills use the `skill:<name>` form. */
	name: string;
	description?: string;
	source: "extension" | "prompt" | "skill";
	/**
	 * Extension commands safe to offer in the web composer. Inno's prompt
	 * commands expand into a normal turn; compact-now has a dedicated action
	 * runner. Other plugins' commands are TUI overlays gated on ctx.hasUI and
	 * would no-op server-side.
	 */
	webSafe?: boolean;
}

/**
 * Callback type for streaming events from the AgentSession.
 */
export type StreamEventCallback = (event: AgentSessionEvent) => void;

interface PromptExecutionResult {
	output: string;
	streamError: string | undefined;
}

/**
 * pi >= 0.80.8 removed `modelRegistry` from AgentSession/AgentSessionServices
 * in favour of the async `modelRuntime`. `ModelRegistry` remains as the
 * synchronous facade the SDK itself exposes to extensions, so we wrap the
 * runtime on demand — it is a stateless delegate, cheap to construct.
 */
function registryOf(source: { modelRuntime: ModelRuntime }): ModelRegistry {
	return new ModelRegistry(source.modelRuntime);
}

/**
 * Instantiable PI agent runtime encapsulating one `AgentSessionRuntime`, its
 * serialized prompt queue, active workspace cwd state, and its attached
 * `ModelRuntimeProvider`.
 *
 * Separating instance state from module globals lets tests spin up isolated
 * runtimes cleanly and keeps `pi-runner.ts` as a thin default singleton facade.
 */
export class PiSessionRuntime {
	private runtime: AgentSessionRuntime | null = null;
	private readonly promptQueue = createPromptQueue();
	private workspaceDir = "";
	private sessionDir = "";
	private skillsDir = "";
	private currentCwd = "";
	/** `size:mtimeMs` of the session file as last read/written by this runtime.
	 *  A different value means another worker appended to the same session. */
	private loadedSessionRevision: string | null = null;
	private standaloneSkills: ReturnType<typeof loadSkillsFromDir> = { skills: [], diagnostics: [] };
	private configHolder: ConfigHolder | null = null;
	private cwdResolver: ((sessionPath: string) => string | null) | null = null;
	private activePromptToken: string | null = null;
	private readonly steerTracker = new TurnSteerTracker();
	private promptEventObserver: ((event: AgentSessionEvent, sessionPath: string | null) => void) | null = null;

	readonly modelProvider = new ModelRuntimeProvider();
	private readonly sideCompletion = createSideCompletionRunner({
		modelProvider: this.modelProvider,
	});

	private enqueue = <T>(fn: () => Promise<T>, opts?: { signal?: AbortSignal }): Promise<T> =>
		this.promptQueue.enqueue(fn, opts);

	completePromptOnce = (
		prompt: string,
		maxTokens?: number,
		timeoutMs?: number,
		thinking?: SideThinking,
	): Promise<string> => this.sideCompletion.completePromptOnce(prompt, maxTokens, timeoutMs, thinking);

	completeSideQuestion = (input: SideQuestionInput): Promise<string | SideQuestionResult> =>
		this.sideCompletion.completeSideQuestion(input);

	completeSideQuestionDetailed = (input: SideQuestionInput): Promise<SideQuestionResult> =>
		this.sideCompletion.completeSideQuestionDetailed(input);

	streamSideQuestion = (
		input: SideQuestionInput & SideQuestionStreamCallbacks,
	): Promise<SideQuestionResult> => this.sideCompletion.streamSideQuestion(input);

	setWorkspaceCwdResolver(fn: ((sessionPath: string) => string | null) | null): void {
		this.cwdResolver = fn;
	}

	setPromptEventObserver(
		observer: ((event: AgentSessionEvent, sessionPath: string | null) => void) | null,
	): void {
		this.promptEventObserver = observer;
	}

	private notifyPromptEvent = (event: AgentSessionEvent): void => {
		if (!this.promptEventObserver) return;
		try {
			this.promptEventObserver(event, this.runtime?.session.sessionFile ?? null);
		} catch (err) {
			logger.warn({ err, eventType: event.type }, "prompt event observer failed");
		}
	};

	private resolveCwdFor(sessionPath: string | null | undefined): string {
		if (!sessionPath) return this.workspaceDir;
		if (this.cwdResolver) {
			try {
				const resolved = this.cwdResolver(sessionPath);
				if (resolved) return resolved;
			} catch (err) {
				logger.warn({ err }, "cwd resolver error");
			}
		}
		return this.workspaceDir;
	}

	private switchToSession = async (
		sessionPath: string,
		opts?: { force?: boolean; cwdOverride?: string },
	): Promise<void> => {
		if (!this.runtime) throw new Error("Session not initialized");
		const target = resolve(sessionPath);
		const current = this.runtime.session.sessionFile ? resolve(this.runtime.session.sessionFile) : null;
		const desiredCwd = opts?.cwdOverride ? resolve(opts.cwdOverride) : this.resolveCwdFor(target);
		const needsPathSwitch = current !== target;
		const needsCwdSwitch = desiredCwd !== this.currentCwd;
		// Same-path reuse used to short-circuit without checking the disk. The
		// worker pool can hand the same session to a worker that loaded an older
		// in-memory copy (another worker wrote the newer turns), and its stale
		// leaf then forks the session tree. Reload whenever the file changed.
		const diskRevision = this.sessionFileRevision(target);
		const fileChangedOnDisk = !needsPathSwitch && !needsCwdSwitch
			&& diskRevision !== null && diskRevision !== this.loadedSessionRevision;
		if (!needsPathSwitch && !needsCwdSwitch && !opts?.force && !fileChangedOnDisk) return;
		await this.runtime.switchSession(target, { cwdOverride: desiredCwd });
		this.currentCwd = desiredCwd;
		this.loadedSessionRevision = this.sessionFileRevision(target);
	};

	private sessionFileRevision = (sessionPath: string | null | undefined): string | null => {
		if (!sessionPath) return null;
		try {
			const info = statSync(sessionPath);
			return `${info.size}:${info.mtimeMs}`;
		} catch {
			return null;
		}
	};

	private markSessionFileLoaded = (sessionPath?: string | null): void => {
		const target = sessionPath ?? this.runtime?.session.sessionFile ?? null;
		if (!target) return;
		this.loadedSessionRevision = this.sessionFileRevision(target);
	};

	/**
	 * Lightweight session-less bootstrap for Master in `worker-pool` mode.
	 *
	 * Skips full PI `AgentSession` / extension / local MCP startup while still
	 * powering `completePromptOnce`, `/btw`, provider refreshes, skill listing,
	 * slash command discovery, and empty session file creation.
	 */
	async initStandalone(config: InnoConfig, paths: RuntimePaths): Promise<void> {
		ensureDir(paths.sessionDir);
		ensureDir(paths.learnerDataDir);
		ensureDir(paths.skillsDir);
		ensureDir(paths.workspaceDir);

		this.runtime = null;
		this.sessionDir = paths.sessionDir;
		this.workspaceDir = paths.workspaceDir;
		this.skillsDir = paths.skillsDir;
		this.currentCwd = paths.workspaceDir;
		this.configHolder = { current: config };

		await this.modelProvider.initStandalone(config, { agentDir: getAgentDir() });
		this.refreshStandaloneSkills();

		const providerCount = Object.keys(config.providers).length;
		const modelCount = Object.values(config.providers).reduce((sum, p) => sum + p.models.length, 0);
		logger.info(
			{ providerCount, modelCount, defaultProvider: config.defaultProvider, defaultModel: config.defaultModel, mode: "standalone" },
			"Standalone model runtime initialized (Master skipped AgentSession)",
		);
	}

	refreshStandaloneSkills(): void {
		if (!this.skillsDir || !existsSync(this.skillsDir)) {
			this.standaloneSkills = { skills: [], diagnostics: [] };
			return;
		}
		try {
			this.standaloneSkills = loadSkillsFromDir({ dir: this.skillsDir, source: "user" });
		} catch (err) {
			logger.warn({ err }, "standalone skills discovery failed");
			this.standaloneSkills = { skills: [], diagnostics: [] };
		}
	}

	async initSession(
		config: InnoConfig,
		paths: RuntimePaths,
		channelRegistry?: ChannelRegistry,
		options?: { sandbox?: boolean; extensionDeps?: InnoExtensionDeps; disableLocalMcp?: boolean },
	): Promise<AgentSession> {
		ensureDir(paths.sessionDir);
		ensureDir(paths.learnerDataDir);
		ensureDir(paths.skillsDir);
		ensureDir(paths.workspaceDir);

		const cwd = paths.workspaceDir;
		this.sessionDir = paths.sessionDir;
		this.skillsDir = paths.skillsDir;
		const agentDir = getAgentDir();
		const configHolder: ConfigHolder = { current: config };
		const {
			extensionFactories,
			codemodeEnabled,
			progressiveSearchEnabled,
		} = await assembleSessionExtensionFactories({
			configHolder,
			paths,
			channelRegistry,
			deps: options?.extensionDeps,
			disableLocalMcp: options?.disableLocalMcp,
			sandbox: options?.sandbox,
		});

		const DEFAULT_PROVIDER_TIMEOUT_MS = 600_000; // 10 min
		await applyDefaultProviderTimeoutAsync(agentDir, DEFAULT_PROVIDER_TIMEOUT_MS);
		await syncProgressiveDefaultToolsAsync(agentDir, {
			codemode: codemodeEnabled,
			toolSearch: progressiveSearchEnabled,
		});
		const settingsManager = SettingsManager.create(cwd, agentDir);
		this.modelProvider.reset();

		const createRuntime = async ({
			cwd,
			agentDir,
			sessionManager,
			sessionStartEvent,
		}: {
			cwd: string;
			agentDir: string;
			sessionManager: SessionManager;
			sessionStartEvent?: SessionStartEvent;
		}) => {
			const services = await createAgentSessionServices({
				cwd,
				agentDir,
				settingsManager,
				resourceLoaderOptions: {
					extensionFactories,
					additionalSkillPaths: [paths.skillsDir],
					noSkills: true,
					noPromptTemplates: true,
					noThemes: true,
				},
			});
			const currentConfig = configHolder.current;
			const registry = registryOf(services);
			this.modelProvider.syncProvidersInto(registry, currentConfig);
			await registry.refresh();
			const defaultModel = registry.find(currentConfig.defaultProvider, currentConfig.defaultModel);
			const created = await createAgentSessionFromServices({
				services,
				sessionManager,
				sessionStartEvent,
				model: defaultModel,
			});
			const diagnostics: AgentSessionRuntimeDiagnostic[] = [...services.diagnostics];
			return {
				...created,
				services,
				diagnostics,
			};
		};

		const sessionManager = SessionManager.create(cwd, paths.sessionDir);
		const runtime = await createAgentSessionRuntime(createRuntime, {
			cwd,
			agentDir,
			sessionManager,
		});
		const session = runtime.session;

		const bindSessionExtensions = async (target: AgentSession): Promise<void> => {
			const model = target.model;
			const chatLevel = model ? resolveChatThinkingLevel(configHolder.current, model) : undefined;
			if (chatLevel !== undefined) target.setThinkingLevel(chatLevel);
			await target.bindExtensions({
				commandContextActions: {
					waitForIdle: () => target.agent.waitForIdle(),
					newSession: async () => {
						await runtime.newSession();
						return { cancelled: false };
					},
					fork: async () => ({ cancelled: true }),
					navigateTree: async () => ({ cancelled: true }),
					switchSession: async (sessionPath) => {
						await this.switchToSession(sessionPath);
						return { cancelled: false };
					},
					reload: async () => {
						await runtime.session.reload();
					},
				},
				onError: (err) => {
					logger.error({ err }, "agent extension error");
				},
			});
			// Activate built-in read-only discovery tools (ls/find/grep) alongside default
			// coding tools so read-only linked workspaces can still browse files when bash is blocked.
			const activeNames = target.getActiveToolNames();
			const readOnlyDiscoveryTools = ["ls", "find", "grep"];
			if (readOnlyDiscoveryTools.some((name) => !activeNames.includes(name))) {
				target.setActiveToolsByName([...new Set([...activeNames, ...readOnlyDiscoveryTools])]);
			}
		};
		if (options?.sandbox) {
			try {
				initTheme();
			} catch {
				// Cosmetic only — the theme exists so extension UI calls don't throw.
			}
		}
		await bindSessionExtensions(session);
		runtime.setRebindSession(bindSessionExtensions);

		this.runtime = runtime;
		this.configHolder = configHolder;
		this.workspaceDir = paths.workspaceDir;
		this.currentCwd = cwd;
		this.modelProvider.attachSessionRuntime(() => this.runtime, configHolder);

		const providerCount = Object.keys(config.providers).length;
		const modelCount = Object.values(config.providers).reduce((sum, p) => sum + p.models.length, 0);
		logger.info({ providerCount, modelCount, defaultProvider: config.defaultProvider, defaultModel: config.defaultModel, sandbox: Boolean(options?.sandbox) }, "Agent session initialized");

		return runtime.session;
	}

	async refreshConfiguredProviders(config: InnoConfig): Promise<void> {
		if (!this.runtime && !this.modelProvider.getModelRegistry()) {
			throw new Error("Session not initialized. Call initSession() first.");
		}
		await this.modelProvider.refreshConfiguredProviders(config);
	}

	syncConfig(config: InnoConfig): void {
		if (this.configHolder) this.configHolder.current = config;
		this.modelProvider.syncConfig(config);
	}

	getSessionIfInitialized(): AgentSession | null {
		return this.runtime?.session ?? null;
	}

	getSession = (): AgentSession => {
		if (!this.runtime) throw new Error("Session not initialized. Call initSession() first.");
		return this.runtime.session;
	};

	listSlashCommands(): SlashCommandItem[] {
		const session = this.getSessionIfInitialized();
		if (!session) {
			// Standalone (worker-pool Master) mode: expose Inno's web-safe commands
			// and locally discovered skills without requiring an AgentSession.
			if (!this.skillsDir && !this.configHolder) return [];
			const items: SlashCommandItem[] = [
				...INNO_SLASH_COMMANDS.map((cmd): SlashCommandItem => ({
					name: cmd.name,
					description: cmd.description,
					source: "extension",
					webSafe: INNO_WEB_SAFE_COMMAND_NAMES.has(cmd.name),
				})),
				{
					name: COMPACT_NOW_COMMAND,
					description: "立即手动压缩当前对话上下文（保留最近轮次与摘要）",
					source: "extension",
					webSafe: true,
				},
			];
			for (const skill of this.getLoadedSkills().skills) {
				items.push({ name: `skill:${skill.name}`, description: skill.description, source: "skill" });
			}
			return items;
		}
		const items: SlashCommandItem[] = [];
		try {
			for (const command of session.extensionRunner.getRegisteredCommands()) {
				items.push({
					name: command.invocationName,
					description: command.description,
					source: "extension",
					webSafe: INNO_WEB_SAFE_COMMAND_NAMES.has(command.invocationName),
				});
			}
		} catch {
			// A mid-reload runner may throw; commands are best-effort listing.
		}
		for (const template of session.promptTemplates ?? []) {
			items.push({ name: template.name, description: template.description, source: "prompt" });
		}
		try {
			for (const skill of session.resourceLoader.getSkills().skills) {
				items.push({ name: `skill:${skill.name}`, description: skill.description, source: "skill" });
			}
		} catch {
			// Skills listing should never break the endpoint.
		}
		return items;
	}

	async abortCurrentPrompt(): Promise<void> {
		if (!this.runtime) return;
		try {
			await this.runtime.session.abort();
		} catch (err) {
			logger.warn({ err }, "abort prompt failed (session may already be idle)");
		}
	}

	async abortPromptForTurnToken(token: string): Promise<boolean> {
		if (!token || this.activePromptToken !== token) return false;
		await this.abortCurrentPrompt();
		return true;
	}

	async steerPromptForTurnToken(token: string, prompt: string, images?: ImageContent[], attachmentContext?: string, steerId?: string): Promise<boolean> {
		if (!token || this.activePromptToken !== token || !this.runtime) return false;
		return this.steerTracker.enqueue(this.runtime.session, prompt, images, attachmentContext, steerId);
	}

	async cancelSteerForTurnToken(token: string, steerId: string): Promise<boolean> {
		if (!token || !steerId || this.activePromptToken !== token || !this.runtime) return false;
		return this.steerTracker.cancel(this.runtime.session, steerId);
	}

	async abortJobPromptInSession(sessionPath: string): Promise<boolean> {
		if (this.activePromptToken !== null) return false;
		const session = this.getSession();
		const activeFile = session.sessionFile;
		if (!activeFile || basename(activeFile) !== basename(sessionPath)) return false;
		await this.abortCurrentPrompt();
		return true;
	}

	getCurrentSessionId(): string {
		const sessionFile = this.getSessionIfInitialized()?.sessionFile;
		return sessionFile ? basename(sessionFile) : "";
	}

	getAvailableModels(): Model<any>[] {
		return this.modelProvider.getAvailableModels();
	}

	async switchModel(provider: string, modelId: string): Promise<void> {
		if (!this.runtime) throw new Error("Session not initialized. Call initSession() first.");
		const registry = this.modelProvider.getModelRegistry();
		if (!registry) throw new Error("Model registry unavailable");
		await registry.refresh();
		const model = registry.find(provider, modelId);
		if (!model) {
			logger.error({ provider, modelId }, "Model not found in registry");
			throw new Error(`Model ${provider}/${modelId} not found`);
		}
		await this.runtime.session.setModel(model);
		const chatLevel = resolveChatThinkingLevel(this.configHolder?.current ?? { providers: {} }, model)
			?? (model.reasoning ? DEFAULT_CHAT_THINKING_LEVEL : undefined);
		if (chatLevel !== undefined) this.runtime.session.setThinkingLevel(chatLevel);
		logger.info({ provider, modelId }, "Model switched");
	}

	applyChatThinkingLevel(provider: string, modelId: string): void {
		const session = this.getSessionIfInitialized();
		if (!session?.model || session.model.provider !== provider || session.model.id !== modelId || !this.configHolder) return;
		const chatLevel = resolveChatThinkingLevel(this.configHolder.current, session.model) ?? DEFAULT_CHAT_THINKING_LEVEL;
		session.setThinkingLevel(chatLevel);
	}

	getCurrentSessionChannelHint(): RuntimeChannelHint {
		// In worker-pool standalone mode Master has no local AgentSession; return
		// "unknown" instead of throwing `Session not initialized` during cron ticks.
		const session = this.getSessionIfInitialized();
		if (!session) return "unknown";
		const entries = session.sessionManager.getBranch();
		for (let i = entries.length - 1; i >= 0; i--) {
			const entry = entries[i];
			if (entry.type !== "message") continue;
			const message = entry.message;
			if (message.role !== "user") continue;
			const asText = JSON.stringify(message).toLowerCase();
			if (asText.includes("[消息来源渠道: feishu]")) return "feishu";
			if (asText.includes("[消息来源渠道: wechat]")) return "wechat";
			if (asText.includes("[消息来源渠道: qq]")) return "qq";
			if (asText.includes("[消息来源渠道: web]")) return "web";
			if (asText.includes("附件已下载到")) return "feishu";
			if (asText.includes("\"source\":\"web\"") || asText.includes("\"channel\":\"web\"")) return "web";
		}
		return "unknown";
	}

	appendAssistantNotification = (text: string, model = "scheduler"): void => {
		const session = this.getSession();
		session.sessionManager.appendMessage(buildAssistantNotificationMessage(text, model));
		this.markSessionFileLoaded(session.sessionFile);
	};

	appendAssistantNotificationInSession(sessionPath: string, text: string, model = "scheduler"): Promise<void> {
		return this.enqueue(async () => {
			await this.switchToSession(sessionPath);
			this.appendAssistantNotification(text, model);
		});
	}

	runManualCompactionInSession(
		sessionPath: string,
		_prompt: string,
		onEvent: StreamEventCallback,
		_images?: ImageContent[],
		lifecycle?: PromptRunLifecycle,
		cwdOverride?: string,
	): Promise<string> {
		return runManualCompactionWithDeps(
			{
				enqueue: this.enqueue,
				switchToSession: this.switchToSession,
				getSession: this.getSession,
				getConfig: () => this.configHolder?.current ?? null,
				notifyPromptEvent: this.notifyPromptEvent,
				appendAssistantNotification: this.appendAssistantNotification,
				setActivePromptToken: (token) => { this.activePromptToken = token; },
				clearActivePromptTokenIfMatches: (token) => {
					if (this.activePromptToken === token) this.activePromptToken = null;
				},
			},
			sessionPath,
			onEvent,
			lifecycle,
			cwdOverride,
		).finally(() => this.markSessionFileLoaded());
	}

	persistPendingUserTurn(expectedSessionId?: string): boolean {
		if (!this.runtime) return false;
		try {
			const session = this.getSession();
			const sessionFile = session.sessionFile;
			const currentId = sessionFile ? basename(sessionFile) : "";
			if (!currentId) return false;
			if (expectedSessionId && expectedSessionId !== currentId) return false;

			const manager = session.sessionManager;
			const entries = manager.getEntries();
			let lastMessageRole: string | undefined;
			for (const entry of entries) {
				if (entry.type !== "message") continue;
				const role = (entry as { message?: { role?: string } }).message?.role;
				lastMessageRole = role;
			}
			if (lastMessageRole !== "user") return false;

			manager.appendMessage(buildInterruptedAssistantPlaceholder());
			this.markSessionFileLoaded(sessionFile);
			return true;
		} catch (err) {
			logger.warn({ err }, "persistPendingUserTurn failed (best-effort)");
			return false;
		}
	}

	persistCancelledQueuedTurn(prompt: string, expectedSessionId: string, images?: ImageContent[]): boolean {
		try {
			const session = this.getSession();
			if (!session.sessionFile || basename(session.sessionFile) !== expectedSessionId) return false;
			const user: UserMessage = {
				role: "user",
				content: [{ type: "text", text: prompt }, ...(images ?? [])],
				timestamp: Date.now(),
			};
			session.sessionManager.appendMessage(user);
			this.markSessionFileLoaded(session.sessionFile);
			return this.persistPendingUserTurn(expectedSessionId);
		} catch (err) {
			logger.warn({ err, expectedSessionId }, "persistCancelledQueuedTurn failed");
			return false;
		}
	}

	async reloadResources(): Promise<void> {
		if (!this.runtime) {
			if (this.skillsDir) {
				this.refreshStandaloneSkills();
				return;
			}
			throw new Error("Session not initialized. Call initSession() first.");
		}
		await this.enqueue(async () => {
			await this.runtime!.session.reload();
		});
	}

	async switchSessionFile(sessionPath: string, opts?: { signal?: AbortSignal }): Promise<void> {
		if (!this.runtime) {
			// In worker-pool Master standalone mode there is no singleton session to switch.
			if (this.sessionDir) return;
			throw new Error("Session not initialized. Call initSession() first.");
		}
		await this.enqueue(async () => {
			await this.switchToSession(sessionPath);
		}, opts);
	}

	async branchSessionBeforeUserMessage(
		sessionPath: string,
		entryId: string,
		opts?: { signal?: AbortSignal },
	): Promise<{ replacedEntryId: string; branchMarkerId: string }> {
		if (!this.runtime) throw new Error("Session not initialized. Call initSession() first.");
		return this.enqueue(async () => {
			await this.switchToSession(sessionPath);
			const session = this.getSession();
			const manager = session.sessionManager;
			const entry = manager.getEntry(entryId);
			if (!entry) throw new SessionEditError("entry_not_found", "Message entry not found");
			if (entry.type !== "message" || entry.message.role !== "user") {
				throw new SessionEditError("not_user_message", "Only user messages can be edited");
			}
			if (!manager.getBranch().some((candidate) => candidate.id === entryId)) {
				throw new SessionEditError("not_active_branch", "Message is not on the active conversation branch");
			}
			if (entry.parentId) manager.branch(entry.parentId);
			else manager.resetLeaf();
			const branchMarkerId = manager.appendCustomEntry("inno_edit_branch", {
				replacedEntryId: entryId,
				editedAt: new Date().toISOString(),
			});
			session.refreshContext();
			return { replacedEntryId: entryId, branchMarkerId };
		}, opts);
	}

	async applyWorkspaceCwd(sessionPath: string, opts?: { signal?: AbortSignal }): Promise<void> {
		if (!this.runtime) return;
		await this.enqueue(async () => {
			await this.switchToSession(sessionPath, { force: true });
		}, opts);
	}

	async createNewSession(opts?: { signal?: AbortSignal }): Promise<string> {
		if (!this.runtime) {
			if (this.sessionDir) {
				return this.createEmptySessionFile({ sessionDir: this.sessionDir, cwd: this.workspaceDir });
			}
			throw new Error("Session not initialized. Call initSession() first.");
		}
		return this.enqueue(async () => {
			await this.runtime!.newSession();
			const sessionId = this.getCurrentSessionId();
			const sessionFile = this.getSession().sessionFile;
			if (sessionFile && !existsSync(sessionFile)) {
				writeFileSync(sessionFile, "", "utf-8");
			}
			this.currentCwd = this.workspaceDir;
			this.loadedSessionRevision = null;
			return sessionId;
		}, opts);
	}

	async detachActiveSession(opts?: { signal?: AbortSignal }): Promise<void> {
		if (!this.runtime) return;
		await this.enqueue(async () => {
			await this.runtime!.newSession();
			this.currentCwd = this.workspaceDir;
			this.loadedSessionRevision = null;
		}, opts);
	}

	async createEmptySessionFile(opts?: { cwd?: string; sessionDir?: string }): Promise<string> {
		const targetSessionDir = opts?.sessionDir || this.sessionDir;
		if (!targetSessionDir) throw new Error("Session directory not initialized.");
		return createEmptySessionFileAt({
			cwd: opts?.cwd || this.workspaceDir || process.cwd(),
			sessionDir: targetSessionDir,
		});
	}

	getActivePromptToken(): string | null {
		return this.activePromptToken;
	}

	getLoadedSkills() {
		if (!this.runtime) return this.standaloneSkills;
		return this.runtime.services.resourceLoader.getSkills();
	}

	private async executeSessionPrompt(params: {
		session: AgentSession;
		prompt: string;
		images?: ImageContent[];
		imageFallbackPrompt?: string;
		attachmentContext?: string;
		onEvent?: StreamEventCallback;
		logLabel: string;
		logMeta?: Record<string, unknown>;
		logAutoRetry?: boolean;
	}): Promise<PromptExecutionResult> {
		const { session, prompt, images, imageFallbackPrompt, attachmentContext, onEvent, logLabel, logMeta, logAutoRetry = true } = params;
		const sessionId = session.sessionFile ? basename(session.sessionFile) : undefined;
		const turnId = this.activePromptToken ?? undefined;
		return runWithLogContext({ sessionId, turnId }, () => telemetry.startSpan(
			{
				name: "agent.turn",
				attributes: {
					...(sessionId ? { sessionId } : {}),
					...(turnId ? { turnId } : {}),
				},
			},
			async () => {
			let output = "";
			let streamError: string | undefined;
			const promptStartTime = Date.now();
			const nativeImages = nativeImagesForSession(session, images);
			let nativeAttemptRejected = false;
			let retryingWithoutNativeImages = false;
			let loopGuard = new LLMReplyLoopGuard();
			let loopTripped = false;
			let stallTripped = false;
			const isGuardTripped = () => loopTripped || stallTripped;
			const idleWatchdog = new StreamIdleWatchdog({
				onTimeout: (trip) => {
					if (isGuardTripped()) return;
					stallTripped = true;
					streamError = streamIdleTimeoutMessage(trip);
					logger.warn(
						{
							timeoutMs: trip.timeoutMs,
							receivedAnyDelta: trip.receivedAnyDelta,
							deltaCount: trip.deltaCount,
							lastEventType: trip.lastEventType,
							...logMeta,
							elapsedMs: Date.now() - promptStartTime,
						},
						`LLM response stream stalled in ${logLabel}; aborting generation`,
					);
					void session.abort().catch(() => {});
				},
			});

			const promptObserver = createPromptObserver({ promptStartTime, sessionId });
			const obsUnsub = session.subscribe(promptObserver);

			const unsubscribe = session.subscribe((event) => {
				idleWatchdog.observe(event);
				this.notifyPromptEvent(event);
				if (onEvent) {
					if (!retryingWithoutNativeImages && isNativeImagePayloadError(eventErrorMessage(event))) {
						nativeAttemptRejected = true;
					}
					if (!nativeAttemptRejected || retryingWithoutNativeImages) {
						onEvent(event);
					}
				}
				if (event.type === "message_start") {
					// Reset loop guard for each assistant message in multi-step tool turns.
					if (!isGuardTripped()) {
						loopGuard = new LLMReplyLoopGuard();
					}
				}
				if (event.type === "message_end") {
					const terminalError = eventErrorMessage(event);
					if (terminalError && !isGuardTripped()) streamError = terminalError;
				}
				if (event.type === "message_update") {
					const ev = event.assistantMessageEvent;
					if (ev.type === "text_delta") {
						output += ev.delta;
					} else if (ev.type === "error") {
						if (!isGuardTripped()) {
							streamError = ev.error.errorMessage || `LLM API error (stopReason: ${ev.error.stopReason})`;
						}
						logger.error(
							{ errorMessage: streamError, stopReason: ev.error.stopReason, ...logMeta, elapsedMs: Date.now() - promptStartTime },
							`LLM API stream error in ${logLabel}`,
						);
					}
					if (!isGuardTripped()) {
						const trip = loopGuard.feed(ev);
						if (trip) {
							loopTripped = true;
							idleWatchdog.dispose();
							streamError = llmReplyLoopMessage(trip);
							logger.warn(
								{
									reasoning: trip.reasoning,
									runOn: trip.runOn,
									window: trip.window,
									unitCount: trip.units.length,
									sampleUnits: trip.units.slice(0, 4),
									...logMeta,
									elapsedMs: Date.now() - promptStartTime,
								},
								`LLM reply loop detected in ${logLabel}; aborting generation`,
							);
							void session.abort().catch(() => {});
						}
					}
				} else if (logAutoRetry && event.type === "auto_retry_start") {
					obsLogger.warn({
						event: "auto_retry_start",
						attempt: event.attempt,
						maxAttempts: event.maxAttempts,
						delayMs: event.delayMs,
						errorMessage: event.errorMessage,
						elapsedMs: Date.now() - promptStartTime,
					}, "LLM API call failed, auto-retrying...");
				} else if (event.type === "auto_retry_end") {
					if (event.success) {
						// Clear transient streamError from the failed attempt that
						// triggered auto-retry so a recovered turn finishes as "done"
						// instead of failing with the stale pre-retry network error.
						if (!isGuardTripped()) streamError = undefined;
						if (logAutoRetry) {
							obsLogger.info({ event: "auto_retry_end", success: true, attempt: event.attempt }, "LLM API auto-retry succeeded");
						}
					} else {
						if (!isGuardTripped() && event.finalError) {
							streamError = event.finalError;
						}
						if (logAutoRetry) {
							obsLogger.error(
								{ event: "auto_retry_end", success: false, finalError: event.finalError, elapsedMs: Date.now() - promptStartTime },
								"LLM API auto-retry failed",
							);
						}
					}
				}
			});

			try {
				await withAttachmentContext(session, attachmentContext, () =>
					promptWithNativeImageFallback(session, prompt, nativeImages, {
						onRetry: () => {
							nativeAttemptRejected = false;
							output = "";
							streamError = undefined;
							loopGuard = new LLMReplyLoopGuard();
							loopTripped = false;
							stallTripped = false;
							idleWatchdog.reset();
						},
						onFallback: () => {
							retryingWithoutNativeImages = true;
							output = "";
							streamError = undefined;
							loopGuard = new LLMReplyLoopGuard();
							loopTripped = false;
							stallTripped = false;
							idleWatchdog.reset();
						},
					}, imageFallbackPrompt), () => this.steerTracker.contexts);
			} finally {
				idleWatchdog.dispose();
				this.steerTracker.reset();
				unsubscribe();
				obsUnsub();
			}

			return { output, streamError };
		}));
	}

	async runPrompt(
		prompt: string,
		images?: ImageContent[],
		imageFallbackPrompt?: string,
		attachmentContext?: string,
	): Promise<string> {
		prompt = expandInnoSlashCommand(prompt) ?? prompt;
		if (imageFallbackPrompt) imageFallbackPrompt = expandInnoSlashCommand(imageFallbackPrompt) ?? imageFallbackPrompt;
		const { output, streamError } = await this.executeSessionPrompt({
			session: this.getSession(),
			prompt,
			images,
			imageFallbackPrompt,
			attachmentContext,
			logLabel: "runPrompt",
		}).finally(() => this.markSessionFileLoaded());

		if (streamError) throw new Error(streamError);
		if (!output.trim()) {
			obsLogger.warn({ event: "empty_output", fn: "runPrompt" }, "runPrompt returned empty output — the model may have produced no text or an API error may have been swallowed");
		}
		return output.trim();
	}

	runPromptSerialized(
		prompt: string,
		images?: ImageContent[],
		imageFallbackPrompt?: string,
		attachmentContext?: string,
	): Promise<string> {
		return this.enqueue(() => this.runPrompt(prompt, images, imageFallbackPrompt, attachmentContext));
	}

	private async alignConfiguredModelToSession(): Promise<void> {
		if (!this.runtime || !this.configHolder) return;
		const cfg = this.configHolder.current;
		if (!cfg.defaultProvider || !cfg.defaultModel) return;
		const session = this.runtime.session;
		const current = session.model;
		if (current?.provider !== cfg.defaultProvider || current?.id !== cfg.defaultModel) {
			const registry = this.modelProvider.getModelRegistry();
			const target = registry?.find(cfg.defaultProvider, cfg.defaultModel);
			if (target) {
				await session.setModel(target);
			}
		}
		const effectiveModel = session.model;
		if (effectiveModel) {
			const chatLevel = resolveChatThinkingLevel(cfg, effectiveModel)
				?? (effectiveModel.reasoning ? DEFAULT_CHAT_THINKING_LEVEL : undefined);
			if (chatLevel !== undefined) session.setThinkingLevel(chatLevel);
		}
	}

	runPromptInSession(
		sessionPath: string,
		prompt: string,
		images?: ImageContent[],
		imageFallbackPrompt?: string,
		attachmentContext?: string,
	): Promise<string> {
		return this.enqueue(async () => {
			await this.switchToSession(sessionPath);
			await this.alignConfiguredModelToSession();
			return this.runPrompt(prompt, images, imageFallbackPrompt, attachmentContext);
		});
	}

	runPromptStreaming(
		prompt: string,
		onEvent: StreamEventCallback,
		images?: ImageContent[],
		imageFallbackPrompt?: string,
	): Promise<string> {
		prompt = expandInnoSlashCommand(prompt) ?? prompt;
		if (imageFallbackPrompt) imageFallbackPrompt = expandInnoSlashCommand(imageFallbackPrompt) ?? imageFallbackPrompt;
		return this.enqueue(async () => {
			const { output, streamError } = await this.executeSessionPrompt({
				session: this.getSession(),
				prompt,
				images,
				imageFallbackPrompt,
				onEvent,
				logLabel: "runPromptStreaming",
			}).finally(() => this.markSessionFileLoaded());

			if (streamError) throw new Error(streamError);
			if (!output.trim()) {
				obsLogger.warn({ event: "empty_output", fn: "runPromptStreaming" }, "runPromptStreaming returned empty output — the model may have produced no text or an API error may have been swallowed");
			}
			return output.trim();
		});
	}

	runPromptStreamingInSession(
		sessionPath: string,
		prompt: string,
		onEvent: StreamEventCallback,
		images?: ImageContent[],
		lifecycle?: PromptRunLifecycle,
		cwdOverride?: string,
		imageFallbackPrompt?: string,
		attachmentContext?: string,
	): Promise<string> {
		prompt = expandInnoSlashCommand(prompt) ?? prompt;
		if (imageFallbackPrompt) imageFallbackPrompt = expandInnoSlashCommand(imageFallbackPrompt) ?? imageFallbackPrompt;
		return this.enqueue(async () => {
			let output = "";
			let outcome: PromptRunOutcome = { type: "error", error: new Error("Prompt did not start") };
			try {
				await this.switchToSession(sessionPath, { cwdOverride });
				await this.alignConfiguredModelToSession();
				if (lifecycle?.shouldStart && !(await lifecycle.shouldStart())) {
					outcome = { type: "aborted", reason: "cancelled_before_start", fullText: "" };
				} else {
					this.steerTracker.reset();
					this.activePromptToken = lifecycle?.token ?? null;
					await lifecycle?.onStart?.();
					const result = await this.executeSessionPrompt({
						session: this.getSession(),
						prompt,
						images,
						imageFallbackPrompt,
						attachmentContext,
						onEvent,
						logLabel: "runPromptStreamingInSession",
						logMeta: { sessionPath },
						logAutoRetry: false,
					});
					output = result.output;
					if (lifecycle?.isCancellationRequested?.()) {
						outcome = { type: "aborted", reason: "cancelled", fullText: output.trim() };
					} else if (result.streamError) {
						outcome = { type: "error", error: new Error(result.streamError), fullText: output.trim() };
					} else {
						outcome = { type: "completed", fullText: output.trim() };
					}
				}
			} catch (error) {
				outcome = lifecycle?.isCancellationRequested?.()
					? { type: "aborted", reason: "cancelled", error, fullText: output.trim() }
					: { type: "error", error, fullText: output.trim() };
			}

			// Record the post-turn file revision so this runtime's own appends do
			// not look like external edits on the next turn.
			this.markSessionFileLoaded(sessionPath);
			try {
				await finalizePromptRun(outcome, lifecycle, sessionPath);
			} finally {
				if (this.activePromptToken === lifecycle?.token) this.activePromptToken = null;
			}
			if (outcome.type === "error") throw outcome.error instanceof Error ? outcome.error : new Error("Prompt failed");
			return outcome.fullText ?? "";
		});
	}
}
