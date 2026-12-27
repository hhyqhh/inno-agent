import type { WorkspaceTreeNode } from "../../types/workspace.js";
import { extensionOf } from "../chat/smart-input/kinds.js";

export const COLLAPSED_COUNT = 6;
export const FILE_FILTERS = ["all", "doc", "ppt", "xls", "image", "code"] as const;
export type FileFilter = typeof FILE_FILTERS[number];
export type FileEvent = "opened" | "modified" | "aiUpdated";

export interface StartFile {
	name: string;
	path: string;
	workspaceId: string | null;
}

export interface RecentFile extends StartFile {
	occurredAt: number;
	event: FileEvent;
	size?: number;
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

export function collectFiles(nodes: WorkspaceTreeNode[]): WorkspaceTreeNode[] {
	return nodes.flatMap((node) => (node.type === "file" ? [node] : collectFiles(node.children ?? [])));
}

export function formatFileSize(bytes?: number): string {
	if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return "";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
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
