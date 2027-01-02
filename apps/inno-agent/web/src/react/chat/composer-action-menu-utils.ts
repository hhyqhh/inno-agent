import type { SessionMeta } from "../../api/sessions.js";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import type { McpServerRuntimeStatus } from "../../types/mcp.js";

type InlineComposerTriggerKind = "@" | "$" | "#";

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

export interface ComposerMcpItem {
	name: string;
	transport: "stdio" | "http" | "socket";
	status?: McpServerRuntimeStatus;
	toolCount?: number;
}

export type ComposerActionMenuMode = "plus" | "context" | "skill" | "mcp";

export type ComposerActionGroup = "add" | "skills" | "mcp" | "files" | "sessions";

export type ComposerActionEntry =
	| { key: "add:attachment"; group: "add"; kind: "attachment" }
	| { key: "add:paste"; group: "add"; kind: "paste" }
	| { key: "add:manage-attachments"; group: "add"; kind: "manage-attachments"; count: number }
	| { key: string; group: "skills"; kind: "skill"; skill: ComposerSkillItem }
	| { key: string; group: "mcp"; kind: "mcp"; server: ComposerMcpItem }
	| { key: "mcp:manage"; group: "mcp"; kind: "mcp-settings" }
	| { key: string; group: "files"; kind: "file"; file: ComposerFileItem }
	| { key: string; group: "sessions"; kind: "session"; session: ComposerSessionItem }
	| {
		key: string;
		group: ComposerActionGroup;
		kind: "group-toggle";
		expanded: boolean;
		hiddenCount: number;
		shownCount: number;
		totalCount: number;
	};

export const GROUP_COLLAPSED_LIMITS: Record<ComposerActionMenuMode, number> = {
	plus: 3,
	context: 5,
	skill: 6,
	mcp: 6,
};

const MAX_EXPANDED_GROUP_ITEMS = 50;

function appendCollapsibleGroup(
	target: ComposerActionEntry[],
	group: ComposerActionGroup,
	items: ComposerActionEntry[],
	collapsedLimit: number,
	expandedGroups: ReadonlySet<ComposerActionGroup> | undefined,
): void {
	const totalCount = items.length;
	// Avoid replacing a single trailing item with a same-height "Show 1 more" row.
	const isCollapsible = totalCount > collapsedLimit + 1;
	if (!isCollapsible) {
		target.push(...items);
		return;
	}
	const isExpanded = expandedGroups?.has(group) ?? false;
	const visibleItems = isExpanded ? items.slice(0, MAX_EXPANDED_GROUP_ITEMS) : items.slice(0, collapsedLimit);
	target.push(...visibleItems);
	target.push({
		key: `toggle:${group}`,
		group,
		kind: "group-toggle",
		expanded: isExpanded,
		hiddenCount: totalCount - visibleItems.length,
		shownCount: visibleItems.length,
		totalCount,
	});
}

/**
 * Detect an active `@` (context), `$` / `¥` / `￥` (skill), or `#` (MCP)
 * mention trigger immediately preceding `caret`. Trigger must sit at the start
 * of the text or after whitespace, with no whitespace between the trigger and `caret`.
 */
export function detectInlineTrigger(draft: string, caret: number): InlineComposerTrigger | null {
	const safeCaret = Math.max(0, Math.min(caret, draft.length));
	const before = draft.slice(0, safeCaret);
	const match = /(?:^|\s)([@$¥￥#])([^\s]*)$/.exec(before);
	if (!match) return null;
	const rawSymbol = match[1];
	const query = match[2] ?? "";
	const start = safeCaret - query.length - rawSymbol.length;
	const trigger: InlineComposerTriggerKind = rawSymbol === "@" ? "@" : rawSymbol === "#" ? "#" : "$";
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

/** Build ordered entries for the `+` action menu: Add -> Skills -> MCP -> Files -> Sessions. */
export function buildPlusMenuEntries(options: {
	attachmentCount?: number;
	skills: ComposerSkillItem[];
	mcpServers?: ComposerMcpItem[];
	files: ComposerFileItem[];
	sessions: ComposerSessionItem[];
	expandedGroups?: ReadonlySet<ComposerActionGroup>;
	groupLimit?: number;
	fileLimit?: number;
	sessionLimit?: number;
}): ComposerActionEntry[] {
	const {
		skills,
		mcpServers = [],
		files,
		sessions,
		expandedGroups,
		groupLimit = GROUP_COLLAPSED_LIMITS.plus,
		fileLimit,
		sessionLimit,
	} = options;
	const entries: ComposerActionEntry[] = [
		{ key: "add:attachment", group: "add", kind: "attachment" },
		{ key: "add:paste", group: "add", kind: "paste" },
	];
	if (options.attachmentCount && options.attachmentCount > 0) {
		entries.push({ key: "add:manage-attachments", group: "add", kind: "manage-attachments", count: options.attachmentCount });
	}
	const skillItems: ComposerActionEntry[] = skills.map((skill) => ({
		key: `skill:${skill.name}`,
		group: "skills",
		kind: "skill",
		skill,
	}));
	appendCollapsibleGroup(entries, "skills", skillItems, groupLimit, expandedGroups);

	if (mcpServers.length > 0) {
		const mcpItems: ComposerActionEntry[] = mcpServers.map((server) => ({
			key: `mcp:${server.name}`,
			group: "mcp",
			kind: "mcp",
			server,
		}));
		appendCollapsibleGroup(entries, "mcp", mcpItems, groupLimit, expandedGroups);
	} else {
		entries.push({ key: "mcp:manage", group: "mcp", kind: "mcp-settings" });
	}

	const sortedFiles = [...files].sort((a, b) => a.path.localeCompare(b.path));
	const cappedFiles = fileLimit !== undefined ? sortedFiles.slice(0, fileLimit) : sortedFiles;
	const fileItems: ComposerActionEntry[] = cappedFiles.map((file) => ({
		key: `file:${file.path}`,
		group: "files",
		kind: "file",
		file,
	}));
	appendCollapsibleGroup(entries, "files", fileItems, fileLimit ?? groupLimit, expandedGroups);

	const cappedSessions = sessionLimit !== undefined ? sessions.slice(0, sessionLimit) : sessions;
	const sessionItems: ComposerActionEntry[] = cappedSessions.map((session) => ({
		key: `session:${session.id}`,
		group: "sessions",
		kind: "session",
		session,
	}));
	appendCollapsibleGroup(entries, "sessions", sessionItems, sessionLimit ?? groupLimit, expandedGroups);

	return entries;
}

/** Build ordered entries for `#` MCP server picker. */
export function buildMcpMentionEntries(options: {
	servers: ComposerMcpItem[];
	query: string;
	expandedGroups?: ReadonlySet<ComposerActionGroup>;
	groupLimit?: number;
}): ComposerActionEntry[] {
	const needle = options.query.trim().toLowerCase();
	const mcpItems: ComposerActionEntry[] = [];
	for (const server of options.servers) {
		if (includesNeedle(server.name, needle) || includesNeedle(server.transport, needle)) {
			mcpItems.push({ key: `mcp:${server.name}`, group: "mcp", kind: "mcp", server });
		}
	}
	if (mcpItems.length === 0 && !needle) {
		return [{ key: "mcp:manage", group: "mcp", kind: "mcp-settings" }];
	}
	const entries: ComposerActionEntry[] = [];
	appendCollapsibleGroup(entries, "mcp", mcpItems, options.groupLimit ?? GROUP_COLLAPSED_LIMITS.mcp, options.expandedGroups);
	return entries;
}

/** Build ordered entries for `@` context search: Files -> Sessions. */
export function buildContextMentionEntries(options: {
	files: ComposerFileItem[];
	sessions: ComposerSessionItem[];
	query: string;
	expandedGroups?: ReadonlySet<ComposerActionGroup>;
	groupLimit?: number;
}): ComposerActionEntry[] {
	const needle = options.query.trim().toLowerCase();
	const limit = options.groupLimit ?? GROUP_COLLAPSED_LIMITS.context;
	const entries: ComposerActionEntry[] = [];

	const fileItems: ComposerActionEntry[] = options.files
		.filter((file) => includesNeedle(file.name, needle) || includesNeedle(file.path, needle))
		.sort((a, b) => a.path.localeCompare(b.path))
		.map((file) => ({ key: `file:${file.path}`, group: "files", kind: "file", file }));
	appendCollapsibleGroup(entries, "files", fileItems, limit, options.expandedGroups);

	const sessionItems: ComposerActionEntry[] = options.sessions
		.filter((session) => includesNeedle(session.name, needle))
		.map((session) => ({ key: `session:${session.id}`, group: "sessions", kind: "session", session }));
	appendCollapsibleGroup(entries, "sessions", sessionItems, limit, options.expandedGroups);

	return entries;
}

/** Build ordered entries for `$` / `¥` / `￥` skill picker. */
export function buildSkillMentionEntries(options: {
	skills: ComposerSkillItem[];
	query: string;
	expandedGroups?: ReadonlySet<ComposerActionGroup>;
	groupLimit?: number;
}): ComposerActionEntry[] {
	const needle = options.query.trim().toLowerCase();
	const skillItems: ComposerActionEntry[] = [];
	for (const skill of options.skills) {
		if (
			includesNeedle(skill.name, needle)
			|| includesNeedle(skill.displayName, needle)
			|| includesNeedle(skill.description, needle)
		) {
			skillItems.push({ key: `skill:${skill.name}`, group: "skills", kind: "skill", skill });
		}
	}
	const entries: ComposerActionEntry[] = [];
	appendCollapsibleGroup(entries, "skills", skillItems, options.groupLimit ?? GROUP_COLLAPSED_LIMITS.skill, options.expandedGroups);
	return entries;
}
