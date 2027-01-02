/**
 * Known-model catalog for the add-model wizard: real context window / max output /
 * capability flags per provider, so users do not have to hand-fill them.
 *
 * Source: models.dev aggregated catalog (derived from each vendor's official
 * docs), snapshot 2026-11-28; only non-deprecated chat models are listed.
 * Entries added on 2026-11-30 and refreshed on 2027-01-02 (Ark's DeepSeek
 * V4.1 Flash Economy, the matched-only vendors at the end, and the domestic
 * providers after Bailian) come from the vendors' own model pages.
 * `maxTokens` is capped at 131072 even where the vendor allows more output
 * (e.g. Kimi / DeepSeek allow up to 384K-1M): it is the per-request output
 * ceiling sent to the API, and a smaller value is always accepted while keeping
 * the context budget for input. `supportsImages` reflects image input only.
 * Ids are the exact strings the provider's API expects (Volcengine ids carry
 * a version suffix, e.g. doubao-seed-2-1-pro-260915).
 */

export interface CatalogModel {
	id: string;
	name: string;
	contextWindow: number;
	maxTokens: number;
	reasoning: boolean;
	supportsImages: boolean;
	/** Pre-selected / sorted first in the wizard. */
	recommended?: boolean;
}

/** Keyed by provider preset id (see provider-presets.ts), plus the matched-only vendors at the end. */
export const MODEL_CATALOG: Record<string, CatalogModel[]> = {
	deepseek: [
		{ id: "deepseek-flash", name: "DeepSeek V4.1 Flash 1214", contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true, recommended: true },
		{ id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: false, recommended: true },
	],
	kimi: [
		{ id: "kimi-k3.2-flash", name: "Kimi K3.2 Flash", contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true, recommended: true },
		{ id: "kimi-k3.1-pro", name: "Kimi K3.1 Pro", contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true, recommended: true },
		{ id: "kimi-k3.1-pro-highspeed", name: "Kimi K3.1 Pro Highspeed", contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "kimi-k3", name: "Kimi K3", contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true },
	],
	minimax: [
		{ id: "MiniMax-M4", name: "MiniMax-M4", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true, recommended: true },
		{ id: "MiniMax-M4-Highspeed", name: "MiniMax-M4 Highspeed", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "MiniMax-M3", name: "MiniMax-M3", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "MiniMax-M3.1-Flash", name: "MiniMax-M3.1-Flash", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
	],
	xiaomimimo: [
		{ id: "mimo-v2.6-pro", name: "MiMo-V2.6-Pro", contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true, recommended: true },
		{ id: "mimo-v2.6-flash", name: "MiMo-V2.6-Flash", contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "mimo-v2.6-pro-ultraspeed", name: "MiMo-V2.6-Pro-UltraSpeed", contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true },
	],
	volcengine: [
		{ id: "doubao-seed-2-2-turbo-261215", name: "Seed 2.2 Turbo", contextWindow: 1024000, maxTokens: 131072, reasoning: true, supportsImages: true, recommended: true },
		{ id: "coze-2-2-turbo-261215", name: "Coze 2.2 Turbo", contextWindow: 1024000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "doubao-seed-2-1-pro-260915", name: "Seed 2.1 Pro", contextWindow: 1024000, maxTokens: 131072, reasoning: true, supportsImages: true, recommended: true },
		{ id: "doubao-seed-2-1-lite-260915", name: "Seed 2.1 Lite", contextWindow: 1024000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "doubao-seed-2-1-turbo-260628", name: "Seed 2.1 Turbo", contextWindow: 256000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "doubao-seed-2-1-pro-260628", name: "Seed 2.1 Pro", contextWindow: 256000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "doubao-seed-2-0-lite-260428", name: "Seed 2.0 Lite", contextWindow: 256000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "doubao-seed-2-0-mini-260428", name: "Seed 2.0 Mini", contextWindow: 256000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "doubao-seed-evolving", name: "Seed Evolving", contextWindow: 1024000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "doubao-seed-character-260628", name: "Seed Character", contextWindow: 128000, maxTokens: 32000, reasoning: true, supportsImages: true },
		{ id: "deepseek-v4-1-flash-261214", name: "DeepSeek V4.1 Flash 1214", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "deepseek-v4-1-flash-261017", name: "DeepSeek V4.1 Flash 1017", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "deepseek-v4-1-flash-260910", name: "DeepSeek V4.1 Flash", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "deepseek-v4-1-flash-economy-261214", name: "DeepSeek V4.1 Flash Economy 1214", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "deepseek-v4-1-flash-economy-261017", name: "DeepSeek V4.1 Flash Economy", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "deepseek-v4-pro-ga-260813", name: "DeepSeek V4 Pro 0813", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: false },
		{ id: "deepseek-v4-flash-ga-260731", name: "DeepSeek V4 Flash 0731", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: false },
		{ id: "kimi-k3-2-flash-261221", name: "Kimi K3.2 Flash", contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "kimi-k3-1-pro-261024", name: "Kimi K3.1 Pro", contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "glm-5-4-261123", name: "GLM-5.4", contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "glm-5-3-flash-260828", name: "GLM-5.3-Flash", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "glm-5-2-260617", name: "GLM-5.2", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: false },
	],
	bailian: [
		{ id: "qwen4-max", name: "Qwen4 Max", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "qwen4-35b-a3b", name: "Qwen4 35B-A3B", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "qwen3.8-max", name: "Qwen3.8 Max", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true, recommended: true },
		{ id: "qwen3.8-flash", name: "Qwen3.8 Flash", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "qwen3.8-omni-flash", name: "Qwen3.8 Omni Flash", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "qwen3.8-27b", name: "Qwen3.8 27B", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "qwen3.7-max", name: "Qwen3.7 Max", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: false },
		{ id: "qwen3.7-plus", name: "Qwen3.7 Plus", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true, recommended: true },
		{ id: "qwen3.7-flash", name: "Qwen3.7 Flash", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "qwen3.6-plus", name: "Qwen3.6 Plus", contextWindow: 1000000, maxTokens: 65536, reasoning: true, supportsImages: true },
		{ id: "qwen3.6-flash", name: "Qwen3.6 Flash", contextWindow: 1000000, maxTokens: 65536, reasoning: true, supportsImages: true },
		{ id: "qwen3.6-35b-a3b", name: "Qwen3.6 35B-A3B", contextWindow: 262144, maxTokens: 65536, reasoning: true, supportsImages: true },
		{ id: "qwen3.6-27b", name: "Qwen3.6 27B", contextWindow: 262144, maxTokens: 65536, reasoning: true, supportsImages: true },
		{ id: "qwen3.5-flash", name: "Qwen3.5 Flash", contextWindow: 1000000, maxTokens: 65536, reasoning: true, supportsImages: true },
		{ id: "qwen3.5-122b-a10b", name: "Qwen3.5 122B-A10B", contextWindow: 262144, maxTokens: 65536, reasoning: true, supportsImages: true },
		{ id: "qwen3.5-35b-a3b", name: "Qwen3.5 35B-A3B", contextWindow: 262144, maxTokens: 65536, reasoning: true, supportsImages: true },
		{ id: "qwen3.5-27b", name: "Qwen3.5 27B", contextWindow: 262144, maxTokens: 65536, reasoning: true, supportsImages: true },
		{ id: "qwen-plus", name: "Qwen Plus", contextWindow: 1000000, maxTokens: 32768, reasoning: true, supportsImages: false, recommended: true },
		{ id: "qwen-flash", name: "Qwen Flash", contextWindow: 1000000, maxTokens: 32768, reasoning: true, supportsImages: false },
		{ id: "qwen-max", name: "Qwen Max", contextWindow: 131072, maxTokens: 8192, reasoning: false, supportsImages: false },
		{ id: "qwen-long", name: "Qwen Long", contextWindow: 10000000, maxTokens: 8192, reasoning: false, supportsImages: false },
		{ id: "qwen3-coder-flash", name: "Qwen3 Coder Flash", contextWindow: 1000000, maxTokens: 65536, reasoning: false, supportsImages: false },
		{ id: "qwen3-vl-plus", name: "Qwen3-VL Plus", contextWindow: 262144, maxTokens: 32768, reasoning: true, supportsImages: true },
		{ id: "qwen3-omni-flash", name: "Qwen3-Omni Flash", contextWindow: 65536, maxTokens: 16384, reasoning: true, supportsImages: true },
		{ id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: false },
		{ id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "deepseek-v4-flash-0731", name: "DeepSeek V4 Flash 0731", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: false },
		{ id: "deepseek-v3.2", name: "DeepSeek V3.2", contextWindow: 131072, maxTokens: 65536, reasoning: true, supportsImages: false },
		{ id: "kimi-k3.1-pro", name: "Kimi K3.1 Pro", contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "kimi-k3", name: "Kimi K3", contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "kimi-k2.6", name: "Moonshot Kimi K2.6", contextWindow: 262144, maxTokens: 16384, reasoning: true, supportsImages: true },
		{ id: "glm-5.4", name: "GLM-5.4", contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "glm-5.3", name: "GLM-5.3", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: false },
		{ id: "glm-5.3-prime", name: "GLM-5.3 Prime", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: false },
		{ id: "glm-5.2", name: "GLM-5.2", contextWindow: 1000000, maxTokens: 128000, reasoning: true, supportsImages: false },
		{ id: "glm-5.1", name: "GLM-5.1", contextWindow: 202752, maxTokens: 128000, reasoning: true, supportsImages: false },
		{ id: "glm-5", name: "GLM-5", contextWindow: 202752, maxTokens: 16384, reasoning: true, supportsImages: false },
	],

	// Added 2026-11-30 from each vendor's own model pages (docs.bigmodel.cn,
	// platform.stepfun.com, cloud.tencent.com/document/product/1823,
	// cloud.baidu.com/doc/qianfan, platform.sensenova.cn,
	// developer.ant-ling.com, longcat.chat/platform/docs). A "1M" context is
	// 1048576 and "256K" is 262144 unless the vendor spells out another number.
	bigmodel: [
		// GLM-5.4 launched on the standard pay-as-you-go API (paas/v4) in early Dec 2026.
		{ id: "glm-5.4", name: "GLM-5.4", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true, recommended: true },
		{ id: "glm-5.3", name: "GLM-5.3", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: false },
		{ id: "glm-5.3-flash", name: "GLM-5.3 Flash", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true, recommended: true },
		{ id: "glm-5.3-flashx", name: "GLM-5.3 FlashX", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "glm-5.3-flashx-legal", name: "GLM-5.3 FlashX Legal", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "glm-5.2", name: "GLM-5.2", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: false },
		{ id: "glm-5v-turbo", name: "GLM-5V Turbo", contextWindow: 200000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "glm-4.7", name: "GLM-4.7", contextWindow: 200000, maxTokens: 131072, reasoning: true, supportsImages: false },
		{ id: "glm-4.7-flashx", name: "GLM-4.7 FlashX", contextWindow: 200000, maxTokens: 131072, reasoning: true, supportsImages: false },
		{ id: "glm-4.7-flash", name: "GLM-4.7 Flash (free)", contextWindow: 200000, maxTokens: 131072, reasoning: true, supportsImages: false },
		{ id: "glm-4.6", name: "GLM-4.6", contextWindow: 200000, maxTokens: 131072, reasoning: true, supportsImages: false },
	],
	// StepFun's max_tokens defaults to unlimited; the 3.x output ceiling is not stated.
	stepfun: [
		{ id: "step-5", name: "Step 5", contextWindow: 1000000, maxTokens: 65536, reasoning: true, supportsImages: true, recommended: true },
		{ id: "step-5-preview", name: "Step 5 Preview", contextWindow: 1000000, maxTokens: 65536, reasoning: true, supportsImages: true },
		{ id: "step-3.7-flash", name: "Step 3.7 Flash", contextWindow: 256000, maxTokens: 131072, reasoning: true, supportsImages: true, recommended: true },
		{ id: "step-3.5-flash-2603", name: "Step 3.5 Flash 2603", contextWindow: 256000, maxTokens: 131072, reasoning: true, supportsImages: false },
		{ id: "step-3.5-flash", name: "Step 3.5 Flash", contextWindow: 256000, maxTokens: 131072, reasoning: true, supportsImages: false },
		{ id: "step-1o-turbo-vision", name: "Step-1o Turbo Vision", contextWindow: 32768, maxTokens: 32768, reasoning: false, supportsImages: true },
	],
	// Hunyuan's own API stopped adding models; hy3 / hy4 live on Tencent Cloud TokenHub,
	// which also serves the third-party ids listed here.
	tokenhub: [
		{ id: "hy4-flash", name: "Hunyuan Hy4.1 Flash", contextWindow: 1048576, maxTokens: 65536, reasoning: true, supportsImages: true, recommended: true },
		{ id: "hy4", name: "Hunyuan Hy4", contextWindow: 1048576, maxTokens: 65536, reasoning: true, supportsImages: true, recommended: true },
		{ id: "hy3", name: "Hunyuan Hy3", contextWindow: 262144, maxTokens: 131072, reasoning: true, supportsImages: false },
		{ id: "deepseek-v4.1-flash-1214", name: "DeepSeek V4.1 Flash 1214", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "deepseek-v4.1-flash-1017", name: "DeepSeek V4.1 Flash 1017", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "deepseek-v4-pro-0813", name: "DeepSeek V4 Pro 0813", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: false },
		{ id: "kimi-k3.2-flash", name: "Kimi K3.2 Flash", contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "kimi-k3.1-pro", name: "Kimi K3.1 Pro", contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "glm-5.4", name: "GLM-5.4", contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "glm-5.3", name: "GLM-5.3", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: false },
		{ id: "minimax-m4", name: "MiniMax-M4", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "minimax-m4-highspeed", name: "MiniMax-M4 Highspeed", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "minimax-m3.1-flash", name: "MiniMax-M3.1-Flash", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "step-5", name: "Step 5", contextWindow: 1000000, maxTokens: 65536, reasoning: true, supportsImages: true },
		{ id: "step-5-preview", name: "Step 5 Preview", contextWindow: 1000000, maxTokens: 65536, reasoning: true, supportsImages: true },
	],
	// Qianfan's list states no image input for ERNIE, so none is claimed.
	qianfan: [
		{ id: "ernie-5.5-flash-preview", name: "ERNIE 5.5 Flash Preview", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: false, recommended: true },
		{ id: "ernie-light-dt-1.0", name: "ERNIE Light DT 1.0", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: false, recommended: true },
		{ id: "ernie-5.1", name: "ERNIE 5.1", contextWindow: 131072, maxTokens: 65536, reasoning: true, supportsImages: false },
	],
	sensenova: [
		{ id: "sensenova-6.9-flash", name: "SenseNova 6.9 Flash", contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true, recommended: true },
		{ id: "sensenova-6.8-flash", name: "SenseNova 6.8 Flash", contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "sensenova-6.8-flash-lite", name: "SenseNova 6.8 Flash Lite", contextWindow: 262144, maxTokens: 65536, reasoning: true, supportsImages: true },
	],
	// Ling shares its context window between input and output and documents no max_tokens.
	bailing: [
		{ id: "Ling-3.3-flash", name: "Ling 3.3 Flash", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true, recommended: true },
		{ id: "Ling-3.2-flash", name: "Ling 3.2 Flash", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "Ling-3.2-air", name: "Ling 3.2 Air", contextWindow: 262144, maxTokens: 32768, reasoning: true, supportsImages: true },
		{ id: "Ling-3.1-flash", name: "Ling 3.1 Flash", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: false },
		{ id: "Ling-3.0-flash-VL", name: "Ling 3.0 Flash VL", contextWindow: 262144, maxTokens: 131072, reasoning: true, supportsImages: true },
		{ id: "Ling-3.0-flash", name: "Ling 3.0 Flash", contextWindow: 262144, maxTokens: 131072, reasoning: true, supportsImages: false },
	],
	longcat: [
		{ id: "LongCat-2.6-Flash-Preview", name: "LongCat 2.6 Flash Preview", contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true, recommended: true },
		{ id: "LongCat-2.5", name: "LongCat 2.5", contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true },
	],

	// The vendors below have no provider preset. Their entries exist only so
	// that a custom endpoint pointing at them still gets its limits prefilled:
	// `findCatalogModel` matches these ids across providers. Limits come from
	// each vendor's model pages on 2026-11-30 (refreshed 2026-12-27).
	anthropic: [
		{ id: "claude-opus-5-6", name: "Claude Opus 5.6", contextWindow: 1000000, maxTokens: 128000, reasoning: true, supportsImages: true, recommended: true },
		{ id: "claude-sonnet-5-6", name: "Claude Sonnet 5.6", contextWindow: 1000000, maxTokens: 128000, reasoning: true, supportsImages: true },
		{ id: "claude-opus-5-5", name: "Claude Opus 5.5", contextWindow: 1000000, maxTokens: 128000, reasoning: true, supportsImages: true },
		{ id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", contextWindow: 1000000, maxTokens: 128000, reasoning: true, supportsImages: true },
		{ id: "claude-haiku-5-5", name: "Claude Haiku 5.5", contextWindow: 1000000, maxTokens: 128000, reasoning: true, supportsImages: true },
		{ id: "claude-fable-5-2", name: "Claude Fable 5.2", contextWindow: 1000000, maxTokens: 128000, reasoning: true, supportsImages: true },
		{ id: "claude-fable-5-1", name: "Claude Fable 5.1", contextWindow: 1000000, maxTokens: 128000, reasoning: true, supportsImages: true },
		{ id: "claude-fable-5", name: "Claude Fable 5", contextWindow: 1000000, maxTokens: 128000, reasoning: true, supportsImages: true },
		{ id: "claude-opus-5", name: "Claude Opus 5", contextWindow: 1000000, maxTokens: 128000, reasoning: true, supportsImages: true },
		{ id: "claude-sonnet-5", name: "Claude Sonnet 5", contextWindow: 1000000, maxTokens: 128000, reasoning: true, supportsImages: true },
		{ id: "claude-opus-4-8", name: "Claude Opus 4.8", contextWindow: 1000000, maxTokens: 128000, reasoning: true, supportsImages: true },
		{ id: "claude-opus-4-7", name: "Claude Opus 4.7", contextWindow: 1000000, maxTokens: 128000, reasoning: true, supportsImages: true },
		{ id: "claude-opus-4-6", name: "Claude Opus 4.6", contextWindow: 1000000, maxTokens: 128000, reasoning: true, supportsImages: true },
		{ id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", contextWindow: 1000000, maxTokens: 128000, reasoning: true, supportsImages: true },
		{ id: "claude-haiku-4-5", name: "Claude Haiku 4.5", contextWindow: 200000, maxTokens: 64000, reasoning: true, supportsImages: true },
	],
	openai: [
		{ id: "gpt-6.3-astra", name: "GPT-6.3 Astra", contextWindow: 1050000, maxTokens: 128000, reasoning: true, supportsImages: true, recommended: true },
		{ id: "gpt-6.2-astra", name: "GPT-6.2 Astra", contextWindow: 1050000, maxTokens: 128000, reasoning: true, supportsImages: true },
		{ id: "gpt-6.2-sol", name: "GPT-6.2 Sol", contextWindow: 1050000, maxTokens: 128000, reasoning: true, supportsImages: true },
		{ id: "gpt-6.1-terra", name: "GPT-6.1 Terra", contextWindow: 1050000, maxTokens: 128000, reasoning: true, supportsImages: true },
		{ id: "gpt-6-luna", name: "GPT-6 Luna", contextWindow: 1050000, maxTokens: 128000, reasoning: true, supportsImages: true },
		{ id: "gpt-6.1-sol", name: "GPT-6.1 Sol", contextWindow: 1050000, maxTokens: 128000, reasoning: true, supportsImages: true },
		{ id: "gpt-5.6-sol", name: "GPT-5.6 Sol", contextWindow: 1050000, maxTokens: 128000, reasoning: true, supportsImages: true },
		{ id: "gpt-5.6-terra", name: "GPT-5.6 Terra", contextWindow: 1050000, maxTokens: 128000, reasoning: true, supportsImages: true },
		{ id: "gpt-5.6-luna", name: "GPT-5.6 Luna", contextWindow: 1050000, maxTokens: 128000, reasoning: true, supportsImages: true },
		{ id: "gpt-5.5", name: "GPT-5.5", contextWindow: 1050000, maxTokens: 128000, reasoning: true, supportsImages: true },
	],
	google: [
		{ id: "gemini-helium", name: "Gemini Helium", contextWindow: 1048576, maxTokens: 65536, reasoning: true, supportsImages: true, recommended: true },
		{ id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", contextWindow: 1000000, maxTokens: 65536, reasoning: true, supportsImages: true },
		{ id: "gemini-4-neon", name: "Gemini 4 Neon", contextWindow: 1000000, maxTokens: 65536, reasoning: true, supportsImages: true },
		{ id: "gemini-4-carbon", name: "Gemini 4 Carbon", contextWindow: 1000000, maxTokens: 65536, reasoning: true, supportsImages: true },
		{ id: "gemini-4-argon", name: "Gemini 4 Argon", contextWindow: 1000000, maxTokens: 65536, reasoning: true, supportsImages: true },
	],
};

/** Catalog vendors without a provider preset; reached through a custom endpoint and matched by model id. */
export const MATCHED_ONLY_PROVIDERS: readonly string[] = ["anthropic", "openai", "google"];

/** Catalog entries for a provider preset (empty for custom/unknown providers). */
export function catalogForProvider(providerId: string): CatalogModel[] {
	return MODEL_CATALOG[providerId] ?? [];
}

/**
 * Catalog lookup with normalization for gateway prefixes (`anthropic/claude-sonnet-4-6`),
 * dotted Claude versions (`claude-sonnet-4.6`), and trailing date snapshots.
 * With a providerId, only that provider's entries are used (same id can carry
 * different limits per host); without one, the first match across all providers wins.
 */
export function findCatalogModel(modelId: string, providerId?: string): CatalogModel | undefined {
	const raw = modelId.trim().toLowerCase();
	if (!raw) return undefined;
	const stripped = raw.includes("/") ? raw.slice(raw.lastIndexOf("/") + 1) : raw;
	const canonical = stripped.replace(/^(claude-(?:opus|sonnet|haiku|fable|mythos)-)(\d+)\.(\d+)/, "$1$2-$3");
	const withoutDate = canonical.replace(/(?:-latest|-\d{8}|-\d{4}-\d{2}-\d{2})$/, "");
	const candidates = [...new Set([raw, stripped, canonical, withoutDate].filter(Boolean))];
	const pools = providerId && MODEL_CATALOG[providerId] ? [MODEL_CATALOG[providerId]] : Object.values(MODEL_CATALOG);
	for (const candidate of candidates) {
		for (const pool of pools) {
			const hit = pool.find((m) => m.id.toLowerCase() === candidate);
			if (hit) return hit;
		}
	}
	return undefined;
}
