import type { SessionMeta } from "../../api/sessions.js";
import type { WorkspaceMeta } from "../../api/workspaces.js";

export type InlineComposerTriggerKind = "@" | "$";

export interface InlineComposerTrigger {
	trigger: InlineComposerTriggerKind;
	query: string;
	/** Start offset of the trigger symbol (inclusive). */
	start: number;
	/** End offset (caret position, exclusive). */
	end: number;
}

export interface ComposerSkillItem {
	/** Skill slug without `skill:` prefix, e.g. `pdf`. */
	name: string;
	/** Localized human-friendly display name. */
	displayName: string;
	/** Localized concise description. */
	description: string;
}

export interface ComposerFileItem {
	name: string;
	path: string;
}

export interface ComposerSessionItem {
	id: string;
	name: string;
	updatedAt: string;
	createdAt: string;
}

export type ComposerActionGroup = "add" | "skills" | "files" | "sessions";

export type ComposerActionEntry =
	| { key: "add:attachment"; group: "add"; kind: "attachment" }
	| { key: string; group: "skills"; kind: "skill"; skill: ComposerSkillItem }
	| { key: string; group: "files"; kind: "file"; file: ComposerFileItem }
	| { key: string; group: "sessions"; kind: "session"; session: ComposerSessionItem };

const DEFAULT_EMPTY_LIMIT = 10;
const DEFAULT_SEARCH_LIMIT = 20;

/**
 * Detect an active `@` (context) or `$` / `¥` / `￥` (skill) mention trigger
 * immediately preceding `caret`. Trigger must sit at the start of the text or
 * after whitespace, with no whitespace between the trigger and `caret`.
 */
export function detectInlineTrigger(draft: string, caret: number): InlineComposerTrigger | null {
	const safeCaret = Math.max(0, Math.min(caret, draft.length));
	const before = draft.slice(0, safeCaret);
	const match = /(?:^|\s)([@$¥￥])([^\s]*)$/.exec(before);
	if (!match) return null;
	const rawSymbol = match[1];
	const query = match[2] ?? "";
	const start = safeCaret - query.length - rawSymbol.length;
	const trigger: InlineComposerTriggerKind = rawSymbol === "@" ? "@" : "$";
	return { trigger, query, start, end: safeCaret };
}

/**
 * Replace `[start, end)` in `text` with `replacement` and return the updated
 * string and caret position.
 */
export function replaceTextRange(
	text: string,
	start: number,
	end: number,
	replacement: string,
): { nextValue: string; nextCaret: number } {
	const safeStart = Math.max(0, Math.min(start, text.length));
	const safeEnd = Math.max(safeStart, Math.min(end, text.length));
	const nextValue = text.slice(0, safeStart) + replacement + text.slice(safeEnd);
	return { nextValue, nextCaret: safeStart + replacement.length };
}

function includesNeedle(haystack: string | undefined, needle: string): boolean {
	if (!needle) return true;
	return (haystack ?? "").toLowerCase().includes(needle);
}

/**
 * Pick non-archived, titled sessions belonging to the active workspace
 * (excluding the current session), sorted by updatedAt desc, createdAt desc,
 * then name. When no named workspace is active, falls back to recent sessions.
 */
export function selectWorkspaceSessions(options: {
	sessions: SessionMeta[];
	workspaces: Array<Pick<WorkspaceMeta, "id" | "isTemp" | "sessionIds">>;
	activeWorkspaceId: string | null;
	currentSessionId: string | null;
}): ComposerSessionItem[] {
	const { sessions, workspaces, activeWorkspaceId, currentSessionId } = options;
	const activeWs = activeWorkspaceId ? workspaces.find((w) => w.id === activeWorkspaceId && !w.isTemp) : undefined;
	const allowedIds = activeWs ? new Set(activeWs.sessionIds ?? []) : null;

	const filtered = sessions.filter((session) => {
		if (session.archived) return false;
		if (currentSessionId && session.id === currentSessionId) return false;
		if (allowedIds && !allowedIds.has(session.id)) return false;
		const trimmed = session.name.trim();
		const fallbackName = session.id.replace(/\.jsonl$/, "");
		if (!trimmed) return false;
		if (!session.hasTopic && (trimmed === session.id || trimmed === fallbackName)) return false;
		return true;
	});

	return filtered
		.sort((a, b) => {
			const updatedDiff = (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0);
			if (updatedDiff !== 0) return updatedDiff;
			const createdDiff = (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0);
			if (createdDiff !== 0) return createdDiff;
			return a.name.localeCompare(b.name);
		})
		.map((session) => ({
			id: session.id,
			name: session.name,
			updatedAt: session.updatedAt,
			createdAt: session.createdAt,
		}));
}

/** Build ordered entries for the `+` action menu: Add -> Skills -> Files -> Sessions. */
export function buildPlusMenuEntries(options: {
	skills: ComposerSkillItem[];
	files: ComposerFileItem[];
	sessions: ComposerSessionItem[];
	fileLimit?: number;
	sessionLimit?: number;
}): ComposerActionEntry[] {
	const { skills, files, sessions, fileLimit = DEFAULT_EMPTY_LIMIT, sessionLimit = DEFAULT_EMPTY_LIMIT } = options;
	const entries: ComposerActionEntry[] = [{ key: "add:attachment", group: "add", kind: "attachment" }];
	for (const skill of skills) {
		entries.push({ key: `skill:${skill.name}`, group: "skills", kind: "skill", skill });
	}
	const sortedFiles = [...files].sort((a, b) => a.path.localeCompare(b.path)).slice(0, fileLimit);
	for (const file of sortedFiles) {
		entries.push({ key: `file:${file.path}`, group: "files", kind: "file", file });
	}
	for (const session of sessions.slice(0, sessionLimit)) {
		entries.push({ key: `session:${session.id}`, group: "sessions", kind: "session", session });
	}
	return entries;
}

/** Build ordered entries for `@` context search: Files -> Sessions. */
export function buildContextMentionEntries(options: {
	files: ComposerFileItem[];
	sessions: ComposerSessionItem[];
	query: string;
}): ComposerActionEntry[] {
	const needle = options.query.trim().toLowerCase();
	const limit = needle ? DEFAULT_SEARCH_LIMIT : DEFAULT_EMPTY_LIMIT;
	const entries: ComposerActionEntry[] = [];

	const matchedFiles = options.files
		.filter((file) => includesNeedle(file.name, needle) || includesNeedle(file.path, needle))
		.sort((a, b) => a.path.localeCompare(b.path))
		.slice(0, limit);
	for (const file of matchedFiles) {
		entries.push({ key: `file:${file.path}`, group: "files", kind: "file", file });
	}

	const matchedSessions = options.sessions
		.filter((session) => includesNeedle(session.name, needle))
		.slice(0, limit);
	for (const session of matchedSessions) {
		entries.push({ key: `session:${session.id}`, group: "sessions", kind: "session", session });
	}

	return entries;
}

/** Build ordered entries for `$` / `¥` / `￥` skill picker. */
export function buildSkillMentionEntries(options: {
	skills: ComposerSkillItem[];
	query: string;
}): ComposerActionEntry[] {
	const needle = options.query.trim().toLowerCase();
	const entries: ComposerActionEntry[] = [];
	for (const skill of options.skills) {
		if (
			includesNeedle(skill.name, needle)
			|| includesNeedle(skill.displayName, needle)
			|| includesNeedle(skill.description, needle)
		) {
			entries.push({ key: `skill:${skill.name}`, group: "skills", kind: "skill", skill });
		}
	}
	return entries;
}
