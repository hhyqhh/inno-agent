/**
 * Guided provider presets for the "add model" wizard, in the spirit of
 * cc-switch's preset catalog. Each preset pre-fills the OpenAI-compatible
 * endpoint, links to the console where the user gets an API key, and carries
 * brand metadata (icon asset + glyph fallback + color) used across the settings UI.
 */
import { PROVIDER_ICONS } from "./vendor-icons.js";

export interface ProviderPreset {
	/** Default provider id written into config.json */
	id: string;
	/** Display name */
	name: string;
	/** Optional English display name used when the UI language is non-Chinese. */
	nameEn?: string;
	/** One-line description shown on the picker card */
	description: string;
	/** Brand color used for the icon tile */
	brandColor: string;
	/** Optional local brand icon. The glyph remains the fallback for custom/unknown providers. */
	iconSrc?: string;
	/** Dark-theme twin of `iconSrc`, for marks that follow the text color. */
	iconDarkSrc?: string;
	/** Gateway presets show their own icon on the provider header/wizard card while letting models show their own brand mark. */
	preferModelIcon?: boolean;
	/** Short glyph rendered inside the icon tile (letter mark) */
	glyph: string;
	/** Pre-filled API base URL (OpenAI-compatible unless api says otherwise) */
	baseUrl: string;
	api: string;
	/** Console page where the user creates/copies an API key */
	consoleUrl: string;
	/** API documentation page */
	docsUrl: string;
	/** Optional hint shown under the model field (e.g. endpoint-id note) */
	modelHint?: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
	{
		id: "deepseek",
		name: "DeepSeek",
		description: "深度求索 · DeepSeek V4.1 / V4",
		brandColor: "#4D6BFE",
		iconSrc: PROVIDER_ICONS.deepseek.src,
		iconDarkSrc: PROVIDER_ICONS.deepseek.darkSrc,
		glyph: "DS",
		baseUrl: "https://api.deepseek.com/v1",
		api: "openai-completions",
		consoleUrl: "https://platform.deepseek.com/api_keys",
		docsUrl: "https://api-docs.deepseek.com/zh-cn/",
	},
	{
		id: "kimi",
		name: "Kimi",
		description: "月之暗面 · Kimi K3.2 / K3.1",
		brandColor: "#6366F1",
		iconSrc: PROVIDER_ICONS.kimi.src,
		iconDarkSrc: PROVIDER_ICONS.kimi.darkSrc,
		glyph: "K",
		baseUrl: "https://api.moonshot.cn/v1",
		api: "openai-completions",
		consoleUrl: "https://platform.moonshot.cn/console/api-keys",
		docsUrl: "https://platform.moonshot.cn/docs",
	},
	{
		id: "minimax",
		name: "MiniMax",
		description: "MiniMax-M4 / M3 系列",
		brandColor: "#FF6B6B",
		iconSrc: PROVIDER_ICONS.minimax.src,
		iconDarkSrc: PROVIDER_ICONS.minimax.darkSrc,
		glyph: "MM",
		baseUrl: "https://api.minimaxi.com/v1",
		api: "openai-completions",
		consoleUrl: "https://platform.minimaxi.com/user-center/basic-information/interface-key",
		docsUrl: "https://platform.minimaxi.com/document",
	},
	{
		id: "volcengine",
		name: "火山引擎",
		description: "字节跳动 · 豆包 Doubao",
		brandColor: "#F5582E",
		iconSrc: PROVIDER_ICONS.volcengine.src,
		iconDarkSrc: PROVIDER_ICONS.volcengine.darkSrc,
		glyph: "火",
		baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
		api: "openai-completions",
		consoleUrl: "https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey",
		docsUrl: "https://www.volcengine.com/docs/82379",
		modelHint: "模型 ID 填推理接入点 ID（ep-xxx）或模型名称",
	},
	{
		id: "xiaomimimo",
		name: "小米 MiMo",
		description: "小米 · MiMo V2.6",
		brandColor: "#FF6900",
		iconSrc: PROVIDER_ICONS.xiaomimimo.src,
		iconDarkSrc: PROVIDER_ICONS.xiaomimimo.darkSrc,
		glyph: "Mi",
		baseUrl: "https://api.xiaomimimo.com/v1",
		api: "openai-completions",
		consoleUrl: "https://platform.xiaomimimo.com",
		docsUrl: "https://platform.xiaomimimo.com",
	},
	{
		id: "bailian",
		name: "阿里百炼",
		description: "阿里云 · 通义千问 Qwen4 / Qwen3.x",
		brandColor: "#624AFF",
		iconSrc: PROVIDER_ICONS.bailian.src,
		iconDarkSrc: PROVIDER_ICONS.bailian.darkSrc,
		glyph: "百",
		baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
		api: "openai-completions",
		consoleUrl: "https://bailian.console.aliyun.com/#/api-key",
		docsUrl: "https://help.aliyun.com/zh/model-studio/",
	},
	{
		id: "bigmodel",
		name: "智谱 BigModel",
		description: "智谱 · GLM-5.4 / GLM-5.3",
		brandColor: "#3859FF",
		iconSrc: PROVIDER_ICONS.bigmodel.src,
		iconDarkSrc: PROVIDER_ICONS.bigmodel.darkSrc,
		glyph: "智",
		baseUrl: "https://open.bigmodel.cn/api/paas/v4",
		api: "openai-completions",
		consoleUrl: "https://bigmodel.cn/usercenter/proj-mgmt/apikeys",
		docsUrl: "https://docs.bigmodel.cn/cn/guide/start/model-overview",
	},
	{
		id: "stepfun",
		name: "阶跃星辰",
		description: "阶跃星辰 · Step 5 / Step 3.7 Flash",
		brandColor: "#000000",
		iconSrc: PROVIDER_ICONS.stepfun.src,
		iconDarkSrc: PROVIDER_ICONS.stepfun.darkSrc,
		glyph: "阶",
		baseUrl: "https://api.stepfun.com/v1",
		api: "openai-completions",
		consoleUrl: "https://platform.stepfun.com/interface-key",
		docsUrl: "https://platform.stepfun.com/docs/zh/overview/concept",
	},
	{
		id: "tokenhub",
		name: "腾讯云 TokenHub",
		description: "腾讯云 · 混元 Hy4.1 / Kimi",
		brandColor: "#2151D1",
		iconSrc: PROVIDER_ICONS.tokenhub.src,
		iconDarkSrc: PROVIDER_ICONS.tokenhub.darkSrc,
		glyph: "腾",
		baseUrl: "https://tokenhub.tencentmaas.com/v1",
		api: "openai-completions",
		consoleUrl: "https://console.cloud.tencent.com/tokenhub/apikey",
		docsUrl: "https://cloud.tencent.com/document/product/1823/130058",
	},
	{
		id: "qianfan",
		name: "百度千帆",
		description: "百度 · 文心 ERNIE 5.5",
		brandColor: "#2468F2",
		iconSrc: PROVIDER_ICONS.qianfan.src,
		iconDarkSrc: PROVIDER_ICONS.qianfan.darkSrc,
		glyph: "千",
		baseUrl: "https://qianfan.baidubce.com/v2",
		api: "openai-completions",
		consoleUrl: "https://console.bce.baidu.com/iam/#/iam/apikey/list",
		docsUrl: "https://cloud.baidu.com/doc/qianfan-api/s/ym9chdsy5",
	},
	{
		id: "sensenova",
		name: "商汤日日新",
		description: "商汤 · SenseNova 6.9 / 6.8",
		brandColor: "#5B2AD8",
		iconSrc: PROVIDER_ICONS.sensenova.src,
		iconDarkSrc: PROVIDER_ICONS.sensenova.darkSrc,
		glyph: "商",
		baseUrl: "https://token.sensenova.cn/v1",
		api: "openai-completions",
		consoleUrl: "https://platform.sensenova.cn/console/keys",
		docsUrl: "https://platform.sensenova.cn/docs",
	},
	{
		id: "bailing",
		name: "蚂蚁百灵",
		description: "蚂蚁集团 · Ling 3.3 / 3.2",
		brandColor: "#144DFF",
		iconSrc: PROVIDER_ICONS.bailing.src,
		iconDarkSrc: PROVIDER_ICONS.bailing.darkSrc,
		glyph: "灵",
		baseUrl: "https://api.ant-ling.com/v1",
		api: "openai-completions",
		consoleUrl: "https://chat.ant-ling.com/open",
		docsUrl: "https://developer.ant-ling.com/zh-CN/docs",
	},
	{
		id: "longcat",
		name: "美团 LongCat",
		description: "美团 · LongCat 2.6 / 2.5",
		brandColor: "#29E154",
		iconSrc: PROVIDER_ICONS.longcat.src,
		iconDarkSrc: PROVIDER_ICONS.longcat.darkSrc,
		glyph: "猫",
		baseUrl: "https://api.longcat.chat/openai/v1",
		api: "openai-completions",
		consoleUrl: "https://longcat.chat/platform/api_keys",
		docsUrl: "https://longcat.chat/platform/docs/",
	},
	{
		id: "litellm.innospark.cn",
		name: "上海智能教育研究院",
		nameEn: "Shanghai Institute of AI for Education",
		description: "iAIE · litellm.innospark.cn",
		brandColor: "#294CA3",
		iconSrc: PROVIDER_ICONS["litellm.innospark.cn"].src,
		iconDarkSrc: PROVIDER_ICONS["litellm.innospark.cn"].darkSrc,
		preferModelIcon: true,
		glyph: "iA",
		baseUrl: "https://litellm.innospark.cn/v1",
		api: "openai-completions",
		consoleUrl: "https://litellm.innospark.cn",
		docsUrl: "",
	},
	{
		id: "custom",
		name: "自定义",
		description: "任意 OpenAI / Anthropic 兼容端点",
		brandColor: "#8A8F98",
		glyph: "+",
		baseUrl: "",
		api: "openai-completions",
		consoleUrl: "",
		docsUrl: "",
	},
];

/** Localized display name for a provider preset. */
export function presetDisplayName(preset: ProviderPreset, language: string): string {
	return !language.toLowerCase().startsWith("zh") && preset.nameEn ? preset.nameEn : preset.name;
}

function hostnameOf(url: string | undefined): string | undefined {
	if (!url) return undefined;
	try {
		return new URL(url).hostname.toLowerCase();
	} catch {
		return undefined;
	}
}

/** Look up a preset by provider id or baseUrl hostname (used to brand existing providers). */
export function findPreset(providerId: string, baseUrl?: string): ProviderPreset | undefined {
	const lower = providerId.toLowerCase();
	const byId = PROVIDER_PRESETS.find((p) => p.id !== "custom" && (p.id === lower || lower.includes(p.id)));
	if (byId) return byId;
	const host = hostnameOf(baseUrl);
	if (!host) return undefined;
	return PROVIDER_PRESETS.find((p) => p.id !== "custom" && hostnameOf(p.baseUrl) === host);
}
