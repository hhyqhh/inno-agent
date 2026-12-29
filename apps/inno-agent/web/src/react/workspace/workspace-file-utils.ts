import type { ArboristNode, WorkspaceFileKind, WorkspaceOfficeFormat } from "../../types/workspace.js";

/**
 * Pure file classification, formatting, filtering, and delimited-table parsing
 * helpers extracted from `WorkspaceBrowser.tsx`.
 */

export function formatSize(size = 0): string {
	if (size < 1024) return `${size} B`;
	if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
	return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * OS file drags expose their files differently across browsers and drag phases.
 */
export function filesFromDataTransfer(dataTransfer: DataTransfer | null | undefined): File[] {
	if (!dataTransfer) return [];
	const files = Array.from(dataTransfer.files ?? []);
	if (files.length > 0) return files;
	return Array.from(dataTransfer.items ?? [])
		.filter((item) => item.kind === "file")
		.map((item) => item.getAsFile())
		.filter((file): file is File => file !== null);
}

/** Derive the office format from a filename when the backend didn't supply it. */
export function officeFormatFromName(name: string): WorkspaceOfficeFormat | undefined {
	const lower = name.toLowerCase();
	if (lower.endsWith(".pptx")) return "pptx";
	if (lower.endsWith(".docx")) return "docx";
	if (lower.endsWith(".doc")) return "doc";
	if (lower.endsWith(".xlsx")) return "xlsx";
	return undefined;
}

/** Whether a file kind supports text editing. */
export function isEditable(kind: WorkspaceFileKind): boolean {
	return kind === "markdown" || kind === "text";
}

/** Derive a language hint from filename for code display. */
export function langFromName(name: string): string {
	const ext = name.slice(name.lastIndexOf(".")).toLowerCase();
	const map: Record<string, string> = {
		".ts": "typescript", ".tsx": "tsx", ".js": "javascript", ".jsx": "jsx",
		".mjs": "javascript", ".cjs": "javascript",
		".py": "python", ".rb": "ruby", ".go": "go", ".rs": "rust",
		".java": "java", ".kt": "kotlin", ".swift": "swift", ".c": "c", ".cpp": "cpp", ".h": "c",
		".css": "css", ".scss": "scss", ".less": "less",
		".html": "html", ".htm": "html", ".xml": "xml", ".svg": "xml",
		".json": "json", ".jsonl": "json",
		".yaml": "yaml", ".yml": "yaml", ".toml": "toml",
		".sh": "bash", ".bash": "bash", ".zsh": "bash",
		".sql": "sql", ".graphql": "graphql",
		".md": "markdown", ".markdown": "markdown",
		".txt": "plaintext", ".log": "plaintext", ".csv": "plaintext",
	};
	return map[ext] ?? "plaintext";
}

/** True for delimited-table files we render as a grid. */
export function isCsvName(name: string): boolean {
	const lower = name.toLowerCase();
	return lower.endsWith(".csv") || lower.endsWith(".tsv");
}

export type ArtifactFilter = "all" | "docs" | "ppt" | "sheets" | "images" | "code";

export const FILTER_ORDER: ArtifactFilter[] = ["all", "docs", "ppt", "sheets", "images", "code"];

export const FILTER_EXTS: Record<Exclude<ArtifactFilter, "all">, string[]> = {
	docs: [".md", ".markdown", ".txt", ".pdf", ".doc", ".docx", ".rtf"],
	ppt: [".ppt", ".pptx"],
	sheets: [".csv", ".tsv", ".xls", ".xlsx"],
	images: [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".tiff"],
	code: [
		".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".rb", ".go", ".rs",
		".java", ".kt", ".swift", ".c", ".cpp", ".h", ".hpp", ".cs", ".php",
		".css", ".scss", ".less", ".html", ".htm", ".xml", ".json", ".jsonl",
		".yaml", ".yml", ".toml", ".sh", ".bash", ".zsh", ".sql", ".graphql",
	],
};

export type WorkspaceTreeSortMode = "default" | "recent" | "name";

const BACKUP_FILE_RE = /\.backup-\d{13}-[a-f0-9-]{36}\.(xlsx|pptx)$/i;
const ZH_COLLATOR = new Intl.Collator("zh-CN");
const folderFileCountCache = new WeakMap<ArboristNode, number>();

export function isSystemTreeNode(node: Pick<ArboristNode, "name">): boolean {
	return node.name.startsWith(".") || node.name.startsWith("__");
}

export function isBackupTreeNode(node: Pick<ArboristNode, "name" | "path">): boolean {
	return node.path.split("/").includes(".office-backups") || BACKUP_FILE_RE.test(node.name);
}

export function formatParentDir(path: string): string {
	const slash = path.lastIndexOf("/");
	return slash > 0 ? path.slice(0, slash) : "";
}

function parseNodeTimestamp(value?: string): number {
	if (!value) return 0;
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? ms : 0;
}

export function sortArboristNodes(
	nodes: ArboristNode[],
	sortMode: WorkspaceTreeSortMode,
): ArboristNode[] {
	const sorted = [...nodes].sort((a, b) => {
		if (sortMode === "default") {
			const dirDiff = Number(a.isLeaf) - Number(b.isLeaf);
			if (dirDiff !== 0) return dirDiff;
			return ZH_COLLATOR.compare(a.name, b.name);
		}
		if (sortMode === "recent") {
			const timeDiff = parseNodeTimestamp(b.updatedAt) - parseNodeTimestamp(a.updatedAt);
			if (timeDiff !== 0) return timeDiff;
			return ZH_COLLATOR.compare(a.name, b.name);
		}
		return ZH_COLLATOR.compare(a.name, b.name);
	});
	return sorted.map((node) => (
		node.children ? { ...node, children: sortArboristNodes(node.children, sortMode) } : node
	));
}

export function filterArboristTree(
	nodes: ArboristNode[],
	showSystemDirs: boolean,
): ArboristNode[] {
	const result: ArboristNode[] = [];
	for (const node of nodes) {
		if (isBackupTreeNode(node)) continue;
		if (!showSystemDirs && isSystemTreeNode(node)) continue;
		if (!node.isLeaf && node.children) {
			result.push({
				...node,
				children: filterArboristTree(node.children, showSystemDirs),
			});
		} else {
			result.push(node);
		}
	}
	return result;
}

export function countFilesRecursive(node: ArboristNode): number {
	if (node.isLeaf) return 1;
	const cached = folderFileCountCache.get(node);
	if (cached !== undefined) return cached;
	if (!node.children) return 0;
	let total = 0;
	for (const child of node.children) {
		total += countFilesRecursive(child);
	}
	folderFileCountCache.set(node, total);
	return total;
}

export function countFilesAndFolders(nodes: ArboristNode[]): { files: number; folders: number } {
	let files = 0;
	let folders = 0;
	for (const node of nodes) {
		if (node.isLeaf) {
			files += 1;
		} else {
			folders += 1;
			if (node.children) {
				const inner = countFilesAndFolders(node.children);
				files += inner.files;
				folders += inner.folders;
			}
		}
	}
	return { files, folders };
}

export function collectFolders(nodes: ArboristNode[], out: ArboristNode[] = []): ArboristNode[] {
	for (const node of nodes) {
		if (!node.isLeaf) {
			out.push(node);
			if (node.children) collectFolders(node.children, out);
		}
	}
	return out;
}

export function collectFilesByExtension(nodes: ArboristNode[], exts?: string[], out: ArboristNode[] = []): ArboristNode[] {
	for (const node of nodes) {
		if (node.isLeaf) {
			const lower = node.name.toLowerCase();
			if (!exts || exts.some((ext) => lower.endsWith(ext))) out.push(node);
		} else if (node.children) {
			collectFilesByExtension(node.children, exts, out);
		}
	}
	return out;
}

export const EMPTY_DIRTY_PATHS: ReadonlySet<string> = new Set();

export interface DirtyPathTabInput {
	path: string;
	workspaceId?: string | null;
	isEditing: boolean;
	editBuffer: string;
	file: { content?: string } | null;
}

/**
 * Derive dirty file paths for a workspace while reusing the previous Set
 * reference whenever membership is unchanged (so editor keystrokes do not
 * broadcast new Context values to every WorkspaceTreeNode).
 */
export function selectStableDirtyPaths(
	tabs: readonly DirtyPathTabInput[],
	activeWorkspaceId: string | null,
	prev: ReadonlySet<string>,
): ReadonlySet<string> {
	let count = 0;
	for (const tab of tabs) {
		if ((tab.workspaceId ?? null) === activeWorkspaceId && tab.isEditing && tab.file && tab.editBuffer !== (tab.file.content ?? "")) {
			count += 1;
		}
	}
	if (count === 0) return EMPTY_DIRTY_PATHS;
	if (prev.size === count) {
		let same = true;
		for (const tab of tabs) {
			if ((tab.workspaceId ?? null) === activeWorkspaceId && tab.isEditing && tab.file && tab.editBuffer !== (tab.file.content ?? "")) {
				if (!prev.has(tab.path)) {
					same = false;
					break;
				}
			}
		}
		if (same) return prev;
	}
	const next = new Set<string>();
	for (const tab of tabs) {
		if ((tab.workspaceId ?? null) === activeWorkspaceId && tab.isEditing && tab.file && tab.editBuffer !== (tab.file.content ?? "")) {
			next.add(tab.path);
		}
	}
	return next;
}

export function artifactToneForName(name: string): { bg: string; fg: string } {
	const lower = name.toLowerCase();
	if (FILTER_EXTS.images.some((ext) => lower.endsWith(ext))) return { bg: "var(--inno-success-bg)", fg: "var(--inno-success)" };
	if (lower.endsWith(".pdf")) return { bg: "var(--inno-danger-bg)", fg: "var(--inno-danger)" };
	if (lower.endsWith(".pptx") || lower.endsWith(".docx") || lower.endsWith(".xlsx")) {
		return { bg: "var(--inno-accent-soft)", fg: "var(--inno-accent)" };
	}
	return { bg: "var(--inno-chip-bg)", fg: "var(--inno-text-subtle)" };
}

/**
 * Parse delimited text into rows of cells (RFC 4180 quoted-field aware).
 */
export function parseDelimited(text: string, delimiter: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = "";
	let inQuotes = false;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (inQuotes) {
			if (ch === '"') {
				if (text[i + 1] === '"') { field += '"'; i++; }
				else inQuotes = false;
			} else {
				field += ch;
			}
			continue;
		}
		if (ch === '"' && field.length === 0) { inQuotes = true; continue; }
		if (ch === delimiter) { row.push(field); field = ""; continue; }
		if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; continue; }
		if (ch === "\r") {
			if (text[i + 1] === "\n") i++;
			row.push(field); rows.push(row); row = []; field = "";
			continue;
		}
		field += ch;
	}
	if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
	return rows;
}
