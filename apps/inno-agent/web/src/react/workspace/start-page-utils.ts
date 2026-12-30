import type { WorkspaceTreeNode } from "../../types/workspace.js";
import { extensionOf, kindFromName } from "../chat/smart-input/kinds.js";

const BACKUP_FILE_RE = /\.backup-\d{13}-[a-f0-9-]{36}\.(xlsx|pptx)$/i;

export const COLLAPSED_COUNT = 6;
export const FILE_FILTERS = ["all", "doc", "ppt", "xls", "image", "code"] as const;
export type FileFilter = typeof FILE_FILTERS[number];
type FileEvent = "opened" | "modified" | "aiUpdated";
type DayBucket = "today" | "yesterday" | "earlier";

export interface StartFile {
	name: string;
	path: string;
	workspaceId: string | null;
}

export interface RecentFile extends StartFile {
	occurredAt: number;
	event: FileEvent;
	size?: number;
	updatedAt?: string;
	sessionId?: string;
}

const CODE_EXTENSIONS = new Set([
	".py", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".yaml", ".yml",
	".toml", ".sh", ".bash", ".zsh", ".go", ".rs", ".java", ".c", ".cpp", ".h",
	".hpp", ".cs", ".rb", ".php", ".swift", ".kt", ".sql", ".html", ".css", ".scss", ".xml",
]);

export function isCodeFile(name: string): boolean {
	return CODE_EXTENSIONS.has(extensionOf(name));
}

export function isBackupFile(file: { name: string; path: string }): boolean {
	return file.path.split("/").includes(".office-backups") || BACKUP_FILE_RE.test(file.name);
}

export function collectFiles(nodes: WorkspaceTreeNode[]): WorkspaceTreeNode[] {
	return nodes.flatMap((node) => {
		if (node.type === "file") return [node];
		if (node.name.startsWith(".") || node.name.startsWith("__")) return [];
		return collectFiles(node.children ?? []);
	});
}

export function formatFileSize(bytes?: number): string {
	if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return "";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function matchesStartFileFilter(
	file: StartFile,
	opts: {
		query: string;
		scope: "current" | "all";
		currentWorkspaceId: string | null;
		folderFilter: string | null;
		kind: FileFilter;
		workspaceLabel: string;
		sessionLabel: string;
	},
): boolean {
	if (isBackupFile(file)) return false;
	if (opts.scope !== "all" && file.workspaceId !== opts.currentWorkspaceId) return false;
	if (opts.folderFilter && !file.path.startsWith(`${opts.folderFilter}/`)) return false;
	const fileKind = kindFromName(file.name);
	const isCode = isCodeFile(file.name);
	if (opts.kind !== "all") {
		if (opts.kind === "code" ? !isCode : fileKind !== opts.kind && !(opts.kind === "doc" && fileKind === "pdf")) {
			return false;
		}
	}
	const needle = opts.query.trim().toLocaleLowerCase();
	if (!needle) return true;
	return `${file.name} ${file.path} ${opts.workspaceLabel} ${opts.sessionLabel}`
		.toLocaleLowerCase()
		.includes(needle);
}

export function mergeRecentWorkspaceFiles(opts: {
	recentEntries: ReadonlyArray<{ path: string; name: string; workspaceId: string | null; openedAt: number | string }>;
	treeFiles: ReadonlyArray<WorkspaceTreeNode>;
	currentWorkspaceId: string | null;
	treeByPath: ReadonlyMap<string, WorkspaceTreeNode>;
	aiByPath: ReadonlyMap<string, { sessionId?: string; lastSeenAt?: string }>;
	knownWorkspaceIds: ReadonlySet<string>;
	keyFor: (file: StartFile) => string;
}): Map<string, RecentFile> {
	const files = new Map<string, RecentFile>();
	const add = (file: StartFile, value: string | number, event: FileEvent, extra?: { size?: number; updatedAt?: string; sessionId?: string }) => {
		const occurredAt = typeof value === "number" ? value : Date.parse(value);
		if (!Number.isFinite(new Date(occurredAt).getTime())) return;
		const key = opts.keyFor(file);
		const previous = files.get(key);
		if (!previous || occurredAt > previous.occurredAt) {
			files.set(key, {
				...file,
				occurredAt,
				event,
				size: extra?.size ?? previous?.size,
				updatedAt: extra?.updatedAt ?? previous?.updatedAt,
				sessionId: extra?.sessionId ?? previous?.sessionId,
			});
		} else if ((extra?.sessionId && !previous.sessionId) || (extra?.updatedAt && !previous.updatedAt)) {
			files.set(key, {
				...previous,
				updatedAt: previous.updatedAt ?? extra?.updatedAt,
				sessionId: previous.sessionId ?? extra?.sessionId,
			});
		}
	};

	for (const file of opts.recentEntries) {
		if (
			!file.workspaceId?.startsWith("channel-")
			&& (file.workspaceId === opts.currentWorkspaceId || file.workspaceId === null || opts.knownWorkspaceIds.has(file.workspaceId))
		) {
			const isCurrent = file.workspaceId === opts.currentWorkspaceId;
			const node = isCurrent ? opts.treeByPath.get(file.path) : undefined;
			const act = isCurrent ? opts.aiByPath.get(file.path) : undefined;
			add(file, file.openedAt, "opened", { size: node?.size, updatedAt: node?.updatedAt, sessionId: act?.sessionId });
		}
	}
	for (const file of opts.treeFiles) {
		const owned = { name: file.name, path: file.path, workspaceId: opts.currentWorkspaceId };
		const act = opts.aiByPath.get(file.path);
		if (file.updatedAt) add(owned, file.updatedAt, "modified", { size: file.size, updatedAt: file.updatedAt, sessionId: act?.sessionId });
		if (act?.lastSeenAt) add(owned, act.lastSeenAt, "aiUpdated", { size: file.size, updatedAt: file.updatedAt, sessionId: act.sessionId });
	}
	return files;
}

function dayBucket(value: number, now = new Date()): DayBucket {
	const yesterday = new Date(now);
	yesterday.setDate(now.getDate() - 1);
	const day = new Date(value).toDateString();
	return day === now.toDateString() ? "today" : day === yesterday.toDateString() ? "yesterday" : "earlier";
}

export function groupRecentFilesByDay(files: ReadonlyArray<RecentFile>, now = new Date()): Record<DayBucket, RecentFile[]> {
	const grouped: Record<DayBucket, RecentFile[]> = { today: [], yesterday: [], earlier: [] };
	for (const file of files) grouped[dayBucket(file.occurredAt, now)].push(file);
	return grouped;
}

export function formatStartPageDate(
	value: number,
	language: string,
	yesterdayLabel: (timeText: string) => string,
	now = new Date(),
): string {
	const bucket = dayBucket(value, now);
	const parsed = new Date(value);
	const text = new Intl.DateTimeFormat(
		language || "zh-CN",
		bucket === "today" ? { hour: "2-digit", minute: "2-digit" } : { month: "short", day: "numeric" },
	).format(parsed);
	return bucket === "yesterday" ? yesterdayLabel(text) : text;
}

function pinStorageKey(workspaceId: string | null): string {
	return `inno-start-pins:${workspaceId ?? "__temp__"}`;
}

export function readPins(workspaceId: string | null): string[] {
	try {
		const raw = window.localStorage.getItem(pinStorageKey(workspaceId));
		if (!raw) return [];
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
	} catch {
		return [];
	}
}

export function writePins(workspaceId: string | null, pins: string[]): void {
	try {
		window.localStorage.setItem(pinStorageKey(workspaceId), JSON.stringify(pins));
	} catch {
		// Ignore storage quota or private-mode failures.
	}
}
