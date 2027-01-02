import { join } from "node:path";
import {
	getAgentDir,
	ModelRegistry,
	ModelRuntime,
	type AgentSession,
	type AgentSessionRuntime,
} from "@earendil-works/pi-coding-agent";
import type { CredentialStore, Model } from "@earendil-works/pi-ai";
import type { InnoConfig } from "../config.js";
import { logger } from "../logger.js";
import { withSuppressedDefaultModelPersist } from "./inno-extension.js";
import { DEFAULT_CHAT_THINKING_LEVEL, resolveChatThinkingLevel } from "../shared/thinking-settings.js";
import type { ConfigHolder } from "./config-holder.js";
import { toSdkModel } from "./model-registration.js";
import type { TurnTargetModel } from "./worker-protocol.js";

/**
 * Shared helper that reconciles Inno's configured providers into a PI
 * `ModelRegistry`. Removes providers that were previously registered by Inno
 * but deleted from `config.providers`, registers all current providers, and
 * records the active set.
 */
function registerConfiguredProviders(
	registry: ModelRegistry,
	config: InnoConfig,
	registeredProviderIds: Set<string>,
): { providerIds: string[]; modelCount: number } {
	for (const providerId of registeredProviderIds) {
		if (!config.providers[providerId]) {
			registry.unregisterProvider(providerId);
			registeredProviderIds.delete(providerId);
		}
	}

	const providerIds: string[] = [];
	let modelCount = 0;
	for (const [providerId, providerConfig] of Object.entries(config.providers)) {
		registry.registerProvider(providerId, {
			baseUrl: providerConfig.baseUrl,
			apiKey: providerConfig.apiKey || "local",
			api: providerConfig.api ?? "openai-completions",
			headers: providerConfig.headers,
			authHeader: providerConfig.authHeader,
			models: providerConfig.models.map((model) => toSdkModel(model, providerConfig)),
		});
		registeredProviderIds.add(providerId);
		providerIds.push(providerId);
		modelCount += providerConfig.models.length;
	}

	return { providerIds, modelCount };
}

export interface StandaloneModelRuntimeOptions {
	agentDir?: string;
	authPath?: string;
	modelsPath?: string | null;
	credentials?: CredentialStore;
}

export interface ModelRuntimeSource {
	getModelRegistry(): ModelRegistry | null;
	getDefaultModel(): Model<any> | undefined;
	getConfig(): InnoConfig | null;
	getAvailableModels(): Model<any>[];
	refreshConfiguredProviders(config: InnoConfig): Promise<void>;
	syncConfig(config: InnoConfig): void;
}

/**
 * Lightweight model/provider/auth facade decoupled from PI `AgentSession`.
 *
 * Supports two backing modes:
 * - Attached mode: wraps an active `AgentSessionRuntime`'s `modelRuntime`
 *   (used by `PiSessionRuntime` and Master during the Phase 3B transition).
 * - Standalone mode: constructs a bare `ModelRuntime` via `initStandalone()`
 *   with zero `AgentSession`, MCP, or extension startup overhead (enabling
 *   Master-side `/btw`, `completePromptOnce`, and provider listing without
 *   booting a full PI session in Phase 4).
 */
export class ModelRuntimeProvider implements ModelRuntimeSource {
	private configHolder: ConfigHolder | null = null;
	private getAttachedRuntime: (() => AgentSessionRuntime | null) | null = null;
	private standaloneRuntime: ModelRuntime | null = null;
	private readonly registeredProviderIds = new Set<string>();

	/** Attach this provider to an existing `AgentSessionRuntime` accessor. */
	attachSessionRuntime(
		getRuntime: () => AgentSessionRuntime | null,
		configHolder: ConfigHolder,
	): void {
		this.getAttachedRuntime = getRuntime;
		this.configHolder = configHolder;
		this.standaloneRuntime = null;
	}

	/**
	 * Reconcile `config.providers` into an arbitrary `ModelRegistry` while keeping
	 * this provider as the single owner of `registeredProviderIds`. Used both on
	 * initial/replacement session creation and during runtime provider refreshes.
	 */
	syncProvidersInto(registry: ModelRegistry, config: InnoConfig): { providerIds: string[]; modelCount: number } {
		return registerConfiguredProviders(registry, config, this.registeredProviderIds);
	}

	/** Detach any bound runtime or standalone `ModelRuntime`. */
	reset(): void {
		this.getAttachedRuntime = null;
		this.standaloneRuntime = null;
		this.configHolder = null;
		this.registeredProviderIds.clear();
	}

	/**
	 * Initialize a lightweight, session-less `ModelRuntime` backed directly by
	 * PI's credential store and `models.json`, then register all Inno-configured
	 * providers. Safe for Master processes that do not own an `AgentSession`.
	 */
	async initStandalone(config: InnoConfig, options: StandaloneModelRuntimeOptions = {}): Promise<void> {
		const agentDir = options.agentDir ?? getAgentDir();
		const authPath = options.authPath ?? join(agentDir, "auth.json");
		const modelsPath = options.modelsPath === undefined ? join(agentDir, "models.json") : options.modelsPath;
		const modelRuntime = await ModelRuntime.create({
			...(options.credentials ? { credentials: options.credentials } : {}),
			authPath,
			modelsPath,
			refreshOnCreate: false,
		});
		this.getAttachedRuntime = null;
		this.standaloneRuntime = modelRuntime;
		this.configHolder = { current: config };
		this.registeredProviderIds.clear();

		const registry = new ModelRegistry(modelRuntime);
		registerConfiguredProviders(registry, config, this.registeredProviderIds);
		await registry.refresh();
	}

	getConfig(): InnoConfig | null {
		return this.configHolder?.current ?? null;
	}

	syncConfig(config: InnoConfig): void {
		if (this.configHolder) {
			this.configHolder.current = config;
		} else {
			this.configHolder = { current: config };
		}
	}

	getModelRegistry(): ModelRegistry | null {
		const attached = this.getAttachedRuntime?.();
		if (attached) return new ModelRegistry(attached.session.modelRuntime);
		if (this.standaloneRuntime) return new ModelRegistry(this.standaloneRuntime);
		return null;
	}

	getDefaultModel(): Model<any> | undefined {
		const attached = this.getAttachedRuntime?.();
		if (attached?.session.model) return attached.session.model;
		const registry = this.getModelRegistry();
		const config = this.configHolder?.current;
		if (!registry || !config) return undefined;
		return registry.find(config.defaultProvider, config.defaultModel);
	}

	getAvailableModels(): Model<any>[] {
		const registry = this.getModelRegistry();
		if (!registry) return [];
		// Fire-and-forget: refresh() is async since pi 0.80.8; getAvailable()
		// returns the current snapshot synchronously, refreshed list lands on the
		// next read.
		void registry.refresh();
		return registry.getAvailable();
	}

	async refreshConfiguredProviders(config: InnoConfig): Promise<void> {
		const registry = this.getModelRegistry();
		if (!registry) {
			throw new Error("Model runtime not initialized.");
		}
		this.syncConfig(config);
		const { providerIds, modelCount } = registerConfiguredProviders(
			registry,
			config,
			this.registeredProviderIds,
		);
		await registry.refresh();
		logger.info({ providerIds, modelCount }, "Providers refreshed");
	}

	/** Align an active session's model and thinking level to an explicit turn target or config defaults. */
	async alignSessionModel(
		session: Pick<AgentSession, "model" | "setModel" | "setThinkingLevel">,
		cfg: InnoConfig | null | undefined,
		targetModel?: TurnTargetModel,
	): Promise<void> {
		const provider = targetModel?.provider || cfg?.defaultProvider;
		const modelId = targetModel?.modelId || cfg?.defaultModel;
		if (!provider || !modelId) return;
		const current = session.model;
		if (current?.provider !== provider || current?.id !== modelId) {
			const registry = this.getModelRegistry();
			let target = registry?.find(provider, modelId);
			if (!target && targetModel?.provider && targetModel?.modelId) {
				await registry?.refresh();
				target = registry?.find(provider, modelId);
			}
			if (target) {
				if (targetModel?.provider && targetModel?.modelId) {
					await withSuppressedDefaultModelPersist(() => session.setModel(target));
				} else {
					await session.setModel(target);
				}
			}
		}
		const effectiveModel = session.model;
		if (targetModel?.thinkingLevel !== undefined) {
			session.setThinkingLevel(targetModel.thinkingLevel);
		} else if (effectiveModel && cfg) {
			const chatLevel = resolveChatThinkingLevel(cfg, effectiveModel)
				?? (effectiveModel.reasoning ? DEFAULT_CHAT_THINKING_LEVEL : undefined);
			if (chatLevel !== undefined) session.setThinkingLevel(chatLevel);
		}
	}
}
