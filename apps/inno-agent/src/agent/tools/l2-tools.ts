import { StringEnum } from "@earendil-works/pi-ai";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { arr, bool, opt, str } from "@earendil-works/pi-schema";
import { randomUUID, createHash } from "node:crypto";
import { basename, join, resolve } from "node:path";
import { unlinkSync } from "node:fs";
import { defineInnoTool, toolObj } from "../../shared/define-inno-tool.js";

import type { ManifestEntry, RawSourceType } from "../../memory/l2/types.js";
import { saveRaw, saveRawFile } from "../../memory/l2/raw-store.js";
import { convertToExtracted } from "../../memory/l2/source-converter.js";
import {
	readManifestAsync,
	upsertManifestAsync,
	upsertManifestUnlockedAsync,
	withManifestLockAsync,
} from "../../memory/l2/manifest-store.js";
import {
	createSourcePage,
	resolveSourcePage,
	updateIndexAfterIngestAsync,
	appendLogAsync,
	appendDeterministicIngestLogAsync,
	readMaintenanceContext,
} from "../../memory/l2/wiki-maintainer.js";
import { queryWikiHybridDetailed } from "../../memory/l2/wiki-query.js";
import { summarizeContent } from "../../memory/l2/summarizer.js";
import { snapshotWikiPageVersions } from "../../memory/l2/wiki-page-store.js";
import { generateRichWikiPages } from "../../memory/l2/wiki-generator.js";
import { maintainLinkedWikiPages } from "../../memory/l2/wiki-linker.js";
import { fileExists, readText } from "../../storage/file-store.js";
import { parseDocument, DocumentParseError } from "../../utils/document-parser.js";
import { resolveAllowedReadPathAsync } from "../../utils/path-safety.js";
import { getL2Memory, type L2Memory } from "../../memory/l2/l2-memory.js";
import { formatL2LintReport, runL2Lint } from "../../memory/l2/l2-lint.js";
import { createPiLlmCompleter } from "../pi-llm-completer.js";
import { logger } from "../../logger.js";

// PI may dispatch several archive tool calls from one turn concurrently.
const archiveQueueTails = new Map<string, Promise<void>>();

function enqueueArchive<T>(l2DataDir: string, task: () => Promise<T>): Promise<T> {
	const queueKey = resolve(l2DataDir);
	const previous = archiveQueueTails.get(queueKey) ?? Promise.resolve();
	const run = previous.then(task, task);
	const tail = run.then(
		() => undefined,
		() => undefined,
	);
	archiveQueueTails.set(queueKey, tail);

	return run.finally(() => {
		if (archiveQueueTails.get(queueKey) === tail) archiveQueueTails.delete(queueKey);
	});
}

function throwIfAborted(signal?: AbortSignal): void {
	if (!signal?.aborted) return;
	throw signal.reason instanceof Error ? signal.reason : new Error("L2 archive cancelled");
}

function uniquePaths(paths: string[]): string[] {
	return [...new Set(paths.filter(Boolean))];
}

/**
 * Minimal write surface used by `l2_archive` to keep the L2 retrieval index in
 * sync. In worker-pool mode, Workers inject a HostRpc proxy so Master remains
 * the sole writer of `index.db` (preventing cross-process `SQLITE_BUSY` stalls).
 */
export interface L2IndexWriter {
	indexPageByPath(wikiPath: string): Promise<void>;
	reconcile(): Promise<boolean>;
}

/**
 * Create L2 Wiki memory tools for the Inno Agent.
 * When `isEnabled` is provided and returns false, the archive/query tools
 * short-circuit to a disabled notice without touching the knowledge base.
 * `l2Memory` keeps the retrieval index in sync; defaults to the per-dir
 * singleton so callers that don't pass one still get index maintenance.
 * `getActiveWorkspaceDir` resolves relative file paths for the current
 * session; server callers must keep this dynamic because sessions can switch
 * workspaces without recreating the extension.
 * `indexWriter` overrides index mutations (e.g. Master HostRpc proxy in workers)
 * while `l2Memory` continues to serve read-only retrieval queries.
 */
export function createL2Tools(
	l2DataDir: string,
	isEnabled?: () => boolean,
	l2Memory: Pick<L2Memory, "dataDir" | "search"> & L2IndexWriter = getL2Memory(l2DataDir),
	getActiveWorkspaceDir?: () => Promise<string> | string,
	getAllowedReadDirs?: () => Promise<readonly string[]> | readonly string[],
	indexWriter: L2IndexWriter = l2Memory,
): ToolDefinition[] {
	const l2DisabledResult = () => ({
		content: [{ type: "text" as const, text: "L2 Wiki 知识库已在设置中关闭，当前不归档也不检索知识库内容。" }],
		details: { disabled: true },
	});

	// ---- Tool 1: l2_archive ----
	const archiveTool = defineInnoTool({
		name: "l2_archive",
		label: "归档到 L2 Wiki",
		annotations: { readOnly: false, idempotent: true },
		description:
			"将学习资料归档到 L2 Wiki 知识库。用户说「归档」「保存到知识库」「帮我记下来」或上传资料要求学习/总结时调用。" +
			"支持文本(text)、Markdown(markdown)、对话片段(conversation)、PDF(pdf)、Word 文档(word)、图片(image)。" +
			"文本类内容传 content 参数；文件类内容传 filePath 和对应 sourceType（工具会自动解析提取文本）。",
		parameters: toolObj({
			title: str({ description: "资料标题" }),
			content: opt(str({ description: "要归档的文本内容（与 filePath 二选一）" })),
			filePath: opt(str({ description: "要归档的文件路径（PDF/Word/Image），与 content 二选一" })),
			sourceIdentity: opt(str({ description: "原资料的稳定相对路径；默认从 filePath 文件名推导" })),
			folderContext: opt(str({ description: "资料所在目录的组织语义，例如 AI研究 > 论文" })),
			sourceType: StringEnum(["text", "markdown", "conversation", "pdf", "word", "image"] as const, {
				description: "资料类型：text（纯文本）、markdown、conversation（对话片段）、pdf、word、image",
			}),
			tags: opt(arr(str(), { description: "标签列表，如 ['python', 'async']" })),
			origin: opt(
				StringEnum(["user_upload", "conversation", "web", "research", "agent_inferred"] as const, {
					description: "来源类型，默认根据 sourceType 自动推断",
				}),
			),
			url: opt(str({ description: "来源 URL（网页、论文链接等）" })),
			sessionId: opt(str({ description: "关联的会话 ID" })),
			force: opt(bool({ description: "为 true 时跳过重复检查，强制归档" })),
		}),
			async execute(_toolCallId, params, signal, onUpdate, ctx) {
				if (isEnabled && !isEnabled()) return l2DisabledResult();
				const reportProgress = (text: string, phase: string): void => {
					try {
						onUpdate?.({
							content: [{ type: "text" as const, text }],
							details: { phase },
						});
					} catch {
						// Progress reporting is best-effort and must never fail archiving.
					}
				};
				reportProgress("等待归档队列", "queued");
				return enqueueArchive(l2DataDir, async () => {
				throwIfAborted(signal);
			const maintenanceContext = await readMaintenanceContext(l2DataDir);

			const sourceType = params.sourceType as RawSourceType;
			const isFileType = sourceType === "pdf" || sourceType === "word" || sourceType === "image";
			reportProgress("正在准备归档", "preparing");

			// Resolve content: either from params.content or by parsing a file
			let content: string;
			let resolvedFilePath: string | undefined;

			if (isFileType && params.filePath) {
				// File-based: parse with LiteParse
				const workspaceDir = (await getActiveWorkspaceDir?.()) || process.env.INNO_WORKSPACE_DIR || process.cwd();
				const extraDirs = getAllowedReadDirs ? await getAllowedReadDirs() : [];
				const containedPath = await resolveAllowedReadPathAsync(params.filePath, [workspaceDir, ...extraDirs]);
				if (!containedPath) {
					return {
						content: [{ type: "text" as const, text: `文件路径不在允许的工作区或附件目录内，已拒绝: ${params.filePath}` }],
						details: { error: "path_outside_workspace" },
					};
				}
				resolvedFilePath = containedPath;

				let parsed;
				try {
					reportProgress("正在解析文件", "parsing");
					parsed = await parseDocument(resolvedFilePath);
					reportProgress(`已提取 ${parsed.pageCount} 页，正在生成摘要`, "parsed");
				} catch (err) {
					logger.warn({ err, fileName: basename(resolvedFilePath) }, "l2_archive: failed to parse document");
					const msg = err instanceof DocumentParseError ? err.message : String(err);
					return {
						content: [{ type: "text" as const, text: `文件解析失败: ${msg}` }],
						details: { error: err instanceof DocumentParseError ? err.code : "parse_error" },
					};
				}

					content = parsed.text;
					throwIfAborted(signal);
			} else if (params.content) {
				// Text-based: use content directly
				content = params.content;
				reportProgress("正在准备文本内容", "prepared");
			} else {
				return {
					content: [{ type: "text" as const, text: "参数错误：必须提供 content（文本内容）或 filePath（文件路径）。" }],
					details: { error: "missing_content" },
				};
			}

				const contentHash = createHash("sha256").update(content).digest("hex").slice(0, 16);
				const promptSourceIdentity = params.sourceIdentity?.trim()
					|| (resolvedFilePath ? basename(resolvedFilePath) : params.title.trim());

				// Hold the cross-process manifest lock across hash lookup, raw/extracted
				// staging, and initial `extracted` reservation so concurrent Workers
				// archiving identical content reuse a single `l2src_*` record without
				// serializing the slower LLM summarization/wiki-generation phase.
				const reservation = await withManifestLockAsync(l2DataDir, async () => {
					const manifest = await readManifestAsync(l2DataDir);
					// Force reprocesses a stable source record; it must not manufacture a
					// second provenance identity for the same source page.
					const existing = manifest.find((item) => item.contentHash === contentHash)
						?? (params.force
							? manifest.find((item) => item.source.identity?.trim() === promptSourceIdentity)
							: undefined);
					const completedArtifactsExist = Boolean(
						existing?.rawPath
						&& fileExists(join(l2DataDir, existing.rawPath))
						&& existing.extractedPath
						&& fileExists(join(l2DataDir, existing.extractedPath))
						&& existing?.wikiPages.length
						&& existing.wikiPages.every((pagePath) => fileExists(join(l2DataDir, pagePath))),
					);
					if (!params.force && existing?.status === "indexed" && completedArtifactsExist) {
						return { kind: "duplicate" as const, existing };
					}

					const retryingSameContent = existing?.contentHash === contentHash;
					const existingRawPath = retryingSameContent && existing?.rawPath && fileExists(join(l2DataDir, existing.rawPath))
						? existing.rawPath
						: undefined;
					const rawPath = existingRawPath ?? (resolvedFilePath
						? saveRawFile(l2DataDir, params.title, resolvedFilePath, sourceType)
						: saveRaw(l2DataDir, params.title, content, sourceType, params.url));

					const id = existing?.id ?? `l2src_${randomUUID().slice(0, 8)}`;
					const tags = params.tags ?? [];

					// Convert to extracted markdown
					const existingExtractedPath = retryingSameContent && existing?.extractedPath && fileExists(join(l2DataDir, existing.extractedPath))
						? existing.extractedPath
						: undefined;
					const extractedPath = existingExtractedPath
						?? convertToExtracted(l2DataDir, params.title, content, sourceType);

					// Persist the recoverable source record before model/page work begins.
					const inferredOrigin = sourceType === "conversation" ? "conversation" : "user_upload";
					const entry: ManifestEntry = {
						...existing,
						id,
						title: params.title,
						sourceType,
						rawPath,
						extractedPath,
						wikiPages: (existing?.wikiPages ?? []).filter((pagePath) => fileExists(join(l2DataDir, pagePath))),
						tags,
						contentHash,
						status: "extracted",
						source: {
							...existing?.source,
							origin: (params.origin ?? inferredOrigin) as ManifestEntry["source"]["origin"],
							identity: promptSourceIdentity,
							...(params.url && { url: params.url }),
							...(params.sessionId && { sessionId: params.sessionId }),
						},
						createdAt: existing?.createdAt ?? new Date().toISOString(),
						updatedAt: new Date().toISOString(),
					};
					await upsertManifestUnlockedAsync(l2DataDir, entry);
					return { kind: "reserved" as const, id, rawPath, extractedPath, tags, entry };
				});

				if (reservation.kind === "duplicate") {
					const { existing } = reservation;
					reportProgress("内容已归档，正在返回结果", "completed");
					return {
						content: [
							{
								type: "text" as const,
								text:
									`该内容已归档，无需重复保存。\n\n` +
									`- ID: ${existing.id}\n` +
									`- 标题: ${existing.title}\n` +
									`- Wiki 页面: ${existing.wikiPages.join(", ") || "无"}\n\n` +
									`如需强制归档，请设置 force: true。`,
							},
						],
						details: { id: existing.id, duplicate: true },
					};
				}

				const { id, rawPath, extractedPath, tags, entry } = reservation;

				let wikiPagePath = "";
				let ingestWarnings: string[] = [];
				let reviewCount = 0;
				let linkMaintenance: {
					created: string[]; updated: string[]; unchanged: string[]; contested: string[];
					pages: string[]; sourcePageBody: string;
				};
				try {
						throwIfAborted(signal);
					const sourcePage = await resolveSourcePage(l2DataDir, entry, promptSourceIdentity);
					wikiPagePath = sourcePage.path;
					const pageVersions = await snapshotWikiPageVersions(l2DataDir, entry.wikiPages);
					pageVersions.set(wikiPagePath, sourcePage.version);
					// Create wiki source page (with LLM summary)
					const extractedContent = readText(join(l2DataDir, extractedPath));
						const wikiContext = [
							maintenanceContext.schema && `## Schema\n${maintenanceContext.schema}`,
							maintenanceContext.index && `## Existing index\n${maintenanceContext.index}`,
					].filter(Boolean).join("\n\n");
					let summaryBody = `## 摘要\n\n${extractedContent}`;
					let generationSourceContext = extractedContent;
					const analysisCheckpointPath = join(l2DataDir, "ingest-progress", `${entry.id}-${entry.contentHash}.json`);
					const completer = ctx.model ? createPiLlmCompleter(ctx.model, ctx.modelRegistry) : undefined;
					if (completer) {
						reportProgress("正在生成摘要", "summarizing");
						const summary = await summarizeContent(
							completer,
							params.title,
							extractedContent,
							wikiContext,
							{
								checkpointPath: analysisCheckpointPath,
								sourceIdentity: promptSourceIdentity,
								folderContext: params.folderContext?.trim(),
								overview: maintenanceContext.overview,
								purpose: maintenanceContext.purpose,
								schema: maintenanceContext.schema,
								index: maintenanceContext.index,
								signal,
							},
						);
						if (!summary) throw new Error(`Wiki analysis failed for ${entry.rawPath}`);
						summaryBody = summary.analysis;
						generationSourceContext = summary.sourceContext;
					}
					if (completer) reportProgress("正在生成 Wiki 页面", "generating");
					const rich = completer
						? await generateRichWikiPages(
							l2DataDir,
							entry,
							summaryBody,
							generationSourceContext,
							{
								pageVersions,
								sourcePagePath: wikiPagePath,
								schema: maintenanceContext.schema,
								purpose: maintenanceContext.purpose,
								index: maintenanceContext.index,
								overview: maintenanceContext.overview,
								sourceIdentity: promptSourceIdentity,
							},
							completer,
							signal,
						)
						: null;
					if (completer && !rich) {
						throw new Error(`Rich wiki generation failed for ${entry.rawPath}`);
					}
					if (rich) {
						ingestWarnings = rich.warnings;
						reviewCount = rich.reviews;
					}
					reportProgress("正在保存 Wiki 页面", "writing");
					linkMaintenance = rich
						? {
							created: rich.created,
							updated: rich.updated,
							unchanged: [],
							contested: [],
							pages: rich.pages.filter((page) => page !== wikiPagePath),
							sourcePageBody: summaryBody,
						}
						: await maintainLinkedWikiPages(
							l2DataDir,
							entry,
							wikiPagePath,
							summaryBody,
							completer,
						);
					if (!rich) {
						await createSourcePage(l2DataDir, entry, linkMaintenance.sourcePageBody, extractedPath, promptSourceIdentity, sourcePage.version, wikiPagePath);
					}
						throwIfAborted(signal);
						entry.wikiPages = uniquePaths([
							...entry.wikiPages,
							...(rich ? rich.pages : [wikiPagePath, ...linkMaintenance.pages]),
						]);

					// Write index/log metadata before the completeness gate.
					// Their persistence failures are warnings, never a reason to retry
					// otherwise-complete generated pages.
					if (!rich) {
						try {
							await appendLogAsync(
								l2DataDir,
								"ingest",
								params.title,
								[
									`- ID: ${id}`,
									`- 类型: ${sourceType}`,
									`- 原始文件: ${rawPath}`,
									`- 提取文本: ${extractedPath}`,
									`- Source 页面: ${wikiPagePath}`,
									`- concepts/entities: 新建 ${linkMaintenance.created.length}, 更新 ${linkMaintenance.updated.length}, 不变 ${linkMaintenance.unchanged.length}, 争议 ${linkMaintenance.contested.length}`,
									`- 维护前上下文: schema ${maintenanceContext.schema.length} chars, index ${maintenanceContext.index.length} chars, recent log ${maintenanceContext.recentLog.length} chars`,
								].join("\n"),
							);
						} catch (err) {
							logger.warn({ err, source: params.title }, "l2_archive: failed to append ingest log");
						}
				}
				reportProgress("正在更新 Wiki 索引", "indexing");
				try {
					await updateIndexAfterIngestAsync(l2DataDir, entry.wikiPages);
				} catch (err) {
					logger.warn({ err, source: params.title }, "l2_archive: deterministic index update failed");
				}
				if (rich && !rich.aggregateWrites?.some((path) => path.replaceAll("\\", "/").toLowerCase() === "wiki/log.md")) {
					try {
						await appendDeterministicIngestLogAsync(l2DataDir, promptSourceIdentity);
					} catch (err) {
						const warning = `Deterministic log update failed: ${err instanceof Error ? err.message : String(err)}`;
						ingestWarnings.push(warning);
						logger.warn({ err, source: params.title }, "l2_archive: deterministic log update failed");
					}
				}

					if (rich && (rich.hardFailures.length > 0 || rich.unrecoveredTruncatedPaths.length > 0)) {
						const reasons = [
							rich.hardFailures.length > 0 ? `${rich.hardFailures.length} wiki file write failure(s)` : "",
							rich.unrecoveredTruncatedPaths.length > 0
								? `${rich.unrecoveredTruncatedPaths.length} truncated FILE block(s) could not be repaired: ${rich.unrecoveredTruncatedPaths.join(", ")}`
								: "",
						].filter(Boolean);
						throw new Error(`Ingest incomplete: ${reasons.join("; ")}`);
					}

					entry.status = "indexed";
					entry.updatedAt = new Date().toISOString();
					await upsertManifestAsync(l2DataDir, entry);

					// Retrieval is downstream of the same completeness gate as
					// The reference flow does not index partial writes. A
					// single retrieval-index failure is non-critical after the page
				// set has passed completeness and must not make the source retry.
				reportProgress("正在同步检索索引", "retrieving");
					let retrievalIndexFailed = false;
						for (const wikiPath of entry.wikiPages) {
							try {
								await indexWriter.indexPageByPath(wikiPath);
							} catch (err) {
								retrievalIndexFailed = true;
								logger.warn({ err, wikiPath, source: params.title }, "l2_archive: retrieval index update failed");
							}
						}
						if (retrievalIndexFailed) {
							const reconciled = typeof indexWriter.reconcile === "function" && await indexWriter.reconcile();
							if (!reconciled) logger.warn({ source: params.title }, "l2_archive: retrieval index remains out of sync");
						}
					try {
						if (fileExists(analysisCheckpointPath)) unlinkSync(analysisCheckpointPath);
					} catch (err) {
						logger.warn({ err, analysisCheckpointPath }, "l2_archive: failed to clear completed ingest checkpoint");
					}

				} catch (err) {
					entry.status = "error";
					entry.updatedAt = new Date().toISOString();
					await upsertManifestAsync(l2DataDir, entry);
					throw err;
					}

				reportProgress("归档完成", "completed");
				return {
					content: [
						{
							type: "text" as const,
							text:
								`资料已归档到 L2 Wiki。\n\n` +
								`- ID: ${id}\n` +
								`- 标题: ${params.title}\n` +
								`- 原始文件: ${rawPath}\n` +
								`- Wiki 页面: ${wikiPagePath}\n` +
								`- 自动维护: 新建 ${linkMaintenance.created.length} 个概念/实体页，更新 ${linkMaintenance.updated.length} 个\n` +
								`- 标签: ${tags.join(", ") || "无"}\n\n` +
								`Wiki 索引已更新。` +
								(reviewCount > 0 ? `\n- 待审阅事项: ${reviewCount} 个` : "") +
								(ingestWarnings.length > 0
									? `\n\n归档完成，但有 ${ingestWarnings.length} 条警告：\n${ingestWarnings.map((warning) => `- ${warning}`).join("\n")}`
									: ""),
						},
					],
					details: {
						id,
						rawPath,
						wikiPagePath,
						linkedPages: linkMaintenance.pages,
						reviewCount,
						warnings: ingestWarnings,
					},
				};
			});
		},
	});

	// ---- Tool 2: l2_query ----
	const queryTool = defineInnoTool({
		name: "l2_query",
		label: "查询 L2 Wiki",
		annotations: { readOnly: true, idempotent: true },
		description:
			"查询 L2 Wiki 知识库。当需要回答与已归档学习资料相关的问题时调用。" +
			"先读取索引，再定位和读取相关页面，综合回答。" +
			"参数 query 可省略或留空字符串，此时返回 Wiki 索引概览（用于查看有哪些内容）。",
		parameters: toolObj({
			query: opt(
				str({
					default: "",
					description:
						"查询关键词或问题，如「Python async」「上次读的论文」。留空或省略则返回 Wiki 索引概览。",
				}),
			),
		}),
		async execute(_toolCallId, params) {
			if (isEnabled && !isEnabled()) return l2DisabledResult();
			const query = params.query ?? "";
			const result = await queryWikiHybridDetailed(l2Memory, query);
			return {
				content: [{ type: "text" as const, text: result.text }],
				details: { disabled: false, mode: result.mode, hits: result.hits },
			};
		},
	});

	// ---- Tool 3: l2_lint ----
	const lintTool = defineInnoTool({
		name: "l2_lint",
		label: "检查 L2 Wiki",
		exposure: "deferred",
		namespace: { name: "wiki_maintenance", description: "L2 Wiki knowledge base diagnostics and linting" },
		annotations: { readOnly: true, idempotent: true },
		description: "只读检查 L2 Wiki 的 frontmatter、双链、来源追溯、manifest 和 index 一致性。不会修改或自动修复文件。",
		parameters: toolObj({}),
		async execute() {
			if (isEnabled && !isEnabled()) return l2DisabledResult();
			const report = runL2Lint(l2DataDir);
			return {
				content: [{ type: "text" as const, text: formatL2LintReport(report) }],
				details: { disabled: false, ...report },
			};
		},
	});

	return [archiveTool, queryTool, lintTool];
}
