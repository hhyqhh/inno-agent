import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, Download, FileCode2, PanelLeftClose, PanelLeftOpen, Sparkles, X } from "lucide-react";
import { triggerDownload } from "../../api/workspace.js";
import { workspaceStore, type StreamingWorkspacePreview } from "../../stores/workspace-store.js";
import { reconcileWorkspaceAfterTabRemoved } from "../../stores/workspace-surface.js";
import type { WorkspaceFileDetail } from "../../types/workspace.js";
import { normalizeMarkdownMath } from "../../utils/markdown-math.js";
import { LazyCodeEditor } from "../LazyCodeEditor.js";
import { LazyMarkdownEditor } from "../LazyMarkdownEditor.js";
import { Button, IconButton } from "../ui/index.js";
import { formatSize, isCsvName, langFromName, officeFormatFromName, parseDelimited } from "./workspace-file-utils.js";

const PptxPreview = lazy(() => import("../office/PptxPreview.js"));
const DocxPreview = lazy(() => import("../office/DocxPreview.js"));
const XlsxPreview = lazy(() => import("../office/XlsxPreview.js"));
const PdfPreview = lazy(() => import("../office/PdfPreview.js"));

const MAX_STREAMING_MARKDOWN_FORMAT_CHARS = 160_000;
const PLAIN_STREAMING_INTERVAL_MS = 100;

function streamingPreviewInterval(contentLength: number, isMarkdown: boolean): number {
	if (!isMarkdown) return PLAIN_STREAMING_INTERVAL_MS;
	if (contentLength < 40_000) return 240;
	if (contentLength < 100_000) return 420;
	return 700;
}

function countLines(text: string): number {
	if (!text) return 0;
	let count = 1;
	for (let i = 0; i < text.length; i += 1) {
		const code = text.charCodeAt(i);
		if (code === 10) {
			count += 1;
		} else if (code === 13) {
			count += 1;
			if (text.charCodeAt(i + 1) === 10) i += 1;
		}
	}
	return count;
}

function useStreamingPreviewSnapshot(content: string, enabled: boolean, isMarkdown: boolean): string {
	const [snapshot, setSnapshot] = useState(content);
	const latestContentRef = useRef(content);
	const timerRef = useRef<number | null>(null);
	const lastSnapshotAtRef = useRef(0);
	latestContentRef.current = content;

	useEffect(() => {
		if (!enabled) {
			if (timerRef.current !== null) window.clearTimeout(timerRef.current);
			timerRef.current = null;
			lastSnapshotAtRef.current = 0;
			return;
		}
		if (timerRef.current !== null) return;

		const elapsed = performance.now() - lastSnapshotAtRef.current;
		const delay = Math.max(0, streamingPreviewInterval(content.length, isMarkdown) - elapsed);
		timerRef.current = window.setTimeout(() => {
			timerRef.current = null;
			lastSnapshotAtRef.current = performance.now();
			const next = latestContentRef.current;
			setSnapshot((current) => current === next ? current : next);
		}, delay);
	}, [content, enabled, isMarkdown]);

	useEffect(() => () => {
		if (timerRef.current !== null) window.clearTimeout(timerRef.current);
		timerRef.current = null;
	}, []);

	return enabled ? snapshot : content;
}

const MarkdownStreamSnapshot = memo(function MarkdownStreamSnapshot({ content, showCursor }: { content: string; showCursor: boolean }) {
	const normalizedContent = useMemo(() => normalizeMarkdownMath(content), [content]);
	return (
		<div className="px-4 py-3 text-[length:var(--inno-font-size-caption)] leading-relaxed text-[var(--inno-text)] [overflow-wrap:anywhere]">
			<markdown-artifact content={normalizedContent} />
			{showCursor ? <span className="inno-stream-cursor" aria-hidden="true" /> : null}
		</div>
	);
});

export function CsvPreview({ name, content }: { name: string; content: string }) {
	const { t } = useTranslation();
	const rows = useMemo(() => {
		const delimiter = name.toLowerCase().endsWith(".tsv") ? "\t" : ",";
		return parseDelimited(content, delimiter);
	}, [name, content]);

	if (!rows.length) {
		return <div className="flex h-full items-center justify-center text-sm text-[var(--inno-text-muted)]">{t("preview.emptyTable", "Empty table")}</div>;
	}
	const [header, ...body] = rows;
	return (
		<div className="h-full overflow-auto bg-[var(--inno-surface)] p-3">
			<table className="w-full border-collapse text-xs">
				<thead className="sticky top-0 z-10">
					<tr>
						{header.map((cell, i) => (
							<th key={i} className="border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-2 py-1 text-left font-semibold text-[var(--inno-text)]">
								{cell}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{body.map((r, ri) => (
						<tr key={ri} className="odd:bg-[var(--inno-surface)] even:bg-[var(--inno-surface-muted)]">
							{header.map((_, ci) => (
								<td key={ci} className="border border-[var(--inno-border)] px-2 py-1 align-top text-[var(--inno-text-muted)]">
									{r[ci] ?? ""}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
			<div className="mt-2 text-[length:var(--inno-font-size-2xs)] text-[var(--inno-text-subtle)]">{t("preview.tableRows", "{{count}} rows", { count: body.length })}</div>
		</div>
	);
}

interface OfficePreviewData {
	name: string;
	pageCount: number;
	text: string;
	pages: Array<{ pageNumber: number; text: string }>;
}

export function OfficePreview({ file }: { file: WorkspaceFileDetail }) {
	const { t } = useTranslation();
	const [data, setData] = useState<OfficePreviewData | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState("");

	useEffect(() => {
		if (!file.previewUrl) { setError(t("preview.officeUnavailable", "Preview unavailable")); setLoading(false); return; }
		let cancelled = false;
		setLoading(true);
		setError("");
		setData(null);
		fetch(file.previewUrl)
			.then(async (res) => {
				if (!res.ok) {
					const body = await res.json().catch(() => ({}));
					throw new Error((body as { error?: string }).error || res.statusText);
				}
				return res.json() as Promise<OfficePreviewData>;
			})
			.then((d) => { if (!cancelled) setData(d); })
			.catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : "Failed to parse document"); })
			.finally(() => { if (!cancelled) setLoading(false); });
		return () => { cancelled = true; };
	}, [file.previewUrl, file.path, t]);

	const downloadOriginal = useCallback(() => {
		if (file.url) triggerDownload(`${file.url}${file.url.includes("?") ? "&" : "?"}download=1`);
	}, [file.url]);

	if (loading) {
		return <div className="flex h-full items-center justify-center text-sm text-[var(--inno-text-muted)]">{t("preview.officeParsing", "Extracting document text...")}</div>;
	}
	if (error) {
		return (
			<div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-[var(--inno-text-muted)]">
				<div className="font-medium text-[var(--inno-text)]">{file.name}</div>
				<div className="text-xs text-[var(--inno-danger)]">{error}</div>
				<Button variant="secondary" size="xs" onClick={downloadOriginal}>
					<Download size={12} />
					{t("files.download", "Download")}
				</Button>
			</div>
		);
	}
	const pages = data?.pages?.length ? data.pages : (data ? [{ pageNumber: 1, text: data.text }] : []);
	return (
		<div className="workspace-scroll h-full overflow-auto bg-[var(--inno-surface-muted)] p-4">
			<div className="mb-3 flex items-center justify-between gap-2">
				<div className="text-xs text-[var(--inno-text-muted)]">
					{t("preview.officeNote", "Text extracted for preview · formatting may differ")} · {t("preview.pageCount", "{{count}} pages", { count: data?.pageCount ?? pages.length })}
				</div>
				<Button variant="secondary" size="xs" className="shrink-0" onClick={downloadOriginal}>
					<Download size={12} />
					{t("files.download", "Download")}
				</Button>
			</div>
			<div className="space-y-3">
				{pages.map((p) => (
					<div key={p.pageNumber} className="rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface)] p-4">
						{pages.length > 1 ? (
							<div className="mb-2 text-[length:var(--inno-font-size-2xs)] font-medium uppercase tracking-wide text-[var(--inno-text-subtle)]">
								{t("preview.page", "Page")} {p.pageNumber}
							</div>
						) : null}
						<pre className="whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-[var(--inno-text)]">{p.text}</pre>
					</div>
				))}
			</div>
		</div>
	);
}

export function HtmlPreview({ file }: { file: WorkspaceFileDetail }) {
	const raw = file.content ?? "";

	const guardScript = `<script>(function(){\nfunction scrollToId(id){\n  if(!id){ window.scrollTo(0,0); return; }\n  var t=document.getElementById(id)||document.getElementsByName(id)[0];\n  if(t&&t.scrollIntoView) t.scrollIntoView({behavior:"smooth",block:"start"});\n}\ndocument.addEventListener("click",function(ev){\n  var a=ev.target&&ev.target.closest&&ev.target.closest("a[href]");\n  if(!a) return;\n  var href=a.getAttribute("href");\n  if(href&&(href==="#"||href.charAt(0)==="#")){ev.preventDefault();scrollToId(href.slice(1));return;}\n  if(!href||href===""||href.toLowerCase().indexOf("javascript:")===0){ev.preventDefault();return;}\n  ev.preventDefault();\n  try{window.open(a.href,"_blank","noopener");}catch(e){}\n},true);\ndocument.addEventListener("submit",function(ev){\n  var f=ev.target;if(!f) return;ev.preventDefault();\n  try{var url=(f.action&&f.action!=="")?f.action:null;if(url) window.open(url,"_blank","noopener");}catch(e){}\n},true);\n})();<\/script>`;

	const html = /<head[^>]*>/i.test(raw)
		? raw.replace(/<head([^>]*)>/i, `<head$1>${guardScript}`)
		: `<!doctype html><html><head>${guardScript}</head><body>${raw}</body></html>`;

	// Do NOT grant allow-same-origin alongside allow-scripts on srcDoc iframes:
	// untrusted workspace HTML would inherit the app origin and could reach window.top.innoDesktop.
	return <iframe className="h-full w-full border-0 bg-[var(--inno-surface)]" sandbox="allow-scripts allow-modals allow-popups allow-popups-to-escape-sandbox" srcDoc={html} title={file.name} />;
}

export const Preview = memo(function Preview({ file, isLoading }: { file: WorkspaceFileDetail; isLoading: boolean }) {
	const { t } = useTranslation();
	if (isLoading) return <div className="flex h-full items-center justify-center text-sm text-[var(--inno-text-muted)]">{t("preview.loadingFile")}</div>;
	if (file.kind === "markdown") return <div className="workspace-scroll h-full overflow-y-auto p-5"><markdown-artifact content={normalizeMarkdownMath(file.content ?? "")} /></div>;
	if (file.kind === "html") return <HtmlPreview file={file} />;
	if (file.kind === "pdf") {
		const pdfUrl = file.url ?? "";
		if (!pdfUrl) {
			return <div className="flex h-full items-center justify-center text-sm text-[var(--inno-text-muted)]">{t("preview.docxFailed")}</div>;
		}
		const fallback = (
			<div className="flex h-full items-center justify-center text-sm text-[var(--inno-text-muted)]">
				{t("preview.loadingFile")}
			</div>
		);
		return <Suspense fallback={fallback}><PdfPreview url={pdfUrl} name={file.name} /></Suspense>;
	}
	if (file.kind === "image") {
		return (
			<div className="flex h-full items-center justify-center overflow-auto bg-[var(--inno-surface-muted)] p-4">
				<img className="max-h-full max-w-full object-contain" src={file.url ?? ""} alt={file.name} />
			</div>
		);
	}
	if (file.kind === "office") {
		const fmt = file.format ?? officeFormatFromName(file.name);
		const fallback = (
			<div className="flex h-full items-center justify-center text-sm text-[var(--inno-text-muted)]">
				{t("preview.loadingFile")}
			</div>
		);
		if (fmt === "pptx") return <Suspense fallback={fallback}><PptxPreview file={file} /></Suspense>;
		if (fmt === "doc" || fmt === "docx") return <Suspense fallback={fallback}><DocxPreview file={file} /></Suspense>;
		if (fmt === "xlsx") return <Suspense fallback={fallback}><XlsxPreview file={file} /></Suspense>;
		return <OfficePreview file={file} />;
	}
	if (file.kind === "binary") {
		return (
			<div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-[var(--inno-text-muted)]">
				<div className="text-lg font-medium text-[var(--inno-text)]">{file.name}</div>
				<div>{t("preview.binaryFile")} · {formatSize(file.size)}</div>
				<Button
					variant="secondary"
					size="xs"
					className="mt-2"
					onClick={() => workspaceStore.openAsText()}
				>
					<FileCode2 size={14} />
					{t("preview.openAsText", "Open as Text")}
				</Button>
			</div>
		);
	}
	if (isCsvName(file.name)) {
		return <CsvPreview name={file.name} content={file.content ?? ""} />;
	}
	const lang = langFromName(file.name);
	return (
		<LazyCodeEditor
			value={file.content ?? ""}
			lang={lang}
			readOnly
		/>
	);
});

export const MarkdownEditorPane = memo(function MarkdownEditorPane({ value, onChange }: { value: string; onChange: (v: string) => void }) {
	return <LazyMarkdownEditor value={value} onChange={onChange} />;
});

export const CodeEditorPane = memo(function CodeEditorPane({ value, onChange, lang }: { value: string; onChange: (v: string) => void; lang: string }) {
	return <LazyCodeEditor value={value} lang={lang} onChange={onChange} />;
});

function isStreamingMarkdownPreview(preview: StreamingWorkspacePreview): boolean {
	const name = `${preview.path ?? ""} ${preview.title}`.toLowerCase();
	return preview.language === "markdown" || name.includes(".md") || name.includes(".markdown");
}

export function StreamingPreviewPane({ preview, onToggleSidebar, sidebarOpen }: { preview: StreamingWorkspacePreview; onToggleSidebar?: () => void; sidebarOpen: boolean }) {
	const { t } = useTranslation();
	const scrollRef = useRef<HTMLDivElement>(null);
	const [copied, setCopied] = useState(false);
	const isStreaming = preview.status === "streaming";
	const isMarkdownPreview = isStreamingMarkdownPreview(preview);
	const shouldFormatMarkdown = isMarkdownPreview
		&& (!isStreaming || preview.content.length <= MAX_STREAMING_MARKDOWN_FORMAT_CHARS);
	// Throttle both markdown and plain/code streaming previews so rapid SSE chunks
	// do not re-count lines and force scrollHeight layout on every single token.
	const visibleContent = useStreamingPreviewSnapshot(
		preview.content,
		isStreaming,
		shouldFormatMarkdown,
	);
	const lineCount = useMemo(() => countLines(visibleContent), [visibleContent]);
	const statusLabel = isStreaming
		? preview.stage ?? t("preview.streamingGenerating", "正在生成")
		: preview.status === "error"
			? t("preview.streamingError", "生成中断")
			: t("preview.streamingDone", "生成完成");

	useEffect(() => {
		if (!isStreaming) return;
		const el = scrollRef.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [visibleContent, isStreaming]);

	const copyContent = useCallback(() => {
		if (!preview.content) return;
		void navigator.clipboard?.writeText(preview.content).then(() => {
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1200);
		});
	}, [preview.content]);

	return (
		<div className="flex h-full flex-col">
			<div className="inno-workspace-content-toolbar flex h-10 items-center justify-between border-b border-[var(--inno-border)] bg-[var(--inno-surface)] px-3">
				<div className="flex min-w-0 flex-1 items-center gap-2">
					{onToggleSidebar ? <IconButton
						size="xs"
						className="inno-workspace-pane-toggle shrink-0"
						onClick={onToggleSidebar}
						title={sidebarOpen ? t("common.collapseSidebar", "收起侧栏") : t("common.expandSidebar", "展开侧栏")}
						aria-label={sidebarOpen ? t("common.collapseSidebar", "收起侧栏") : t("common.expandSidebar", "展开侧栏")}
					>
						{sidebarOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
					</IconButton> : null}
					<span className={`inno-stream-status-dot ${isStreaming ? "is-streaming" : ""}`} />
					<div className="min-w-0">
						<div className="truncate text-sm font-medium">{preview.title}</div>
						<div className="truncate text-[length:var(--inno-font-size-2xs)] text-[var(--inno-text-muted)]">
							{statusLabel}
							{preview.path ? ` · ${preview.path}` : ""}
							{lineCount ? ` · ${lineCount} ${t("preview.streamingLines", "行")}` : ""}
						</div>
					</div>
				</div>
				<div className="flex items-center gap-1.5">
					<Button
						variant="secondary"
						size="xs"
						disabled={!preview.content}
						onClick={copyContent}
					>
						{copied ? <Check size={12} /> : <Copy size={12} />}
						{copied ? t("common.copied", "已复制") : t("common.copy", "复制")}
					</Button>
					{isStreaming ? null : (
						<IconButton
							size="xs"
							title={t("preview.streamingClose", "关闭生成预览")}
							aria-label={t("preview.streamingClose", "关闭生成预览")}
							onClick={() => {
								workspaceStore.clearStreamingPreview(preview.id);
								reconcileWorkspaceAfterTabRemoved();
							}}
						>
							<X size={14} />
						</IconButton>
					)}
				</div>
			</div>
			<div ref={scrollRef} className="workspace-scroll min-h-0 flex-1 overflow-auto bg-[var(--inno-surface)]">
				<div className="sticky top-0 z-10 flex items-center gap-2 border-b border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-4 py-2 text-[length:var(--inno-font-size-2xs)] text-[var(--inno-text-muted)]">
					<Sparkles size={12} className="shrink-0 text-[var(--inno-accent)]" />
					<span className="truncate">{t("preview.streamingHint", "长内容正在右侧生成，聊天区只保留摘要。")}</span>
				</div>
				{preview.content ? (
					shouldFormatMarkdown ? (
						<MarkdownStreamSnapshot content={visibleContent} showCursor={isStreaming} />
					) : (
						<pre className="min-h-full whitespace-pre-wrap break-words px-4 py-3 font-mono text-xs leading-relaxed text-[var(--inno-text)] [overflow-wrap:anywhere]">
							{visibleContent}
							{isStreaming ? <span className="inno-stream-cursor" aria-hidden="true" /> : null}
						</pre>
					)
				) : (
					<div className="flex h-full items-center justify-center px-4 text-sm text-[var(--inno-text-muted)]">
						{t("preview.streamingWaiting", "等待模型开始输出…")}
					</div>
				)}
			</div>
		</div>
	);
}
