import type { TFunction } from "i18next";
import type { ChatTraceStep, ChatTraceStepStatus } from "../../types/chat.js";
import { isOpenStatus, parseTraceTime, type ChatTraceTerminalState } from "../../utils/chat-trace.js";

export function formatInterruptTime(value: string | number | undefined, reference?: string | number): string | undefined {
	if (value === undefined) return undefined;
	const ms = typeof value === "number" ? value : parseTraceTime(value);
	if (ms === undefined || !Number.isFinite(ms)) return undefined;
	const date = new Date(ms);
	if (Number.isNaN(date.getTime())) return undefined;
	const refMs = typeof reference === "number" ? reference : reference !== undefined ? parseTraceTime(reference) : undefined;
	const ref = new Date(refMs ?? Date.now());
	const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
	const sameDay = date.getFullYear() === ref.getFullYear()
		&& date.getMonth() === ref.getMonth()
		&& date.getDate() === ref.getDate();
	if (sameDay) return time;
	const month = String(date.getMonth() + 1).padStart(2, "0");
	const day = String(date.getDate()).padStart(2, "0");
	return `${month}-${day} ${time}`;
}

export function formatDuration(durationMs: number | undefined, t: TFunction): string {
	if (durationMs === undefined) return "";
	// The timeline displays a minimum of one second for measured durations.
	const seconds = Math.max(1, Math.round(durationMs / 1000));
	return t("chat.trace.durationSeconds", "{{seconds}} 秒", { seconds });
}

export function liveDuration(startedAt: number | undefined, endedAt: number | undefined, now: number): number | undefined {
	if (startedAt === undefined) return undefined;
	return Math.max(0, (endedAt ?? now) - startedAt);
}

export function stepDuration(step: ChatTraceStep, now: number): number | undefined {
	if (step.durationMs !== undefined) return step.durationMs;
	return isOpenStatus(step.status) ? liveDuration(step.startedAt, step.endedAt, now) : undefined;
}

function compactText(value: string, max = 180): string {
	const compacted = value.replace(/[`*_#>|\[\]()]/g, "").replace(/\s+/g, " ").trim();
	return compacted.length > max ? `${compacted.slice(0, max - 1)}…` : compacted;
}

function firstTarget(value: unknown, depth = 0): string | undefined {
	if (depth > 4 || value == null) return undefined;
	if (typeof value === "string") {
		const text = value.trim();
		if (!text || text.length > 260 || text.includes("\n")) return undefined;
		return text;
	}
	if (typeof value !== "object") return undefined;
	if (Array.isArray(value)) {
		for (const item of value) {
			const target = firstTarget(item, depth + 1);
			if (target) return target;
		}
		return undefined;
	}
	const record = value as Record<string, unknown>;
	for (const key of [
		"path", "filePath", "file_path", "filename", "fileName", "targetPath", "target_path",
		"query", "pattern", "command", "cmd", "url", "name", "title",
	]) {
		const target = record[key];
		if (typeof target === "string" && target.trim()) return target.trim();
	}
	for (const child of Object.values(record)) {
		const target = firstTarget(child, depth + 1);
		if (target) return target;
	}
	return undefined;
}

export function textFromToolPayload(value: unknown): string | undefined {
	if (typeof value === "string") return value;
	if (!value || typeof value !== "object") return undefined;
	const record = value as Record<string, unknown>;
	if (Array.isArray(record.content)) {
		const text = record.content
			.map((item) => item && typeof item === "object" && typeof (item as Record<string, unknown>).text === "string"
				? (item as Record<string, string>).text
				: "")
			.filter(Boolean)
			.join("\n");
		if (text.trim()) return text;
	}
	if (typeof record.text === "string" && record.text.trim()) return record.text;
	return undefined;
}

function liveToolText(value: unknown): string | undefined {
	const text = textFromToolPayload(value);
	if (!text) return undefined;
	const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
	const lastLine = lines.at(-1);
	return lastLine ? compactText(lastLine, 96) : undefined;
}

function isDiagnosticSummary(value?: string): boolean {
	return Boolean(value?.trim() && /(abort|aborted|cancel|cancelled|canceled|fail|failed|error|timeout|错误|失败|中断|取消|停止)/i.test(value));
}

export function localizedRequestError(message: string | undefined, t: TFunction): string | undefined {
	switch (message?.trim().toLowerCase()) {
		case "connection error.":
			return t("chat.trace.steps.connectionFailed", "连接失败");
		case "request timed out.":
			return t("chat.trace.steps.requestTimedOut", "请求超时");
	}
}

function localizedStepTitle(step: ChatTraceStep, t: TFunction): string {
	if (step.kind === "system" && (step.eventType === "auto_retry_start" || step.eventType === "auto_retry_end")) {
		// Retry events carry the SDK's diagnostic in the summary. Keep it in the details.
		if (step.status === "error") {
			const detail = step.eventDetail;
			if (detail && typeof detail === "object" && "finalError" in detail && detail.finalError === "Retry cancelled") {
				return t("chat.trace.steps.stopped", "已停止");
			}
			return t("chat.trace.system.autoRetryFailed", "自动重试失败");
		}
		if (step.eventType === "auto_retry_end" || step.eventPhase === "end" || !isOpenStatus(step.status)) {
			return t("chat.trace.system.autoRetryEnd", "自动重试结束");
		}
		const reason = localizedRequestError(step.summary, t);
		return reason
			? t("chat.trace.system.autoRetryWithReason", "{{reason}}，正在自动重试…", { reason })
			: t("chat.trace.system.autoRetryStart", "正在自动重试");
	}
	if (step.kind === "error" && step.titleKey === "chat.trace.steps.requestFailed") {
		const reason = localizedRequestError(step.text, t);
		if (reason) return reason;
	}
	if (step.kind === "system" && step.summary?.trim() && isDiagnosticSummary(step.summary)) return step.title;
	return step.titleKey ? t(step.titleKey, step.title, step.titleParams ?? {}) : step.title;
}

export interface TraceRowDisplay {
	verb: string;
	target?: string;
	liveOutput?: string;
	/** Raw file path/name when this row targets a file so UI can render a FileTypeIcon badge. */
	fileTarget?: string;
	/** Emphasize target in primary text ink (files & skill names) instead of faint ink. */
	emphasizeTarget?: boolean;
	fullText: string;
}

interface ToolVerbSpec {
	runningKey: string;
	runningFallback: string;
	completedKey: string;
	completedFallback: string;
	failedKey: string;
	failedFallback: string;
	targetKeys: readonly string[];
	isFile?: boolean;
	emphasizeTarget?: boolean;
}

const FILE_PATH_KEYS = ["path", "file_path", "filePath", "file", "filename", "fileName", "targetPath", "target_path"] as const;

const TOOL_VERB_SPECS: Record<string, ToolVerbSpec> = {
	read: {
		runningKey: "chat.trace.tools.read.running", runningFallback: "正在读取",
		completedKey: "chat.trace.tools.read.completed", completedFallback: "已读取",
		failedKey: "chat.trace.tools.read.failed", failedFallback: "读取失败",
		targetKeys: FILE_PATH_KEYS, isFile: true, emphasizeTarget: true,
	},
	read_file: {
		runningKey: "chat.trace.tools.read.running", runningFallback: "正在读取",
		completedKey: "chat.trace.tools.read.completed", completedFallback: "已读取",
		failedKey: "chat.trace.tools.read.failed", failedFallback: "读取失败",
		targetKeys: FILE_PATH_KEYS, isFile: true, emphasizeTarget: true,
	},
	parse_document: {
		runningKey: "chat.trace.tools.read.running", runningFallback: "正在读取",
		completedKey: "chat.trace.tools.read.completed", completedFallback: "已读取",
		failedKey: "chat.trace.tools.read.failed", failedFallback: "读取失败",
		targetKeys: FILE_PATH_KEYS, isFile: true, emphasizeTarget: true,
	},
	ocr_image: {
		runningKey: "chat.trace.tools.read.running", runningFallback: "正在读取",
		completedKey: "chat.trace.tools.read.completed", completedFallback: "已读取",
		failedKey: "chat.trace.tools.read.failed", failedFallback: "读取失败",
		targetKeys: FILE_PATH_KEYS, isFile: true, emphasizeTarget: true,
	},
	edit: {
		runningKey: "chat.trace.tools.edit.running", runningFallback: "正在修改",
		completedKey: "chat.trace.tools.edit.completed", completedFallback: "已修改",
		failedKey: "chat.trace.tools.edit.failed", failedFallback: "修改失败",
		targetKeys: FILE_PATH_KEYS, isFile: true, emphasizeTarget: true,
	},
	write: {
		runningKey: "chat.trace.tools.write.running", runningFallback: "正在写入",
		completedKey: "chat.trace.tools.write.completed", completedFallback: "已写入",
		failedKey: "chat.trace.tools.write.failed", failedFallback: "写入失败",
		targetKeys: FILE_PATH_KEYS, isFile: true, emphasizeTarget: true,
	},
	bash: {
		runningKey: "chat.trace.tools.bash.running", runningFallback: "正在执行",
		completedKey: "chat.trace.tools.bash.completed", completedFallback: "已执行",
		failedKey: "chat.trace.tools.bash.failed", failedFallback: "执行失败",
		targetKeys: ["description", "command", "cmd"],
	},
	ls: {
		runningKey: "chat.trace.tools.ls.running", runningFallback: "正在查看目录",
		completedKey: "chat.trace.tools.ls.completed", completedFallback: "已查看目录",
		failedKey: "chat.trace.tools.ls.failed", failedFallback: "查看目录失败",
		targetKeys: ["path", "directory", "dir"],
	},
	find: {
		runningKey: "chat.trace.tools.find.running", runningFallback: "正在查找文件",
		completedKey: "chat.trace.tools.find.completed", completedFallback: "已查找文件",
		failedKey: "chat.trace.tools.find.failed", failedFallback: "查找文件失败",
		targetKeys: ["pattern", "query", "path"],
	},
	grep: {
		runningKey: "chat.trace.tools.grep.running", runningFallback: "正在搜索",
		completedKey: "chat.trace.tools.grep.completed", completedFallback: "已搜索",
		failedKey: "chat.trace.tools.grep.failed", failedFallback: "搜索失败",
		targetKeys: ["pattern", "query", "path"],
	},
	web_search: {
		runningKey: "chat.trace.tools.webSearch.running", runningFallback: "正在搜索网页",
		completedKey: "chat.trace.tools.webSearch.completed", completedFallback: "已搜索网页",
		failedKey: "chat.trace.tools.webSearch.failed", failedFallback: "搜索网页失败",
		targetKeys: ["query"],
	},
	web_research: {
		runningKey: "chat.trace.tools.webSearch.running", runningFallback: "正在搜索网页",
		completedKey: "chat.trace.tools.webSearch.completed", completedFallback: "已搜索网页",
		failedKey: "chat.trace.tools.webSearch.failed", failedFallback: "搜索网页失败",
		targetKeys: ["query"],
	},
	fetch_content: {
		runningKey: "chat.trace.tools.webFetch.running", runningFallback: "正在读取网页",
		completedKey: "chat.trace.tools.webFetch.completed", completedFallback: "已读取网页",
		failedKey: "chat.trace.tools.webFetch.failed", failedFallback: "读取网页失败",
		targetKeys: ["url", "query"],
	},
	get_search_content: {
		runningKey: "chat.trace.tools.webFetch.running", runningFallback: "正在读取网页",
		completedKey: "chat.trace.tools.webFetch.completed", completedFallback: "已读取网页",
		failedKey: "chat.trace.tools.webFetch.failed", failedFallback: "读取网页失败",
		targetKeys: ["url", "query"],
	},
	l3_recall: {
		runningKey: "chat.trace.tools.recall.running", runningFallback: "正在回顾对话",
		completedKey: "chat.trace.tools.recall.completed", completedFallback: "已回顾对话",
		failedKey: "chat.trace.tools.recall.failed", failedFallback: "回顾对话失败",
		targetKeys: ["query"],
	},
	l2_query: {
		runningKey: "chat.trace.tools.wikiQuery.running", runningFallback: "正在检索知识库",
		completedKey: "chat.trace.tools.wikiQuery.completed", completedFallback: "已检索知识库",
		failedKey: "chat.trace.tools.wikiQuery.failed", failedFallback: "检索知识库失败",
		targetKeys: ["query", "question"],
	},
	l2_archive: {
		runningKey: "chat.trace.tools.wikiArchive.running", runningFallback: "正在归档知识库",
		completedKey: "chat.trace.tools.wikiArchive.completed", completedFallback: "已归档知识库",
		failedKey: "chat.trace.tools.wikiArchive.failed", failedFallback: "归档知识库失败",
		targetKeys: ["title", "path", "source"],
	},
	l2_lint: {
		runningKey: "chat.trace.tools.wikiLint.running", runningFallback: "正在检查知识库",
		completedKey: "chat.trace.tools.wikiLint.completed", completedFallback: "已检查知识库",
		failedKey: "chat.trace.tools.wikiLint.failed", failedFallback: "检查知识库失败",
		targetKeys: [],
	},
	assess_learning_prerequisites: {
		runningKey: "chat.trace.tools.assess.running", runningFallback: "正在评估前置知识",
		completedKey: "chat.trace.tools.assess.completed", completedFallback: "已评估前置知识",
		failedKey: "chat.trace.tools.assess.failed", failedFallback: "评估前置知识失败",
		targetKeys: ["topic", "concept"],
	},
	record_learning_event: {
		runningKey: "chat.trace.tools.record.running", runningFallback: "正在记录学习进展",
		completedKey: "chat.trace.tools.record.completed", completedFallback: "已记录学习进展",
		failedKey: "chat.trace.tools.record.failed", failedFallback: "记录学习进展失败",
		targetKeys: ["topic", "title"],
	},
	record_learning_evidence: {
		runningKey: "chat.trace.tools.record.running", runningFallback: "正在记录学习进展",
		completedKey: "chat.trace.tools.record.completed", completedFallback: "已记录学习进展",
		failedKey: "chat.trace.tools.record.failed", failedFallback: "记录学习进展失败",
		targetKeys: ["topic", "title"],
	},
	create_practice_lab: {
		runningKey: "chat.trace.tools.practice.running", runningFallback: "正在创建练习",
		completedKey: "chat.trace.tools.practice.completed", completedFallback: "已创建练习",
		failedKey: "chat.trace.tools.practice.failed", failedFallback: "创建练习失败",
		targetKeys: ["title"],
	},
	todo: {
		runningKey: "chat.trace.tools.todo.running", runningFallback: "正在更新任务清单",
		completedKey: "chat.trace.tools.todo.completed", completedFallback: "已更新任务清单",
		failedKey: "chat.trace.tools.todo.failed", failedFallback: "更新任务清单失败",
		targetKeys: [],
	},
	subagent: {
		runningKey: "chat.trace.tools.subagent.running", runningFallback: "正在委派子任务",
		completedKey: "chat.trace.tools.subagent.completed", completedFallback: "已委派子任务",
		failedKey: "chat.trace.tools.subagent.failed", failedFallback: "子任务失败",
		targetKeys: ["label", "description", "task", "agent"],
	},
	subagent_agents: {
		runningKey: "chat.trace.tools.subagentAgents.running", runningFallback: "正在查看可用子代理",
		completedKey: "chat.trace.tools.subagentAgents.completed", completedFallback: "已查看可用子代理",
		failedKey: "chat.trace.tools.subagentAgents.failed", failedFallback: "查看可用子代理失败",
		targetKeys: ["search", "agent"],
	},
	subagent_status: {
		runningKey: "chat.trace.tools.subagentStatus.running", runningFallback: "正在查看子任务状态",
		completedKey: "chat.trace.tools.subagentStatus.completed", completedFallback: "已查看子任务状态",
		failedKey: "chat.trace.tools.subagentStatus.failed", failedFallback: "查看子任务状态失败",
		targetKeys: ["id", "view"],
	},
	subagent_steer: {
		runningKey: "chat.trace.tools.subagentSteer.running", runningFallback: "正在向子任务发送纠偏",
		completedKey: "chat.trace.tools.subagentSteer.completed", completedFallback: "已发送子任务纠偏",
		failedKey: "chat.trace.tools.subagentSteer.failed", failedFallback: "发送子任务纠偏失败",
		targetKeys: ["id", "mode"],
	},
	subagent_resume: {
		runningKey: "chat.trace.tools.subagentResume.running", runningFallback: "正在继续子任务",
		completedKey: "chat.trace.tools.subagentResume.completed", completedFallback: "已继续子任务",
		failedKey: "chat.trace.tools.subagentResume.failed", failedFallback: "继续子任务失败",
		targetKeys: ["id"],
	},
	subagent_stop: {
		runningKey: "chat.trace.tools.subagentStop.running", runningFallback: "正在停止子任务",
		completedKey: "chat.trace.tools.subagentStop.completed", completedFallback: "已请求停止子任务",
		failedKey: "chat.trace.tools.subagentStop.failed", failedFallback: "停止子任务失败",
		targetKeys: ["childId"],
	},
	subagent_wait: {
		runningKey: "chat.trace.tools.subagentWait.running", runningFallback: "正在等待子任务完成",
		completedKey: "chat.trace.tools.subagentWait.completed", completedFallback: "等待子任务完成",
		failedKey: "chat.trace.tools.subagentWait.failed", failedFallback: "等待子任务失败",
		targetKeys: ["id"],
	},
	subagent_reply: {
		runningKey: "chat.trace.tools.subagentReply.running", runningFallback: "正在回复子任务提问",
		completedKey: "chat.trace.tools.subagentReply.completed", completedFallback: "已回复子任务提问",
		failedKey: "chat.trace.tools.subagentReply.failed", failedFallback: "回复子任务提问失败",
		targetKeys: ["to"],
	},
	subagent_workflow: {
		runningKey: "chat.trace.tools.subagentWorkflow.running", runningFallback: "正在运行子任务工作流",
		completedKey: "chat.trace.tools.subagentWorkflow.completed", completedFallback: "已运行子任务工作流",
		failedKey: "chat.trace.tools.subagentWorkflow.failed", failedFallback: "子任务工作流失败",
		targetKeys: ["name", "file"],
	},
	ask_user_question: {
		runningKey: "chat.trace.tools.askQuestion.running", runningFallback: "正在向你提问",
		completedKey: "chat.trace.tools.askQuestion.completed", completedFallback: "已向你提问",
		failedKey: "chat.trace.tools.askQuestion.failed", failedFallback: "提问失败",
		targetKeys: ["header", "question"],
	},
	office_create_document: {
		runningKey: "chat.trace.tools.officeCreateRunning", runningFallback: "正在创建文档",
		completedKey: "chat.trace.tools.officeCreate", completedFallback: "创建文档",
		failedKey: "chat.trace.tools.officeCreateFailed", failedFallback: "创建文档失败",
		targetKeys: FILE_PATH_KEYS, isFile: true, emphasizeTarget: true,
	},
	office_open_document: {
		runningKey: "chat.trace.tools.officeOpenRunning", runningFallback: "正在打开文档",
		completedKey: "chat.trace.tools.officeOpen", completedFallback: "打开文档",
		failedKey: "chat.trace.tools.officeOpenFailed", failedFallback: "打开文档失败",
		targetKeys: FILE_PATH_KEYS, isFile: true, emphasizeTarget: true,
	},
	office_edit_document: {
		runningKey: "chat.trace.tools.officeEditRunning", runningFallback: "正在编辑文档",
		completedKey: "chat.trace.tools.officeEdit", completedFallback: "编辑文档",
		failedKey: "chat.trace.tools.officeEditFailed", failedFallback: "编辑文档失败",
		targetKeys: FILE_PATH_KEYS, isFile: true, emphasizeTarget: true,
	},
	office_render_document: {
		runningKey: "chat.trace.tools.officeRenderRunning", runningFallback: "正在检查文档排版",
		completedKey: "chat.trace.tools.officeRender", completedFallback: "检查文档排版",
		failedKey: "chat.trace.tools.officeRenderFailed", failedFallback: "检查文档排版失败",
		targetKeys: FILE_PATH_KEYS, isFile: true, emphasizeTarget: true,
	},
	office_close_document: {
		runningKey: "chat.trace.tools.officeCloseRunning", runningFallback: "正在关闭文档",
		completedKey: "chat.trace.tools.officeClose", completedFallback: "关闭文档",
		failedKey: "chat.trace.tools.officeCloseFailed", failedFallback: "关闭文档失败",
		targetKeys: FILE_PATH_KEYS, isFile: true, emphasizeTarget: true,
	},
	office_engine_status: {
		runningKey: "chat.trace.tools.officeStatusRunning", runningFallback: "正在检查文档引擎",
		completedKey: "chat.trace.tools.officeStatus", completedFallback: "检查文档引擎",
		failedKey: "chat.trace.tools.officeStatusFailed", failedFallback: "检查文档引擎失败",
		targetKeys: [],
	},
	openui_guide: {
		runningKey: "chat.trace.tools.openuiGuideRunning", runningFallback: "正在查阅交互界面规范",
		completedKey: "chat.trace.tools.openuiGuide", completedFallback: "查阅交互界面规范",
		failedKey: "chat.trace.tools.openuiGuideFailed", failedFallback: "查阅交互界面规范失败",
		targetKeys: [],
	},
	render_openui: {
		runningKey: "markdown.openuiBuilding", runningFallback: "正在生成卡片…",
		completedKey: "markdown.openuiCard", completedFallback: "OpenUI 卡片",
		failedKey: "chat.trace.tools.renderOpenuiFailed", failedFallback: "生成交互卡片失败",
		targetKeys: [],
	},
	validate_openui: {
		runningKey: "chat.trace.tools.validateOpenuiRunning", runningFallback: "正在校验交互界面",
		completedKey: "chat.trace.tools.validateOpenui", completedFallback: "校验交互界面",
		failedKey: "chat.trace.tools.validateOpenuiFailed", failedFallback: "校验交互界面失败",
		targetKeys: [],
	},
};

function parseToolArgsRecord(step: ChatTraceStep): Record<string, unknown> | undefined {
	if (step.args && typeof step.args === "object" && !Array.isArray(step.args)) {
		return step.args as Record<string, unknown>;
	}
	if (step.argsText?.trimEnd().endsWith("}")) {
		try {
			const parsed = JSON.parse(step.argsText);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				return parsed as Record<string, unknown>;
			}
		} catch {
			return undefined;
		}
	}
	return undefined;
}

function targetFromKeys(record: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
	if (!record || !keys.length) return undefined;
	for (const key of keys) {
		const value = record[key];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	if (Array.isArray(record.questions)) {
		for (const item of record.questions) {
			if (!item || typeof item !== "object" || Array.isArray(item)) continue;
			const nested = targetFromKeys(item as Record<string, unknown>, keys);
			if (nested) return nested;
		}
	}
	return undefined;
}

function displayBasename(rawPath: string): string {
	const cleaned = rawPath.trim().replace(/[\\/]+$/, "");
	if (!cleaned) return rawPath.trim();
	const parts = cleaned.split(/[\\/]/).filter(Boolean);
	return parts.at(-1) ?? cleaned;
}

function joinFullText(parts: Array<string | undefined>): string {
	return parts.filter((part): part is string => Boolean(part && part.trim())).join(" ");
}

function describeToolStep(step: ChatTraceStep, t: TFunction): TraceRowDisplay {
	if (step.id.startsWith("permission:")) {
		const verb = localizedStepTitle(step, t);
		const target = step.summary ? compactText(step.summary, 120) : undefined;
		return { verb, target, fullText: joinFullText([verb, target]) };
	}
	if (step.status === "waiting") {
		const verb = t("chat.trace.status.waiting", "等待你的回答");
		return { verb, fullText: verb };
	}
	const rawToolName = step.toolName?.trim() || localizedStepTitle(step, t);
	const spec = TOOL_VERB_SPECS[rawToolName.toLowerCase()];
	const isFailed = step.status === "error" || step.isError;
	const isLive = step.status === "preparing" || step.status === "running" || step.status === "active";
	const live = step.status === "running" ? liveToolText(step.partialResult) : undefined;

	if (spec) {
		const verb = isFailed
			? t(spec.failedKey, spec.failedFallback)
			: isLive
				? t(spec.runningKey, spec.runningFallback)
				: t(spec.completedKey, spec.completedFallback);
		const argsRecord = parseToolArgsRecord(step);
		const rawTarget = targetFromKeys(argsRecord, spec.targetKeys);
		const target = rawTarget
			? (spec.isFile ? compactText(displayBasename(rawTarget), 120) : compactText(rawTarget, 120))
			: undefined;
		const liveOutput = live && live !== target ? live : undefined;
		return {
			verb,
			target,
			liveOutput,
			fileTarget: spec.isFile && rawTarget ? rawTarget : undefined,
			emphasizeTarget: Boolean(spec.emphasizeTarget),
			fullText: joinFullText([verb, target, liveOutput]),
		};
	}

	const fallbackTarget = firstTarget(step.args) ?? firstTarget(step.argsText);
	const compactFallbackTarget = fallbackTarget ? compactText(fallbackTarget, 120) : undefined;
	const liveOutput = live && live !== compactFallbackTarget ? live : undefined;
	const verb = isFailed
		? t("chat.trace.status.error", "失败")
		: isLive
			? t("chat.trace.status.running", "执行中")
			: rawToolName || t("chat.trace.tool", "工具");
	const target = isFailed || isLive
		? [rawToolName, compactFallbackTarget].filter(Boolean).join(" ")
		: compactFallbackTarget;
	return {
		verb,
		target,
		liveOutput,
		fullText: joinFullText([verb, target, liveOutput]),
	};
}

export function describeTraceRow(step: ChatTraceStep, durationMs: number | undefined, t: TFunction, skillLabel?: string): TraceRowDisplay {
	if (step.kind === "thinking") {
		const duration = durationMs !== undefined
			? t("chat.trace.duration", "持续了 {{duration}}", { duration: formatDuration(durationMs, t) })
			: undefined;
		const verb = step.status === "completed"
			? t("chat.trace.thinking.completed", "思考")
			: t("chat.trace.thinking.inProgress", "正在思考");
		return {
			verb,
			target: duration,
			emphasizeTarget: false,
			fullText: joinFullText([verb, duration]),
		};
	}
	if (step.kind === "skill" && step.skillName) {
		const isFailed = step.status === "error" || step.isError;
		const isLive = step.status === "preparing" || step.status === "running" || step.status === "active";
		const verb = isFailed
			? t("chat.trace.skills.failed", "调用技能失败")
			: isLive
				? t("chat.trace.skills.invoking", "正在调用技能")
				: t("chat.trace.skills.invoked", "已调用技能");
		const displaySkill = skillLabel || step.skillName;
		return {
			verb,
			target: displaySkill,
			emphasizeTarget: true,
			fullText: joinFullText([verb, displaySkill]),
		};
	}
	if (step.kind === "tool") {
		return describeToolStep(step, t);
	}
	if (step.kind === "progress") {
		const verb = compactText(step.text ?? localizedStepTitle(step, t)) || t("chat.trace.steps.progress", "进度");
		return { verb, fullText: verb };
	}
	const verb = localizedStepTitle(step, t);
	return { verb, fullText: verb };
}

export function statusLabel(status: ChatTraceStepStatus, t: TFunction): string {
	switch (status) {
		case "preparing": return t("chat.trace.status.preparing", "准备调用");
		case "running": return t("chat.trace.status.running", "执行中");
		case "waiting": return t("chat.trace.status.waiting", "等待你的回答");
		case "error": return t("chat.trace.status.error", "失败");
		case "completed": return t("chat.trace.status.completed", "已完成");
		default: return t("chat.trace.status.active", "进行中");
	}
}

function isUserPauseReason(value?: string): boolean {
	if (!value?.trim()) return false;
	return /(stopped by user|cancel(?:led|ed)? by user|user (?:stopped|cancel(?:led|ed)?)|用户(?:主动)?(?:暂停|停止|取消)|主动(?:暂停|停止|取消))/i.test(value);
}

function failureStepFor(steps: ChatTraceStep[]): ChatTraceStep | undefined {
	return [...steps].reverse().find((step) => {
		if (step.kind === "error") return true;
		if (step.kind !== "system") return false;
		if (step.eventType === "session_interrupted_resumed") return false;
		// Transient auto-retries often carry the prior network error text in
		// summary/text even after succeeding; only treat a failed auto-retry as
		// a terminal failure when no explicit terminalState completed the turn.
		if (step.eventType === "auto_retry_start") return false;
		if (step.eventType === "auto_retry_end" && step.status !== "error") return false;
		if (step.status === "error") return true;
		const searchable = [step.title, step.summary, step.text, step.eventType]
			.filter(Boolean)
			.join(" ");
		return /(terminal event|stopreason\s*:\s*error|error|错误|失败|中断|取消|停止)/i.test(searchable);
	});
}

export function workStatusText(
	isSending: boolean,
	terminalState: ChatTraceTerminalState | undefined,
	steps: ChatTraceStep[],
	t: TFunction,
	error?: string,
	resumedQuestionTurn = false,
	questionCancelled = false,
	hasPendingQuestion = false,
	hasInterruptedAt = false,
	hasReplyText = false,
): string {
	if (isSending) return t("chat.trace.working", "工作中");
	if (hasPendingQuestion) return t("chat.trace.workStatus.incompleteShort", "未完成");
	const userPaused = () => resumedQuestionTurn
		? t("chat.trace.workStatus.continuationStopped", "续答已停止")
		: t("chat.trace.workStatus.userPaused", "用户主动暂停");
	// Cancelled questionnaires with no prose reply should read as cancelled even when the turn settled cleanly.
	if (questionCancelled && !error && !hasReplyText) return t("chat.trace.workStatus.questionCancelled", "已取消提问");
	if (terminalState?.status === "completed") return t("chat.trace.completed", "已完成");
	if (questionCancelled && !error) return t("chat.trace.workStatus.questionCancelled", "已取消提问");
	if (terminalState?.status === "aborted") {
		return isUserPauseReason(terminalState.reason)
			? userPaused()
			: t("chat.trace.workStatus.interrupted", "因其他原因中断");
	}
	if (terminalState?.status === "error") return t("chat.trace.workStatus.interrupted", "因其他原因中断");

	const failureStep = failureStepFor(steps);
	const reason = [error, failureStep?.title, failureStep?.text, failureStep?.summary]
		.filter(Boolean)
		.join(" ");
	if (!reason) {
		if (terminalState?.status === "unknown") {
			return hasInterruptedAt
				? t("chat.trace.workStatus.incompleteShort", "未完成")
				: t("chat.trace.workStatus.incomplete", "未完成 · 原因未知");
		}
		return t("chat.trace.completed", "已完成");
	}
	return isUserPauseReason(reason)
		? userPaused()
		: t("chat.trace.workStatus.interrupted", "因其他原因中断");
}

export function rowSummary(step: ChatTraceStep, durationMs: number | undefined, t: TFunction, skillLabel?: string): string {
	return describeTraceRow(step, durationMs, t, skillLabel).fullText;
}

export function shimmerTitleFor(step: ChatTraceStep, t: TFunction): string | undefined {
	if (step.kind === "thinking" && step.status === "active") return t("chat.trace.thinking.inProgress", "正在思考");
	if (
		(step.kind === "tool" || step.kind === "skill")
		&& (step.status === "active" || step.status === "preparing" || step.status === "running" || step.status === "waiting")
	) {
		return describeTraceRow(step, undefined, t).verb;
	}
	return undefined;
}

export function workspaceChangeLabel(change: string, t: TFunction): string {
	const key = {
		created: "chat.trace.workspaceChanges.created",
		modified: "chat.trace.workspaceChanges.modified",
		deleted: "chat.trace.workspaceChanges.deleted",
	}[change];
	return key ? t(key, change) : change;
}

export function pendingQuestionTraceStep(questionId: string): ChatTraceStep {
	return {
		id: `tool:ask_user_question:${questionId}`,
		kind: "tool",
		status: "waiting",
		title: "等待你的回答",
		titleKey: "chat.trace.steps.waitingForAnswer",
		toolCallId: questionId,
		toolName: "ask_user_question",
		questionId,
	};
}
