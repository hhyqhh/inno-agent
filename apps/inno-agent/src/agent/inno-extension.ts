/**
 * Inno Agent PI Extension composition root.
 *
 * Delegates cohesive responsibilities to `agent/extensions/*`:
 * - `workspace-context.ts`: workspace path resolution, `agent.md`, linked skills, `before_agent_start`
 * - `workspace-guard.ts`: mutation containment, linked-workspace restrictions, `open` guard, tool error logging
 * - `domain-tools.ts`: L1/L2/L3 capabilities, slash commands, Document/OCR/Tavily/Office/Practice tools
 * - `bundled-plugins.ts`: shared-jiti loading of bundled third-party TS PI plugins
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createBashTool, type ExtensionAPI, type ExtensionFactory, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { num, opt, str } from "@earendil-works/pi-schema";
import { toolObj } from "../shared/define-inno-tool.js";
import { createBashEnvSpawnHook } from "../utils/subprocess-env.js";
import { setDefaultModel, updateConfigAsync } from "../config.js";
import { createDefaultCapabilities } from "../bootstrap/default-capabilities.js";
import type { AgentCapabilityFactory, WorkerHostServices } from "./capabilities.js";
import type { ConfigHolder } from "./config-holder.js";
import type { UnoCaller } from "./office-tools.js";
import type { PermissionBridge } from "./permission-bridge.js";
import type { QuestionBridge } from "./question-bridge.js";
import { toSdkModel } from "./model-registration.js";
import {
	INNO_SLASH_COMMAND_NAMES,
	INNO_WEB_SAFE_COMMAND_NAMES,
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
import type { SubagentEventBus } from "./extensions/bundled-plugins.js";
import { registerBundledPlugins } from "./extensions/bundled-plugins.js";
import { registerCompactionCachePolicy } from "./extensions/compaction-cache-policy.js";
import { registerDomainTools } from "./extensions/domain-tools.js";
import { registerHookContextIsolation } from "./extensions/hook-context-isolation.js";
import { registerTurnContextHook } from "./native-image-fallback.js";
import {
	buildLinkedWorkspaceSkillsSection,
	formatLinkedWorkspacesSection,
	registerWorkspaceContextHook,
	resolveActiveWorkspaceDirAsync,
	resolveAllowedReadDirs,
} from "./extensions/workspace-context.js";
import { registerWorkspaceGuards } from "./extensions/workspace-guard.js";

const suppressDefaultModelPersistStorage = new AsyncLocalStorage<boolean>();

/** Run a scoped per-turn model switch without overwriting the global default model config. */
export function withSuppressedDefaultModelPersist<T>(fn: () => Promise<T>): Promise<T> {
	return suppressDefaultModelPersistStorage.run(true, fn);
}

const INNO_VERSION = "0.0.1";

/**
 * Default and upper-bound wall-clock timeouts for agent `bash` calls.
 * Prevents unbounded commands (e.g. `grep -rl` over multi-GB directories)
 * from silently blocking a turn and queued steer messages indefinitely.
 */
export const DEFAULT_BASH_TIMEOUT_SECONDS = 60;
export const MAX_BASH_TIMEOUT_SECONDS = 600;

export function resolveBashTimeoutSeconds(requested?: number): {
	timeoutSeconds: number;
	appliedDefault: boolean;
	clamped: boolean;
} {
	if (requested === undefined) {
		return { timeoutSeconds: DEFAULT_BASH_TIMEOUT_SECONDS, appliedDefault: true, clamped: false };
	}
	if (typeof requested !== "number" || !Number.isFinite(requested) || requested <= 0) {
		throw new Error("Invalid timeout: must be a positive finite number of seconds");
	}
	if (requested > MAX_BASH_TIMEOUT_SECONDS) {
		return { timeoutSeconds: MAX_BASH_TIMEOUT_SECONDS, appliedDefault: false, clamped: true };
	}
	return { timeoutSeconds: requested, appliedDefault: false, clamped: false };
}

export type { ConfigHolder };
export {
	INNO_SLASH_COMMAND_NAMES,
	INNO_WEB_SAFE_COMMAND_NAMES,
	buildLinkedWorkspaceSkillsSection,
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
	/** Present only in Agent Workers. Master owns the shared databases and plugin settings. */
	workerHost?: WorkerHostServices;
	/** Per-turn immutable workspace snapshot supplied by Master in worker-pool mode. */
	getTurnWorkspaceSnapshot?: () => TurnWorkspaceSnapshot | null;
	/** Fail closed in workspace guards when active workspace context is unavailable (worker-pool mode). */
	requireWorkspaceGuard?: boolean;
	/** Called when `pi-subagents` registers so host observability bridges can attach to `pi.events`. */
	onSubagentEventBus?: (events: SubagentEventBus) => void;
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
			// Explicit per-turn targetModel overrides must never mutate global defaults.
			if (suppressDefaultModelPersistStorage.getStore()) return;
			const cfg = configHolder.current;
			if (!cfg.providers[event.model.provider]) return;
			// Skip echoing persistDefaultModel back to Master when config:sync or
			// alignConfiguredModelToSession already updated configHolder to this model;
			// otherwise the redundant configStore.mutate triggers another pool syncConfig
			// while the worker is still busy and kills it as stale.
			if (cfg.defaultProvider === event.model.provider && cfg.defaultModel === event.model.id) return;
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
			getActiveWorkspaceDir: () => resolveActiveWorkspaceDirAsync(paths, deps),
			getAllowedReadDirs: () => resolveAllowedReadDirs(paths, deps),
			workerHost: deps?.workerHost,
		});

		// Strip Inno/PI runtime boundary env vars (Layer A) and parent-only
		// provider/channel secrets (Layer B) from every agent bash subprocess
		// (modeled on minimax-code's bash-subprocess-env.ts). When `--sandbox`
		// is active, pi-sandbox loads afterwards and wraps bash in OS sandboxing.
		const bashEnvHook = createBashEnvSpawnHook({ mode: "scrub" });
		const baseBashTool = createBashTool(paths.workspaceDir, { spawnHook: bashEnvHook });
		const bashDescription = `${baseBashTool.description.replace(/\s*Optionally provide a timeout in seconds\.?\s*$/, "")} Defaults to a ${DEFAULT_BASH_TIMEOUT_SECONDS}s timeout (max ${MAX_BASH_TIMEOUT_SECONDS}s); pass \`timeout\` explicitly for legitimately long builds, installs, or test suites. Avoid unbounded recursive scans over large or binary directories (e.g. \`~\`, \`~/.codex\`, \`node_modules\`, SQLite files).`;
		const bashParameters = toolObj({
			command: str({ description: "Shell command to execute" }),
			description: opt(str({
				description: "Short human-readable summary of what this command does for the timeline UI (e.g. 'Check git status' or '生成 Word 文档'). Keep concise.",
			})),
			timeout: opt(num({
				description: `Timeout in seconds (optional; defaults to ${DEFAULT_BASH_TIMEOUT_SECONDS}s, max ${MAX_BASH_TIMEOUT_SECONDS}s). Pass a larger value explicitly for long-running builds, installs, or test suites.`,
			})),
		});
		pi.registerTool({
			...baseBashTool,
			description: bashDescription,
			parameters: bashParameters as unknown as typeof baseBashTool.parameters,
			execute: async (id, params, signal, onUpdate, ctx) => {
				const effectiveCwd = ctx?.cwd || await resolveActiveWorkspaceDirAsync(paths, deps);
				const scopedBash = effectiveCwd === paths.workspaceDir
					? baseBashTool
					: createBashTool(effectiveCwd, { spawnHook: bashEnvHook });
				const { description: _description, ...execParams } = params as {
					command: string;
					timeout?: number;
					description?: string;
				};
				const { timeoutSeconds, appliedDefault } = resolveBashTimeoutSeconds(execParams.timeout);
				try {
					return await scopedBash.execute(id, { ...execParams, timeout: timeoutSeconds }, signal, onUpdate);
				} catch (err) {
					if (err instanceof Error && /Command timed out after \d/.test(err.message)) {
						const hint = appliedDefault
							? `Tip: Default bash timeout is ${DEFAULT_BASH_TIMEOUT_SECONDS}s. Narrow the command scope (e.g. avoid recursive scans over large or binary directories) or retry with an explicit \`timeout\` (up to ${MAX_BASH_TIMEOUT_SECONDS}s) if this command legitimately needs longer.`
							: `Tip: Narrow the command scope, avoid unbounded scans or interactive prompts, or split the work into smaller steps (max \`timeout\` is ${MAX_BASH_TIMEOUT_SECONDS}s).`;
						throw new Error(`${err.message}\n\n${hint}`);
					}
					throw err;
				}
			},
		});

		registerDomainTools(pi, configHolder, paths, capabilities, deps);
		registerWorkspaceGuards(pi, paths, deps, configHolder);
		registerWorkspaceContextHook(pi, configHolder, paths, capabilities, deps);
		registerTurnContextHook(pi);
		registerHookContextIsolation(pi);
		registerCompactionCachePolicy(pi);

		// 4. Bundled third-party TS PI extensions (via shared jiti loader).
		await registerBundledPlugins(pi, configHolder, paths, deps);
	};
}
