import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, Copy, Download, FileCode2, PanelLeftClose, PanelLeftOpen, Play, Shield, Sparkles, X } from "lucide-react";
import { apiRawFetch } from "../../api/client.js";
import { triggerDownload } from "../../api/workspace.js";
import { useWorkspaceStore, type StreamingWorkspacePreview } from "../../stores/workspace-store.js";
import { reconcileWorkspaceAfterTabRemoved } from "../../stores/workspace-surface.js";
import type { WorkspaceFileDetail } from "../../types/workspace.js";
import { injectRestrictedHead, INTERACTIVE_PREVIEW_CSP, RESTRICTED_PREVIEW_CSP } from "../../utils/sanitize-markup.js";
import { LazyCodeEditor } from "../LazyCodeEditor.js";
import { LazyMarkdownEditor } from "../LazyMarkdownEditor.js";
import { MarkdownArtifact } from "../MarkdownArtifact.js";
import {
	Button,
	DropdownMenu,
	DropdownMenuChoiceItem,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuTrigger,
	IconButton,
	WorkingLogo,
} from "../ui/index.js";
import { useWorkspaceFileBarLeading } from "../WorkspaceFileBar.js";
import { formatSize, isCsvName, langFromName, officeFormatFromName, parseDelimited } from "./workspace-file-utils.js";
import { useVirtualListWindow } from "./useVirtualListWindow.js";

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
	return (
		<div className="px-4 py-3 text-[length:var(--inno-font-size-caption)] leading-relaxed text-[var(--inno-text)] [overflow-wrap:anywhere]">
			<MarkdownArtifact content={content} streaming={showCursor} />
			{showCursor ? <span className="inno-stream-cursor ml-0.5 inline-block h-[1.1em] w-[7px] align-[-0.18em] bg-inno-accent [animation:inno-stream-caret_1s_steps(1,end)_infinite] motion-reduce:animate-none" aria-hidden="true" /> : null}
		</div>
	);
});

const MAX_CSV_COLS = 100;
const CSV_ROW_HEIGHT_PX = 28;

export function CsvPreview({ name, content }: { name: string; content: string }) {
	const { t } = useTranslation();
	const rows = useMemo(() => {
		const delimiter = name.toLowerCase().endsWith(".tsv") ? "\t" : ",";
		return parseDelimited(content, delimiter);
	}, [name, content]);
	const bodyCount = Math.max(0, rows.length - 1);
	const win = useVirtualListWindow(bodyCount, CSV_ROW_HEIGHT_PX, 12, 80);

	if (!rows.length) {
		return <div className="flex h-full items-center justify-center text-sm text-[var(--inno-text-muted)]">{t("preview.emptyTable", "Empty table")}</div>;
	}
	const [rawHeader, ...body] = rows;
	const colsTruncated = rawHeader.length > MAX_CSV_COLS;
	const header = colsTruncated ? rawHeader.slice(0, MAX_CSV_COLS) : rawHeader;
	const visibleBody = body.slice(win.startIndex, win.endIndex);
	return (
		<div ref={win.scrollRef} className="workspace-scroll h-full overflow-auto bg-[var(--inno-surface)] p-3">
			{colsTruncated ? (
				<div className="mb-2 rounded-md bg-[var(--inno-warning-bg)] px-2.5 py-1 text-xs text-[var(--inno-warning)]">
					{t("preview.csvColumnsTruncated", "列数过多，仅展示前 {{count}} 列", { count: MAX_CSV_COLS })}
				</div>
			) : null}
			<table className="w-full border-collapse text-xs">
				<thead className="sticky top-0 z-10">
					<tr>
						{header.map((cell, i) => (
							<th key={i} className="border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-2 py-1 text-left font-medium text-[var(--inno-text)]">
								{cell}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{win.topSpacerPx > 0 ? (
						<tr aria-hidden="true">
							<td colSpan={header.length} style={{ height: win.topSpacerPx, padding: 0, border: 0 }} />
						</tr>
					) : null}
					{visibleBody.map((r, offset) => {
						const ri = win.startIndex + offset;
						return (
							<tr key={ri} className={ri % 2 === 0 ? "bg-[var(--inno-surface)]" : "bg-[var(--inno-surface-muted)]"}>
								{header.map((_, ci) => (
									<td key={ci} className="border border-[var(--inno-border)] px-2 py-1 align-top text-[var(--inno-text-muted)]">
										{r[ci] ?? ""}
									</td>
								))}
							</tr>
						);
					})}
					{win.bottomSpacerPx > 0 ? (
						<tr aria-hidden="true">
							<td colSpan={header.length} style={{ height: win.bottomSpacerPx, padding: 0, border: 0 }} />
						</tr>
					) : null}
				</tbody>
			</table>
			<div className="mt-2 text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-subtle)]">{t("preview.tableRows", "{{count}} rows", { count: body.length })}</div>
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
		apiRawFetch(file.previewUrl)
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
				<Button variant="secondary" size="xs" shape="pill" onClick={downloadOriginal}>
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
				<Button variant="secondary" size="xs" shape="pill" className="shrink-0" onClick={downloadOriginal}>
					<Download size={12} />
					{t("files.download", "Download")}
				</Button>
			</div>
			<div className="space-y-3">
				{pages.map((p) => (
					<div key={p.pageNumber} className="rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface)] p-4">
						{pages.length > 1 ? (
							<div className="mb-2 text-[length:var(--inno-font-size-micro)] font-medium uppercase tracking-wide text-[var(--inno-text-subtle)]">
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

const HTML_SCRIPT_HINT_RE = /<script\b|\bon[a-z]+\s*=|javascript:/i;

function injectNavigationGuardScript(html: string): string {
	const guardScript = `<script>(function(){\nfunction scrollToId(id){\n  if(!id){ window.scrollTo(0,0); return; }\n  var t=document.getElementById(id)||document.getElementsByName(id)[0];\n  if(t&&t.scrollIntoView) t.scrollIntoView({behavior:"smooth",block:"start"});\n}\ndocument.addEventListener("click",function(ev){\n  var a=ev.target&&ev.target.closest&&ev.target.closest("a[href]");\n  if(!a) return;\n  var href=a.getAttribute("href");\n  if(href&&(href==="#"||href.charAt(0)==="#")){ev.preventDefault();scrollToId(href.slice(1));return;}\n  ev.preventDefault();\n},true);\ndocument.addEventListener("submit",function(ev){\n  if(ev.target) ev.preventDefault();\n},true);\n})();</` + `script>`;
	if (typeof DOMParser !== "undefined") {
		const doc = new DOMParser().parseFromString(html, "text/html");
		const script = doc.createElement("script");
		script.textContent = guardScript.replace(/^<script>|<\/script>$/g, "");
		const head = doc.head ?? doc.documentElement.insertBefore(doc.createElement("head"), doc.documentElement.firstChild);
		head.insertBefore(script, head.firstChild);
		const doctype = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}>` : "<!DOCTYPE html>";
		return `${doctype}${doc.documentElement.outerHTML}`;
	}
	return html.replace(/<head([^>]*)>/i, `<head$1>${guardScript}`);
}

export function HtmlPreview({ file }: { file: WorkspaceFileDetail }) {
	const { t } = useTranslation();
	const raw = file.content ?? "";
	const hasScripts = useMemo(() => HTML_SCRIPT_HINT_RE.test(raw), [raw]);
	const [interactiveKey, setInteractiveKey] = useState<string | null>(null);
	const currentKey = `${file.path}\0${raw.length}`;
	const interactive = interactiveKey === currentKey;

	const handleSelectMode = useCallback((mode: string) => {
		setInteractiveKey(mode === "interactive" ? currentKey : null);
	}, [currentKey]);

	const leadingControl = useMemo(() => {
		if (!hasScripts) return null;
		const triggerContent = interactive ? (
			<>
				<Play size={13} className="text-[var(--inno-accent)]" />
				<span>{t("preview.htmlInteractiveView", "交互预览")}</span>
			</>
		) : (
			<>
				<Shield size={13} />
				<span>{t("preview.htmlSafeView", "安全预览")}</span>
			</>
		);
		return (
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						variant="ghost"
						size="xs"
						shape="pill"
						aria-label={
							interactive
								? t("preview.htmlSwitchToSafe", "切换回安全预览")
								: t("preview.htmlSwitchToInteractive", "切换为交互预览")
						}
					>
						{triggerContent}
						<ChevronDown size={12} className="opacity-60" />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start" className="w-72">
					<DropdownMenuLabel>{t("preview.wordViewMenuLabel", "预览模式")}</DropdownMenuLabel>
					<DropdownMenuRadioGroup value={interactive ? "interactive" : "safe"} onValueChange={handleSelectMode}>
						<DropdownMenuChoiceItem
							value="safe"
							icon={<Shield size={14} />}
							label={t("preview.htmlSafeView", "安全预览")}
							description={t("preview.htmlSafeViewDesc", "默认停用脚本，静态展示页面内容")}
						/>
						<DropdownMenuChoiceItem
							value="interactive"
							icon={<Play size={14} className="text-[var(--inno-accent)]" />}
							label={t("preview.htmlInteractiveView", "交互预览")}
							description={t("preview.htmlInteractiveViewDesc", "在隔离沙盒中启用脚本，无网络与宿主访问权限")}
						/>
					</DropdownMenuRadioGroup>
				</DropdownMenuContent>
			</DropdownMenu>
		);
	}, [handleSelectMode, hasScripts, interactive, t]);

	const hostedInFileBar = useWorkspaceFileBarLeading(leadingControl);

	const html = useMemo(() => {
		const body = interactive ? injectNavigationGuardScript(raw) : raw;
		return injectRestrictedHead(body, interactive ? INTERACTIVE_PREVIEW_CSP : RESTRICTED_PREVIEW_CSP);
	}, [interactive, raw]);

	// Default to script-less `sandbox=""` + RESTRICTED_PREVIEW_CSP so untrusted
	// workspace HTML never executes scripts automatically on preview open.
	// Explicit user opt-in enables `allow-scripts` (still opaque origin, no
	// `allow-same-origin` or `allow-popups`, `connect-src 'none'`).
	return (
		<div className="flex h-full min-h-0 flex-col">
			{!hostedInFileBar && leadingControl ? (
				<div className="inno-doc-standalone-bar flex shrink-0 items-center justify-start border-b border-inno-border bg-inno-surface px-3 py-1.5">
					{leadingControl}
				</div>
			) : null}
			<iframe
				key={interactive ? "interactive" : "restricted"}
				className="min-h-0 w-full flex-1 border-0 bg-[var(--inno-surface)]"
				sandbox={interactive ? "allow-scripts" : ""}
				srcDoc={html}
				title={file.name}
			/>
		</div>
	);
}

export const Preview = memo(function Preview({ file, isLoading }: { file: WorkspaceFileDetail; isLoading: boolean }) {
	const { t } = useTranslation();
	if (isLoading) {
		return (
			<div role="status" className="flex h-full items-center justify-center gap-2 text-sm text-[var(--inno-text-muted)]">
				<WorkingLogo />
				{t("preview.loadingFile")}
			</div>
		);
	}
	if (file.kind === "markdown") {
		return (
			<div className="workspace-scroll h-full overflow-y-auto px-6 py-5">
				<MarkdownArtifact content={file.content ?? ""} />
			</div>
		);
	}
	if (file.kind === "html") return <HtmlPreview file={file} />;
	if (file.kind === "pdf") {
		const pdfUrl = file.url ?? "";
		if (!pdfUrl) {
			return <div className="flex h-full items-center justify-center text-sm text-[var(--inno-text-muted)]">{t("preview.docxFailed")}</div>;
		}
		const fallback = (
			<div role="status" className="flex h-full items-center justify-center gap-2 text-sm text-[var(--inno-text-muted)]">
				<WorkingLogo />
				{t("preview.loadingFile")}
			</div>
		);
		return <Suspense fallback={fallback}><PdfPreview url={pdfUrl} name={file.name} /></Suspense>;
	}
	if (file.kind === "image") {
		return (
			<div className="inno-centered-scroll flex h-full items-center justify-center overflow-auto bg-[var(--inno-surface-muted)] p-4">
				<img className="max-h-full max-w-full object-contain" src={file.url ?? ""} alt={file.name} />
			</div>
		);
	}
	if (file.kind === "office") {
		const fmt = file.format ?? officeFormatFromName(file.name);
		const fallback = (
			<div role="status" className="flex h-full items-center justify-center gap-2 text-sm text-[var(--inno-text-muted)]">
				<WorkingLogo />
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
					shape="pill"
					className="mt-2"
					onClick={() => useWorkspaceStore.getState().openAsText()}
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
			<div className="inno-workspace-content-toolbar flex h-10 shrink-0 items-center justify-between border-b border-[var(--inno-border)] bg-[var(--inno-surface)] px-3 [&_.inno-ui-icon-button]:leading-[0]">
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
					<div className="min-w-0">
						<div className="truncate text-sm font-medium">{preview.title}</div>
						<div className="truncate text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-muted)]">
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
						shape="pill"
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
								useWorkspaceStore.getState().clearStreamingPreview(preview.id);
								reconcileWorkspaceAfterTabRemoved();
							}}
						>
							<X size={14} />
						</IconButton>
					)}
				</div>
			</div>
			<div ref={scrollRef} className="workspace-scroll min-h-0 flex-1 overflow-auto bg-[var(--inno-surface)]">
				<div className="sticky top-0 z-10 flex items-center gap-2 border-b border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-4 py-2 text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-muted)]">
					<Sparkles size={12} className="shrink-0 text-[var(--inno-accent)]" />
					<span className="truncate">{t("preview.streamingHint", "长内容正在右侧生成，聊天区只保留摘要。")}</span>
				</div>
				{preview.content ? (
					shouldFormatMarkdown ? (
						<MarkdownStreamSnapshot content={visibleContent} showCursor={isStreaming} />
					) : (
						<pre className="min-h-full whitespace-pre-wrap break-words px-4 py-3 font-mono text-xs leading-relaxed text-[var(--inno-text)] [overflow-wrap:anywhere]">
							{visibleContent}
							{isStreaming ? <span className="inno-stream-cursor ml-0.5 inline-block h-[1.1em] w-[7px] align-[-0.18em] bg-inno-accent [animation:inno-stream-caret_1s_steps(1,end)_infinite] motion-reduce:animate-none" aria-hidden="true" /> : null}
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
