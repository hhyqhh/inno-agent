import { readFile } from "node:fs/promises";
import { logger } from "../logger.js";

/**
 * Helpers for `/skill:<name>` tokens that appear anywhere in a user prompt
 * (mid-sentence or multiple skills in one turn).
 *
 * PI SDK natively expands only a single leading `/skill:<name>` at index 0.
 * When the composer inserts a skill bubble mid-sentence (via `$`, `+`, or
 * smart-input keywords) or inserts multiple skills in one message, this module
 * extracts the remaining skills so the backend can inject their SKILL.md
 * instructions via `transformContext` without mutating the persisted user text.
 */

export interface SkillInvocation {
	name: string;
	/** True when this `/skill:<name>` token sits at the very beginning of the trimmed prompt. */
	atStart: boolean;
}

export interface SkillSourceMeta {
	name: string;
	path?: string;
	description?: string;
}

const MAX_INLINE_SKILLS = 6;
const MAX_SINGLE_SKILL_CHARS = 32_000;
const MAX_TOTAL_SKILL_CHARS = 64_000;

const EXPANDED_SKILL_ENVELOPE_RE = /^<skill name="([^"]+)" location="[^"]*">\n[\s\S]*?\n<\/skill>(?:\n\n([\s\S]+))?$/;
const SKILL_TOKEN_RE = /\/skill:([^\s/\\<>"]+)/g;
const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---\r?\n*/;

/**
 * Extract all `/skill:<name>` tokens that sit at the start of the prompt or
 * immediately after whitespace. Deduplicates by skill name while preserving
 * first-seen order.
 */
export function extractSkillInvocations(prompt: string): SkillInvocation[] {
	const trimmed = prompt.trim();
	if (!trimmed) return [];
	const seen = new Set<string>();
	const result: SkillInvocation[] = [];
	SKILL_TOKEN_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = SKILL_TOKEN_RE.exec(trimmed))) {
		const start = match.index;
		if (start > 0 && !/\s/.test(trimmed[start - 1]!)) continue;
		const name = match[1]?.trim() ?? "";
		if (!name || seen.has(name)) continue;
		seen.add(name);
		result.push({ name, atStart: start === 0 });
	}
	return result;
}

/**
 * Return the skill names that PI SDK will NOT natively expand on its own:
 * - If the prompt starts with `/skill:a`, PI SDK expands `a`; any subsequent
 *   distinct `/skill:b`, `/skill:c` are returned here.
 * - If the prompt does NOT start with `/skill:...`, every `/skill:...` token
 *   found mid-sentence is returned here.
 */
export function extractInlineSkillNames(prompt: string, options?: { includeLeading?: boolean }): string[] {
	const invocations = extractSkillInvocations(prompt);
	if (invocations.length === 0) return [];
	return invocations
		.filter((item) => options?.includeLeading || !item.atStart)
		.slice(0, MAX_INLINE_SKILLS)
		.map((item) => item.name);
}

/**
 * Collapse a PI-SDK-expanded `<skill name="…" location="…">…</skill>` message
 * back to its compact `/skill:<name>[ args]` form so sidecar stores (such as
 * `attachments-store`) can match persisted user turns against the pre-expansion
 * prompt submitted by the web composer.
 */
export function collapseExpandedSkillMessage(text: string): string | null {
	const match = EXPANDED_SKILL_ENVELOPE_RE.exec(text.trim());
	if (!match) return null;
	const name = match[1]?.trim();
	if (!name) return null;
	const args = (match[2] ?? "").trim();
	return args ? `/skill:${name} ${args}` : `/skill:${name}`;
}

export function stripSkillFrontmatter(markdown: string): string {
	return markdown.replace(FRONTMATTER_RE, "").trim();
}

function escapeXmlAttr(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

/**
 * Load SKILL.md bodies asynchronously for mid-sentence or secondary skill
 * invocations and format them as a model-only context block.
 */
export async function buildInlineSkillsContextAsync(
	prompt: string,
	skills: SkillSourceMeta[],
	options?: { includeLeading?: boolean },
): Promise<string> {
	const names = extractInlineSkillNames(prompt, options);
	if (names.length === 0 || skills.length === 0) return "";

	const byName = new Map<string, SkillSourceMeta>();
	for (const skill of skills) byName.set(skill.name, skill);

	const blocks: string[] = [];
	let totalChars = 0;

	for (const name of names) {
		const meta = byName.get(name);
		if (!meta) continue;
		const location = meta.path ?? "";
		let body = "";
		if (location) {
			try {
				const raw = await readFile(location, "utf8");
				body = stripSkillFrontmatter(raw);
			} catch (err) {
				logger.warn({ err, skillName: name }, "failed to read inline skill file; falling back to metadata hint");
			}
		}
		if (body) {
			if (body.length > MAX_SINGLE_SKILL_CHARS) {
				body = `${body.slice(0, MAX_SINGLE_SKILL_CHARS)}\n\n[技能内容过长已截断，完整说明请按 location 读取原文件]`;
			}
		} else if (meta.description || location) {
			body = [
				meta.description ? `说明：${meta.description}` : "",
				location ? `请先读取技能说明文件：${location}` : "",
			].filter(Boolean).join("\n");
		}
		if (!body) continue;

		const block = `<skill name="${escapeXmlAttr(name)}" location="${escapeXmlAttr(location)}">\n${body}\n</skill>`;
		if (totalChars + block.length > MAX_TOTAL_SKILL_CHARS && blocks.length > 0) break;
		blocks.push(block);
		totalChars += block.length;
	}

	if (blocks.length === 0) return "";
	return `[用户在本轮消息中显式调用了以下技能，请严格遵循对应技能说明执行：\n\n${blocks.join("\n\n")}\n]`;
}
