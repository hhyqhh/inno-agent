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

export type ArtifactFilter = "all" | "docs" | "sheets" | "images";

export const FILTER_ORDER: ArtifactFilter[] = ["all", "docs", "sheets", "images"];

export const FILTER_EXTS: Record<Exclude<ArtifactFilter, "all">, string[]> = {
	docs: [".md", ".markdown", ".txt", ".pdf", ".doc", ".docx", ".html", ".htm"],
	sheets: [".csv", ".tsv", ".xlsx"],
	images: [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp"],
};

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

export function artifactTone(file: { kind: WorkspaceFileKind; format?: WorkspaceOfficeFormat }): { bg: string; fg: string } {
	if (file.kind === "office") return { bg: "var(--inno-accent-soft)", fg: "var(--inno-accent)" };
	if (file.kind === "pdf") return { bg: "var(--inno-danger-bg)", fg: "var(--inno-danger)" };
	if (file.kind === "image") return { bg: "var(--inno-success-bg)", fg: "var(--inno-success)" };
	return { bg: "var(--inno-chip-bg)", fg: "var(--inno-text-subtle)" };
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
		if (ch === '"') { inQuotes = true; continue; }
		if (ch === delimiter) { row.push(field); field = ""; continue; }
		if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; continue; }
		if (ch === "\r") continue;
		field += ch;
	}
	if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
	return rows;
}
