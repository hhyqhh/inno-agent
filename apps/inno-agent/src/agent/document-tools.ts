import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { bool, int, opt, str } from "@earendil-works/pi-schema";
import { access } from "node:fs/promises";
import { basename } from "node:path";
import { defineInnoTool, toolObj } from "../shared/define-inno-tool.js";
import { parseDocument, screenshotDocument, DocumentParseError } from "../utils/document-parser.js";
import { resolveAllowedReadPathAsync } from "../utils/path-safety.js";
import { logger } from "../logger.js";

const DEFAULT_PARSE_MAX_CHARS = 28_000;
const HARD_MAX_PARSE_CHARS = 100_000;
const DEFAULT_SCREENSHOT_MAX_PAGES = 5;
const HARD_MAX_SCREENSHOT_PAGES = 20;

export interface ParseDocumentParams {
	filePath: string;
	includePageDetails?: boolean;
	includeScreenshots?: boolean;
	startPage?: number;
	maxPages?: number;
	maxChars?: number;
}

export interface ParseDocumentDeps {
	workspaceDir: string;
	allowedReadDirs?: readonly string[];
	onProgress?: (text: string, phase: string) => void;
}

/** Pure async domain kernel for `parse_document`, decoupled from PI tool wrappers. */
export async function executeParseDocument(
	params: ParseDocumentParams,
	deps: ParseDocumentDeps,
) {
	const reportProgress = (text: string, phase: string): void => {
		try {
			deps.onProgress?.(text, phase);
		} catch {
			// Progress reporting is best-effort and must never fail parsing.
		}
	};

	const resolvedPath = await resolveAllowedReadPathAsync(
		params.filePath,
		[deps.workspaceDir, ...(deps.allowedReadDirs ?? [])],
	);
	if (!resolvedPath) {
		return {
			content: [{ type: "text" as const, text: `文件路径不在允许的工作区或附件目录内，已拒绝: ${params.filePath}` }],
			details: { error: "path_outside_workspace", filePath: "", pageCount: 0, textLength: 0 },
		};
	}

	reportProgress("正在检查文件", "checking");
	try {
		await access(resolvedPath);
	} catch {
		return {
			content: [{ type: "text" as const, text: `文件不存在: ${params.filePath}` }],
			details: { error: "file_not_found", filePath: resolvedPath, pageCount: 0, textLength: 0 },
		};
	}

	let parsed;
	try {
		reportProgress("正在解析文档", "parsing");
		parsed = await parseDocument(resolvedPath);
		reportProgress(`已读取 ${parsed.pageCount} 页，正在整理内容`, "parsed");
	} catch (err) {
		logger.warn({ err, fileName: basename(resolvedPath) }, "parse_document tool: document parsing failed");
		const msg = err instanceof DocumentParseError
			? err.message
			: (err instanceof Error ? err.message : String(err));
		const code = err instanceof DocumentParseError ? err.code : "unknown";
		return {
			content: [{ type: "text" as const, text: `文档解析失败: ${msg}` }],
			details: { error: code, filePath: resolvedPath, pageCount: 0, textLength: 0 },
		};
	}

	const totalPages = parsed.pages.length || parsed.pageCount;
	const startPage = params.startPage && Number.isFinite(params.startPage)
		? Math.max(1, Math.floor(params.startPage))
		: 1;
	const requestedMaxPages = params.maxPages && Number.isFinite(params.maxPages)
		? Math.max(1, Math.floor(params.maxPages))
		: undefined;
	const maxChars = params.maxChars && Number.isFinite(params.maxChars)
		? Math.min(Math.max(500, Math.floor(params.maxChars)), HARD_MAX_PARSE_CHARS)
		: DEFAULT_PARSE_MAX_CHARS;

	const hasPages = parsed.pages.length > 0;
	const selectedPages = hasPages
		? parsed.pages.filter((page) => {
			if (page.pageNumber < startPage) return false;
			if (requestedMaxPages !== undefined && page.pageNumber >= startPage + requestedMaxPages) return false;
			return true;
		})
		: [];

	const lastSelectedPage = selectedPages.length > 0
		? selectedPages[selectedPages.length - 1]!.pageNumber
		: undefined;
	const hasMorePagesByRange = hasPages && lastSelectedPage !== undefined
		&& parsed.pages.some((page) => page.pageNumber > lastSelectedPage);
	const nextPageByRange = hasMorePagesByRange && lastSelectedPage !== undefined ? lastSelectedPage + 1 : undefined;

	// Avoid duplicating the entire document when `includePageDetails` is requested:
	// render either the per-page sections OR the merged text, never both.
	let bodyHeader = "--- 提取文本 ---";
	let bodyText: string;
	if (params.includePageDetails && hasPages) {
		bodyHeader = "--- 逐页文本 ---";
		bodyText = selectedPages.map((page) => `[第 ${page.pageNumber} 页]\n${page.text}`).join("\n\n");
	} else if (hasPages && (params.startPage !== undefined || requestedMaxPages !== undefined)) {
		bodyText = selectedPages.map((page) => page.text).join("\n\n");
	} else {
		bodyText = parsed.text;
	}

	const truncated = bodyText.length > maxChars;
	const displayedBody = truncated ? bodyText.slice(0, maxChars) : bodyText;

	const pageRangeLabel = hasPages && selectedPages.length > 0 && (selectedPages.length < parsed.pages.length || startPage > 1)
		? `（已选第 ${selectedPages[0]!.pageNumber}–${lastSelectedPage} 页 / 共 ${totalPages} 页）`
		: "";

	const lines: string[] = [
		`文件: ${params.filePath}`,
		`页数: ${parsed.pageCount}${pageRangeLabel}`,
		`全文长度: ${parsed.text.length} 字符（本次返回 ${displayedBody.length} 字符）`,
		"",
		bodyHeader,
		displayedBody,
	];

	if (truncated || nextPageByRange !== undefined) {
		const hints: string[] = [];
		if (truncated) {
			hints.push(`当前片段超出 ${maxChars} 字符上限已截断（当前片段原文 ${bodyText.length} 字符）`);
		}
		if (nextPageByRange !== undefined) {
			hints.push(`后续页面请传入 startPage=${nextPageByRange} 继续读取`);
		} else if (truncated && hasPages) {
			hints.push("可使用 startPage / maxPages 分页或调大 maxChars 分段读取");
		}
		lines.push("", `[分页提示] ${hints.join("；")}。`);
	}

	const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [
		{ type: "text", text: lines.join("\n") },
	];

	let renderedScreenshots = 0;
	let nextScreenshotPage: number | undefined;
	if (params.includeScreenshots) {
		try {
			reportProgress("正在生成页面截图", "screenshots");
			const screenshotCap = requestedMaxPages !== undefined
				? Math.min(requestedMaxPages, HARD_MAX_SCREENSHOT_PAGES)
				: DEFAULT_SCREENSHOT_MAX_PAGES;
			const maxPageBound = totalPages > 0 ? Math.min(totalPages, startPage + screenshotCap - 1) : startPage + screenshotCap - 1;
			const pageNumbers: number[] = [];
			for (let p = startPage; p <= maxPageBound; p++) {
				pageNumbers.push(p);
			}
			const screenshots = await screenshotDocument(resolvedPath, pageNumbers);
			renderedScreenshots = screenshots.length;
			if (totalPages > maxPageBound) {
				nextScreenshotPage = maxPageBound + 1;
			}
			for (const shot of screenshots) {
				content.push({
					type: "image",
					data: shot.imageBuffer.toString("base64"),
					mimeType: "image/png",
				});
			}
			if (nextScreenshotPage !== undefined) {
				content.push({
					type: "text",
					text: `\n[截图分页提示] 本次返回第 ${startPage}–${maxPageBound} 页截图（单次最多 ${HARD_MAX_SCREENSHOT_PAGES} 页）；如需查看更多页请传 startPage=${nextScreenshotPage}。`,
				});
			}
		} catch (err) {
			logger.warn({ err }, "document screenshot generation failed");
			content.push({
				type: "text",
				text: "\n[截图生成失败，可能不支持该文件格式的截图]",
			});
		}
	}

	return {
		content,
		details: {
			error: undefined as string | undefined,
			filePath: resolvedPath,
			pageCount: parsed.pageCount,
			textLength: parsed.text.length,
			returnedChars: displayedBody.length,
			truncated,
			startPage,
			...(nextPageByRange !== undefined ? { nextPage: nextPageByRange } : {}),
			...(params.includeScreenshots ? { renderedScreenshots, ...(nextScreenshotPage !== undefined ? { nextScreenshotPage } : {}) } : {}),
		},
	};
}

/**
 * Create document parsing tools for the Inno Agent.
 */
export function createDocumentTools(
	getAllowedReadDirs?: () => Promise<readonly string[]> | readonly string[],
): ToolDefinition[] {
	const parseDocumentTool = defineInnoTool({
		name: "parse_document",
		label: "解析文档",
		annotations: { readOnly: true, idempotent: true },
		description:
			"解析 PDF、Word、Excel、PPT 或图片文件，提取文本内容。" +
			"用户想查看文件内容、提取文本、或需要先预览再决定是否归档时调用。" +
			"支持格式：.pdf, .docx, .xlsx, .pptx, .png, .jpg, .jpeg, .gif, .webp, .tiff",
		parameters: toolObj({
			filePath: str({ description: "文件路径（绝对路径或相对于工作目录的路径）" }),
			includePageDetails: opt(
				bool({
					description: "为 true 时按页带页码返回文本（不再重复输出合并全文），默认 false",
				}),
			),
			includeScreenshots: opt(
				bool({
					description: `为 true 时返回 PNG 页面截图（仅 PDF 支持，单批默认 ${DEFAULT_SCREENSHOT_MAX_PAGES} 页、上限 ${HARD_MAX_SCREENSHOT_PAGES} 页），默认 false`,
				}),
			),
			startPage: opt(
				int({
					minimum: 1,
					description: "起始页码（从 1 开始），用于长文档分段读取或截图翻页",
				}),
			),
			maxPages: opt(
				int({
					minimum: 1,
					description: "本次最多读取的页数；开启 includeScreenshots 时同时作为单批截图页数（上限 20）",
				}),
			),
			maxChars: opt(
				int({
					minimum: 500,
					maximum: HARD_MAX_PARSE_CHARS,
					description: `单次最多返回的文本字符数（默认 ${DEFAULT_PARSE_MAX_CHARS}，上限 ${HARD_MAX_PARSE_CHARS}）`,
				}),
			),
		}),
		async execute(_toolCallId, params, _signal, onUpdate, ctx) {
			const workspaceDir = ctx.cwd || process.env.INNO_WORKSPACE_DIR || process.cwd();
			const extraDirs = getAllowedReadDirs ? await getAllowedReadDirs() : [];
			return executeParseDocument(params, {
				workspaceDir,
				allowedReadDirs: extraDirs,
				onProgress: (text, phase) => {
					onUpdate?.({
						content: [{ type: "text" as const, text }],
						details: { phase, filePath: params.filePath },
					});
				},
			});
		},
	});

	return [parseDocumentTool];
}
