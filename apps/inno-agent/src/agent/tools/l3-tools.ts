import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { num, opt, str } from "@earendil-works/pi-schema";
import { logger } from "../../logger.js";
import { formatRecallForPrompt, type L3Memory } from "../../memory/l3/l3-memory.js";
import { defineInnoTool, toolObj } from "../../shared/define-inno-tool.js";

export interface L3RecallParams {
	query: string;
	limit?: number;
}

export interface L3RecallDeps {
	memory: Pick<L3Memory, "recall">;
	currentSessionId?: string;
	isEnabled?: () => boolean;
}

/** Pure async domain kernel for `l3_recall`, decoupled from session manager globals. */
export async function executeL3Recall(params: L3RecallParams, deps: L3RecallDeps) {
	if (deps.isEnabled && !deps.isEnabled()) {
		return {
			content: [{ type: "text" as const, text: "跨对话历史检索（L3）已在设置中关闭，当前仅使用本工作区与当前对话上下文。" }],
			details: { results: 0, disabled: true },
		};
	}
	const query = String(params.query ?? "").trim();
	const limit = Number(params.limit ?? 4);
	if (!query) {
		return {
			content: [{ type: "text" as const, text: "请提供检索关键词或问题。" }],
			details: { results: 0 },
		};
	}

	const results = (await deps.memory.recall(query, deps.currentSessionId || undefined)).slice(0, Math.max(1, limit));
	if (results.length === 0) {
		return {
			content: [{ type: "text" as const, text: `未在历史对话中找到与「${query}」足够相关的内容。` }],
			details: { results: 0 },
		};
	}
	const body = formatRecallForPrompt(results);
	return {
		content: [{ type: "text" as const, text: body }],
		details: { results: results.length },
	};
}

/**
 * Register the `l3_recall` tool. The agent calls this to deliberately search
 * its memory of past conversations (separate from the automatic injection).
 */
export function createL3Tools(
	memory: Pick<L3Memory, "recall">,
	getCurrentSessionId?: () => string,
	isEnabled?: () => boolean,
): ToolDefinition[] {
	const recallTool = defineInnoTool({
		name: "l3_recall",
		label: "回忆历史对话",
		annotations: { readOnly: true, idempotent: true },
		description:
			"在过往会话记录（L3）中按语义/关键词检索，召回与当前问题相关的历史对话片段。" +
			"当用户提到「上次」「之前聊过」「我们讨论过」「你还记得吗」等指向过去对话的线索，" +
			"或你需要跨对话的上下文来连续地帮助用户时调用。结果带相关度，仅返回足够相关的片段。",
		parameters: toolObj({
			query: str({
				description: "检索关键词或问题，如「上次说的学习计划」「之前的 Python 报错」。",
			}),
			limit: opt(
				num({ description: "最多返回片段数，默认 4。", default: 4 }),
			),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			let current = "";
			try {
				const sid = ctx.sessionManager.getSessionFile?.();
				if (sid) current = sid.split(/[\\/]/).pop() ?? "";
			} catch (err) {
				logger.warn({ err }, "failed to get session id from getter");
			}
			if (!current && getCurrentSessionId) {
				try {
					current = getCurrentSessionId();
				} catch (err) {
					logger.warn({ err }, "failed to get current session id from getter");
				}
			}
			return executeL3Recall(params, { memory, currentSessionId: current, isEnabled });
		},
	});

	return [recallTool];
}
