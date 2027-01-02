/**
 * Office document tools (Office 文档引擎工具) — LibreOffice UNO backend.
 *
 * Exposes a small, schema-on-demand surface instead of one tool per atomic
 * operation (WorkBuddy's editor_sdk ships 37/51/77+ tools; we keep the tool
 * count low and let the model pull structure on demand):
 *
 *   office_engine_status   — is the bundled/system LibreOffice usable?
 *   office_create_document — generate a NEW docx/pptx/xlsx from a
 *                            constrained intermediate form (HTML subset for
 *                            docx, a slide DSL for pptx, row arrays for
 *                            xlsx). The model never writes OOXML directly.
 *   office_open_document   — open docx/xlsx/pptx (+odt/ods/odp), returns
 *                            docId, kind and a structural outline.
 *   office_edit_document   — apply a batch of atomic ops (see OPS below),
 *                            then optionally save in place or save-as.
 *   office_render_document — render an open doc or a file to PDF (visual
 *                            render-check loop / preview asset), optionally
 *                            rasterize pages to PNG for vision inspection.
 *   office_close_document  — release the document handle.
 *
 * All file access is constrained to the active workspace via
 * the shared asynchronous contained-path resolver.
 */

import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolveContainedPathAsync } from "../utils/path-safety.js";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { arr, bool, map, num, opt, str, unknown } from "@earendil-works/pi-schema";
import { defineInnoTool, toolObj } from "../shared/define-inno-tool.js";
import { logger } from "../logger.js";
import { getOfficeEngine, type OfficeEngine } from "../office/engine-locator.js";
import { getUnoSidecar, type UnoCallResult } from "../office/uno-sidecar.js";

/** Narrow RPC contract for LibreOffice UNO calls (local sidecar or Master HostRpc proxy). */
export interface UnoCaller {
	call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<UnoCallResult<T>>;
}

const OP_VOCABULARY = [
	"doc（Word）: replace_text{find,replace,all?}、set_paragraph{index,text}、",
	"  insert_paragraph{text,style?,index?}（index 表示插到该段落之前，缺省追加到文末）、",
	"  delete_paragraph{index}、insert_table{rows:[[...]],index?}、list_paragraphs{}",
	"sheet（Excel）: list_sheets{}、get_range{sheet?,range}、set_cell{sheet?,cell,value}、",
	"  append_row{sheet?,values[]}、insert_rows{sheet?,index,count}",
	"slide（PPT）: list_slides{}、add_slide{index?,title?,body?}、",
	"  set_slide_text{slide,shape,text}、delete_slide{index}",
].join("\n");

const DOCX_HTML_CONTRACT = [
	"docx 的 HTML 契约（LibreOffice 会映射成真正的 Word 样式）：",
	"- 只使用这些标签：<h1>~<h4>（标题层级）、<p>（正文）、<ul>/<ol>/<li>（列表）、",
	"  <table>/<tr>/<th>/<td>（表格，必须带 border 属性如 <table border=\"1\">）、",
	"  <strong>/<em>、<blockquote>（引用）、<hr>（分页/分隔）。",
	"- 内联样式仅允许：color、font-size（pt）、text-align；不要写 <style> 块、",
	"  class、布局 CSS（浮动/flex/grid）——转换器会忽略或破坏版式。",
	"- 中文字体自动匹配，不需要 font-family。",
].join("\n");

const PPTX_DSL_CONTRACT = [
	"pptx 的幻灯片 DSL（16:9 画布，引擎按版式自动排版，不要手写坐标）：",
	'- {"layout":"title","title":"主标题","subtitle":"副标题"} — 封面页',
	'- {"layout":"section","title":"章节名"} — 章节分隔页（色块底）',
	'- {"layout":"bullets","title":"页标题","bullets":["要点1","要点2",...],"notes":"演讲者备注"}',
	'- {"layout":"two_column","title":"页标题","left":["左列要点"],"right":["右列要点"],"notes":"..."}',
	"- 每页要点 ≤5 条、每条 ≤30 字；accent 字段可指定主题色（#RRGGBB）。",
].join("\n");

function textResult(text: string, details?: Record<string, unknown>) {
	return {
		content: [{ type: "text" as const, text }],
		details: (details ?? {}) as Record<string, unknown>,
	};
}

function formatFailure(step: string, res: UnoCallResult): string {
	return `Office 引擎调用失败（${step}）：${res.error ?? "未知错误"}`;
}

const OFFICE_NAMESPACE = {
	name: "office",
	description: "Create, open, edit, render, and close Office documents (docx, pptx, xlsx) via LibreOffice",
} as const;
const DEFAULT_OFFICE_OUTLINE_MAX_CHARS = 24_000;
const HARD_MAX_OFFICE_OUTLINE_CHARS = 80_000;
const MAX_OPEN_OFFICE_HANDLES = 32;
const OFFICE_HANDLE_IDLE_TTL_MS = 30 * 60 * 1000;

export function createOfficeTools(getWorkspaceDir: () => Promise<string> | string, unoCaller?: UnoCaller): ToolDefinition[] {
	const getUno = (): UnoCaller => unoCaller ?? getUnoSidecar();
	async function resolveWorkspacePath(filePath: string): Promise<{ path: string } | { error: string }> {
		const resolvedPath = filePath.trim() ? await resolveContainedPathAsync(await getWorkspaceDir(), filePath) : null;
		if (!resolvedPath) return { error: `路径不在当前工作区内，已拒绝：${filePath}。请使用当前工作区内的路径。` };
		return { path: resolvedPath };
	}

	// The process-wide sidecar is shared across sessions. A docId alone must
	// never authorize edits/close after a session or workspace switch.
	const owned = new Map<string, { workspace: string; path: string; lastUsedAt: number }>();
	async function pruneOwnedHandles(sidecar: UnoCaller): Promise<void> {
		const now = Date.now();
		for (const [id, entry] of [...owned.entries()]) {
			if (now - entry.lastUsedAt > OFFICE_HANDLE_IDLE_TTL_MS) {
				owned.delete(id);
				await sidecar.call("close", { docId: id }).catch(() => undefined);
			}
		}
		while (owned.size >= MAX_OPEN_OFFICE_HANDLES) {
			const oldestId = owned.keys().next().value;
			if (!oldestId) break;
			owned.delete(oldestId);
			await sidecar.call("close", { docId: oldestId }).catch(() => undefined);
		}
	}
	async function checkHandle(docId: string): Promise<boolean> {
		const entry = owned.get(docId);
		const valid = !!entry && entry.workspace === (await getWorkspaceDir())
			&& !!(await resolveContainedPathAsync(entry.workspace, entry.path));
		if (valid && entry) {
			owned.delete(docId);
			entry.lastUsedAt = Date.now();
			owned.set(docId, entry);
		}
		return valid;
	}
	function handleRejected() {
		return textResult("文档句柄不属于当前会话/工作区，请在当前工作区重新打开文档。", { error: "handle_rejected" });
	}

	const engineStatus = defineInnoTool({
		name: "office_engine_status",
		label: "Office 引擎状态",
		exposure: "deferred",
		namespace: OFFICE_NAMESPACE,
		annotations: { readOnly: true, idempotent: true },
		description:
			"检查 LibreOffice 文档引擎是否可用（随包内置或系统安装），返回版本与来源。" +
			"在处理 Word/Excel/PPT 文档前可先调用以确认能力；不可用时会给出安装指引。",
		parameters: toolObj({}),
		async execute() {
			let engine: OfficeEngine;
			try {
				engine = await getOfficeEngine();
			} catch (err) {
				const code = err instanceof Error ? err.message : String(err);
				if (code === "WORD_ENGINE_INCOMPATIBLE") {
					return textResult(
						"检测到 LibreOffice 26.8.0，该版本存在中文行距回归（tdf#171275，26.8.1 修复），" +
						"文档引擎拒绝使用。请升级 LibreOffice 至 26.8.1 或更高版本后重试。",
						{ available: false, reason: "engine_incompatible" },
					);
				}
				return textResult(
					"未找到 LibreOffice 引擎。桌面安装包已内置；当前环境请安装 LibreOffice" +
					"（macOS: brew install --cask libreoffice，Ubuntu: apt-get install libreoffice）" +
					"或设置 INNO_LIBREOFFICE_PATH 指向 soffice。",
					{ available: false },
				);
			}
			return textResult(
				`LibreOffice 可用：${engine.version ?? "版本未知"}（路径：${engine.path}）`,
				{ available: true, sofficePath: engine.path, version: engine.version },
			);
		},
	});

	const createDocument = defineInnoTool({
		name: "office_create_document",
		label: "生成 Office 文档",
		exposure: "deferred",
		namespace: OFFICE_NAMESPACE,
		annotations: { readOnly: false, idempotent: true, destructive: true },
		description:
			"从零生成一份新的 Word/PPT/Excel 文档到工作区。模型只写受限中间格式，OOXML 由引擎生成：\n" +
			DOCX_HTML_CONTRACT + "\n" + PPTX_DSL_CONTRACT + "\n" +
			'xlsx：sheets 数组 [{"name":"表名","rows":[[首行表头...],[数据行...]]}]，首行自动加粗。\n' +
			"生成后用 office_render_document 的默认 check 模式检查排版，临时图片不落入工作区；完成后只交付目标文档卡片。",
		parameters: toolObj({
			path: str({ description: "目标文件（工作区内，扩展名决定类型：.docx/.pptx/.xlsx/.odt/.odp/.ods）" }),
			html: opt(str({ description: "docx：完整 HTML 文档（受限标签集）" })),
			slides: opt(arr(map(unknown()), {
				description: "pptx：幻灯片 DSL 数组",
			})),
			accent: opt(str({ description: "pptx：主题色 #RRGGBB（默认 #2563EB）" })),
			sheets: opt(arr(map(unknown()), {
				description: "xlsx：[{name, rows}]",
			})),
		}),
		async execute(_toolCallId, params) {
			const { path: rawPath, html, slides, accent, sheets } = params;
			const resolved = await resolveWorkspacePath(String(rawPath ?? ""));
			if ("error" in resolved) return textResult(resolved.error, { error: "path_rejected" });
			const ext = /\.([a-z]+)$/i.exec(resolved.path)?.[1]?.toLowerCase() ?? "";
			let spec: Record<string, unknown>;
			if (ext === "docx" || ext === "odt") {
				if (!html?.trim()) {
					return textResult("生成 docx 需要 html 参数（受限 HTML 文档）。", { error: "missing_html" });
				}
				spec = { html };
			} else if (ext === "pptx" || ext === "odp") {
				if (!Array.isArray(slides) || slides.length === 0) {
					return textResult("生成 pptx 需要 slides 参数（幻灯片 DSL 数组）。", { error: "missing_slides" });
				}
				spec = { slides, ...(accent ? { accent } : {}) };
			} else if (ext === "xlsx" || ext === "ods") {
				if (!Array.isArray(sheets) || sheets.length === 0) {
					return textResult("生成 xlsx 需要 sheets 参数（[{name, rows}]）。", { error: "missing_sheets" });
				}
				spec = { sheets };
			} else {
				return textResult(`不支持的目标格式 .${ext}（支持 docx/pptx/xlsx/odt/odp/ods）。`, { error: "bad_ext" });
			}
			const sidecar = getUno();
			const created = await sidecar.call<{ created: string; kind: string }>(
				"create", { path: resolved.path, spec });
			if (!created.ok) return textResult(formatFailure("create", created), { error: created.error });
			logger.info({ kind: created.result!.kind }, "office_create_document: created");
			return textResult(
				`已生成 ${created.result!.kind} 文档：${rawPath}。`,
				{ created: created.result!.created, kind: created.result!.kind },
			);
		},
	});

	const openDocument = defineInnoTool({
		name: "office_open_document",
		label: "打开 Office 文档",
		exposure: "deferred",
		namespace: OFFICE_NAMESPACE,
		annotations: { readOnly: true, idempotent: false },
		description:
			"用 LibreOffice 引擎打开工作区内的 docx/xlsx/pptx（也支持 odt/ods/odp）文档，" +
			"返回 docId、文档类型和结构大纲（段落列表 / 工作表列表 / 幻灯片列表）。" +
			"之后用 office_edit_document 基于 docId 做原子编辑，用 office_close_document 关闭。",
		parameters: toolObj({
			path: str({ description: "工作区内文档路径（相对或绝对）" }),
			readOnly: opt(bool({ description: "只读打开（默认 false）" })),
			maxOutlineChars: opt(num({
				description: `大纲 JSON 文本字符上限（默认 ${DEFAULT_OFFICE_OUTLINE_MAX_CHARS}，上限 ${HARD_MAX_OFFICE_OUTLINE_CHARS}）`,
			})),
		}),
		async execute(_toolCallId, params) {
			const { path: rawPath, readOnly, maxOutlineChars } = params;
			const resolved = await resolveWorkspacePath(String(rawPath ?? ""));
			if ("error" in resolved) return textResult(resolved.error, { error: "path_rejected" });
			const sidecar = getUno();
			const workspace = await getWorkspaceDir();
			const opened = await sidecar.call<{ docId: string; kind: string; path: string }>(
				"open", { path: resolved.path, readOnly: readOnly === true });
			if (!opened.ok) return textResult(formatFailure("open", opened), { error: opened.error });
			const outline = await sidecar.call("inspect", { docId: opened.result!.docId });
			if (!outline.ok) {
				await sidecar.call("close", { docId: opened.result!.docId });
				return textResult(formatFailure("inspect", outline), { error: outline.error });
			}
			const { docId, kind } = opened.result!;
			await pruneOwnedHandles(sidecar);
			owned.set(docId, { workspace, path: resolved.path, lastUsedAt: Date.now() });
			logger.info({ docId, kind }, "office_open_document: opened");
			const outlineJson = JSON.stringify(outline.result, null, 2);
			const cap = maxOutlineChars && Number.isFinite(maxOutlineChars)
				? Math.min(Math.max(1_000, Math.floor(maxOutlineChars)), HARD_MAX_OFFICE_OUTLINE_CHARS)
				: DEFAULT_OFFICE_OUTLINE_MAX_CHARS;
			const outlineTruncated = outlineJson.length > cap;
			const displayedOutline = outlineTruncated
				? `${outlineJson.slice(0, cap)}\n\n[大纲已截断：原始 ${outlineJson.length} 字符，已保留前 ${cap} 字符；如需定向查看请用 office_edit_document 的 list_paragraphs/list_sheets/get_range/list_slides]`
				: outlineJson;
			return textResult(
				`已打开 ${kind} 文档（docId: ${docId}）。结构大纲：\n` + displayedOutline,
				{
					docId,
					kind,
					outline: outlineTruncated
						? { truncated: true, preview: outlineJson.slice(0, cap), totalChars: outlineJson.length }
						: outline.result,
					...(outlineTruncated ? { outlineTruncated: true, totalOutlineChars: outlineJson.length } : {}),
				},
			);
		},
	});

	const editDocument = defineInnoTool({
		name: "office_edit_document",
		label: "编辑 Office 文档",
		exposure: "deferred",
		namespace: OFFICE_NAMESPACE,
		annotations: { readOnly: false, idempotent: false, destructive: true },
		description:
			"对已打开的文档执行一批原子编辑操作（按顺序执行，单个失败不中断后续），" +
			"可选择保存。先用 office_open_document 拿到 docId 和结构大纲再编辑；" +
			"编辑前先根据大纲定位索引（段落/单元格/幻灯片），插入较多时分批执行并重新 inspect。\n" +
			"支持的操作：\n" + OP_VOCABULARY,
		parameters: toolObj({
			docId: str({ description: "office_open_document 返回的 docId" }),
			ops: arr(map(unknown()), {
				description: "原子操作列表，如 [{\"op\":\"replace_text\",\"find\":\"旧\",\"replace\":\"新\"}]",
			}),
			save: opt(bool({ description: "编辑后保存到原文件（默认 false）" })),
			saveAs: opt(str({ description: "另存为工作区内路径（优先于 save）" })),
		}),
		async execute(_toolCallId, params) {
			const { docId, ops, save, saveAs } = params;
			if (!docId) return textResult("缺少 docId。", { error: "missing_doc_id" });
			if (!(await checkHandle(docId))) return handleRejected();
			if (!Array.isArray(ops) || ops.length === 0) {
				return textResult("ops 为空：至少需要一个原子操作。", { error: "empty_ops" });
			}
			if (ops.length > 100) {
				return textResult("单次最多 100 个操作，请分批提交。", { error: "too_many_ops" });
			}
			// Validate save-as before applying any edit, so rejection is side-effect free.
			let target: string | undefined;
			if (saveAs) {
				const resolved = await resolveWorkspacePath(saveAs);
				if ("error" in resolved) return textResult(resolved.error, { error: "path_rejected" });
				target = resolved.path;
			}
			const sidecar = getUno();
			const edited = await sidecar.call<{ results: { op: string; ok: boolean; error?: string }[] }>(
				"exec", { docId, ops });
			if (!edited.ok) return textResult(formatFailure("exec", edited), { error: edited.error });

			const results = edited.result!.results;
			const failed = results.filter((r) => !r.ok);

			let saveNote = "";
			if (failed.length === 0 && (save === true || saveAs)) {
				const saved = await sidecar.call("save", target ? { docId, path: target } : { docId });
				if (saved.ok && target) owned.get(docId)!.path = target;
				saveNote = saved.ok
					? `\n已保存：${(saved.result as { saved: string }).saved}`
					: `\n保存失败：${saved.error}`;
			} else if (failed.length > 0 && (save === true || saveAs)) {
				saveNote = "\n存在失败操作，已跳过保存（修正后可再次保存）。";
			}

			const lines = results.map((r, i) =>
				r.ok ? `✓ #${i + 1} ${r.op}` : `✗ #${i + 1} ${r.op}：${r.error}`);
			return textResult(
				`执行 ${results.length} 个操作，成功 ${results.length - failed.length}，失败 ${failed.length}：\n` +
				lines.join("\n") + saveNote,
				{ results, saved: saveNote.includes("已保存") },
			);
		},
	});

	const renderDocument = defineInnoTool({
		name: "office_render_document",
		label: "渲染 Office 文档",
		exposure: "deferred",
		namespace: OFFICE_NAMESPACE,
		annotations: { readOnly: false, idempotent: true },
		description:
			"生成或编辑 Office 文档后检查排版。默认 mode=check：在系统临时目录渲染，直接返回页面图片供模型检查，" +
			"返回后自动清理 PDF/PNG，不在工作区留下预览文件，也无需 read。按 nextPage 分批检查到末页。" +
			"只有用户明确要求导出 PDF 或页面图片文件时才用 mode=export，将文件保存到工作区。",
		parameters: toolObj({
			path: str({ description: "工作区内文档路径（相对或绝对）" }),
			mode: opt(StringEnum(["check", "export"] as const, { description: "默认 check 临时排版检查；export 显式导出文件" })),
			format: opt(StringEnum(["pdf", "png"] as const, {
				description: "export 模式的输出格式，默认 pdf；check 模式始终返回页面图片",
			})),
			maxPages: opt(num({ description: "每批最多渲染页数，默认 5，上限 20" })),
			startPage: opt(num({ description: "起始页码，从 1 开始；按返回的 nextPage 继续检查" })),
			outDir: opt(str({ description: "仅 export 模式使用，工作区内输出目录，默认工作区根目录" })),
		}),
		async execute(_toolCallId, params) {
			const { path: rawPath, mode, format, maxPages, startPage, outDir } = params;
			const resolved = await resolveWorkspacePath(String(rawPath ?? ""));
			if ("error" in resolved) return textResult(resolved.error, { error: "path_rejected" });
			const checking = mode !== "export";
			let temporaryDir: string | undefined;
			try {
				let outputDir: string;
				if (checking) {
					// Watching workspace renders used to open both DOCX and PDF tabs.
					// Keep check assets outside the workspace and return images inline
					// so they can be deleted before the tool response is delivered.
					const prefix = await resolveContainedPathAsync(tmpdir(), "inno-office-check-");
					if (!prefix) throw new Error("无法创建排版检查临时目录");
					outputDir = temporaryDir = await mkdtemp(prefix);
				} else {
					const dir = await resolveWorkspacePath(outDir?.trim() || ".");
					if ("error" in dir) return textResult(dir.error, { error: "path_rejected" });
					outputDir = dir.path;
					await mkdir(outputDir, { recursive: true });
				}
				if (!checking && format === "png") {
					const prefix = await resolveContainedPathAsync(tmpdir(), "inno-office-check-");
					if (!prefix) throw new Error("无法创建页面转换临时目录");
					temporaryDir = await mkdtemp(prefix);
				}
				const converted = await getUno().call<{ output: string }>(
					"convert", { path: resolved.path, to: "pdf", outDir: temporaryDir ?? outputDir });
				if (!converted.ok) return textResult(formatFailure("convert", converted), { error: converted.error });
				const pdfPath = await resolveContainedPathAsync(temporaryDir ?? outputDir, converted.result!.output);
				if (!pdfPath) throw new Error("渲染 PDF 超出输出目录");
				if (!checking && format !== "png") return textResult(`已导出 PDF：${pdfPath}`, { output: pdfPath });
				const { renderPdfToPngs } = await import("../office/pdf-render.js");
				const firstPage = startPage && Number.isFinite(startPage) ? Math.max(1, Math.floor(startPage)) : 1;
				const { paths: pngs, totalPages } = await renderPdfToPngs(pdfPath, outputDir, {
					maxPages: maxPages && Number.isFinite(maxPages) ? Math.min(Math.max(1, Math.floor(maxPages)), 20) : 5,
					startPage: firstPage,
				});
				const nextPage = firstPage + pngs.length <= totalPages ? firstPage + pngs.length : undefined;
				if (!checking) return textResult(`已导出页面图片：\n${pngs.join("\n")}`, { pages: pngs, totalPages, nextPage });
				const images = await Promise.all(pngs.map(async (path) => {
					const contained = await resolveContainedPathAsync(outputDir, path);
					if (!contained) throw new Error("排版检查图片超出临时目录");
					return { type: "image" as const, data: (await readFile(contained)).toString("base64"), mimeType: "image/png" };
				}));
				return {
					content: [{ type: "text" as const, text: `文档共 ${totalPages} 页，本批返回 ${images.length} 页（从第 ${firstPage} 页开始）。请检查排版，发现问题后修正并复检。${nextPage ? `继续用 startPage=${nextPage} 检查后续页面。` : ""}临时预览文件已清理，不要另存或交付这些检查图片。` }, ...images],
					details: { mode: "check", totalPages, startPage: firstPage, renderedPages: images.length, nextPage },
				};
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				return textResult(`文档${checking ? "排版检查" : "导出"}失败：${msg}`, { error: msg });
			} finally {
				if (temporaryDir) await rm(temporaryDir, { recursive: true, force: true });
			}
		},
	});

	const closeDocument = defineInnoTool({
		name: "office_close_document",
		label: "关闭 Office 文档",
		exposure: "deferred",
		namespace: OFFICE_NAMESPACE,
		annotations: { readOnly: false, idempotent: true },
		description:
			"关闭 office_open_document 打开的文档句柄，释放 LibreOffice 内存。" +
			"编辑任务结束后调用；未保存的修改会丢失（需要保存请用 office_edit_document 的 save/saveAs）。",
		parameters: toolObj({
			docId: str({ description: "要关闭的 docId" }),
		}),
		async execute(_toolCallId, params) {
			const { docId } = params;
			if (!docId) return textResult("缺少 docId。", { error: "missing_doc_id" });
			if (!(await checkHandle(docId))) return handleRejected();
			const sidecar = getUno();
			const closed = await sidecar.call("close", { docId });
			if (!closed.ok) return textResult(formatFailure("close", closed), { error: closed.error });
			owned.delete(docId);
			return textResult(`已关闭文档 ${docId}。`, { closed: docId });
		},
	});

	return [engineStatus, createDocument, openDocument, editDocument, renderDocument, closeDocument];
}
