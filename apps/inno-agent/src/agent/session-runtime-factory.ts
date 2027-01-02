import {
	createAgentSessionFromServices,
	createAgentSessionRuntime,
	createAgentSessionServices,
	ModelRegistry,
	type ModelRuntime,
	SessionManager,
	SettingsManager,
	type AgentSession,
	type AgentSessionRuntime,
	type AgentSessionRuntimeDiagnostic,
	type SessionStartEvent,
} from "@earendil-works/pi-coding-agent";
import type { ChannelRegistry } from "../channels/channel.js";
import { logger } from "../logger.js";
import { resolveChatThinkingLevel } from "../shared/thinking-settings.js";
import { applyDefaultProviderTimeoutAsync, syncProgressiveDefaultToolsAsync } from "./pi-settings-sync.js";
import type { ConfigHolder } from "./config-holder.js";
import { assembleSessionExtensionFactories } from "./extensions/session-extensions.js";
import type { InnoExtensionDeps } from "./inno-extension.js";
import { ModelRuntimeProvider } from "./model-runtime-provider.js";
import type { RuntimePaths } from "../runtime.js";

/**
 * pi >= 0.80.8 removed `modelRegistry` from AgentSession/AgentSessionServices
 * in favour of the async `modelRuntime`. `ModelRegistry` remains as the
 * synchronous facade the SDK itself exposes to extensions, so we wrap the
 * runtime on demand — it is a stateless delegate, cheap to construct.
 */
function registryOf(source: { modelRuntime: ModelRuntime }): ModelRegistry {
	return new ModelRegistry(source.modelRuntime);
}

export interface CreateSessionRuntimeOptions {
	paths: RuntimePaths;
	cwd: string;
	agentDir: string;
	configHolder: ConfigHolder;
	channelRegistry?: ChannelRegistry;
	extensionDeps?: InnoExtensionDeps;
	disableLocalMcp?: boolean;
	sandbox?: boolean;
	modelProvider: ModelRuntimeProvider;
	switchToSession: (sessionPath: string) => Promise<void>;
	beforeBind?: () => void;
}

export async function createSessionRuntime(options: CreateSessionRuntimeOptions): Promise<{
	runtime: AgentSessionRuntime;
	session: AgentSession;
}> {
	const {
		paths,
		cwd,
		agentDir,
		configHolder,
		channelRegistry,
		extensionDeps,
		disableLocalMcp,
		sandbox,
		modelProvider,
	} = options;
	const { extensionFactories, codemodeEnabled, progressiveSearchEnabled } = await assembleSessionExtensionFactories({
		configHolder,
		paths,
		channelRegistry,
		deps: extensionDeps,
		disableLocalMcp,
		sandbox,
	});

	if (!extensionDeps?.workerHost) {
		await applyDefaultProviderTimeoutAsync(agentDir, 600_000);
		await syncProgressiveDefaultToolsAsync(agentDir, {
			codemode: codemodeEnabled,
			toolSearch: progressiveSearchEnabled,
		});
	}
	// PI persists model and thinking changes through its settings manager. Keep
	// the SDK's effective project/global values without handing Workers a writer.
	const settings = SettingsManager.create(cwd, agentDir);
	const settingsManager = extensionDeps?.workerHost ? SettingsManager.inMemory(settings.getSettings()) : settings;
	modelProvider.reset();

	const createRuntime = async ({
		cwd: runtimeCwd,
		agentDir: runtimeAgentDir,
		sessionManager,
		sessionStartEvent,
	}: {
		cwd: string;
		agentDir: string;
		sessionManager: SessionManager;
		sessionStartEvent?: SessionStartEvent;
	}) => {
		const services = await createAgentSessionServices({
			cwd: runtimeCwd,
			agentDir: runtimeAgentDir,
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
		modelProvider.syncProvidersInto(registry, currentConfig);
		await registry.refresh();
		const defaultModel = registry.find(currentConfig.defaultProvider, currentConfig.defaultModel);
		const created = await createAgentSessionFromServices({
			services,
			sessionManager,
			sessionStartEvent,
			model: defaultModel,
		});
		const diagnostics: AgentSessionRuntimeDiagnostic[] = [...services.diagnostics];
		return { ...created, services, diagnostics };
	};

	const sessionManager = SessionManager.create(cwd, paths.sessionDir);
	const runtime = await createAgentSessionRuntime(createRuntime, { cwd, agentDir, sessionManager });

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
					await options.switchToSession(sessionPath);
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
		const activeNames = target.getActiveToolNames();
		const readOnlyDiscoveryTools = ["ls", "find", "grep"];
		if (readOnlyDiscoveryTools.some((name) => !activeNames.includes(name))) {
			target.setActiveToolsByName([...new Set([...activeNames, ...readOnlyDiscoveryTools])]);
		}
	};

	options.beforeBind?.();
	await bindSessionExtensions(runtime.session);
	runtime.setRebindSession(bindSessionExtensions);
	return { runtime, session: runtime.session };
}
