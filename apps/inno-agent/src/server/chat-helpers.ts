import { mkdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { loadSkillsFromDir } from "@earendil-works/pi-coding-agent";
import { expandInnoSlashCommand } from "../agent/inno-extension.js";
import { getLoadedSkills, type PromptRunOutcome } from "../agent/pi-runner.js";
import {
	hasCompleteTurnAfterBaseline,
	type SessionStreamState,
	type StreamPersistence,
} from "../chat/stream-registry.js";
import { logger } from "../logger.js";
import { recordSessionAgentCommandAsync } from "../shared/agent-command-store.js";
import { extractSkillInvocations } from "../shared/inline-skills.js";
import type { SessionMessageSummary, SessionSummary } from "../shared/session-model.js";
import type { CachedSessionSummary } from "../shared/session-parser.js";
import { resolveContainedPathAsync } from "../utils/path-safety.js";

export interface SessionBaselineReader {
	parseSessionFile: (filePath: string) => { summary: SessionSummary; messages: SessionMessageSummary[] } | null;
	parseSessionSummaryAsync?: (filePath: string) => Promise<CachedSessionSummary | null>;
	sessionRevision: (filePath: string) => string;
	sessionRevisionAsync?: (filePath: string) => Promise<string>;
}

export async function fileExistsAsync(filePath: string): Promise<boolean> {
	try {
		await stat(filePath);
		return true;
	} catch {
		return false;
	}
}

function mimeTypeToExtension(mimeType: string): string {
	switch (mimeType) {
		case "image/png": return ".png";
		case "image/jpeg": return ".jpg";
		case "image/gif": return ".gif";
		case "image/webp": return ".webp";
		case "image/tiff": return ".tiff";
		case "image/bmp": return ".bmp";
		default: return ".png";
	}
}

/**
 * Persist inline chat images (base64 data URLs from the web UI) to a
 * workspace-local `.chat-images/` directory so file-path-based tools
 * (`ocr_image`, `parse_document`) can read them. Returns workspace-relative
 * paths.
 */
export async function persistInlineImagesAsync(
	images: Array<{ data: string; mimeType: string }>,
	workspaceRoot: string,
): Promise<string[]> {
	if (images.length === 0) return [];
	// `.chat-images` is agent-writable like the rest of the workspace — if it
	// (or an ancestor) is a symlink escaping the workspace, pasted images would
	// be written to a host directory. Fail closed and just skip persistence.
	const chatImagesDir = await resolveContainedPathAsync(workspaceRoot, ".chat-images");
	if (!chatImagesDir) {
		logger.warn({ workspaceRoot }, "skipping inline image persistence: .chat-images escapes the workspace");
		return [];
	}
	try {
		await mkdir(chatImagesDir, { recursive: true });
	} catch (err) {
		logger.warn({ err }, "failed to create .chat-images dir");
		return [];
	}
	const timestamp = Date.now();
	const paths: string[] = [];
	await Promise.all(images.map(async (img, idx) => {
		const ext = mimeTypeToExtension(img.mimeType);
		const filename = `${timestamp}-${idx}${ext}`;
		const filePath = join(chatImagesDir, filename);
		try {
			await writeFile(filePath, Buffer.from(img.data, "base64"));
			paths[idx] = `.chat-images/${filename}`;
		} catch (err) {
			logger.warn({ err, filename }, "failed to persist inline image");
		}
	}));
	return paths.filter((p): p is string => Boolean(p));
}

/**
 * Build the fallback prompt variant carrying the saved-image path hint, so
 * the agent knows which files to pass to `ocr_image` / `parse_document`.
 * The prefix format is owned by `server/upload-prefix.ts`.
 */
export function prependImagePathsHint(prompt: string, imagePaths: string[]): string {
	if (imagePaths.length === 0) return prompt;
	const list = imagePaths.map((p) => `- ${p}`).join("\n");
	return (
		`[用户本轮上传了 ${imagePaths.length} 张图片，已保存到工作区：\n${list}\n` +
		`如果需要识别图片中的文字（当前模型可能不支持图片识别），请调用 ocr_image 工具并传入上述路径。]\n\n${prompt}`
	);
}

export async function recordAgentCommandIfPresentAsync(dataDir: string, sessionId: string, prompt: string): Promise<void> {
	const expandedContent = expandInnoSlashCommand(prompt);
	if (!expandedContent) return;
	await recordSessionAgentCommandAsync(dataDir, sessionId, {
		commandContent: prompt,
		expandedContent,
	});
}

export interface TraceSkillInfo {
	name: string;
	description?: string;
	path?: string;
	source?: string;
}

function traceSkillInfo(value: unknown, sourceFallback?: string): TraceSkillInfo | null {
	if (!value || typeof value !== "object") return null;
	const skill = value as Record<string, unknown>;
	const sourceInfo = skill.sourceInfo && typeof skill.sourceInfo === "object"
		? skill.sourceInfo as Record<string, unknown>
		: undefined;
	if (typeof skill.name !== "string" || !skill.name) return null;
	return {
		name: skill.name,
		description: typeof skill.description === "string" ? skill.description : undefined,
		path: typeof skill.filePath === "string"
			? skill.filePath
			: typeof skill.path === "string"
				? skill.path
				: typeof skill.location === "string" ? skill.location : undefined,
		source: typeof skill.source === "string"
			? skill.source
			: typeof sourceInfo?.source === "string" ? sourceInfo.source : sourceFallback,
	};
}

export async function loadedSkillsForTraceAsync(workspaceRoot: string): Promise<TraceSkillInfo[]> {
	const skills: TraceSkillInfo[] = [];
	try {
		const loaded = getLoadedSkills().skills;
		if (Array.isArray(loaded)) {
			for (const skill of loaded) {
				const info = traceSkillInfo(skill, "global");
				if (info) skills.push(info);
			}
		}
	} catch {
		// Skill diagnostics are optional UI metadata and must not block a turn.
	}
	try {
		const privateSkillsDir = join(workspaceRoot, ".skills");
		const dirStat = await stat(privateSkillsDir).catch(() => null);
		if (dirStat?.isDirectory()) {
			const privateSkills = loadSkillsFromDir({ dir: privateSkillsDir, source: "workspace" }).skills;
			for (const skill of privateSkills) {
				const info = traceSkillInfo(skill, "workspace");
				if (info) skills.push(info);
			}
		}
	} catch {
		// Private skill discovery is best-effort, matching prompt construction.
	}
	const byName = new Map<string, TraceSkillInfo>();
	for (const skill of skills) byName.set(skill.name, skill);
	return Array.from(byName.values());
}

export function explicitSkillEvents(prompt: string, skills: TraceSkillInfo[]): Array<{ type: string; [key: string]: unknown }> {
	const trimmed = prompt.trim();
	const leadingMatch = trimmed.match(/^\/skill:([^\s]+)(?:\s+([\s\S]+))?$/);
	const invocations = extractSkillInvocations(trimmed);
	return invocations.map((invocation) => {
		const loaded = skills.find((skill) => skill.name === invocation.name);
		return {
			type: "skill_invoked",
			skillName: invocation.name,
			args: invocation.atStart ? (leadingMatch?.[2]?.trim() || undefined) : undefined,
			source: loaded?.source,
			path: loaded?.path,
			description: loaded?.description,
		};
	});
}

const SKILL_MD_PATH_RE = /(?:^|\/)(\.?skills|skill-library)\/([^/]+)\/SKILL\.md$/i;

function normalizePathKey(filePath: string): string {
	const normalized = filePath.replace(/\\/g, "/").replace(/\/+/g, "/");
	return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function readToolPathArg(args: unknown): string | undefined {
	if (!args || typeof args !== "object" || Array.isArray(args)) return undefined;
	const record = args as Record<string, unknown>;
	for (const key of ["path", "file_path", "filePath", "file"]) {
		const value = record[key];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return undefined;
}

/**
 * Detect when the agent autonomously activates a skill by calling `read` on its
 * `SKILL.md` file (per PI SDK's `<available_skills>` instructions), and build
 * the corresponding `skill_invoked` trace event linked to `toolCallId`.
 */
export function matchSkillReadEvent(
	toolName: string,
	args: unknown,
	skills: readonly TraceSkillInfo[],
	workspaceRoot: string,
	toolCallId?: string,
): { type: "skill_invoked"; skillName: string; source?: string; path?: string; description?: string; toolCallId?: string } | null {
	const normalizedTool = toolName.trim().toLowerCase();
	if (normalizedTool !== "read" && normalizedTool !== "read_file") return null;
	const rawPath = readToolPathArg(args);
	if (!rawPath) return null;

	const resolvedTarget = normalizePathKey(resolve(workspaceRoot, rawPath));
	const rawNormalized = normalizePathKey(rawPath);

	const byPath = skills.find((skill) => {
		if (!skill.path) return false;
		const skillKey = normalizePathKey(resolve(workspaceRoot, skill.path));
		return skillKey === resolvedTarget || normalizePathKey(skill.path) === rawNormalized;
	});
	if (byPath) {
		return {
			type: "skill_invoked",
			skillName: byPath.name,
			source: byPath.source,
			path: byPath.path ?? rawPath,
			description: byPath.description,
			...(toolCallId ? { toolCallId } : {}),
		};
	}

	const patternMatch = SKILL_MD_PATH_RE.exec(resolvedTarget) ?? SKILL_MD_PATH_RE.exec(rawNormalized);
	if (!patternMatch) return null;
	const container = patternMatch[1] ?? "";
	const skillName = patternMatch[2]?.trim();
	if (!skillName) return null;
	const byName = skills.find((skill) => skill.name === skillName);
	return {
		type: "skill_invoked",
		skillName,
		source: byName?.source ?? (container === ".skills" ? "workspace" : "global"),
		path: byName?.path ?? rawPath,
		description: byName?.description,
		...(toolCallId ? { toolCallId } : {}),
	};
}

export async function readSessionBaselineAsync(
	ctx: SessionBaselineReader,
	filePath: string,
): Promise<{ messageCount: number; revision: string }> {
	if (ctx.parseSessionSummaryAsync) {
		const cached = await ctx.parseSessionSummaryAsync(filePath);
		if (cached) {
			return { messageCount: cached.messageCount, revision: cached.revision };
		}
		const revision = ctx.sessionRevisionAsync
			? await ctx.sessionRevisionAsync(filePath)
			: ctx.sessionRevision(filePath);
		return { messageCount: 0, revision };
	}
	return {
		messageCount: ctx.parseSessionFile(filePath)?.messages.length ?? 0,
		revision: ctx.sessionRevision(filePath),
	};
}

export function evaluateTurnPersistence(
	parsed: { messages: SessionMessageSummary[] } | null,
	revision: string,
	state: SessionStreamState,
	outcome: PromptRunOutcome,
): StreamPersistence {
	if (!parsed) return { persisted: false, finalSessionRevision: revision };
	const structurallyComplete = hasCompleteTurnAfterBaseline(
		parsed.messages,
		state.baselineMessageCount,
	);
	const revisionChanged = revision !== state.baselineSessionRevision;
	const persisted = structurallyComplete && revisionChanged && parsed.messages.length > state.baselineMessageCount;
	if (!persisted) {
		logger.error({
			sessionId: state.sessionId,
			turnId: state.turnId,
			outcome: outcome.type,
			baselineMessageCount: state.baselineMessageCount,
			finalMessageCount: parsed.messages.length,
			baselineSessionRevision: state.baselineSessionRevision,
			finalSessionRevision: revision,
		}, "chat turn persistence confirmation failed");
	}
	return {
		persisted,
		finalMessageCount: parsed.messages.length,
		finalSessionRevision: revision,
	};
}

export function evaluateCompactionPersistence(
	parsed: { messages: SessionMessageSummary[] } | null,
	revision: string,
	state: SessionStreamState,
	notification: string,
): StreamPersistence {
	const latest = parsed?.messages.at(-1);
	const persisted = Boolean(
		parsed && revision !== state.baselineSessionRevision &&
		latest?.role === "assistant" && latest.content === notification,
	);
	if (!persisted) {
		logger.error({ sessionId: state.sessionId, turnId: state.turnId }, "compaction persistence confirmation failed");
	}
	return {
		persisted,
		finalMessageCount: parsed?.messages.length,
		finalSessionRevision: revision,
	};
}

/** Compaction replaces history, so normal user/assistant turn-count checks do not apply. */
export function confirmCompactionPersistence(
	parseSessionFile: SessionBaselineReader["parseSessionFile"],
	sessionRevision: SessionBaselineReader["sessionRevision"],
	state: SessionStreamState,
	sessionPath: string,
	notification: string,
): StreamPersistence {
	return evaluateCompactionPersistence(
		parseSessionFile(sessionPath),
		sessionRevision(sessionPath),
		state,
		notification,
	);
}
