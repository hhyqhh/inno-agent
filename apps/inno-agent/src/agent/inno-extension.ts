/**
 * Inno Agent PI Extension composition root.
 *
 * Delegates cohesive responsibilities to `agent/extensions/*`:
 * - `workspace-context.ts`: workspace path resolution, `agent.md`, linked skills, `before_agent_start`
 * - `workspace-guard.ts`: mutation containment, linked-workspace restrictions, `open` guard, tool error logging
 * - `domain-tools.ts`: L1/L2/L3 capabilities, slash commands, Document/OCR/Tavily/Office/Practice tools
 * - `bundled-plugins.ts`: shared-jiti loading of bundled third-party TS PI plugins
 */
import { createBashTool, type ExtensionAPI, type ExtensionFactory, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { createBashEnvSpawnHook } from "../utils/subprocess-env.js";
import { setDefaultModel, updateConfigAsync } from "../config.js";
import { createDefaultCapabilities } from "../bootstrap/default-capabilities.js";
import type { AgentCapabilityFactory } from "./capabilities.js";
import type { ConfigHolder } from "./config-holder.js";
import type { UnoCaller } from "./office-tools.js";
import type { PermissionBridge } from "./permission-bridge.js";
import type { QuestionBridge } from "./question-bridge.js";
import { toSdkModel } from "./model-registration.js";
import {
	COMPACT_NOW_COMMAND,
	COMPACT_NOW_SLASH_COMMAND,
	INNO_SLASH_COMMAND_NAMES,
	INNO_WEB_SAFE_COMMAND_NAMES,
	collapseInnoSlashCommand,
	expandInnoSlashCommand,
	isCompactNowCommand,
} from "../shared/inno-slash-commands.js";
import {
	DEFAULT_CHAT_THINKING_LEVEL,
	resolveChatThinkingLevel,
	setThinkingLevelResolver,
	thinkingPreferenceFor,
} from "../shared/thinking-settings.js";
import { logger } from "../logger.js";
import type { ChannelRegistry } from "../channels/channel.js";
import type { ChannelName } from "../channels/types.js";
import type { RuntimePaths } from "../runtime.js";
import type { WorkspaceRegistry } from "../workspace/workspace-registry.js";
import type { RunRecordStore } from "../terminal/run-record-store.js";
import type { TurnWorkspaceSnapshot } from "./worker-protocol.js";
import { registerBundledPlugins } from "./extensions/bundled-plugins.js";
import { registerCompactionCachePolicy } from "./extensions/compaction-cache-policy.js";
import { registerDomainTools } from "./extensions/domain-tools.js";
import { registerHookContextIsolation } from "./extensions/hook-context-isolation.js";
import {
	buildLinkedWorkspaceSkillsSection,
	formatLinkedWorkspacesSection,
	registerWorkspaceContextHook,
	resolveActiveWorkspaceDir,
	resolveAllowedReadDirs,
} from "./extensions/workspace-context.js";
import { registerWorkspaceGuards } from "./extensions/workspace-guard.js";

const INNO_VERSION = "0.0.1";

export type { ConfigHolder };
export {
	COMPACT_NOW_COMMAND,
	COMPACT_NOW_SLASH_COMMAND,
	INNO_SLASH_COMMAND_NAMES,
	INNO_WEB_SAFE_COMMAND_NAMES,
	buildLinkedWorkspaceSkillsSection,
	collapseInnoSlashCommand,
	expandInnoSlashCommand,
	formatLinkedWorkspacesSection,
	isCompactNowCommand,
};

export interface InnoExtensionDeps {
	workspaceRegistry?: WorkspaceRegistry;
	runRecordStore?: RunRecordStore;
	/** Additional host-provided tools (e.g. scheduler tools) injected by entrypoints so `agent/` never imports `scheduler/`. */
	extraTools?: ToolDefinition[];
	/** Pluggable domain capability factory (memory, channels, skill-generator). Defaults to `createDefaultCapabilities`. */
	capabilityFactory?: AgentCapabilityFactory;
	getCurrentSessionId?: () => string;
	/** Tag the active session as having interacted with a channel (file send, etc.). */
	recordChannelInteraction?: (channel: ChannelName) => void;
	/** Queue a resource reload after a generated skill is saved (server mode). */
	onSkillsChanged?: () => void;
	/**
	 * Server-owned single writer for persisting model_select changes so the
	 * extension never bypasses the server's serialized config state.
	 */
	persistDefaultModel?: (provider: string, model: string) => Promise<void> | void;
	/** Optional UNO caller (HostRpc proxy in worker-pool mode; defaults to local UnoSidecar). */
	unoCaller?: UnoCaller;
	/** Optional scoped bridges (defaults to process singletons in single-process mode). */
	questionBridge?: QuestionBridge;
	permissionBridge?: PermissionBridge;
	/** Disable in-worker L3 turn_end indexing when Master owns serialized L3 writes. */
	disableL3TurnIndexing?: boolean;
	/** Per-turn immutable workspace snapshot supplied by Master in worker-pool mode. */
	getTurnWorkspaceSnapshot?: () => TurnWorkspaceSnapshot | null;
	/** Fail closed in workspace guards when active workspace context is unavailable (worker-pool mode). */
	requireWorkspaceGuard?: boolean;
}

export function createInnoExtension(
	configHolder: ConfigHolder,
	paths: RuntimePaths,
	channelRegistry?: ChannelRegistry,
	deps?: InnoExtensionDeps,
): ExtensionFactory {
	return async (pi: ExtensionAPI) => {
		setThinkingLevelResolver((model) => thinkingPreferenceFor(configHolder.current, model));

		// 1. Register configured backend model providers.
		const config = configHolder.current;
		for (const [providerId, providerConfig] of Object.entries(config.providers)) {
			pi.registerProvider(providerId, {
				baseUrl: providerConfig.baseUrl,
				apiKey: providerConfig.apiKey || "local",
				api: providerConfig.api ?? "openai-completions",
				headers: providerConfig.headers,
				authHeader: providerConfig.authHeader,
				models: providerConfig.models.map((m) => toSdkModel(m, providerConfig)),
			});
		}

		// 2. Session lifecycle: thinking-level sync, TUI header, and default-model persistence.
		pi.on("session_start", async (_event, ctx) => {
			if (ctx.model) {
				const chatLevel = resolveChatThinkingLevel(configHolder.current, ctx.model)
					?? (ctx.model.reasoning ? DEFAULT_CHAT_THINKING_LEVEL : undefined);
				if (chatLevel !== undefined) pi.setThinkingLevel(chatLevel);
			}
			if (ctx.hasUI) {
				ctx.ui.setHeader((_tui, theme) => ({
					render(_width: number): string[] {
						const logo = theme.bold(theme.fg("accent", "inno")) + theme.fg("dim", ` v${INNO_VERSION}`);
						const hints = [
							"escape interrupt",
							"ctrl+c/ctrl+d clear/exit",
							"/ commands",
							"! bash",
							"ctrl+o more",
						].join(theme.fg("muted", " · "));
						const onboarding = theme.fg("dim", "Inno is your personal learning agent with L1 learner profile memory.");
						return ["", `${logo}`, `${hints}`, `${onboarding}`];
					},
					invalidate() {},
				}));
				ctx.ui.setTitle("inno");
			}
		});

		pi.on("model_select", async (event) => {
			const chatLevel = resolveChatThinkingLevel(configHolder.current, event.model)
				?? (event.model.reasoning ? DEFAULT_CHAT_THINKING_LEVEL : undefined);
			if (chatLevel !== undefined) pi.setThinkingLevel(chatLevel);
			const cfg = configHolder.current;
			if (!cfg.providers[event.model.provider]) return;
			try {
				if (deps?.persistDefaultModel) {
					await deps.persistDefaultModel(event.model.provider, event.model.id);
				} else {
					configHolder.current = await updateConfigAsync(
						paths.configPath,
						(latest) => setDefaultModel(latest, event.model.provider, event.model.id),
						cfg,
					);
				}
			} catch (err) {
				logger.warn({ err, provider: event.model.provider, modelId: event.model.id }, "model_select: failed to persist default model to config");
			}
		});

		// 3. Domain capabilities, tools, slash commands, and turn_end L3 hook.
		const capabilityFactory = deps?.capabilityFactory ?? createDefaultCapabilities;
		const capabilities = capabilityFactory({
			configHolder,
			paths,
			channelRegistry,
			workspaceRegistry: deps?.workspaceRegistry,
			getCurrentSessionId: deps?.getCurrentSessionId,
			recordChannelInteraction: deps?.recordChannelInteraction,
			onSkillsChanged: deps?.onSkillsChanged,
			getActiveWorkspaceDir: () => resolveActiveWorkspaceDir(paths, deps),
			getAllowedReadDirs: () => resolveAllowedReadDirs(paths, deps),
		});

		// Strip Inno/PI runtime boundary env vars (Layer A) and parent-only
		// provider/channel secrets (Layer B) from every agent bash subprocess
		// (modeled on minimax-code's bash-subprocess-env.ts). When `--sandbox`
		// is active, pi-sandbox loads afterwards and wraps bash in OS sandboxing.
		const bashEnvHook = createBashEnvSpawnHook({ mode: "scrub" });
		const baseBashTool = createBashTool(paths.workspaceDir, { spawnHook: bashEnvHook });
		pi.registerTool({
			...baseBashTool,
			execute: async (id, params, signal, onUpdate, ctx) => {
				const effectiveCwd = ctx?.cwd || resolveActiveWorkspaceDir(paths, deps);
				const scopedBash = effectiveCwd === paths.workspaceDir
					? baseBashTool
					: createBashTool(effectiveCwd, { spawnHook: bashEnvHook });
				return scopedBash.execute(id, params, signal, onUpdate);
			},
		});

		registerDomainTools(pi, configHolder, paths, capabilities, deps);
		registerWorkspaceGuards(pi, paths, deps, configHolder);
		registerWorkspaceContextHook(pi, configHolder, paths, capabilities, deps);
		registerHookContextIsolation(pi);
		registerCompactionCachePolicy(pi);

		// 4. Bundled third-party TS PI extensions (via shared jiti loader).
		await registerBundledPlugins(pi, configHolder, paths, deps);
	};
}
