/**
 * Pure detection helpers for OpenUI streaming state and thinking-phase hints.
 *
 * Kept intentionally strict so ordinary conversations mentioning "OpenUI"
 * (status checks, docs questions, config debugging) never trigger the
 * "思考中 · 构思交互界面…" hint.
 */

const OPENUI_FENCE_RE = /```\s*openui(?:-lang)?(?:\s|$)/i;
const OPENUI_ROOT_PROGRAM_RE = /\broot\s*=\s*(?:Col|Card)\s*\(/;
const OPENUI_LANG_PLAN_RE = /(?:build|emit|render|create|design|generate|use|write|output|构思|构建|生成|制作|输出|画|做|用)[\s\S]{0,40}\bopenui-lang\b|\bopenui-lang\b[\s\S]{0,40}(?:build|emit|render|create|design|generate|interactive|card|dashboard|diagram|flashcard|slider|chart|构思|构建|生成|制作|输出|交互|卡片|面板|演示|滑块|图表|受力)/i;

/** True once the assistant text has started emitting an `openui` / `openui-lang` fence. */
export function hasOpenUiFence(text: string): boolean {
	return Boolean(text) && OPENUI_FENCE_RE.test(text);
}

/**
 * True only when live thinking text shows strong intent to emit an OpenUI
 * program (fence/root syntax or `openui-lang` paired with generation terms).
 */
export function isThinkingPlanningOpenUi(thinkingText: string): boolean {
	if (!thinkingText) return false;
	return OPENUI_FENCE_RE.test(thinkingText)
		|| OPENUI_ROOT_PROGRAM_RE.test(thinkingText)
		|| OPENUI_LANG_PLAN_RE.test(thinkingText);
}
