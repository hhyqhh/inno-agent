import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { bool, opt, str } from "@earendil-works/pi-schema";
import { access } from "node:fs/promises";
import { basename } from "node:path";
import { defineInnoTool, toolObj } from "../shared/define-inno-tool.js";
import { parseDocument, screenshotDocument, DocumentParseError } from "../utils/document-parser.js";
import { resolveAllowedReadPathAsync } from "../utils/path-safety.js";
import { logger } from "../logger.js";

export interface ParseDocumentParams {
	filePath: string;
	includePageDetails?: boolean;
	includeScreenshots?: boolean;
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

	const lines: string[] = [
		`文件: ${params.filePath}`,
		`页数: ${parsed.pageCount}`,
		`文本长度: ${parsed.text.length} 字符`,
		"",
		"--- 提取文本 ---",
		parsed.text,
	];

	if (params.includePageDetails && parsed.pages.length > 1) {
		lines.push("", "--- 逐页文本 ---");
		for (const page of parsed.pages) {
			lines.push(``, `[第 ${page.pageNumber} 页]`, page.text);
		}
	}

	const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [
		{ type: "text", text: lines.join("\n") },
	];

	if (params.includeScreenshots) {
		try {
			reportProgress("正在生成页面截图", "screenshots");
			const screenshots = await screenshotDocument(resolvedPath);
			for (const shot of screenshots) {
				content.push({
					type: "image",
					data: shot.imageBuffer.toString("base64"),
					mimeType: "image/png",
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
					description: "为 true 时返回每页的文本，默认只返回合并后的全文",
				}),
			),
			includeScreenshots: opt(
				bool({
					description: "为 true 时返回每页的 PNG 截图（仅 PDF 支持），默认 false",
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
