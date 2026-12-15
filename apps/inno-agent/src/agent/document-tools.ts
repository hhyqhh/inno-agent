import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { access } from "node:fs/promises";
import { basename } from "node:path";
import { parseDocument, screenshotDocument, DocumentParseError } from "../utils/document-parser.js";
import { resolveAllowedReadPathAsync } from "../utils/path-safety.js";
import { logger } from "../logger.js";

/**
 * Create document parsing tools for the Inno Agent.
 */
export function createDocumentTools(
	getAllowedReadDirs?: () => Promise<readonly string[]> | readonly string[],
): ToolDefinition[] {
	const parseDocumentTool = defineTool({
		name: "parse_document",
		label: "解析文档",
		description:
			"解析 PDF、Word、Excel、PPT 或图片文件，提取文本内容。" +
			"用户想查看文件内容、提取文本、或需要先预览再决定是否归档时调用。" +
			"支持格式：.pdf, .docx, .xlsx, .pptx, .png, .jpg, .jpeg, .gif, .webp, .tiff",
		parameters: Type.Object({
			filePath: Type.String({ description: "文件路径（绝对路径或相对于工作目录的路径）" }),
			includePageDetails: Type.Optional(
				Type.Boolean({
					description: "为 true 时返回每页的文本，默认只返回合并后的全文",
				}),
			),
			includeScreenshots: Type.Optional(
				Type.Boolean({
					description: "为 true 时返回每页的 PNG 截图（仅 PDF 支持），默认 false",
				}),
			),
		}),
		async execute(_toolCallId, params, _signal, onUpdate, ctx) {
			const typed = params as {
				filePath: string;
				includePageDetails?: boolean;
				includeScreenshots?: boolean;
			};
			const reportProgress = (text: string, phase: string): void => {
				try {
					onUpdate?.({
						content: [{ type: "text" as const, text }],
						details: { phase, filePath: typed.filePath },
					});
				} catch {
					// Progress reporting is best-effort and must never fail parsing.
				}
			};

			// The tool context is session-scoped. The process environment points at
			// the runtime's default workspace and can be different from the
			// workspace bound to the current chat session.
			const workspaceDir = ctx.cwd || process.env.INNOAGENT_BASE_WORKSPACE_DIR || process.cwd();
			const extraDirs = getAllowedReadDirs ? await getAllowedReadDirs() : [];
			const resolvedPath = await resolveAllowedReadPathAsync(typed.filePath, [workspaceDir, ...extraDirs]);
			if (!resolvedPath) {
				return {
					content: [{ type: "text" as const, text: `文件路径不在允许的工作区或附件目录内，已拒绝: ${typed.filePath}` }],
					details: { error: "path_outside_workspace", filePath: "", pageCount: 0, textLength: 0 },
				};
			}

			// Check file existence before attempting parse
			reportProgress("正在检查文件", "checking");
			try {
				await access(resolvedPath);
			} catch {
				return {
					content: [{ type: "text" as const, text: `文件不存在: ${typed.filePath}` }],
					details: { error: "file_not_found", filePath: resolvedPath, pageCount: 0, textLength: 0 },
				};
			}

			// Parse document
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

			// Build response
			const lines: string[] = [
				`文件: ${typed.filePath}`,
				`页数: ${parsed.pageCount}`,
				`文本长度: ${parsed.text.length} 字符`,
				"",
				"--- 提取文本 ---",
				parsed.text,
			];

			if (typed.includePageDetails && parsed.pages.length > 1) {
				lines.push("", "--- 逐页文本 ---");
				for (const page of parsed.pages) {
					lines.push(``, `[第 ${page.pageNumber} 页]`, page.text);
				}
			}

			const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [
				{ type: "text", text: lines.join("\n") },
			];

			// Screenshots
			if (typed.includeScreenshots) {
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
		},
	});

	return [parseDocumentTool];
}
