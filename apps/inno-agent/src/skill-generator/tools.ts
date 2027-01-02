import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { arr, bool, num, opt, str } from "@earendil-works/pi-schema";
import type { L3Memory } from "../memory/l3/l3-memory.js";
import { defineInnoTool, toolObj } from "../shared/define-inno-tool.js";
import { formatSkillGeneratorMethods, isSkillGeneratorMethod } from "./methods.js";
import { extractSessionTrace, formatSkillTraces, isCurrentTraceSession, type SkillTrace } from "./trace.js";
import { inspectGeneratedSkill, saveGeneratedSkill } from "./store.js";

type SkillScope = "global" | "workspace";

export interface SkillGeneratorToolDeps {
	dataDir: string;
	sessionDir: string;
	skillsDir: string;
	l3Memory: Pick<L3Memory, "searchLexical">;
	extractTrace?: (sessionId: string) => Promise<SkillTrace | null>;
	isL3Enabled: () => boolean;
	getWorkspaceDir: () => Promise<string> | string;
	onSkillsChanged?: () => void;
}

const ScopeSchema = StringEnum(["global", "workspace"] as const, {
	description: "global 写入全局 skills 目录；workspace 写入当前工作区 .skills。",
	default: "global",
});

function listSkillNames(rootDir: string): string[] {
	if (!existsSync(rootDir)) return [];
	try {
		return readdirSync(rootDir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory() && existsSync(join(rootDir, entry.name, "SKILL.md")))
			.map((entry) => entry.name)
			.sort()
			.slice(0, 100);
	} catch {
		return [];
	}
}

function textResult(text: string, details: Record<string, unknown>) {
	return { content: [{ type: "text" as const, text }], details };
}

const SKILL_GENERATOR_NAMESPACE = {
	name: "skill_generator",
	description: "Inspect, extract traces from, and save reusable Agent Skills",
} as const;

export function createSkillGeneratorTools(deps: SkillGeneratorToolDeps): ToolDefinition[] {
	const rootFor = async (scope: SkillScope) => scope === "workspace" ? join(await deps.getWorkspaceDir(), ".skills") : deps.skillsDir;

	const inspectTool = defineInnoTool({
		name: "skill_generator_inspect",
		label: "检查技能生成器与现有技能",
		exposure: "deferred",
		namespace: SKILL_GENERATOR_NAMESPACE,
		annotations: { readOnly: true, idempotent: true },
		description: "技能生成器入口。无 name 时列出四种生成方法和已有技能；提供 name 时读取原 SKILL.md 与生成元数据，供 evolution 修订。",
		parameters: toolObj({
			name: opt(str({ description: "现有技能的小写连字符名称；不填则列出方法和使用方式。" })),
			scope: opt(ScopeSchema),
		}),
		async execute(_toolCallId, params) {
			const scope = params.scope ?? "global";
			const rootDir = await rootFor(scope);
			if (!params.name) {
				const names = listSkillNames(rootDir);
				return textResult([
					"四种技能生成方法：",
					formatSkillGeneratorMethods(),
					`当前 ${scope} 技能：${names.length ? names.join(", ") : "(无)"}`,
					"使用 skill_trace_extract 获取轨迹证据；草案经用户确认后用 skill_generator_save 保存。",
				].join("\n\n"), { methods: ["guided", "trace", "evolution", "hybrid"], scope, skills: names });
			}
			try {
				const snapshot = inspectGeneratedSkill(rootDir, params.name);
				if (!snapshot) return textResult(`未在 ${scope} 找到技能 ${params.name}。`, { found: false, scope, name: params.name });
				return textResult([
					`技能 ${snapshot.name} (${scope})`,
					`生成元数据：${snapshot.metadata ? JSON.stringify(snapshot.metadata, null, 2) : "(非生成器创建，无元数据；首次修订将记为 v1)"}`,
					"原 SKILL.md：",
					snapshot.content,
				].join("\n\n"), { found: true, scope, ...snapshot });
			} catch (err) {
				return textResult(err instanceof Error ? err.message : String(err), { found: false, scope, name: params.name });
			}
		},
	});

	const traceTool = defineInnoTool({
		name: "skill_trace_extract",
		label: "提取人机交互轨迹",
		exposure: "deferred",
		namespace: SKILL_GENERATOR_NAMESPACE,
		annotations: { readOnly: true, idempotent: true },
		description: "从当前会话或 L3 历史会话提取脱敏的用户意图、工具调用、结果和纠错，用于 Trace-to-Skill。不要用于回答普通历史问题。",
		parameters: toolObj({
			query: opt(str({ description: "历史轨迹检索关键词；不提供时分析当前会话。" })),
			sessionId: opt(str({ description: "明确指定会话 ID（可省略 .jsonl），优先于 query。" })),
			includeCurrent: opt(bool({ description: "历史检索时是否允许包含当前会话，默认 false。", default: false })),
			maxSessions: opt(num({ description: "最多分析会话数，1–5，默认 2。", default: 2 })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const maxSessions = Math.max(1, Math.min(5, Math.floor(params.maxSessions ?? 2)));
			const currentFile = ctx.sessionManager.getSessionFile?.();
			const currentId = currentFile ? basename(currentFile) : "";
			let candidateIds: string[] = [];

			if (params.sessionId?.trim()) {
				if (!deps.isL3Enabled() && !isCurrentTraceSession(params.sessionId, currentId)) {
					return textResult("跨对话记忆已关闭，只能分析当前会话。", { traces: [], disabled: true });
				}
				candidateIds = [params.sessionId.trim()];
			} else if (params.query?.trim()) {
				if (!deps.isL3Enabled()) return textResult("历史轨迹检索依赖 L3，当前已在设置中关闭。可以分析当前会话，或请用户开启 L3。", { traces: [], disabled: true });
				const hits = await deps.l3Memory.searchLexical(params.query.trim(), maxSessions * 4);
				candidateIds = [...new Set((hits ?? []).map((hit) => hit.sessionId))]
					.filter((id) => params.includeCurrent || id !== currentId)
					.slice(0, maxSessions * 2);
			} else if (currentId) {
				candidateIds = [currentId];
			}

			if (candidateIds.length === 0) return textResult("没有可分析的会话轨迹。请先完成一次演示，或提供历史检索关键词/会话 ID。", { traces: [] });
			const traces: SkillTrace[] = [];
			for (const id of candidateIds) {
				const trace = deps.extractTrace
					? await deps.extractTrace(id)
					: await extractSessionTrace(deps.dataDir, deps.sessionDir, id);
				if (trace && trace.steps.length > 0) traces.push(trace);
			}
			traces.sort((a, b) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt));
			const selected = traces.slice(0, maxSessions);
			if (selected.length === 0) return textResult("未找到可读取的有效轨迹；会话可能不存在或没有可见消息。", { traces: [], candidates: candidateIds });
			return textResult(formatSkillTraces(selected), { traces: selected });
		},
	});

	const saveTool = defineInnoTool({
		name: "skill_generator_save",
		label: "确认后保存生成技能",
		exposure: "deferred",
		namespace: SKILL_GENERATOR_NAMESPACE,
		annotations: { readOnly: false, idempotent: false, destructive: true },
		description: "把经用户确认的 SKILL.md 写入现有全局/工作区技能体系。修订会自动备份旧版本；禁止未经确认调用。",
		parameters: toolObj({
			name: str({ description: "技能目录名，也是 frontmatter name；小写字母/数字/连字符。" }),
			content: str({ description: "完整 SKILL.md，含 name/description frontmatter 和可执行正文。" }),
			method: StringEnum(["guided", "trace", "evolution", "hybrid"] as const, { description: "实际采用的生成方法。" }),
			operation: opt(StringEnum(["create", "revise"] as const, { description: "evolution 默认 revise，其余默认 create。" })),
			scope: opt(ScopeSchema),
			confirmed: bool({ description: "只有用户在 ask_user_question 中明确选择保存后才为 true。" }),
			evidence: opt(arr(str(), { description: "证据引用，如 session.jsonl [S03] 或 guided questionnaire。", maxItems: 20 })),
			feedback: opt(str({ description: "驱动本次生成/演化的用户反馈摘要。" })),
			changeSummary: opt(str({ description: "本次创建或修订的简短说明。" })),
		}),
		async execute(_toolCallId, params) {
			if (!isSkillGeneratorMethod(params.method)) return textResult("未知生成方法。", { saved: false });
			if (!params.confirmed) return textResult("未保存：必须先在 ask_user_question 中获得用户的明确保存确认。", { saved: false, confirmationRequired: true });
			const scope = params.scope ?? "global";
			const operation = params.operation ?? (params.method === "evolution" ? "revise" : "create");
			try {
				const result = saveGeneratedSkill({
					rootDir: await rootFor(scope), name: params.name, content: params.content, method: params.method,
					operation, confirmed: true, evidence: params.evidence, feedback: params.feedback, changeSummary: params.changeSummary,
				});
				try { deps.onSkillsChanged?.(); } catch { /* reload remains available from the skills panel */ }
				return textResult([
					`已保存技能 ${result.name}，版本 v${result.version}，作用域 ${scope}。`,
					`文件：${result.filePath}`,
					result.backupPath ? `旧版本备份：${result.backupPath}` : "这是首个版本，无需备份。",
					"建议用一个具体任务试跑；后续反馈可再次通过 evolution 迭代。",
				].join("\n"), { saved: true, scope, operation, ...result });
			} catch (err) {
				return textResult(`未保存：${err instanceof Error ? err.message : String(err)}`, { saved: false, scope, operation, name: params.name });
			}
		},
	});

	return [inspectTool, traceTool, saveTool];
}
