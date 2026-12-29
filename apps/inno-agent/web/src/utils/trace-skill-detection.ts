import type { ChatStreamEvent, ChatToolRecord, ChatTraceStep } from "../types/chat.js";

export interface PreloadedSkillMeta {
	name: string;
	description?: string;
	path?: string;
	source?: string;
}

export interface DetectedSkillRead {
	skillName: string;
	skillPath: string;
	skillSource?: string;
	skillDescription?: string;
}

const SKILL_MD_PATH_RE = /(?:^|\/)(\.?skills|skill-library)\/([^/]+)\/SKILL\.md$/i;

function normalizeSlashPath(value: string): string {
	return value.trim().replace(/\\/g, "/").replace(/\/+/g, "/");
}

function readPathFromArgs(args: unknown, argsText?: string): string | undefined {
	let record: Record<string, unknown> | undefined;
	if (args && typeof args === "object" && !Array.isArray(args)) {
		record = args as Record<string, unknown>;
	} else if (argsText?.trimEnd().endsWith("}")) {
		try {
			const parsed = JSON.parse(argsText);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				record = parsed as Record<string, unknown>;
			}
		} catch {
			return undefined;
		}
	}
	if (!record) return undefined;
	for (const key of ["path", "file_path", "filePath", "file"]) {
		const value = record[key];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return undefined;
}

function preloadedSkillsInSteps(steps: readonly ChatTraceStep[]): PreloadedSkillMeta[] {
	const result: PreloadedSkillMeta[] = [];
	for (const step of steps) {
		if (step.kind !== "skill" || step.skillState !== "loaded" || !Array.isArray(step.eventDetail)) continue;
		for (const item of step.eventDetail) {
			if (!item || typeof item !== "object") continue;
			const record = item as Record<string, unknown>;
			if (typeof record.name !== "string" || !record.name) continue;
			result.push({
				name: record.name,
				description: typeof record.description === "string" ? record.description : undefined,
				path: typeof record.path === "string" ? record.path : undefined,
				source: typeof record.source === "string" ? record.source : undefined,
			});
		}
	}
	return result;
}

function pathsMatch(a: string, b: string): boolean {
	const na = normalizeSlashPath(a).toLowerCase();
	const nb = normalizeSlashPath(b).toLowerCase();
	if (na === nb) return true;
	const relA = na.replace(/^\.\//, "");
	const relB = nb.replace(/^\.\//, "");
	return na.endsWith(`/${relB}`) || nb.endsWith(`/${relA}`);
}

/**
 * Detect when a `read` / `read_file` tool step targets a skill's `SKILL.md`
 * so both live streams and historical trace replays surface the skill invocation
 * instead of burying it inside a collapsed file-read run.
 */
export function detectSkillFromReadArgs(
	toolName: string | undefined,
	args: unknown,
	argsText: string | undefined,
	steps: readonly ChatTraceStep[],
): DetectedSkillRead | null {
	const normalizedTool = toolName?.trim().toLowerCase();
	if (normalizedTool !== "read" && normalizedTool !== "read_file") return null;
	const rawPath = readPathFromArgs(args, argsText);
	if (!rawPath) return null;

	const preloaded = preloadedSkillsInSteps(steps);
	const byPath = preloaded.find((skill) => skill.path && pathsMatch(skill.path, rawPath));
	if (byPath) {
		return {
			skillName: byPath.name,
			skillPath: byPath.path ?? rawPath,
			skillSource: byPath.source,
			skillDescription: byPath.description,
		};
	}

	const normalized = normalizeSlashPath(rawPath);
	const match = SKILL_MD_PATH_RE.exec(normalized);
	if (!match) return null;
	const container = match[1] ?? "";
	const skillName = match[2]?.trim();
	if (!skillName) return null;
	const byName = preloaded.find((skill) => skill.name === skillName);
	return {
		skillName,
		skillPath: byName?.path ?? rawPath,
		skillSource: byName?.source ?? (container === ".skills" ? "workspace" : "global"),
		skillDescription: byName?.description,
	};
}

export function promoteStepToSkill(step: ChatTraceStep, detected: DetectedSkillRead): ChatTraceStep {
	return {
		...step,
		kind: "skill",
		title: `已调用技能 · ${detected.skillName}`,
		titleKey: "chat.trace.steps.skillInvoked",
		titleParams: { skillName: detected.skillName },
		skillName: detected.skillName,
		skillPath: step.skillPath ?? detected.skillPath,
		skillSource: step.skillSource ?? detected.skillSource,
		skillDescription: step.skillDescription ?? detected.skillDescription,
		skillState: "expanded",
	};
}

export function maybePromoteReadStep(steps: ChatTraceStep[], index: number): ChatTraceStep[] {
	const current = steps[index];
	if (!current || current.kind !== "tool") return steps;
	const detected = detectSkillFromReadArgs(current.toolName, current.args, current.argsText, steps);
	if (!detected) return steps;
	const next = steps.slice();
	next[index] = promoteStepToSkill(current, detected);
	return next;
}

/**
 * Apply a `skill_invoked` stream event. When linked to a `toolCallId`, merge
 * into the corresponding `read` step in place so the timeline shows a single
 * standalone skill row rather than both a skill row and a duplicate `read SKILL.md`.
 */
export function applySkillInvokedEvent(
	steps: ChatTraceStep[],
	event: Extract<ChatStreamEvent, { type: "skill_invoked" }>,
	at?: number,
): ChatTraceStep[] {
	if (event.toolCallId) {
		for (let index = steps.length - 1; index >= 0; index -= 1) {
			const current = steps[index];
			if (current?.toolCallId !== event.toolCallId) continue;
			const next = steps.slice();
			next[index] = {
				...current,
				kind: "skill",
				title: `已调用技能 · ${event.skillName}`,
				titleKey: "chat.trace.steps.skillInvoked",
				titleParams: { skillName: event.skillName },
				skillName: event.skillName,
				...(event.args !== undefined ? { skillArgs: event.args } : {}),
				...(event.source !== undefined ? { skillSource: event.source } : {}),
				...(event.path !== undefined ? { skillPath: event.path } : {}),
				...(event.description !== undefined ? { skillDescription: event.description } : {}),
				skillState: "expanded",
			};
			return next;
		}
		return [
			...steps,
			{
				id: `skill:${event.skillName}:${event.toolCallId}`,
				kind: "skill",
				status: "running",
				title: `已调用技能 · ${event.skillName}`,
				titleKey: "chat.trace.steps.skillInvoked",
				titleParams: { skillName: event.skillName },
				toolCallId: event.toolCallId,
				toolName: "read",
				skillName: event.skillName,
				skillArgs: event.args,
				skillSource: event.source,
				skillPath: event.path,
				skillDescription: event.description,
				skillState: "expanded",
				...(at !== undefined ? { startedAt: at } : {}),
			},
		];
	}

	return [
		...steps,
		{
			id: `skill:${event.skillName}:${steps.length}`,
			kind: "skill",
			status: "completed",
			title: `已载入技能 · ${event.skillName}`,
			titleKey: "chat.trace.steps.skillLoaded",
			titleParams: { skillName: event.skillName },
			skillName: event.skillName,
			skillArgs: event.args,
			skillSource: event.source,
			skillPath: event.path,
			skillDescription: event.description,
			skillState: "expanded",
		},
	];
}

export function legacyStepFromToolRecord(tool: ChatToolRecord): ChatTraceStep {
	const base: ChatTraceStep = {
		id: `legacy:tool:${tool.toolCallId}`,
		kind: "tool",
		status: tool.isError ? "error" : "completed",
		title: tool.toolName,
		toolCallId: tool.toolCallId,
		toolName: tool.toolName,
		args: tool.args,
		partialResult: tool.partialResult,
		result: tool.result,
		isError: tool.isError,
	};
	const detected = detectSkillFromReadArgs(tool.toolName, tool.args, undefined, []);
	return detected ? promoteStepToSkill(base, detected) : base;
}
