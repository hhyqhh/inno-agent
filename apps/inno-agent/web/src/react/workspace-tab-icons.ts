import type { AttachmentFileKind } from "../types/chat.js";

const base = import.meta.env?.BASE_URL || "/";
const prefix = base.endsWith("/") ? base : `${base}/`;
const TAB_ICON_DIR = `${prefix}tab-icons`;

export type WorkspaceFileIconKind =
	| "doc"
	| "sheet"
	| "pdf"
	| "slide"
	| "code"
	| "md"
	| "note"
	| "image"
	| "file";

export type WorkspaceTabIconKind =
	| "chat"
	| "ask"
	| "terminal"
	| "subagent"
	| "start"
	| WorkspaceFileIconKind;

export const WORKSPACE_TAB_ICON_ORDER: readonly WorkspaceTabIconKind[] = [
	"chat",
	"ask",
	"terminal",
	"subagent",
	"start",
	"doc",
	"sheet",
	"pdf",
	"slide",
	"code",
	"md",
	"note",
	"image",
	"file",
];

/** Bundled gradient SVG paths under `public/tab-icons/` keyed by tab/file icon kind. */
export const WORKSPACE_TAB_ICONS: Record<WorkspaceTabIconKind, string> = {
	chat: `${TAB_ICON_DIR}/chat.svg`,
	ask: `${TAB_ICON_DIR}/ask.svg`,
	terminal: `${TAB_ICON_DIR}/terminal.svg`,
	subagent: `${TAB_ICON_DIR}/subagent.svg`,
	start: `${TAB_ICON_DIR}/start.svg`,
	doc: `${TAB_ICON_DIR}/doc.svg`,
	sheet: `${TAB_ICON_DIR}/sheet.svg`,
	pdf: `${TAB_ICON_DIR}/pdf.svg`,
	slide: `${TAB_ICON_DIR}/slide.svg`,
	code: `${TAB_ICON_DIR}/code.svg`,
	md: `${TAB_ICON_DIR}/md.svg`,
	note: `${TAB_ICON_DIR}/note.svg`,
	image: `${TAB_ICON_DIR}/image.svg`,
	file: `${TAB_ICON_DIR}/file.svg`,
};

export const PASTE_ICON_SRC = `${TAB_ICON_DIR}/paste.svg`;

export const SUBAGENT_MODE_ICONS = {
	parallel: `${TAB_ICON_DIR}/subagent-parallel.svg`,
	chain: `${TAB_ICON_DIR}/subagent-chain.svg`,
	workflow: `${TAB_ICON_DIR}/subagent-workflow.svg`,
} as const;

const DOC_EXTENSIONS = new Set(["doc", "docx", "rtf", "odt"]);
const PDF_EXTENSIONS = new Set(["pdf"]);
const SLIDE_EXTENSIONS = new Set(["ppt", "pptx", "key", "odp"]);
const SHEET_EXTENSIONS = new Set(["xls", "xlsx", "csv", "tsv", "ods"]);
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif", "heic", "tiff", "tif"]);
const MD_EXTENSIONS = new Set(["md", "mdx", "markdown"]);
const NOTE_EXTENSIONS = new Set(["txt", "log", "text"]);
const CODE_EXTENSIONS = new Set([
	"py",
	"ts",
	"tsx",
	"js",
	"jsx",
	"mjs",
	"cjs",
	"go",
	"rs",
	"java",
	"kt",
	"c",
	"cpp",
	"h",
	"hpp",
	"css",
	"scss",
	"less",
	"html",
	"htm",
	"json",
	"jsonl",
	"jsonc",
	"yaml",
	"yml",
	"toml",
	"xml",
	"sh",
	"bash",
	"zsh",
	"sql",
	"vue",
	"svelte",
	"rb",
	"php",
	"swift",
	"cs",
	"r",
	"tex",
	"graphql",
]);

/**
 * Resolve a file's bundled gradient icon kind from extension first, falling
 * back to `kind` only when no extension is available so coarse buckets like
 * `kind === "doc"` never shadow `.txt` or `.md`.
 */
export function resolveFileIconKind({
	ext,
	kind,
	isCode,
}: {
	ext?: string;
	kind?: AttachmentFileKind;
	isCode?: boolean;
}): WorkspaceFileIconKind {
	const normalizedExt = (ext ?? "").replace(/^\./, "").toLowerCase();
	if (normalizedExt) {
		if (DOC_EXTENSIONS.has(normalizedExt)) return "doc";
		if (PDF_EXTENSIONS.has(normalizedExt)) return "pdf";
		if (SLIDE_EXTENSIONS.has(normalizedExt)) return "slide";
		if (SHEET_EXTENSIONS.has(normalizedExt)) return "sheet";
		if (IMAGE_EXTENSIONS.has(normalizedExt)) return "image";
		if (MD_EXTENSIONS.has(normalizedExt)) return "md";
		if (NOTE_EXTENSIONS.has(normalizedExt)) return "note";
		if (isCode || CODE_EXTENSIONS.has(normalizedExt)) return "code";
		return "file";
	}
	if (isCode) return "code";
	switch (kind) {
		case "pdf":
			return "pdf";
		case "doc":
			return "doc";
		case "xls":
			return "sheet";
		case "ppt":
			return "slide";
		case "image":
			return "image";
		default:
			return "file";
	}
}

/** Resolve a workspace file tab name to one of the bundled gradient tab icons. */
export function resolvePreviewTabIconKind(name: string): WorkspaceFileIconKind {
	const baseName = name.split(/[\\/]/).pop() ?? name;
	const dot = baseName.lastIndexOf(".");
	const ext = dot > 0 && dot < baseName.length - 1 ? baseName.slice(dot + 1) : "";
	return resolveFileIconKind({ ext });
}

/** Bilingual aliases used by the tab switcher search box to match tab types. */
export const TAB_TYPE_SEARCH_KEYWORDS: Record<WorkspaceTabIconKind, readonly string[]> = {
	chat: ["chat", "conversation", "会话", "对话"],
	ask: ["ask", "btw", "quick ask", "随便问问"],
	terminal: ["terminal", "shell", "终端"],
	subagent: ["subagent", "agent", "delegate", "worker", "子代理", "子任务"],
	start: ["start", "home", "起始页"],
	doc: ["doc", "docx", "word", "document", "word 文档", "文档"],
	sheet: ["sheet", "excel", "xls", "xlsx", "csv", "spreadsheet", "表格"],
	pdf: ["pdf", "document", "pdf 文档", "文档"],
	slide: ["slide", "ppt", "pptx", "presentation", "演示文稿", "课件", "幻灯片"],
	code: ["code", "script", "代码"],
	md: ["md", "markdown", "mdx", "文档", "笔记"],
	note: ["note", "text", "txt", "log", "笔记", "文本"],
	image: ["image", "img", "photo", "图片", "配图"],
	file: ["file", "文件"],
};

export interface HighlightSegment {
	text: string;
	match: boolean;
}

/** Split text into case-insensitive substring match segments for search highlighting. */
export function splitHighlightSegments(text: string, query: string): HighlightSegment[] {
	const needle = query.trim().toLowerCase();
	if (!needle || !text) return [{ text, match: false }];
	const lower = text.toLowerCase();
	const segments: HighlightSegment[] = [];
	let cursor = 0;
	while (cursor < text.length) {
		const idx = lower.indexOf(needle, cursor);
		if (idx === -1) {
			segments.push({ text: text.slice(cursor), match: false });
			break;
		}
		if (idx > cursor) {
			segments.push({ text: text.slice(cursor, idx), match: false });
		}
		segments.push({ text: text.slice(idx, idx + needle.length), match: true });
		cursor = idx + needle.length;
	}
	return segments;
}
