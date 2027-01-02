import { basename, extname } from "node:path";
import { canonicalContainmentRoot, isContainedStagingName, resolveContainedPath } from "./path-safety.js";

/**
 * Pure stateless file/path helpers shared across server routes, content-source,
 * and workspace utilities.
 */

export function safeJoinReal(baseDir: string, userPath: string): string | null {
	return resolveContainedPath(baseDir, userPath);
}

export function normalizeWorkspaceRelativePath(filePath: string): string {
	return filePath.trim().replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
}

export function slugifySkillName(value: string): string {
	const slug = value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 64);
	return slug || "uploaded-skill";
}

export const WORKSPACE_TREE_MAX_DEPTH = 8;

const ignoredNames = new Set([".git", ".office-backups", "node_modules", "dist", ".DS_Store", ".next", ".vite", "coverage"]);
/** Never attribute temporary save bytes to a tool, a recent file or a search result. */
export const WORKSPACE_IGNORES = {
	has: (name: string) => ignoredNames.has(name) || isContainedStagingName(name),
};

export function contentDispositionAttachment(fileName: string): string {
	const asciiFallback = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
	const encoded = encodeURIComponent(fileName);
	return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

const ACTIVE_HTML_EXTENSIONS = new Set([".html", ".htm", ".xhtml"]);

/**
 * Security headers for raw file responses (`/api/workspace/raw`, `/api/skills/:name/raw`).
 * `sandbox` isolates top-level SVGs in an opaque origin while still allowing `<img src>`,
 * and active HTML documents always force download unless `allowInline` is unneeded.
 */
export function rawFileHeaders(
	filePath: string,
	contentType: string,
	contentLength: number,
	options: { wantsDownload?: boolean; cacheControl?: string } = {},
): Record<string, string | number> {
	const headers: Record<string, string | number> = {
		"Content-Type": contentType,
		"Content-Length": contentLength,
		"Cache-Control": options.cacheControl ?? "no-store",
		"X-Content-Type-Options": "nosniff",
		"Content-Security-Policy": "sandbox",
	};
	const ext = extname(filePath).toLowerCase();
	if (options.wantsDownload || ACTIVE_HTML_EXTENSIONS.has(ext)) {
		headers["Content-Disposition"] = contentDispositionAttachment(basename(filePath));
	}
	return headers;
}

export function canonicalTreeRoot(dir: string): string {
	return canonicalContainmentRoot(dir);
}

export interface WorkspaceTreeNode {
	name: string;
	path: string;
	type: "file" | "directory";
	size?: number;
	updatedAt?: string;
	children?: WorkspaceTreeNode[];
}

const TEXT_PREVIEW_EXTENSIONS = new Set([
	".txt", ".md", ".markdown", ".json", ".jsonl", ".ts", ".tsx", ".js", ".jsx",
	".mjs", ".cjs", ".css", ".html", ".htm", ".xml", ".yaml", ".yml", ".csv",
	".log", ".py", ".rb", ".go", ".rs", ".java", ".kt", ".kts", ".swift", ".c",
	".cpp", ".cc", ".cxx", ".h", ".hpp", ".cs", ".php", ".r", ".R", ".lua",
	".pl", ".pm", ".sh", ".bash", ".zsh", ".fish", ".bat", ".ps1", ".sql",
	".graphql", ".gql", ".toml", ".ini", ".cfg", ".conf", ".env", ".gitignore",
	".dockerignore", ".editorconfig", ".prettierrc", ".eslintrc", ".scss",
	".sass", ".less", ".vue", ".svelte", ".astro", ".tf", ".proto", ".gradle",
	".cmake", ".makefile", ".dockerfile",
]);

const TEXT_NOEXT_NAMES = new Set(["makefile", "dockerfile", "gemfile", "rakefile", "procfile", "vagrantfile"]);

const OFFICE_PREVIEW_EXTENSIONS = new Set([".doc", ".docx", ".xlsx", ".pptx"]);

export function officeFormat(filePath: string): "doc" | "docx" | "xlsx" | "pptx" | undefined {
	const ext = extname(filePath).toLowerCase();
	if (ext === ".doc") return "doc";
	if (ext === ".docx") return "docx";
	if (ext === ".xlsx") return "xlsx";
	if (ext === ".pptx") return "pptx";
	return undefined;
}

function isDotfileText(filePath: string): boolean {
	return basename(filePath).startsWith(".");
}

export function contentTypeForWorkspaceFile(filePath: string): string {
	const ext = extname(filePath).toLowerCase();
	if (ext === ".pdf") return "application/pdf";
	if (ext === ".html" || ext === ".htm") return "text/html; charset=utf-8";
	if (ext === ".md" || ext === ".markdown") return "text/markdown; charset=utf-8";
	if (ext === ".json") return "application/json; charset=utf-8";
	if (ext === ".png") return "image/png";
	if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
	if (ext === ".gif") return "image/gif";
	if (ext === ".svg") return "image/svg+xml";
	if (ext === ".webp") return "image/webp";
	if (ext === ".doc") return "application/msword";
	if (ext === ".docx") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
	if (ext === ".xlsx") return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
	if (ext === ".pptx") return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
	if (TEXT_PREVIEW_EXTENSIONS.has(ext)) return "text/plain; charset=utf-8";
	if (isDotfileText(filePath)) return "text/plain; charset=utf-8";
	return "application/octet-stream";
}

export function workspaceFileKind(filePath: string): "markdown" | "html" | "pdf" | "image" | "office" | "text" | "binary" {
	const ext = extname(filePath).toLowerCase();
	if (ext === ".md" || ext === ".markdown") return "markdown";
	if (ext === ".html" || ext === ".htm") return "html";
	if (ext === ".pdf") return "pdf";
	if ([".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp"].includes(ext)) return "image";
	if (OFFICE_PREVIEW_EXTENSIONS.has(ext)) return "office";
	if (TEXT_PREVIEW_EXTENSIONS.has(ext)) return "text";
	if (!ext && TEXT_NOEXT_NAMES.has(basename(filePath).toLowerCase())) return "text";
	if (isDotfileText(filePath)) return "text";
	return "binary";
}
