import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { InnoConfig } from "../config.js";
import type { SessionMessageSummary } from "../shared/session-model.js";
import { completeSideQuestion } from "./pi-runner.js";
import type { SideQuestionInput, SideQuestionResult, SideThinking } from "./side-completion.js";

/**
 * Stateless prompt-assist helpers for Web/Desktop composer:
 * 1. Next-input prediction (Claude Code style empty-box ghost text).
 * 2. One-click prompt optimization with placeholder preservation for SmartInput chips.
 */

const PREDICT_MAX_MESSAGES = 6;
const PREDICT_MAX_CHARS_PER_MESSAGE = 600;
const OPTIMIZE_MAX_MESSAGES = 4;
const OPTIMIZE_MAX_CHARS_PER_MESSAGE = 400;
const MAX_PREDICTED_LENGTH = 100;

const NONE_SENTINELS = new Set([
	"none",
	"n/a",
	"na",
	"null",
	"empty",
	"无",
	"无需",
	"没有",
	"暂无",
]);

const CONVERSATIONAL_FILLER_RE = /^(?:(?:好的|好|行|嗯|嗯嗯|谢谢|感谢|明白|明白了|了解|了解了|收到|太好了|没问题|可以|ok|okay|thanks|thank you|got it|sounds good|looks good|great|nice|cool|sure|yes|no)[\s,，、!！。.~～]*)+$/i;

const ASSISTANT_VOICE_PATTERNS: readonly RegExp[] = [
	/^(?:我可以帮你|我可以为您|我来帮你|让我帮你|需要我|要不要我|请问您|您是否需要|如果你需要|如果你想让我|接下来我可以)/,
	/^(?:i can help|would you like me to|let me know if|shall i|do you want me to|here(?:'s| is)|sure[,!])/i,
];

const OPTIMIZE_META_PREFIX_RE = /^(?:(?:优化后的提示词|改写后的提示词|最终提示词|优化结果|optimized prompt|rewritten prompt|improved prompt)\s*[:：]\s*)/i;

export interface PromptAssistExecutionTarget {
	modelOverride?: { provider: string; id: string };
	thinkingLevelOverride?: ModelThinkingLevel;
	thinkingMode?: SideThinking;
}

export type CompleteSideFn = (input: SideQuestionInput) => Promise<string | SideQuestionResult>;

/**
 * Build a concise read-only conversation digest from recent user/assistant turns.
 */
export function buildPromptAssistDigest(
	messages: SessionMessageSummary[],
	options?: { maxMessages?: number; maxCharsPerMessage?: number },
): string {
	const maxMessages = options?.maxMessages ?? PREDICT_MAX_MESSAGES;
	const maxChars = options?.maxCharsPerMessage ?? PREDICT_MAX_CHARS_PER_MESSAGE;
	const recent = messages
		.filter((m) => (m.role === "user" || m.role === "assistant") && m.content.trim())
		.slice(-maxMessages);
	if (recent.length === 0) return "";
	return recent
		.map((m) => {
			const speaker = m.role === "user" ? "用户" : "助手";
			const text = m.content.trim();
			const clipped = text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
			return `${speaker}: ${clipped}`;
		})
		.join("\n\n");
}

/**
 * Deterministic post-filter for next-input predictions.
 * Strips wrappers/quotes and rejects assistant voice, filler, code blocks, or overlong output.
 */
export function sanitizePredictedPrompt(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) return "";
	if (trimmed.includes("```")) return "";

	// Use the first non-empty line to prevent multi-paragraph chatter.
	const firstLine = trimmed
		.split(/\r?\n/)
		.map((line) => line.trim())
		.find((line) => line.length > 0);
	if (!firstLine) return "";

	// Strip list markers and matching outer quotes/backticks.
	let cleaned = firstLine
		.replace(/^(?:[-*•>]\s+|\d+[.)、]\s+)/, "")
		.replace(/^(?:预测|建议|下一步|next prompt|suggestion)\s*[:：]\s*/i, "")
		.trim();
	cleaned = cleaned.replace(/^["'“‘`]+|["'”’`]+$/g, "").trim();

	if (!cleaned) return "";
	if (NONE_SENTINELS.has(cleaned.toLowerCase())) return "";
	if (cleaned.length > MAX_PREDICTED_LENGTH) return "";
	if (CONVERSATIONAL_FILLER_RE.test(cleaned)) return "";
	if (ASSISTANT_VOICE_PATTERNS.some((pattern) => pattern.test(cleaned))) return "";

	return cleaned;
}

/**
 * Clean up optimizer output and guarantee every SmartInput placeholder token survives intact.
 */
export function sanitizeOptimizedPrompt(raw: string, placeholders: string[] = []): string {
	let cleaned = raw.trim();
	if (!cleaned) return "";

	cleaned = cleaned.replace(OPTIMIZE_META_PREFIX_RE, "").trim();

	// Unwrap a single outer markdown fence if the model wrapped the entire prompt.
	const fenceMatch = /^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/.exec(cleaned);
	if (fenceMatch) {
		cleaned = fenceMatch[1].trim();
	}

	cleaned = cleaned.replace(OPTIMIZE_META_PREFIX_RE, "").trim();
	// Strip wrapping quotes only when the entire output is quoted.
	if (
		(cleaned.startsWith("\"") && cleaned.endsWith("\""))
		|| (cleaned.startsWith("“") && cleaned.endsWith("”"))
	) {
		cleaned = cleaned.slice(1, -1).trim();
	}

	if (!cleaned) return "";

	// Ensure no SmartInput bubble placeholder is ever dropped by the rewriter.
	const missing = placeholders.filter((token) => token && !cleaned.includes(token));
	if (missing.length > 0) {
		cleaned = `${cleaned} ${missing.join(" ")}`.trim();
	}

	return cleaned;
}

export function buildPredictSystemPrompt(): string {
	return [
		"你是输入框“下一次输入预测器”。请站在用户第一人称视角，预测用户看完助手刚才的回复后，最可能紧接着手动输入的下一句话。",
		"检验标准：用户看到预测文本时，会觉得“我正准备打这句话”。",
		"严格规则：",
		"1. 只输出 1 句简短、自然的下一条用户输入（中文建议 6~25 字，英文 3~14 词）。",
		"2. 与用户最近使用的语言保持一致。",
		"3. 禁止输出助手口吻或反问客套（如“我可以帮你…”“需要我继续吗”“好的谢谢”）。",
		"4. 禁止输出引号、编号、解释前缀、Markdown 或代码块。",
		"5. 如果对话已经明显结束或没有高置信度的自然下一步，只输出 NONE。",
	].join("\n");
}

export function buildOptimizeSystemPrompt(placeholders: string[] = []): string {
	const rules = [
		"你是提示词优化助手。请把用户在输入框里写的草稿改写得更清晰、具体、易于 AI 准确执行，同时严格忠于用户原意。",
		"规则：",
		"1. 保持与用户草稿相同的语言（中文输入输出中文）。",
		"2. 分级改写、避免过度扩写：简单明确的问题只做精炼理顺（1~3 句）；模糊或复杂的任务才补充清晰的目标、背景约束与期望输出形式。",
		"3. 不要擅自编造用户未提供的事实、路径、数据或要求；如有近期对话上下文，可用于消解指代（如“它”“上面那个”）。",
		"4. 只输出最终可直接发送给 AI 的提示词正文，禁止包含“优化后的提示词：”等前后缀说明，也不要用代码块包裹全文。",
	];
	if (placeholders.length > 0) {
		rules.push(
			`5. 原草稿中包含以下特殊附件/指令占位符，必须在输出中一字不差地原样保留，不得修改、翻译或删除：${placeholders.join("、")}`,
		);
	}
	return rules.join("\n");
}

/**
 * Resolve model & thinking target for next-input prediction:
 * explicit predictModel -> omitted override (lets side-completion resolve modelRouting.fastSide -> active chat model).
 */
export function resolvePredictExecutionTarget(config: InnoConfig): PromptAssistExecutionTarget {
	const pa = config.promptAssist;
	return {
		...(pa?.predictModel ? { modelOverride: { provider: pa.predictModel.provider, id: pa.predictModel.model } } : {}),
		...(pa?.predictThinkingLevel !== undefined
			? { thinkingLevelOverride: pa.predictThinkingLevel }
			: { thinkingMode: "lowest" as const }),
	};
}

/**
 * Resolve model & thinking target for prompt optimization:
 * explicit optimizeModel -> active chat model (defaultProvider/defaultModel) -> side-completion fallback.
 */
export function resolveOptimizeExecutionTarget(config: InnoConfig): PromptAssistExecutionTarget {
	const pa = config.promptAssist;
	const modelOverride = pa?.optimizeModel
		? { provider: pa.optimizeModel.provider, id: pa.optimizeModel.model }
		: config.defaultProvider && config.defaultModel
			? { provider: config.defaultProvider, id: config.defaultModel }
			: undefined;
	return {
		...(modelOverride ? { modelOverride } : {}),
		...(pa?.optimizeThinkingLevel !== undefined ? { thinkingLevelOverride: pa.optimizeThinkingLevel } : {}),
	};
}

function unwrapSideAnswer(raw: string | SideQuestionResult): string {
	return typeof raw === "string" ? raw : raw.answer;
}

export async function predictNextInput(params: {
	config: InnoConfig;
	messages: SessionMessageSummary[];
	signal?: AbortSignal;
	timeoutMs?: number;
	completeSide?: CompleteSideFn;
}): Promise<string> {
	const digest = buildPromptAssistDigest(params.messages, {
		maxMessages: PREDICT_MAX_MESSAGES,
		maxCharsPerMessage: PREDICT_MAX_CHARS_PER_MESSAGE,
	});
	if (!digest) return "";

	const target = resolvePredictExecutionTarget(params.config);
	const run = params.completeSide ?? completeSideQuestion;
	const raw = await run({
		contextDigest: "",
		thread: [],
		question: [
			"以下是最近的对话记录：",
			"",
			digest,
			"",
			"请直接输出用户最可能输入的下一句话（或 NONE）：",
		].join("\n"),
		systemPromptOverride: buildPredictSystemPrompt(),
		maxTokens: 96,
		timeoutMs: params.timeoutMs ?? 10_000,
		signal: params.signal,
		...target,
	});
	return sanitizePredictedPrompt(unwrapSideAnswer(raw));
}

export async function optimizeUserPrompt(params: {
	config: InnoConfig;
	draft: string;
	messages?: SessionMessageSummary[];
	placeholders?: string[];
	signal?: AbortSignal;
	timeoutMs?: number;
	completeSide?: CompleteSideFn;
}): Promise<string> {
	const draft = params.draft.trim();
	if (!draft) return "";

	const placeholders = (params.placeholders ?? []).filter((token) => typeof token === "string" && token.length > 0);
	const digest = params.messages && params.messages.length > 0
		? buildPromptAssistDigest(params.messages, {
			maxMessages: OPTIMIZE_MAX_MESSAGES,
			maxCharsPerMessage: OPTIMIZE_MAX_CHARS_PER_MESSAGE,
		})
		: "";

	const promptSections: string[] = [];
	if (digest) {
		promptSections.push("以下是当前对话的近期只读上下文（仅用于理解指代，不要把它写进不必要的复述中）：", "", digest, "");
	}
	promptSections.push("请优化以下用户输入草稿：", "", draft);

	const target = resolveOptimizeExecutionTarget(params.config);
	const run = params.completeSide ?? completeSideQuestion;
	const raw = await run({
		contextDigest: "",
		thread: [],
		question: promptSections.join("\n"),
		systemPromptOverride: buildOptimizeSystemPrompt(placeholders),
		maxTokens: 1536,
		timeoutMs: params.timeoutMs ?? 25_000,
		signal: params.signal,
		...target,
	});
	return sanitizeOptimizedPrompt(unwrapSideAnswer(raw), placeholders);
}
