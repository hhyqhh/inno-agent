import { buildSkillGeneratorPrompt } from "./skill-generator-methods.js";

/**
 * Inno's prompt-expanding slash commands. Each expands into a user message that
 * steers the agent to the right memory tool — no TUI overlay needed, so they
 * work identically from the web composer palette and the CLI. Action commands
 * such as compact-now are registered separately in inno-extension.
 */
export interface InnoSlashCommand {
	name: string;
	description: string;
	buildMessage: (args: string) => string;
}

export const INNO_SLASH_COMMANDS: InnoSlashCommand[] = [
	{
		name: "recall",
		description: "回忆过去的对话（L3 跨会话记忆）。用法: /recall <问题>",
		buildMessage: (query) =>
			query
				? `请使用 l3_recall 工具检索我们过去的对话，并结合检索结果回答：${query}`
				: "请使用 l3_recall 工具回顾我们之前的对话，总结一下最近学过的重点。",
	},
	{
		name: "remember",
		description: "把关于你的事实写入学习者画像（L1）。用法: /remember <事实>",
		buildMessage: (fact) =>
			fact
				? `请将以下关于我的信息记录到学习者画像（L1），并简短确认你记住了什么：${fact}`
				: "我想让你记住一些关于我学习情况的信息（学习者画像 L1）。请问我需要告诉你什么？",
	},
	{
		name: "wiki",
		description: "检索 L2 Wiki 知识库并回答问题。用法: /wiki <问题>",
		buildMessage: (query) =>
			query
				? `请使用 l2_query 工具检索 Wiki 知识库，并结合检索结果回答：${query}`
				: "请使用 l2_query 工具查看 Wiki 知识库的索引概览，告诉我里面都归档了哪些内容。",
	},
	{
		name: "skill-create",
		description: "通过引导、交互轨迹或反馈演化生成技能。用法: /skill-create [目标/方法/技能名]",
		buildMessage: buildSkillGeneratorPrompt,
	},
];

export const INNO_SLASH_COMMAND_NAMES: ReadonlySet<string> = new Set(INNO_SLASH_COMMANDS.map((command) => command.name));

/** Manual compaction is an action, not an expandable agent prompt. */
export const COMPACT_NOW_COMMAND = "compact-now";
export const COMPACT_NOW_SLASH_COMMAND = `/${COMPACT_NOW_COMMAND}`;
export const INNO_WEB_SAFE_COMMAND_NAMES: ReadonlySet<string> = new Set([
	...INNO_SLASH_COMMAND_NAMES,
	COMPACT_NOW_COMMAND,
]);

export function isCompactNowCommand(text: string): boolean {
	return text.trim() === COMPACT_NOW_SLASH_COMMAND;
}

/**
 * Expand an Inno slash command ("/recall <q>") into its user-message form.
 * Returns null when the text is not an Inno command.
 */
export function expandInnoSlashCommand(text: string): string | null {
	if (!text.startsWith("/")) return null;
	const spaceIndex = text.indexOf(" ");
	const name = spaceIndex === -1 ? text.slice(1) : text.slice(1, spaceIndex);
	const command = INNO_SLASH_COMMANDS.find((entry) => entry.name === name);
	if (!command) return null;
	const args = spaceIndex === -1 ? "" : text.slice(spaceIndex + 1).trim();
	return command.buildMessage(args);
}

/** Recover the slash form from a persisted expanded Inno command. */
export function collapseInnoSlashCommand(text: string): string | null {
	const value = text.trim();
	for (const command of INNO_SLASH_COMMANDS) {
		if (value === command.buildMessage("")) return `/${command.name}`;
		const marker = "\u0000";
		const expanded = command.buildMessage(marker);
		const prefix = expanded.slice(0, -marker.length);
		if (value.startsWith(prefix)) {
			const args = value.slice(prefix.length).trim();
			if (args) return `/${command.name} ${args}`;
		}
	}
	return null;
}
