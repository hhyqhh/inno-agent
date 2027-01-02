/**
 * Model thinking-level catalog.
 *
 * Which thinking levels a released model actually supports differs per model
 * and per vendor, so the level list cannot be a fixed enum. This table maps a
 * model id to its effective levels (low → high), to the vendor values the SDK
 * must send, and to the request shape the vendor expects. It ships with the
 * app and is matched by model id, independent of which provider preset or
 * custom endpoint the model is reached through.
 *
 * Sources: vendor API docs, checked 2026-11-30 and refreshed 2027-01-02. Levels are the effective ones
 * after each vendor's own request→actual mapping, so a slider stop always
 * means a different depth.
 */
import type { ModelThinkingLevel, ThinkingLevelMap } from "@earendil-works/pi-ai";

export type ThinkingLevel = ModelThinkingLevel;

/** Every level the SDK knows, ordered from lowest to highest. */
const THINKING_LEVEL_ORDER: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/**
 * How the level is written into an OpenAI-compatible Chat Completions body.
 * "reasoning-effort" is the plain top-level field; the others select an SDK
 * `thinkingFormat` or per-level body fields.
 */
type ThinkingWire =
	| "reasoning-effort"
	| "deepseek"
	| "zai"
	| "qwen"
	| "qwen-effort"
	| "thinking-toggle"
	| "minimax-adaptive"
	| "minimax-toggle";

/** Display name of a slider stop. "on" marks the enabled half of an on/off model. */
export type ThinkingLabel = ThinkingLevel | "on";

/** Request shapes handled by the SDK itself once the level map is set. */
type NativeThinkingWire = "anthropic" | "responses-effort" | "google";

export interface ThinkingSpec {
	/** Supported levels, lowest first. */
	levels: ThinkingLevel[];
	/** Internal level → vendor value; null marks a level the model rejects. */
	map: ThinkingLevelMap;
	/** Display overrides, e.g. the enabled level of an on/off model. */
	labels: Partial<Record<ThinkingLevel, "on">>;
	wire: ThinkingWire | NativeThinkingWire;
	/** Anthropic: the model only accepts adaptive thinking. */
	forceAdaptiveThinking?: boolean;
}

type Alias = Partial<Record<Exclude<ThinkingLevel, "off">, string>>;
type Labels = Partial<Record<ThinkingLevel, "on">>;

interface LevelSpec {
	levels: ThinkingLevel[];
	map: ThinkingLevelMap;
	labels: Labels;
}

interface CatalogRule {
	match: RegExp;
	/** Only match on these baseUrl hosts (aggregators that re-host a vendor's model). */
	host?: RegExp;
	/** Skip these baseUrl hosts, where the same id is served with different params. */
	exceptHost?: RegExp;
	vendor: Vendor;
	/** Request shape on the OpenAI-compatible API. */
	wire: ThinkingWire;
	/** Vendor's OpenAI-compatible endpoint cannot steer thinking; only its native API can. */
	nativeApiOnly?: boolean;
	/** Anthropic: the model only accepts adaptive thinking. */
	adaptiveOnly?: boolean;
	spec: LevelSpec;
}

type Vendor = "deepseek" | "kimi" | "minimax" | "mimo" | "ark" | "qwen" | "glm" | "anthropic" | "openai" | "google" | "xai"
	| "stepfun" | "hunyuan" | "ernie" | "sensenova" | "ling" | "longcat";

/** Aliyun Bailian re-hosts DeepSeek, Kimi and GLM under Qwen-style parameters. */
const ALIYUN = /(^|\.)aliyuncs\.com$/i;
/** Anthropic's own OpenAI-compatible endpoint ignores reasoning_effort; third-party gateways translate it. */
const ANTHROPIC_OFFICIAL = /(^|\.)anthropic\.com$/i;
/**
 * Aggregators that normalize thinking params or document them differently.
 * TokenHub, SenseNova and Qianfan re-host other vendors' models; how those take
 * thinking params was not verified per model, so they keep the SDK default there.
 */
const AGGREGATOR = /(^|\.)(aliyuncs\.com|volces\.com|openrouter\.ai|tencentmaas\.com|sensenova\.cn|baidubce\.com)$/i;
/** GLM's own rules only apply on Zhipu itself; every platform that serves GLM does so its own way. */
const GLM_ON_PLATFORM = /(^|\.)(aliyuncs\.com|openrouter\.ai|tencentmaas\.com|sensenova\.cn|baidubce\.com)$/i;
/** Optional date snapshot or latest suffix used by gateways and versioned releases. */
const DATE_SUFFIX = /(?:-latest|-\d{8}|-\d{4}-\d{2}-\d{2})$/;

const ENABLED: Labels = { high: "on" };

/**
 * Build a level spec. Listed levels map to themselves unless aliased, e.g.
 * `xhigh → "max"` when a vendor tops out at "max"; every unlisted level is
 * rejected. "off" is left unmapped so the SDK's own disable branch applies.
 * xhigh and max are always written out because the SDK hides them unless a
 * model maps them explicitly.
 */
function spec(levels: ThinkingLevel[], alias: Alias = {}, labels: Labels = {}): LevelSpec {
	const map: ThinkingLevelMap = {};
	for (const level of THINKING_LEVEL_ORDER) {
		if (!levels.includes(level)) map[level] = null;
		else if (level !== "off" && (level === "xhigh" || level === "max" || alias[level])) map[level] = alias[level] ?? level;
	}
	return { levels, map, labels };
}

/** The same spec with every supported level mapped to a value. */
function explicitMap(spec: LevelSpec, transform: (value: string) => string = (value) => value): ThinkingLevelMap {
	const map: ThinkingLevelMap = {};
	for (const level of THINKING_LEVEL_ORDER) {
		const value = spec.map[level];
		if (level === "off") {
			// Leave supported "off" unmapped so the SDK disable branch applies instead of sending "off"/"OFF".
			if (!spec.levels.includes("off")) map.off = null;
			continue;
		}
		map[level] = typeof value === "string" || spec.levels.includes(level) ? transform(typeof value === "string" ? value : level) : value;
	}
	return map;
}

/** DeepSeek: low / high / max. */
const DEEPSEEK_LEVELS = () => spec(["off", "low", "high", "xhigh"], { xhigh: "max" });
/** Graded models that top out at "max" and cannot be turned off. */
const MAX_TOPPED = () => spec(["low", "high", "xhigh"], { xhigh: "max" });

const RULES: readonly CatalogRule[] = [
	// ---- DeepSeek official API: thinking.type + reasoning_effort ----
	{ vendor: "deepseek", wire: "deepseek", match: /^deepseek-(flash|v4-pro)$/, exceptHost: AGGREGATOR, spec: DEEPSEEK_LEVELS() },

	// ---- Moonshot Kimi: K3 always thinks and takes reasoning_effort only ----
	{ vendor: "kimi", wire: "reasoning-effort", match: /^kimi-k3\.2-flash$/, exceptHost: AGGREGATOR, spec: spec(["low", "medium", "high", "xhigh", "max"]) },
	{ vendor: "kimi", wire: "reasoning-effort", match: /^kimi-k3(\.1-pro(-highspeed)?)?$/, exceptHost: AGGREGATOR, spec: MAX_TOPPED() },
	{ vendor: "kimi", wire: "thinking-toggle", match: /^kimi-k2\.6$/, spec: spec(["off", "high"], {}, ENABLED) },

	// ---- MiniMax: M4 / M4-Highspeed / M3.1-Flash require adaptive thinking; M3 is on/off only ----
	{ vendor: "minimax", wire: "minimax-adaptive", adaptiveOnly: true, match: /^minimax-(m4(-highspeed)?|m3\.1-flash)$/, spec: spec(["low", "medium", "high", "xhigh", "max"]) },
	{ vendor: "minimax", wire: "minimax-toggle", match: /^minimax-m3$/, spec: spec(["off", "high"], {}, ENABLED) },

	// ---- Xiaomi MiMo V2.6: thinking.type enabled/disabled only ----
	{ vendor: "mimo", wire: "thinking-toggle", match: /^mimo-v2\.6-(pro|flash|pro-ultraspeed)$/, spec: spec(["off", "high"], {}, ENABLED) },

	// ---- Volcengine Ark: one unified thinking.type + reasoning_effort for every hosted model ----
	// Seed 2.2 Turbo and Coze 2.2 Turbo (261215) accept off/low/high/max (minimal/medium are deprecated/remapped).
	{ vendor: "ark", wire: "deepseek", match: /^(doubao-seed|coze)-2-2-turbo-\d+$/, spec: DEEPSEEK_LEVELS() },
	{ vendor: "ark", wire: "deepseek", match: /^doubao-seed-(2-1-(pro|lite|turbo)-\d+|evolving)$/, spec: spec(["off", "low", "medium", "high"]) },
	{ vendor: "ark", wire: "deepseek", match: /^doubao-seed-(2-0-(lite|mini)-\d+|character-260628)$/, spec: spec(["off", "low", "medium", "high"]) },
	{ vendor: "ark", wire: "deepseek", match: /^deepseek-v4-1-flash-(economy-)?\d{6}$/, spec: DEEPSEEK_LEVELS() },
	{ vendor: "ark", wire: "deepseek", match: /^deepseek-v4-(pro|flash)-ga-\d{6}$/, spec: spec(["off", "low", "high"]) },
	{ vendor: "ark", wire: "reasoning-effort", match: /^kimi-k3-2-flash-\d{6}$/, spec: spec(["low", "medium", "high", "xhigh", "max"]) },
	{ vendor: "ark", wire: "reasoning-effort", match: /^kimi-k3-1-pro-\d{6}$/, spec: MAX_TOPPED() },
	// GLM-5.4 and GLM-5.3-Flash on Ark always think; disabling is unsupported.
	{ vendor: "ark", wire: "deepseek", match: /^glm-5-(4|3-flash)-\d{6}$/, spec: MAX_TOPPED() },
	{ vendor: "ark", wire: "deepseek", match: /^glm-5-2-\d{6}$/, spec: spec(["off", "high", "xhigh"], { xhigh: "max" }) },

	// ---- Alibaba Bailian, Qwen: enable_thinking; Qwen4 / 3.8 also take reasoning_effort ----
	{ vendor: "qwen", wire: "qwen-effort", match: /^qwen4-(max|35b-a3b)$/, spec: spec(["off", "low", "high", "xhigh"]) },
	{ vendor: "qwen", wire: "qwen-effort", match: /^qwen3\.8-(max(-\d+)?|flash|omni-flash|27b|2\.4t-a95b)$/, spec: spec(["off", "low", "medium", "xhigh"]) },
	// Qwen3.7 Max is thinking-only.
	{ vendor: "qwen", wire: "qwen", match: /^qwen3\.7-max(-preview|-\d{4}-\d{2}-\d{2})?$/, spec: spec(["high"], {}, ENABLED) },
	{ vendor: "qwen", wire: "qwen", match: /^qwen3\.(7|6|5)-(plus|flash|[0-9]+b-[a-z0-9]+)(-\d{4}-\d{2}-\d{2})?$/, spec: spec(["off", "high"], {}, ENABLED) },
	{ vendor: "qwen", wire: "qwen", match: /^qwen(3-vl-plus|3-omni-flash|-plus|-flash)(-\d{4}-\d{2}-\d{2}|-latest)?$/, spec: spec(["off", "high"], {}, ENABLED) },

	// ---- Zhipu GLM official API: thinking.type + reasoning_effort ----
	// GLM-5.4 / 5.3 / 5.3-Flash / FlashX are forced-thinking models (reject "disabled" and "medium").
	{ vendor: "glm", wire: "zai", match: /^glm-(5\.4|5\.3(-flash|-flashx|-flashx-legal)?)$/, exceptHost: GLM_ON_PLATFORM, spec: MAX_TOPPED() },
	{ vendor: "glm", wire: "zai", match: /^glm-5\.2$/, exceptHost: GLM_ON_PLATFORM, spec: spec(["off", "high", "xhigh"], { xhigh: "max" }) },
	// GLM-5 / 5.1: on/off only. The docs conflict on whether "disabled" is accepted, so only the on level is offered.
	{ vendor: "glm", wire: "thinking-toggle", match: /^glm-5(\.1)?$/, exceptHost: GLM_ON_PLATFORM, spec: spec(["high"], {}, ENABLED) },
	// Same ids on Bailian use Qwen-style enable_thinking + reasoning_effort.
	{ vendor: "glm", wire: "qwen-effort", match: /^glm-(5\.4|5\.3(-prime)?)$/, host: ALIYUN, spec: MAX_TOPPED() },
	{ vendor: "glm", wire: "qwen-effort", match: /^glm-5\.2(-fast-preview)?$/, host: ALIYUN, spec: spec(["off", "high", "xhigh"], { xhigh: "max" }) },
	{ vendor: "glm", wire: "qwen-effort", match: /^glm-5(\.1)?$/, host: ALIYUN, spec: spec(["off", "low", "medium", "high", "xhigh"]) },

	// ---- StepFun: reasoning_effort grades the depth; no model documents turning thinking off ----
	// Step 5 GA takes five depths, Step 5 Preview and Step 3.7 Flash three, Step 3.5 Flash 2603 two.
	// Plain step-3.5-flash states none, so it is left alone.
	{ vendor: "stepfun", wire: "reasoning-effort", match: /^step-5$/, exceptHost: AGGREGATOR, spec: spec(["low", "medium", "high", "xhigh", "max"]) },
	{ vendor: "stepfun", wire: "reasoning-effort", match: /^step-(5-preview|3\.7-flash)$/, exceptHost: AGGREGATOR, spec: spec(["low", "medium", "high"]) },
	{ vendor: "stepfun", wire: "reasoning-effort", match: /^step-3\.5-flash-2603$/, exceptHost: AGGREGATOR, spec: spec(["low", "high"]) },

	// ---- Tencent Hunyuan (TokenHub): thinking.type + reasoning_effort ----
	{ vendor: "hunyuan", wire: "deepseek", match: /^hy4(-flash)?$/, spec: spec(["off", "high"]) },
	{ vendor: "hunyuan", wire: "deepseek", match: /^hy3$/, spec: spec(["off", "low", "high"]) },

	// ---- Baidu Qianfan ERNIE: each model takes a different switch ----
	{ vendor: "ernie", wire: "deepseek", match: /^ernie-5\.5-flash-preview$/, spec: spec(["off", "low", "medium", "high"]) },
	{ vendor: "ernie", wire: "deepseek", match: /^ernie-light-dt-1\.0$/, spec: spec(["off", "low", "high", "xhigh"], { xhigh: "max" }) },
	// ERNIE 5.1 predates the thinking object and reads enable_thinking.
	{ vendor: "ernie", wire: "qwen", match: /^ernie-5\.1$/, spec: spec(["off", "high"], {}, ENABLED) },

	// ---- SenseNova: 6.8 Flash cannot stop thinking; Flash Lite can ----
	// sensenova-6.9-flash is left unruled until official docs settle its stops (reports conflict on xhigh/max).
	{ vendor: "sensenova", wire: "reasoning-effort", match: /^sensenova-6\.8-flash$/, spec: spec(["minimal", "low", "medium", "high", "xhigh", "max"]) },
	{ vendor: "sensenova", wire: "deepseek", match: /^sensenova-6\.8-flash-lite$/, spec: spec(["off", "low", "medium", "high", "xhigh"], { xhigh: "max" }) },

	// ---- Ant Ling, Meituan LongCat: thinking.type enabled/disabled only ----
	// Ling 3.x models expose a binary thinking toggle (reasoning_effort applies to Ring-2.6-1T).
	{ vendor: "ling", wire: "thinking-toggle", match: /^ling-3\.(?:[0-3]-flash(-vl)?|2-air)$/, spec: spec(["off", "high"], {}, ENABLED) },
	// LongCat ignores reasoning_effort and accepts only thinking.type enabled/disabled.
	{ vendor: "longcat", wire: "thinking-toggle", match: /^longcat-(2\.5|2\.6-flash-preview)$/, spec: spec(["off", "high"], {}, ENABLED) },

	// ---- Anthropic Claude: adaptive thinking on Messages API; reasoning_effort on third-party OpenAI gateways ----
	{ vendor: "anthropic", wire: "reasoning-effort", adaptiveOnly: true, match: /^claude-(opus-5-[56]|fable-5(-[12])?|mythos-5(-[12])?|sonnet-5-[56])$/, spec: spec(["low", "medium", "high", "xhigh", "max"]) },
	{ vendor: "anthropic", wire: "reasoning-effort", adaptiveOnly: true, match: /^claude-sonnet-5$/, spec: spec(["off", "low", "medium", "high", "xhigh", "max"]) },
	// Haiku 5.5 and Opus 5 reject "disabled" at xhigh / max.
	{ vendor: "anthropic", wire: "reasoning-effort", adaptiveOnly: true, match: /^claude-(haiku-5-5|opus-5)$/, spec: spec(["off", "low", "medium", "high"]) },
	{ vendor: "anthropic", wire: "reasoning-effort", adaptiveOnly: true, match: /^claude-opus-4-[78]$/, spec: spec(["off", "low", "medium", "high", "xhigh", "max"]) },
	{ vendor: "anthropic", wire: "reasoning-effort", adaptiveOnly: true, match: /^claude-(opus|sonnet)-4-6/, spec: spec(["off", "low", "medium", "high", "xhigh"], { xhigh: "max" }) },
	// Haiku 4.5 predates adaptive thinking; the SDK maps levels to token budgets.
	{ vendor: "anthropic", wire: "reasoning-effort", match: /^claude-haiku-4-5/, spec: spec(["off", "low", "medium", "high"]) },

	// ---- OpenAI: reasoning_effort (Chat Completions) / reasoning.effort (Responses) ----
	// GPT-6.3 / 6.2 and the Astra / Sol models reject "none".
	{ vendor: "openai", wire: "reasoning-effort", match: /^gpt-6(\.3-astra|\.2-(astra|sol)|-astra|\.1-sol)$/, spec: spec(["low", "medium", "high", "xhigh", "max"]) },
	{ vendor: "openai", wire: "reasoning-effort", match: /^gpt-(6(-luna|\.1-terra|-sol)|5\.6(-sol|-terra|-luna)?)$/, spec: spec(["off", "low", "medium", "high", "xhigh", "max"]) },
	{ vendor: "openai", wire: "reasoning-effort", match: /^gpt-5\.5$/, spec: spec(["off", "low", "medium", "high", "xhigh"]) },
	{ vendor: "openai", wire: "reasoning-effort", match: /^gpt-5\.(4|2)(-mini)?$/, spec: spec(["off", "low", "medium", "high", "xhigh"]) },
	{ vendor: "openai", wire: "reasoning-effort", match: /^gpt-5\.(5|4|2)-pro$|^gpt-5\.3-codex$/, spec: spec(["medium", "high", "xhigh"]) },

	// ---- Google Gemini: thinkingLevel (native API) / reasoning_effort (OpenAI-compatible) ----
	{ vendor: "google", wire: "reasoning-effort", match: /^gemini-helium$/, spec: spec(["minimal", "low", "medium", "high", "xhigh"]) },
	{ vendor: "google", wire: "reasoning-effort", match: /^gemini-(4-(carbon|argon)|3\.8-flash|3\.7-flash)$/, spec: spec(["low", "medium", "high"]) },
	{ vendor: "google", wire: "reasoning-effort", match: /^gemini-4-(hydrogen|neon)$/, spec: spec(["low", "medium", "high", "xhigh"]) },
	// The Flash family cannot fully turn thinking off; "minimal" is the lowest setting.
	{ vendor: "google", wire: "reasoning-effort", match: /^gemini-3-(6-flash|5-flash(-lite)?|1-flash-lite(-preview)?|flash-preview)$/, spec: spec(["minimal", "low", "medium", "high"]) },
	{ vendor: "google", wire: "reasoning-effort", match: /^gemini-3\.1-pro-preview/, spec: spec(["low", "medium", "high"]) },

	// ---- xAI Grok: reasoning_effort; only Grok 4.3 accepts "none" ----
	{ vendor: "xai", wire: "reasoning-effort", match: /^grok-4\.(7|6)(-latest)?$/, spec: spec(["low", "medium", "high", "xhigh"]) },
	{ vendor: "xai", wire: "reasoning-effort", match: /^grok-(4\.5(-latest)?|build-latest)$/, spec: spec(["low", "medium", "high"]) },
	{ vendor: "xai", wire: "reasoning-effort", match: /^grok-4\.3(-latest)?$/, spec: spec(["off", "low", "medium"]) },
];

export interface ThinkingCatalogTarget {
	baseUrl?: string;
	api?: string;
}

function hostOf(baseUrl: string | undefined): string {
	if (!baseUrl) return "";
	try {
		return new URL(baseUrl).hostname;
	} catch {
		return baseUrl;
	}
}

/**
 * Normalize gateway-prefixed and punctuation-variant model ids so catalog rules
 * match `anthropic/claude-sonnet-4-6`, `claude-sonnet-4.6`, and dated snapshots.
 */
function normalizeCatalogId(modelId: string): string[] {
	const raw = modelId.trim().toLowerCase();
	if (!raw) return [];
	const stripped = raw.includes("/") ? raw.slice(raw.lastIndexOf("/") + 1) : raw;
	// Gateways sometimes use dots for Claude versions (`claude-sonnet-4.6` vs `claude-sonnet-4-6`).
	const canonical = stripped.replace(/^(claude-(?:opus|sonnet|haiku|fable|mythos)-)(\d+)\.(\d+)/, "$1$2-$3");
	const candidates = [canonical];
	const withoutDate = canonical.replace(DATE_SUFFIX, "");
	if (withoutDate && withoutDate !== canonical) candidates.push(withoutDate);
	return candidates;
}

/**
 * Resolve the thinking levels a model supports. Returns undefined when the
 * model is unknown or is reached through an API whose thinking params are not
 * documented; callers then keep the SDK's default behavior.
 */
export function resolveThinkingSpec(modelId: string, target: ThinkingCatalogTarget = {}): ThinkingSpec | undefined {
	const candidates = normalizeCatalogId(modelId);
	if (candidates.length === 0) return undefined;
	const host = hostOf(target.baseUrl);
	let rule: CatalogRule | undefined;
	for (const id of candidates) {
		rule = RULES.find((candidate) => {
			if (!candidate.match.test(id)) return false;
			if (candidate.host && !candidate.host.test(host)) return false;
			if (candidate.exceptHost?.test(host)) return false;
			return true;
		});
		if (rule) break;
	}
	if (!rule) return undefined;

	const base = { levels: rule.spec.levels, map: rule.spec.map, labels: rule.spec.labels };
	const api = target.api?.trim() || "openai-completions";
	if (api === "anthropic-messages") {
		if (rule.vendor !== "anthropic" && !(rule.vendor === "minimax" && rule.adaptiveOnly)) return undefined;
		// The SDK sends an unmapped level as "high", so every stop is spelled out.
		return { ...base, map: explicitMap(rule.spec), wire: "anthropic", forceAdaptiveThinking: rule.adaptiveOnly ?? false };
	}
	if (api === "openai-responses") {
		if (rule.vendor !== "openai" && rule.vendor !== "xai") return undefined;
		return { ...base, wire: "responses-effort", map: { ...base.map, off: base.levels.includes("off") ? "none" : null } };
	}
	if (api === "google-generative-ai") {
		if (rule.vendor !== "google") return undefined;
		// The native API takes uppercase thinkingLevel names.
		return { ...base, wire: "google", map: explicitMap(rule.spec, (value) => value.toUpperCase()) };
	}
	if (api !== "openai-completions" || rule.nativeApiOnly) return undefined;
	// Anthropic's own OpenAI-compatible endpoint ignores reasoning_effort.
	if (rule.vendor === "anthropic" && ANTHROPIC_OFFICIAL.test(host)) return undefined;
	return { ...base, wire: rule.wire };
}

/** Display name key for a level: the vendor value when it is itself a known level, else the override. */
export function thinkingLabel(spec: ThinkingSpec, level: ThinkingLevel): ThinkingLabel {
	const mapped = spec.map[level];
	if (typeof mapped === "string" && (THINKING_LEVEL_ORDER as readonly string[]).includes(mapped)) return mapped as ThinkingLevel;
	return spec.labels[level] ?? level;
}

/** Slider stops for a spec, lowest first. */
export function thinkingOptions(spec: ThinkingSpec): Array<{ value: ThinkingLevel; label: ThinkingLabel }> {
	return spec.levels.map((level) => ({ value: level, label: thinkingLabel(spec, level) }));
}
