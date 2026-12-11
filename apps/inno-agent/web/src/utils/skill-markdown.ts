export interface SkillScenarioOption {
	title: string;
	desc: string;
	prompt: string;
}

/**
 * Strip leading YAML frontmatter (`--- ... ---`) from a SKILL.md file so the
 * reader view shows clean Markdown instead of raw metadata fields.
 */
export function stripSkillFrontmatter(raw: string): string {
	const normalized = raw.replace(/\r\n/g, "\n");
	const match = normalized.match(/^---\n[\s\S]*?\n---\n*/);
	return match ? normalized.slice(match[0].length).trimStart() : normalized;
}

/**
 * Extract an optional `version` field from YAML frontmatter.
 */
export function extractSkillVersion(raw: string): string | null {
	const normalized = raw.replace(/\r\n/g, "\n");
	const match = normalized.match(/^---\n([\s\S]*?)\n---/);
	if (!match) return null;
	const verMatch = match[1].match(/^\s*version\s*:\s*["']?([^"'\n#]+)["']?/m);
	const val = verMatch?.[1]?.trim();
	return val ? val : null;
}

/**
 * Build a compact 2-3 character badge label for a skill icon tile.
 */
export function skillBadgeText(name: string, friendlyName: string): string {
	const ascii = name.replace(/[^a-zA-Z0-9]/g, "");
	if (ascii.length >= 2) {
		const parts = name.split(/[-_\s]+/).filter(Boolean);
		if (parts.length >= 2 && /^[a-zA-Z]/.test(parts[0]) && /^[a-zA-Z]/.test(parts[1])) {
			return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
		}
		return ascii.slice(0, ascii.length <= 3 ? ascii.length : 2).toUpperCase();
	}
	const trimmed = friendlyName.trim();
	return trimmed.slice(0, 2) || "SK";
}

/**
 * Derive practical quick-start scenarios for the "Use skill" modal.
 * Falls back to sensible, domain-neutral scenarios when the skill has no explicit headings.
 */
export function extractSkillScenarios(
	skillName: string,
	friendlyName: string,
	friendlyDescription: string,
	isZh: boolean,
): SkillScenarioOption[] {
	if (isZh) {
		return [
			{
				title: `使用「${friendlyName}」开始新任务`,
				desc: friendlyDescription || `按 ${friendlyName} 的标准流程完成当前任务`,
				prompt: `请使用技能 /${skillName} 帮我完成以下任务：`,
			},
			{
				title: `基于当前工作区文件执行`,
				desc: `结合当前项目或文档上下文，应用 ${friendlyName} 输出结果`,
				prompt: `请结合当前工作区中的相关文件，使用技能 /${skillName} 帮我分析并产出结果。`,
			},
			{
				title: `优化或重构已有内容`,
				desc: `对照 ${friendlyName} 的规范检查现有草稿并给出改进版本`,
				prompt: `请使用技能 /${skillName} 检查并优化我接下来提供的现有内容。`,
			},
		];
	}
	return [
		{
			title: `Start a new task with ${friendlyName}`,
			desc: friendlyDescription || `Run the standard workflow of ${friendlyName}`,
			prompt: `Use skill /${skillName} to help me with the following task: `,
		},
		{
			title: `Run on current workspace files`,
			desc: `Apply ${friendlyName} using the context in the active workspace`,
			prompt: `Use skill /${skillName} with the relevant files in my current workspace.`,
		},
		{
			title: `Review and improve existing work`,
			desc: `Audit an existing draft against ${friendlyName} guidelines`,
			prompt: `Use skill /${skillName} to review and improve the content I will share next.`,
		},
	];
}
