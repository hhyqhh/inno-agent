import {
	ModelRegistry,
	type AgentSessionRuntime,
	type ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import { clampThinkingLevel, getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { AssistantMessage, Model, ModelThinkingLevel, UserMessage } from "@earendil-works/pi-ai";
import { complete, completeSimple, stream, streamSimple } from "@earendil-works/pi-ai/compat";
import { resolveModelRoute, type InnoConfig } from "../config.js";
import { logger } from "../logger.js";
import { resolveChatThinkingLevel, resolveDefaultThinkingLevel } from "../shared/thinking-settings.js";
import type { ModelRuntimeSource } from "./model-runtime-provider.js";

const ANTHROPIC_CLEAN_EOF_ERROR = "Anthropic stream ended before message_stop";

function resolveSideModel(
	sessionModel: Model<any> | undefined,
	registry: ModelRegistry,
	config: InnoConfig | null,
	override?: { provider: string; id: string },
): Model<any> | undefined {
	if (override) {
		return registry.find(override.provider, override.id) ?? sessionModel;
	}
	const fastSide = resolveModelRoute(config, "fastSide");
	if (fastSide) {
		const routed = registry.find(fastSide.provider, fastSide.model);
		if (routed) return routed;
		logger.debug(
			{ provider: fastSide.provider, model: fastSide.model },
			"modelRouting.fastSide model not found in registry; falling back to active session model",
		);
	}
	return sessionModel;
}

/** Which thinking level a side-channel completion runs at. */
export type SideThinking = "lowest" | "default";

export interface SideQuestionResult {
	answer: string;
	thinking?: string;
	startedAt: string;
	finishedAt: string;
}

export interface SideQuestionInput {
	contextDigest: string;
	thread: Array<{ question: string; answer: string }>;
	question: string;
	maxTokens?: number;
	timeoutMs?: number;
	signal?: AbortSignal;
	modelOverride?: { provider: string; id: string };
	thinkingLevelOverride?: ModelThinkingLevel;
	/** Optional automatic thinking mode when `thinkingLevelOverride` is unset (`"lowest"` picks the model's lowest supported level). */
	thinkingMode?: SideThinking;
	systemPromptOverride?: string;
}

export interface SideQuestionStreamCallbacks {
	onThinkingDelta?: (delta: string) => void;
	onTextDelta?: (delta: string) => void;
}

export type SideCompletionDeps =
	| {
		modelProvider: ModelRuntimeSource;
		getRuntime?: () => AgentSessionRuntime | null;
		getConfig?: () => InnoConfig | null;
	}
	| {
		modelProvider?: undefined;
		getRuntime: () => AgentSessionRuntime | null;
		getConfig: () => InnoConfig | null;
	};

function registryOf(source: { modelRuntime: ModelRuntime }): ModelRegistry {
	return new ModelRegistry(source.modelRuntime);
}

function resolveRuntimeHandles(deps: SideCompletionDeps): {
	registry: ModelRegistry;
	defaultModel: Model<any> | undefined;
	config: InnoConfig | null;
} | null {
	if (deps.modelProvider) {
		const registry = deps.modelProvider.getModelRegistry();
		if (!registry) return null;
		return {
			registry,
			defaultModel: deps.modelProvider.getDefaultModel(),
			config: deps.getConfig ? deps.getConfig() : deps.modelProvider.getConfig(),
		};
	}
	const runtime = deps.getRuntime?.();
	if (!runtime) return null;
	return {
		registry: registryOf(runtime.session),
		defaultModel: runtime.session.model,
		config: deps.getConfig?.() ?? null,
	};
}

function buildSideQuestionPayload(
	input: SideQuestionInput,
	model: Model<any>,
	config: InnoConfig | null,
) {
	const messages: Array<UserMessage | AssistantMessage> = [];
	if (input.contextDigest) {
		messages.push({
			role: "user" as const,
			content: [{ type: "text" as const, text: input.contextDigest }],
			timestamp: Date.now(),
		});
	}
	for (const exchange of input.thread) {
		messages.push(
			{ role: "user" as const, content: [{ type: "text" as const, text: exchange.question }], timestamp: Date.now() },
			{
				role: "assistant" as const,
				content: [{ type: "text" as const, text: exchange.answer }],
				api: model.api,
				provider: model.provider,
				model: model.id,
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, totalTokens: 0 },
				stopReason: "stop" as const,
				timestamp: Date.now(),
			} as AssistantMessage,
		);
	}
	messages.push({
		role: "user" as const,
		content: [{ type: "text" as const, text: input.question }],
		timestamp: Date.now(),
	});

	// The side answer is conversation content, so it runs at the chat level
	// unless the caller explicitly pinned a thinking level or requested lowest effort.
	const supportedLevels = getSupportedThinkingLevels(model);
	let chatLevel: ModelThinkingLevel | undefined;
	if (input.thinkingLevelOverride !== undefined) {
		chatLevel = supportedLevels.length > 0
			? clampThinkingLevel(model, input.thinkingLevelOverride)
			: undefined;
	} else if (input.thinkingMode === "lowest") {
		chatLevel = supportedLevels[0];
	} else {
		chatLevel = resolveChatThinkingLevel(config ?? { providers: {} }, model);
	}
	const context = {
		systemPrompt: input.systemPromptOverride ?? [
			"你是学习对话的“旁注问答”通道。学生正在主线学习对话中,临时向你提了一个顺带的问题。",
			"规则:基于提供的对话片段回答;简洁直接,不要把回答扩展成一节新课;不要声称自己查阅了资料或运行了程序(你没有工具);",
			"如果问题与对话片段无关,直接回答问题本身即可;如果片段缺失或不足,明说“主对话里还没有相关信息”。",
			"用中文回答,除非学生用其他语言提问。",
		].join("\n"),
		messages,
	};
	return { chatLevel, context };
}

function extractSideQuestionParts(content: AssistantMessage["content"]): { answer: string; thinking: string } {
	const answer = content
		.filter((item): item is { type: "text"; text: string } => item.type === "text")
		.map((item) => item.text)
		.join("\n")
		.trim();
	const thinking = content
		.filter((item): item is { type: "thinking"; thinking: string } => item.type === "thinking" && typeof (item as { thinking?: unknown }).thinking === "string")
		.map((item) => item.thinking)
		.join("\n\n")
		.trim();
	return { answer, thinking };
}

/**
 * Stateless tool-less side-channel completions (`completePromptOnce` for UI
 * metadata such as titles/drafts, and `completeSideQuestion` / `streamSideQuestion`
 * for the "btw" side panel). Deliberately bypasses the shared prompt queue so
 * slow side calls can never block chat or session switches.
 */
export function createSideCompletionRunner(deps: SideCompletionDeps) {
	async function completePromptOnce(
		prompt: string,
		maxTokens = 64,
		timeoutMs = 20_000,
		thinking: SideThinking = "default",
	): Promise<string> {
		const handles = resolveRuntimeHandles(deps);
		if (!handles) {
			logger.warn("completePromptOnce skipped: runtime not initialized");
			return "";
		}
		const { registry, defaultModel, config } = handles;
		const model = resolveSideModel(defaultModel, registry, config);
		if (!model) {
			logger.warn("completePromptOnce skipped: no active model");
			return "";
		}

		const auth = await registry.getApiKeyAndHeaders(model);
		if (!auth.ok || !auth.apiKey) {
			logger.warn({ modelId: model.id, provider: model.provider, authOk: auth.ok }, "completePromptOnce skipped: missing auth");
			return "";
		}

		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		const promptStartTime = Date.now();
		const level = thinking === "lowest"
			? getSupportedThinkingLevels(model)[0]
			: resolveDefaultThinkingLevel(config ?? { providers: {} }, model);
		try {
			const context = {
				messages: [
					{
						role: "user" as const,
						content: [{ type: "text" as const, text: prompt }],
						timestamp: Date.now(),
					},
				],
			};
			const options = {
				apiKey: auth.apiKey,
				headers: auth.headers,
				maxTokens,
				signal: controller.signal,
				timeoutMs,
				onPayload: (payload: unknown) => {
					// DeepSeek Flash thinks by default. PI omits the thinking toggle
					// when configured with reasoning=false, so thinking can exhaust
					// the output budget before a draft or title is emitted.
					if (!model.reasoning && model.api === "openai-completions" && model.id === "deepseek-flash"
						&& URL.canParse(model.baseUrl) && new URL(model.baseUrl).hostname === "api.deepseek.com"
						&& payload && typeof payload === "object") {
						return { ...payload, thinking: { type: "disabled" } };
					}
					return undefined;
				},
			};
			const response = level === undefined
				? await complete(model, context, options)
				: await completeSimple(model, context, { ...options, reasoning: level === "off" ? undefined : level });

			const text = response.content
				.filter((item): item is { type: "text"; text: string } => item.type === "text")
				.map((item) => item.text)
				.join("\n")
				.trim();

			const acceptedCleanEof = response.stopReason === "error" && response.errorMessage === ANTHROPIC_CLEAN_EOF_ERROR && text.length > 0;
			if (response.stopReason === "error" && !acceptedCleanEof) {
				logger.warn(
					{ modelId: model.id, api: model.api, errorMessage: response.errorMessage, stopReason: response.stopReason, elapsedMs: Date.now() - promptStartTime },
					"completePromptOnce received error stopReason",
				);
				return "";
			}
			if (!text) {
				logger.warn(
					{
						modelId: model.id,
						api: model.api,
						stopReason: response.stopReason,
						contentTypes: response.content.map((item) => item.type),
						elapsedMs: Date.now() - promptStartTime,
					},
					"completePromptOnce returned empty text",
				);
			}
			return text;
		} catch (err) {
			logger.warn({ err, modelId: model.id, api: model.api, elapsedMs: Date.now() - promptStartTime }, "completePromptOnce failed (non-fatal)");
			return "";
		} finally {
			clearTimeout(timer);
		}
	}

	async function completeSideQuestionDetailed(input: SideQuestionInput): Promise<SideQuestionResult> {
		const startedAt = new Date().toISOString();
		const handles = resolveRuntimeHandles(deps);
		if (!handles) return { answer: "", startedAt, finishedAt: new Date().toISOString() };
		if (input.signal?.aborted) return { answer: "", startedAt, finishedAt: new Date().toISOString() };
		const { registry, defaultModel, config } = handles;
		const model = resolveSideModel(defaultModel, registry, config, input.modelOverride);
		if (!model) return { answer: "", startedAt, finishedAt: new Date().toISOString() };

		const auth = await registry.getApiKeyAndHeaders(model);
		if (!auth.ok || !auth.apiKey) return { answer: "", startedAt, finishedAt: new Date().toISOString() };

		const timeoutMs = input.timeoutMs ?? 60_000;
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		const abortFromCaller = () => controller.abort(input.signal?.reason);
		input.signal?.addEventListener("abort", abortFromCaller, { once: true });
		if (input.signal?.aborted) controller.abort(input.signal.reason);
		const promptStartTime = Date.now();
		try {
			const { chatLevel, context } = buildSideQuestionPayload(input, model, config);
			const options = {
				apiKey: auth.apiKey,
				headers: auth.headers,
				maxTokens: input.maxTokens ?? 2048,
				signal: controller.signal,
				timeoutMs,
			};
			const response = chatLevel === undefined
				? await complete(model, context, options)
				: await completeSimple(model, context, { ...options, reasoning: chatLevel === "off" ? undefined : chatLevel });

			if (response.stopReason === "error" || response.stopReason === "aborted") {
				logger.warn({ errorMessage: response.errorMessage, stopReason: response.stopReason }, "completeSideQuestion received error stopReason");
				return { answer: "", startedAt, finishedAt: new Date().toISOString() };
			}
			const { answer, thinking } = extractSideQuestionParts(response.content);
			return {
				answer,
				...(thinking ? { thinking } : {}),
				startedAt,
				finishedAt: new Date().toISOString(),
			};
		} catch (err) {
			if (!controller.signal.aborted) {
				logger.warn({ err, elapsedMs: Date.now() - promptStartTime }, "completeSideQuestion failed (non-fatal)");
			}
			return { answer: "", startedAt, finishedAt: new Date().toISOString() };
		} finally {
			clearTimeout(timer);
			input.signal?.removeEventListener("abort", abortFromCaller);
		}
	}

	async function completeSideQuestion(input: SideQuestionInput): Promise<string | SideQuestionResult> {
		return completeSideQuestionDetailed(input);
	}

	async function streamSideQuestion(
		input: SideQuestionInput & SideQuestionStreamCallbacks,
	): Promise<SideQuestionResult> {
		const startedAt = new Date().toISOString();
		const handles = resolveRuntimeHandles(deps);
		if (!handles) return { answer: "", startedAt, finishedAt: new Date().toISOString() };
		if (input.signal?.aborted) return { answer: "", startedAt, finishedAt: new Date().toISOString() };
		const { registry, defaultModel, config } = handles;
		const model = resolveSideModel(defaultModel, registry, config, input.modelOverride);
		if (!model) return { answer: "", startedAt, finishedAt: new Date().toISOString() };

		const auth = await registry.getApiKeyAndHeaders(model);
		if (!auth.ok || !auth.apiKey) return { answer: "", startedAt, finishedAt: new Date().toISOString() };

		const timeoutMs = input.timeoutMs ?? 60_000;
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		const abortFromCaller = () => controller.abort(input.signal?.reason);
		input.signal?.addEventListener("abort", abortFromCaller, { once: true });
		if (input.signal?.aborted) controller.abort(input.signal.reason);
		const promptStartTime = Date.now();
		let streamedAnswer = "";
		let streamedThinking = "";
		try {
			const { chatLevel, context } = buildSideQuestionPayload(input, model, config);
			const options = {
				apiKey: auth.apiKey,
				headers: auth.headers,
				maxTokens: input.maxTokens ?? 2048,
				signal: controller.signal,
				timeoutMs,
			};
			const eventStream = chatLevel === undefined
				? stream(model, context, options)
				: streamSimple(model, context, { ...options, reasoning: chatLevel === "off" ? undefined : chatLevel });

			let finalMessage: AssistantMessage | null = null;
			for await (const event of eventStream) {
				if (controller.signal.aborted) break;
				if (event.type === "thinking_delta" && event.delta) {
					streamedThinking += event.delta;
					input.onThinkingDelta?.(event.delta);
				} else if (event.type === "text_delta" && event.delta) {
					streamedAnswer += event.delta;
					input.onTextDelta?.(event.delta);
				} else if (event.type === "done") {
					finalMessage = event.message;
				} else if (event.type === "error") {
					if (!controller.signal.aborted) {
						logger.warn({ errorMessage: event.error.errorMessage, reason: event.reason }, "streamSideQuestion received error event");
					}
					return { answer: "", startedAt, finishedAt: new Date().toISOString() };
				}
			}

			if (controller.signal.aborted) {
				const partialAnswer = streamedAnswer.trim();
				const partialThinking = streamedThinking.trim();
				return {
					answer: partialAnswer,
					...(partialThinking ? { thinking: partialThinking } : {}),
					startedAt,
					finishedAt: new Date().toISOString(),
				};
			}

			const extracted = finalMessage ? extractSideQuestionParts(finalMessage.content) : null;
			const answer = (extracted?.answer || streamedAnswer).trim();
			const thinking = (extracted?.thinking || streamedThinking).trim();
			return {
				answer,
				...(thinking ? { thinking } : {}),
				startedAt,
				finishedAt: new Date().toISOString(),
			};
		} catch (err) {
			if (!controller.signal.aborted) {
				logger.warn({ err, elapsedMs: Date.now() - promptStartTime }, "streamSideQuestion failed (non-fatal)");
			}
			return { answer: "", startedAt, finishedAt: new Date().toISOString() };
		} finally {
			clearTimeout(timer);
			input.signal?.removeEventListener("abort", abortFromCaller);
		}
	}

	return {
		completePromptOnce,
		completeSideQuestion,
		completeSideQuestionDetailed,
		streamSideQuestion,
	};
}
