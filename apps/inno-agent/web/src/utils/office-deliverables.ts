import type { AttachmentFileKind, ChatMessage } from "../types/chat.js";
import { extractToolFilePath, isFileWritingTool } from "./chat-tool-stream.js";

export interface OfficeDeliverable {
	path: string;
	workspaceId: string | null;
	kind: AttachmentFileKind;
	type: string;
}

const OFFICE_TYPES: Record<string, { kind: AttachmentFileKind; type: string }> = {
	doc: { kind: "doc", type: "Word" }, docx: { kind: "doc", type: "Word" },
	odt: { kind: "doc", type: "Word" }, rtf: { kind: "doc", type: "Word" },
	ppt: { kind: "ppt", type: "PowerPoint" }, pptx: { kind: "ppt", type: "PowerPoint" },
	odp: { kind: "ppt", type: "PowerPoint" },
	xls: { kind: "xls", type: "Excel" }, xlsx: { kind: "xls", type: "Excel" },
	ods: { kind: "xls", type: "Excel" }, csv: { kind: "xls", type: "Excel" },
};

const EXTRA_FILE_TYPES: Record<string, { kind: AttachmentFileKind; type: string }> = {
	tsv: { kind: "xls", type: "TSV" },
	pdf: { kind: "pdf", type: "PDF" },
	svg: { kind: "image", type: "SVG" },
	png: { kind: "image", type: "PNG" },
	jpg: { kind: "image", type: "JPG" },
	jpeg: { kind: "image", type: "JPEG" },
	webp: { kind: "image", type: "WebP" },
	gif: { kind: "image", type: "GIF" },
	bmp: { kind: "image", type: "BMP" },
	avif: { kind: "image", type: "AVIF" },
	heic: { kind: "image", type: "HEIC" },
	ico: { kind: "image", type: "ICO" },
	tif: { kind: "image", type: "TIFF" },
	tiff: { kind: "image", type: "TIFF" },
	md: { kind: "doc", type: "Markdown" },
	markdown: { kind: "doc", type: "Markdown" },
	mdx: { kind: "doc", type: "MDX" },
	txt: { kind: "doc", type: "Text" },
	text: { kind: "doc", type: "Text" },
	log: { kind: "doc", type: "Log" },
	html: { kind: "file", type: "HTML" },
	htm: { kind: "file", type: "HTML" },
	py: { kind: "file", type: "Python" },
	js: { kind: "file", type: "JavaScript" },
	mjs: { kind: "file", type: "JavaScript" },
	cjs: { kind: "file", type: "JavaScript" },
	jsx: { kind: "file", type: "JSX" },
	ts: { kind: "file", type: "TypeScript" },
	tsx: { kind: "file", type: "TSX" },
	json: { kind: "file", type: "JSON" },
	jsonc: { kind: "file", type: "JSON" },
	jsonl: { kind: "file", type: "JSONL" },
	css: { kind: "file", type: "CSS" },
	scss: { kind: "file", type: "SCSS" },
	less: { kind: "file", type: "LESS" },
	yaml: { kind: "file", type: "YAML" },
	yml: { kind: "file", type: "YAML" },
	toml: { kind: "file", type: "TOML" },
	xml: { kind: "file", type: "XML" },
	sh: { kind: "file", type: "Shell" },
	bash: { kind: "file", type: "Shell" },
	zsh: { kind: "file", type: "Shell" },
	sql: { kind: "file", type: "SQL" },
	go: { kind: "file", type: "Go" },
	rs: { kind: "file", type: "Rust" },
	java: { kind: "file", type: "Java" },
	kt: { kind: "file", type: "Kotlin" },
	c: { kind: "file", type: "C" },
	h: { kind: "file", type: "C/C++" },
	cpp: { kind: "file", type: "C++" },
	hpp: { kind: "file", type: "C++" },
	cs: { kind: "file", type: "C#" },
	rb: { kind: "file", type: "Ruby" },
	php: { kind: "file", type: "PHP" },
	swift: { kind: "file", type: "Swift" },
	vue: { kind: "file", type: "Vue" },
	svelte: { kind: "file", type: "Svelte" },
	tex: { kind: "file", type: "LaTeX" },
};

const TEMP_EXTENSIONS = new Set(["tmp", "temp", "bak", "swp", "swo", "part", "crdownload", "pyc", "pyo", "lck"]);
const IGNORED_DIRECTORIES = new Set(["__pycache__", "node_modules"]);
const IGNORED_BASENAMES = new Set(["model_reply.py"]);

export function officeFileType(path: string) {
	return OFFICE_TYPES[path.split(".").pop()?.toLowerCase() ?? ""];
}

export function generatedFileType(path: string): { kind: AttachmentFileKind; type: string } {
	const base = path.split("/").pop() ?? path;
	const dot = base.lastIndexOf(".");
	if (dot <= 0 || dot === base.length - 1) return { kind: "file", type: "File" };
	const ext = base.slice(dot + 1).toLowerCase();
	return OFFICE_TYPES[ext] ?? EXTRA_FILE_TYPES[ext] ?? { kind: "file", type: ext.toUpperCase() };
}

export function isOfficePreviewAsset(path: string): boolean {
	return path.replaceAll("\\", "/").split("/").includes(".inno-previews");
}

function normalizeDeliverablePath(path: string): string | null {
	const normalized = path.replaceAll("\\", "/").replace(/^\.\//, "").trim();
	if (!normalized || normalized.startsWith("/") || /^[a-z]:/i.test(normalized)) return null;
	const parts = normalized.split("/").filter(Boolean);
	if (parts.length === 0) return null;
	if (parts.some((part) => part === ".." || part === ".")) return null;
	return parts.join("/");
}

function isIgnoredGeneralDeliverable(normalized: string): boolean {
	const parts = normalized.split("/");
	if (parts.some((part) => part.startsWith(".") || part.startsWith("~$") || IGNORED_DIRECTORIES.has(part))) {
		return true;
	}
	const base = parts[parts.length - 1] ?? "";
	const lowerBase = base.toLowerCase();
	if (IGNORED_BASENAMES.has(lowerBase)) return true;
	const dot = lowerBase.lastIndexOf(".");
	if (dot > 0 && TEMP_EXTENSIONS.has(lowerBase.slice(dot + 1))) return true;
	return false;
}

function isDeliverableWriteTool(toolName: string): boolean {
	const lower = toolName.toLowerCase();
	if (lower.includes("delete") || lower.includes("remove")) return false;
	return isFileWritingTool(toolName);
}

function extractWrittenPaths(args: unknown, result?: unknown): string[] {
	const paths: string[] = [];
	if (args && typeof args === "object" && !Array.isArray(args)) {
		const record = args as Record<string, unknown>;
		if (Array.isArray(record.files)) {
			for (const entry of record.files) {
				if (entry && typeof entry === "object" && typeof (entry as Record<string, unknown>).path === "string") {
					paths.push(String((entry as Record<string, unknown>).path));
				}
			}
		}
	}
	if (paths.length > 0) return paths;
	const single = extractToolFilePath(args) ?? (result !== undefined ? extractToolFilePath(result) : undefined);
	return single ? [single] : [];
}

/** Derive final Office cards from existing turn records, without another persisted registry.
 * Reads/open/inspect results are deliberately excluded: they are inputs, not deliverables.
 */
export function officeDeliverables(messages: ChatMessage[], fallbackWorkspaceId: string | null): OfficeDeliverable[] {
	const files = new Map<string, OfficeDeliverable>();
	const apply = (path: string, change: string, workspaceId: string | null) => {
		const normalized = path.replaceAll("\\", "/").replace(/^\.\//, "");
		const format = officeFileType(normalized);
		if (!format || isOfficePreviewAsset(normalized) || normalized.startsWith("/") || /^[a-z]:/i.test(normalized)
			|| normalized.split("/").some((part) => part === ".." || part.startsWith(".~lock.") || part.startsWith("~$"))) return;
		const key = JSON.stringify([workspaceId, normalized]);
		if (change === "deleted") files.delete(key);
		else files.set(key, { path: normalized, workspaceId, ...format });
	};
	for (const message of messages) {
		if (message.role !== "assistant") continue;
		// Raw events preserve workspace ownership and chronological deletions.
		const events = message.traceEvents?.filter((record) => record.event.type === "workspace_change");
		if (events?.length) {
			for (const { event } of events) {
				if (event.type !== "workspace_change") continue;
				for (const change of event.changes) apply(change.path, change.change, event.workspaceId ?? fallbackWorkspaceId);
			}
		} else {
			for (const step of message.trace ?? []) {
				for (const change of step.workspaceChanges ?? []) apply(change.path, change.change, fallbackWorkspaceId);
			}
		}
	}
	return [...files.values()];
}

/**
 * Derive all created/modified workspace file cards for a completed assistant
 * turn, excluding preview/hidden/lock/temp artifacts while falling back to
 * successful file-writing tool records if a rapid turn finishes before the
 * filesystem watcher debounce flushes.
 */
export function turnDeliverables(messages: ChatMessage[], fallbackWorkspaceId: string | null): OfficeDeliverable[] {
	const files = new Map<string, OfficeDeliverable>();
	const apply = (path: string, change: string, workspaceId: string | null) => {
		const normalized = normalizeDeliverablePath(path);
		if (!normalized || isOfficePreviewAsset(normalized) || isIgnoredGeneralDeliverable(normalized)) return;
		const key = JSON.stringify([workspaceId, normalized]);
		if (change === "deleted") {
			files.delete(key);
			return;
		}
		files.set(key, { path: normalized, workspaceId, ...generatedFileType(normalized) });
	};

	const coveredToolCallIds = new Set<string>();
	const coveredPaths = new Set<string>();
	for (const message of messages) {
		if (message.role !== "assistant") continue;
		for (const { event } of message.traceEvents ?? []) {
			if (event.type !== "workspace_change") continue;
			if (event.toolCallId) coveredToolCallIds.add(event.toolCallId);
			for (const change of event.changes) {
				const normalized = normalizeDeliverablePath(change.path);
				if (normalized) coveredPaths.add(normalized);
			}
		}
		for (const step of message.trace ?? []) {
			for (const change of step.workspaceChanges ?? []) {
				const normalized = normalizeDeliverablePath(change.path);
				if (normalized) coveredPaths.add(normalized);
			}
		}
	}

	const applyToolFallback = (toolCallId: string | undefined, toolName: string, args: unknown, result?: unknown) => {
		if (!isDeliverableWriteTool(toolName)) return;
		if (toolCallId && coveredToolCallIds.has(toolCallId)) return;
		for (const candidate of extractWrittenPaths(args, result)) {
			const normalized = normalizeDeliverablePath(candidate);
			if (!normalized || coveredPaths.has(normalized)) continue;
			apply(normalized, "created", fallbackWorkspaceId);
		}
	};

	for (const message of messages) {
		if (message.role !== "assistant") continue;
		if (message.traceEvents?.length) {
			const toolArgsByCallId = new Map<string, unknown>();
			for (const { event } of message.traceEvents) {
				if (event.type === "workspace_change") {
					for (const change of event.changes) {
						apply(change.path, change.change, event.workspaceId ?? fallbackWorkspaceId);
					}
				} else if (
					(event.type === "tool_call_end" || event.type === "tool_start" || event.type === "tool_update")
					&& event.args !== undefined
				) {
					toolArgsByCallId.set(event.toolCallId, event.args);
				} else if (event.type === "tool_end" && !event.isError) {
					applyToolFallback(event.toolCallId, event.toolName, toolArgsByCallId.get(event.toolCallId), event.result);
				}
			}
		} else if (message.trace?.length) {
			for (const step of message.trace) {
				if (step.workspaceChanges?.length) {
					for (const change of step.workspaceChanges) apply(change.path, change.change, fallbackWorkspaceId);
				} else if (step.kind === "tool" && step.status === "completed" && step.toolName) {
					applyToolFallback(step.toolCallId, step.toolName, step.args, step.result);
				}
			}
		} else if (message.tools?.length) {
			for (const tool of message.tools) {
				if (tool.isError) continue;
				applyToolFallback(tool.toolCallId, tool.toolName, tool.args, tool.result);
			}
		}
	}
	return [...files.values()];
}
