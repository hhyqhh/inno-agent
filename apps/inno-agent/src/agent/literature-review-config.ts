import {
	isLiteratureReviewEnabled,
	type InnoConfig,
	type InnoLiteratureReviewConfig,
	type InnoProviderConfig,
} from "../config.js";
import { logger } from "../logger.js";
import { assertSafeProbeUrl, readBoundedResponseText, safeOutboundFetch, sameHttpOrigin } from "../utils/network-safety.js";

export interface LiteratureReviewSettingsView {
	enabled: boolean;
	runtimeSupported: boolean;
	chatProvider: string;
	chatModel: string;
	embedding: {
		baseUrl: string;
		model: string;
		apiKey: string;
		configured: boolean;
	};
	semanticScholarApiKey: string;
	mailto: string;
}

export interface LiteratureReviewSettingsPatch {
	enabled?: boolean;
	chatProvider?: string;
	chatModel?: string;
	embedding?: {
		baseUrl?: string;
		model?: string;
		apiKey?: string;
	};
	semanticScholarApiKey?: string;
	mailto?: string;
}

function maskSecret(value: string | undefined): string {
	if (!value) return "";
	// Avoid echoing short secrets back verbatim after the mask prefix.
	return value.length <= 4 ? "****" : `****${value.slice(-4)}`;
}

function stringValue(value: unknown, field: string): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "string") throw new Error(`${field} must be a string`);
	return value.trim();
}

/** The upstream package uses Node 22.19+ APIs; older runtimes keep the tools unregistered. */
export function isLiteratureReviewRuntimeSupported(version = process.versions.node): boolean {
	const [major, minor] = version.split(".").map(Number);
	return Number.isFinite(major) && Number.isFinite(minor) && (major > 22 || major === 22 && minor >= 19);
}

export function hasLiteratureReviewEmbedding(config: InnoConfig): boolean {
	const embedding = config.literatureReview?.embedding;
	return Boolean(embedding?.baseUrl?.trim() && embedding.model?.trim());
}

export function getLiteratureReviewSettingsView(config: InnoConfig): LiteratureReviewSettingsView {
	const settings = config.literatureReview;
	const embedding = settings?.embedding;
	return {
		enabled: isLiteratureReviewEnabled(config),
		runtimeSupported: isLiteratureReviewRuntimeSupported(),
		chatProvider: settings?.chatProvider ?? "",
		chatModel: settings?.chatModel ?? "",
		embedding: {
			baseUrl: embedding?.baseUrl ?? "",
			model: embedding?.model ?? "",
			apiKey: maskSecret(embedding?.apiKey),
			configured: hasLiteratureReviewEmbedding(config),
		},
		semanticScholarApiKey: maskSecret(settings?.semanticScholarApiKey),
		mailto: settings?.mailto ?? "",
	};
}

function assertModelSelection(config: InnoConfig, provider: string, model: string, field: string): void {
	if (!provider && !model) return;
	if (!provider || !model) throw new Error(`${field}Provider and ${field}Model must be set together`);
	const providerConfig = config.providers[provider];
	if (!providerConfig) throw new Error(`Unknown ${field} provider: ${provider}`);
	if (!providerConfig.models.some((entry) => entry.id === model)) {
		throw new Error(`Unknown ${field} model: ${model}`);
	}
}

function applySecret(
	current: string | undefined,
	incoming: string | undefined,
	allowPreserve = true,
): string | undefined {
	if (incoming === undefined) return allowPreserve ? current : undefined;
	if (incoming.startsWith("****")) return allowPreserve ? current : undefined;
	return incoming || undefined;
}

/**
 * Apply a validated settings patch without mutating the caller's config.
 * Masked secrets round-trip as "keep the current value"; an empty string clears.
 */
export function applyLiteratureReviewSettingsPatch(
	config: InnoConfig,
	patch: LiteratureReviewSettingsPatch,
	options?: { deferEmbeddingUrlSafetyCheck?: boolean },
): InnoConfig {
	if (patch.enabled !== undefined && typeof patch.enabled !== "boolean") {
		throw new Error("enabled must be a boolean");
	}
	const current = config.literatureReview ?? {};
	const chatProvider = stringValue(patch.chatProvider, "chatProvider") ?? current.chatProvider ?? "";
	const chatModel = stringValue(patch.chatModel, "chatModel") ?? current.chatModel ?? "";
	assertModelSelection(config, chatProvider, chatModel, "chat");

	if (patch.embedding !== undefined && (typeof patch.embedding !== "object" || patch.embedding === null || Array.isArray(patch.embedding))) {
		throw new Error("embedding must be an object");
	}
	const embeddingBaseUrl = stringValue(patch.embedding?.baseUrl, "embedding.baseUrl") ?? current.embedding?.baseUrl ?? "";
	if (embeddingBaseUrl) {
		if (!/^https?:\/\//i.test(embeddingBaseUrl)) {
			throw new Error("embedding.baseUrl must start with http(s)://");
		}
		if (!options?.deferEmbeddingUrlSafetyCheck) {
			assertSafeProbeUrl(embeddingBaseUrl, "embedding.baseUrl");
		}
	}
	const embeddingModel = stringValue(patch.embedding?.model, "embedding.model") ?? current.embedding?.model ?? "";
	// Only preserve the stored embedding API key when the target origin is
	// unchanged so changing embedding.baseUrl in a save or test probe cannot
	// exfiltrate the stored secret to a different host.
	const embeddingSameOrigin = !embeddingBaseUrl
		|| sameHttpOrigin(current.embedding?.baseUrl, embeddingBaseUrl);
	const embeddingApiKey = applySecret(
		current.embedding?.apiKey,
		stringValue(patch.embedding?.apiKey, "embedding.apiKey"),
		embeddingSameOrigin,
	);
	const semanticScholarApiKey = applySecret(
		current.semanticScholarApiKey,
		stringValue(patch.semanticScholarApiKey, "semanticScholarApiKey"),
	);
	const mailto = stringValue(patch.mailto, "mailto") ?? current.mailto ?? "";
	if (mailto && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mailto)) {
		throw new Error("mailto must be a valid email address");
	}

	const literatureReview: InnoLiteratureReviewConfig = {
		chatProvider: chatProvider || undefined,
		chatModel: chatModel || undefined,
		embedding: {
			baseUrl: embeddingBaseUrl || undefined,
			model: embeddingModel || undefined,
			apiKey: embeddingApiKey,
		},
		semanticScholarApiKey,
		mailto: mailto || undefined,
	};
	return {
		...config,
		literatureReview,
		plugins: {
			...config.plugins,
			literatureReview: {
				...config.plugins?.literatureReview,
				enabled: patch.enabled ?? isLiteratureReviewEnabled(config),
			},
		},
	};
}

interface ResolvedLiteratureModel {
	providerId: string;
	modelId: string;
	provider: InnoProviderConfig;
}

function resolveLiteratureModel(config: InnoConfig): ResolvedLiteratureModel {
	const settings = config.literatureReview;
	const providerId = settings?.chatProvider || config.defaultProvider;
	const modelId = settings?.chatModel || config.defaultModel;
	const provider = config.providers[providerId];
	if (!provider || !provider.models.some((model) => model.id === modelId)) {
		throw new Error("文献问答与综述模型未正确配置");
	}
	return { providerId, modelId, provider };
}

export interface LiteratureReviewProbeResult {
	chat: { ok: boolean; message: string };
	embedding: { ok: boolean; message: string; dimensions?: number };
}

const PROBE_TIMEOUT_MS = 15_000;
const MAX_PROBE_RESPONSE_BYTES = 2 * 1024 * 1024;

function apiEndpoint(baseUrl: string, path: "/chat/completions" | "/messages" | "/embeddings"): string {
	const root = baseUrl.trim().replace(/\/+$/, "");
	if (root.toLowerCase().endsWith(path)) return root;
	return `${root}${path}`;
}

async function probeFetch(url: string, init: RequestInit): Promise<Response> {
	assertSafeProbeUrl(url, "连接测试");
	try {
		// Reject redirects and verify DNS-resolved IPs so 3xx or DNS aliases
		// cannot leak credentials or pivot into cloud metadata / link-local ranges.
		return await safeOutboundFetch(
			url,
			{ ...init, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) },
			{ policy: "probe", label: "连接测试" },
		);
	} catch (err) {
		logger.warn({ url, err }, "literature review connection probe failed");
		throw new Error("无法连接，请检查 Base URL、网络与代理设置");
	}
}

async function assertProbeResponse(res: Response): Promise<void> {
	if (res.ok) return;
	if (res.status === 401 || res.status === 403) throw new Error("认证失败，请检查 API Key（401/403）");
	if (res.status === 404) throw new Error("接口不存在，请检查 Base URL 是否包含正确的 API 前缀（404）");
	if (res.status === 429) throw new Error("服务商限流，请稍后重试（429）");
	throw new Error(`服务商返回错误（HTTP ${res.status}）`);
}

async function probeChat(config: InnoConfig): Promise<LiteratureReviewProbeResult["chat"]> {
	try {
		const { provider, modelId } = resolveLiteratureModel(config);
		const anthropic = provider.api === "anthropic-messages";
		const url = apiEndpoint(provider.baseUrl, anthropic ? "/messages" : "/chat/completions");
		const headers: Record<string, string> = {
			"content-type": "application/json",
			accept: "application/json",
			...provider.headers,
		};
		if (provider.apiKey) {
			if (anthropic && !provider.authHeader) headers["x-api-key"] = provider.apiKey;
			else headers.authorization = `Bearer ${provider.apiKey}`;
		}
		if (anthropic) headers["anthropic-version"] = "2023-06-01";
		const body = anthropic
			? { model: modelId, max_tokens: 8, messages: [{ role: "user", content: "Reply with OK." }] }
			: { model: modelId, max_tokens: 8, stream: false, messages: [{ role: "user", content: "Reply with OK." }] };
		const res = await probeFetch(url, { method: "POST", headers, body: JSON.stringify(body) });
		await assertProbeResponse(res);
		await readBoundedResponseText(res, MAX_PROBE_RESPONSE_BYTES);
		return { ok: true, message: `连接成功（${modelId}）` };
	} catch (err) {
		return { ok: false, message: err instanceof Error ? err.message : String(err) };
	}
}

async function probeEmbedding(config: InnoConfig): Promise<LiteratureReviewProbeResult["embedding"]> {
	if (!hasLiteratureReviewEmbedding(config)) {
		return { ok: false, message: "未配置 Embedding Base URL 和模型；检索与下载不受影响" };
	}
	const embedding = config.literatureReview!.embedding!;
	try {
		const url = apiEndpoint(embedding.baseUrl!, "/embeddings");
		const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
		if (embedding.apiKey) headers.authorization = `Bearer ${embedding.apiKey}`;
		const res = await probeFetch(url, {
			method: "POST",
			headers,
			body: JSON.stringify({ model: embedding.model, input: "Literature review connection test." }),
		});
		await assertProbeResponse(res);
		const rawBody = await readBoundedResponseText(res, MAX_PROBE_RESPONSE_BYTES);
		const body = JSON.parse(rawBody) as { data?: Array<{ embedding?: unknown }> };
		const vector = body.data?.[0]?.embedding;
		if (!Array.isArray(vector) || vector.length === 0 || !vector.every((value) => typeof value === "number")) {
			throw new Error("接口未返回有效的 embedding 向量");
		}
		return { ok: true, message: `连接成功（${vector.length} 维）`, dimensions: vector.length };
	} catch (err) {
		return { ok: false, message: err instanceof Error ? err.message : String(err) };
	}
}

/** Probe the draft settings without persisting them or sending paper content. */
export async function probeLiteratureReviewConnections(
	config: InnoConfig,
	patch: LiteratureReviewSettingsPatch,
): Promise<LiteratureReviewProbeResult> {
	const draft = applyLiteratureReviewSettingsPatch(config, patch, { deferEmbeddingUrlSafetyCheck: true });
	const [chat, embedding] = await Promise.all([probeChat(draft), probeEmbedding(draft)]);
	return { chat, embedding };
}
