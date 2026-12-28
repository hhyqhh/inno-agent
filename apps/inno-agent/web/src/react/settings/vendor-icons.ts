/**
 * Brand marks shown next to a model, from the LobeHub Icons set (MIT) except the
 * redrawn MiMo logo; see `public/provider-icons/README.md`.
 *
 * Resolution order: the provider's own mark when it has one
 * (`PROVIDER_ICONS`, see `PROVIDER_PRESETS`), otherwise the mark of the model
 * line the model id belongs to (`MODEL_ICONS`), otherwise the robot mark in
 * `ModelProviderIcon`.
 */
export interface VendorIcon {
	src: string;
	/** Twin for the dark theme, present only for marks that follow the text color. */
	darkSrc?: string;
}

const base = import.meta.env?.BASE_URL || "/";
const prefix = base.endsWith("/") ? base : `${base}/`;
const dir = `${prefix}provider-icons`;

/** LobeHub marks drawn in `currentColor` (or whose main shape is). */
const THEMED: ReadonlyArray<string> = ["kimi", "xiaomimimo", "openai", "grok", "zhipu", "stepfun", "longcat"];

function icon(key: string): VendorIcon {
	return THEMED.includes(key)
		? { src: `${dir}/${key}.svg`, darkSrc: `${dir}/${key}-dark.svg` }
		: { src: `${dir}/${key}.svg` };
}

/**
 * Marks of the providers that have a brand of their own; keys match the provider
 * preset ids. A platform takes its own brand: BigModel is Zhipu's, so it shares
 * the Z.ai mark with the GLM model line; TokenHub and Qianfan are Tencent Cloud's
 * and Baidu AI Cloud's platforms.
 */
export const PROVIDER_ICONS: Record<string, VendorIcon> = {
	deepseek: icon("deepseek"),
	kimi: icon("kimi"),
	minimax: icon("minimax"),
	volcengine: icon("volcengine"),
	xiaomimimo: icon("xiaomimimo"),
	bailian: icon("bailian"),
	bigmodel: icon("zhipu"),
	stepfun: icon("stepfun"),
	tokenhub: icon("tencentcloud"),
	qianfan: icon("baiducloud"),
	sensenova: icon("sensenova"),
	bailing: icon("ling"),
	longcat: icon("longcat"),
	"litellm.innospark.cn": icon("iaie"),
};

/** Marks of model lines, shown when the provider has no brand of its own. */
export const MODEL_ICONS: Record<string, VendorIcon> = {
	claude: icon("claude"),
	openai: icon("openai"),
	gemini: icon("gemini"),
	grok: icon("grok"),
	zhipu: icon("zhipu"),
	deepseek: icon("deepseek"),
	kimi: icon("kimi"),
	minimax: icon("minimax"),
	xiaomimimo: icon("xiaomimimo"),
	qwen: icon("qwen"),
	doubao: icon("doubao"),
	stepfun: icon("stepfun"),
	hunyuan: icon("hunyuan"),
	ernie: icon("wenxin"),
	sensenova: icon("sensenova"),
	ling: icon("ling"),
	longcat: icon("longcat"),
	innospark: icon("innospark"),
};

type ModelIcon = keyof typeof MODEL_ICONS;

/** Model id → model line. The first match wins, so prefixes that overlap come first. */
const MODEL_ICONS_BY_ID: ReadonlyArray<readonly [ModelIcon, RegExp]> = [
	["claude", /^claude(?![a-z])/],
	["openai", /^(gpt(?![a-z])|chatgpt|dall-?e|whisper|text-embedding|o[1-9](?![0-9]))/],
	["gemini", /^(gemini|gemma)(?![a-z])/],
	["grok", /^grok(?![a-z])/],
	["zhipu", /^(glm(?![a-z])|chatglm)/],
	["deepseek", /^deepseek(?![a-z])/],
	["kimi", /^(kimi|moonshot)/],
	["minimax", /^minimax(?![a-z])/],
	["xiaomimimo", /^mimo(?![a-z])/],
	["qwen", /^(qwen|qwq|qvq)(?![a-z])/],
	["doubao", /^doubao(?![a-z])/],
	// StepFun's chat models are "step-3.x" / "step-5" / "step-1o"; "step-tts" and "stepaudio" are not.
	["stepfun", /^step-(?:\d|1o)/],
	// "hunyuan-*" are the older ids, "hy3" / "hy4" the current ones.
	["hunyuan", /^(?:hunyuan|hy\d(?![a-z0-9]))/],
	["ernie", /^ernie(?![a-z])/],
	["sensenova", /^sensenova(?![a-z])/],
	["ling", /^ling(?![a-z0-9])/],
	["longcat", /^longcat(?![a-z])/],
	["innospark", /^innospark(?![a-z])/],
];

/** The model-line mark for a model id, or undefined when the id matches no known model line. */
export function vendorIconForModel(modelId: string | undefined): VendorIcon | undefined {
	const id = modelId?.trim().toLowerCase();
	if (!id) return undefined;
	// Aggregators such as OpenRouter prefix the vendor: "anthropic/claude-opus-5-5".
	const bare = id.slice(id.lastIndexOf("/") + 1);
	for (const [key, match] of MODEL_ICONS_BY_ID) {
		if (match.test(bare)) return MODEL_ICONS[key];
	}
	return undefined;
}
