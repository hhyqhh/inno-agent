import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, Copy, Download, FileCode2, Play, Shield, WrapText, X } from "lucide-react";
import { apiRawFetch } from "../../api/client.js";
import { triggerDownload } from "../../api/workspace.js";
import { useWorkspaceStore, type StreamingWorkspacePreview } from "../../stores/workspace-store.js";
import { reconcileWorkspaceAfterTabRemoved } from "../../stores/workspace-surface.js";
import type { WorkspaceFileDetail } from "../../types/workspace.js";
import { injectPreviewNavigationGuard, injectRestrictedHead, INTERACTIVE_PREVIEW_CSP, RESTRICTED_PREVIEW_CSP } from "../../utils/sanitize-markup.js";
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
	filterPillClass,
	IconButton,
	useScrollEdgeFade,
	WorkingLogo,
} from "../ui/index.js";
import { WorkspaceFileBar, useWorkspaceFileBarLeading } from "../WorkspaceFileBar.js";
import { formatSize, isCsvName, langFromName, officeFormatFromName, parseDelimited } from "./workspace-file-utils.js";
import { useVirtualListWindow } from "./useVirtualListWindow.js";

const PptxPreview = lazy(() => import("../office/PptxPreview.js"));
const DocxPreview = lazy(() => import("../office/DocxPreview.js"));
const XlsxPreview = lazy(() => import("../office/XlsxPreview.js"));
const PdfPreview = lazy(() => import("../office/PdfPreview.js"));

const MAX_STREAMING_MARKDOWN_FORMAT_CHARS = 160_000;
const PLAIN_STREAMING_INTERVAL_MS = 100;
const AUTO_FOLLOW_THRESHOLD_PX = 36;
const MAX_WRAPPED_GUTTER_LINES = 2000;

function StreamCaret() {
	return (
		<span
			className="inno-stream-cursor ml-0.5 inline-block h-[1.1em] w-[7px] align-[-0.18em] bg-inno-accent [animation:inno-stream-caret_1s_steps(1,end)_infinite] motion-reduce:animate-none"
			aria-hidden="true"
		/>
	);
}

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
		<div className="px-6 pt-5 pb-6 text-[length:var(--inno-font-size-caption)] leading-relaxed text-[var(--inno-text)] [overflow-wrap:anywhere]">
			<MarkdownArtifact content={content} streaming={showCursor} />
			{showCursor ? <StreamCaret /> : null}
		</div>
	);
});

const StreamingCodeSnapshot = memo(function StreamingCodeSnapshot({
	content,
	lineCount,
	showCursor,
	wrapLines,
}: {
	content: string;
	lineCount: number;
	showCursor: boolean;
	wrapLines: boolean;
}) {
	const gutterWidthCh = Math.max(2, String(lineCount).length) + 2;
	const gutterText = useMemo(() => {
		if (wrapLines || lineCount <= 0) return "";
		const nums = new Array<string>(lineCount);
		for (let i = 0; i < lineCount; i += 1) nums[i] = String(i + 1);
		return nums.join("\n");
	}, [lineCount, wrapLines]);

	const wrappedLines = useMemo(() => {
		if (!wrapLines || lineCount > MAX_WRAPPED_GUTTER_LINES) return null;
		return content.split(/\r\n|\r|\n/);
	}, [content, lineCount, wrapLines]);

	if (wrapLines) {
		if (wrappedLines) {
			return (
				<div className="min-h-full font-mono text-xs leading-[1.65] text-[var(--inno-text)]">
					{wrappedLines.map((line, index) => {
						const rowPad = `${index === 0 ? "pt-3.5 " : ""}${index === wrappedLines.length - 1 ? "pb-6" : ""}`;
						return (
							<div key={index} className="flex items-stretch">
								<span
									aria-hidden="true"
									className={`shrink-0 select-none border-r border-[var(--inno-border)] pl-3 pr-3 text-right text-[var(--inno-text-faint)] ${rowPad}`}
									style={{ minWidth: `${gutterWidthCh}ch` }}
								>
									{index + 1}
								</span>
								<span className={`min-w-0 flex-1 whitespace-pre-wrap break-words pl-4 pr-5 [overflow-wrap:anywhere] ${rowPad}`}>
									{line || (index < wrappedLines.length - 1 ? "\u200b" : "")}
									{showCursor && index === wrappedLines.length - 1 ? <StreamCaret /> : null}
								</span>
							</div>
						);
					})}
				</div>
			);
		}
		return (
			<pre className="m-0 min-h-full whitespace-pre-wrap break-words px-5 pt-3.5 pb-6 font-mono text-xs leading-[1.65] text-[var(--inno-text)] [overflow-wrap:anywhere]">
				{content}
				{showCursor ? <StreamCaret /> : null}
			</pre>
		);
	}

	return (
		<div className="flex min-h-full min-w-max items-stretch font-mono text-xs leading-[1.65]">
			<div
				aria-hidden="true"
				className="sticky left-0 z-[1] shrink-0 select-none border-r border-[var(--inno-border)] bg-[var(--inno-surface)] pl-3 pr-3 pt-3.5 pb-6 text-right text-[var(--inno-text-faint)]"
				style={{ minWidth: `${gutterWidthCh}ch` }}
			>
				<pre className="m-0 font-mono text-xs leading-[1.65]">{gutterText}</pre>
			</div>
			<pre className="m-0 flex-1 whitespace-pre pl-4 pr-6 pt-3.5 pb-6 font-mono text-xs leading-[1.65] text-[var(--inno-text)]">
				{content}
				{showCursor ? <StreamCaret /> : null}
			</pre>
		</div>
	);
});

const MAX_CSV_COLS = 100;
const CSV_ROW_HEIGHT_PX = 28;

const CsvRow = memo(function CsvRow({ cells, columns, index }: { cells: string[]; columns: number; index: number }) {
	return (
		<tr style={{ height: CSV_ROW_HEIGHT_PX }} className={index % 2 === 0 ? "bg-[var(--inno-surface)]" : "bg-[var(--inno-surface-muted)]"}>
			{Array.from({ length: columns }, (_, ci) => (
				<td key={ci} className="whitespace-nowrap border border-[var(--inno-border)] px-2 py-1 align-top text-[var(--inno-text-muted)]">
					{cells[ci] ?? ""}
				</td>
			))}
		</tr>
	);
});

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
	const rawHeader = rows[0];
	const colsTruncated = rawHeader.length > MAX_CSV_COLS;
	const header = colsTruncated ? rawHeader.slice(0, MAX_CSV_COLS) : rawHeader;
	const visibleBody = rows.slice(win.startIndex + 1, win.endIndex + 1);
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
						return <CsvRow key={ri} index={ri} cells={r} columns={header.length} />;
					})}
					{win.bottomSpacerPx > 0 ? (
						<tr aria-hidden="true">
							<td colSpan={header.length} style={{ height: win.bottomSpacerPx, padding: 0, border: 0 }} />
						</tr>
					) : null}
				</tbody>
			</table>
			<div className="mt-2 text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-subtle)]">{t("preview.tableRows", "{{count}} rows", { count: bodyCount })}</div>
		</div>
	);
}

interface OfficePreviewData {
	name: string;
	pageCount: number;
	text: string;
	pages: Array<{ pageNumber: number; text: string }>;
}

function OfficePreview({ file }: { file: WorkspaceFileDetail }) {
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

export function HtmlPreview({ file }: { file: WorkspaceFileDetail }) {
	const { t } = useTranslation();
	const raw = file.content ?? "";
	const hasScripts = useMemo(() => HTML_SCRIPT_HINT_RE.test(raw), [raw]);
	// Consent belongs to this loaded file only. A replacement can have the
	// same path and byte length, including across workspace tabs.
	const [interactiveFile, setInteractiveFile] = useState<WorkspaceFileDetail | null>(null);
	const interactive = interactiveFile === file;
	if (interactiveFile && !interactive) setInteractiveFile(null);

	const handleSelectMode = useCallback((mode: string) => {
		setInteractiveFile(mode === "interactive" ? file : null);
	}, [file]);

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
		const body = interactive ? injectPreviewNavigationGuard(raw) : raw;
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
				data-workspace-html=""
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
	const scrollElRef = useRef<HTMLDivElement>(null);
	const scrollRef = useScrollEdgeFade<HTMLDivElement>(scrollElRef);
	const autoFollowRef = useRef(true);
	const [copied, setCopied] = useState(false);
	const [wrapLines, setWrapLines] = useState(false);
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

	const handleScroll = useCallback(() => {
		const el = scrollElRef.current;
		if (!el) return;
		const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
		autoFollowRef.current = distanceToBottom <= AUTO_FOLLOW_THRESHOLD_PX;
	}, []);

	useEffect(() => {
		if (!isStreaming || !autoFollowRef.current) return;
		const el = scrollElRef.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [visibleContent, isStreaming]);

	const copyContent = useCallback(() => {
		if (!preview.content) return;
		void navigator.clipboard?.writeText(preview.content).then(() => {
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1200);
		});
	}, [preview.content]);

	const statusDotClass = isStreaming
		? "bg-[var(--inno-accent)] motion-safe:animate-pulse"
		: preview.status === "error"
			? "bg-[var(--inno-danger)]"
			: "bg-[var(--inno-success)]";

	const leadingStatus = (
		<div className="flex min-w-0 items-center gap-2 text-xs">
			<span className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass}`} aria-hidden="true" />
			{!preview.path ? (
				<>
					<span className="truncate font-medium text-[var(--inno-text)]">{preview.title}</span>
					<span className="shrink-0 text-[var(--inno-text-faint)]" aria-hidden="true">·</span>
				</>
			) : null}
			<span className={`shrink-0 font-medium ${preview.status === "error" ? "text-[var(--inno-danger)]" : "text-[var(--inno-text-muted)]"}`}>
				{statusLabel}
			</span>
			{lineCount > 0 ? (
				<>
					<span className="shrink-0 text-[var(--inno-text-faint)]" aria-hidden="true">·</span>
					<span className="shrink-0 text-[var(--inno-text-subtle)]">
						{lineCount} {t("preview.streamingLines", "行")}
					</span>
				</>
			) : null}
		</div>
	);

	return (
		<div className="flex h-full flex-col">
			<WorkspaceFileBar
				name={preview.path ?? preview.title}
				path={preview.path}
				leading={leadingStatus}
				onToggleSidebar={onToggleSidebar}
				sidebarOpen={sidebarOpen}
			>
				{!shouldFormatMarkdown ? (
					<Button
						variant="ghost"
						size="xs"
						shape="pill"
						aria-pressed={wrapLines}
						className={filterPillClass(wrapLines)}
						title={wrapLines ? t("preview.streamingNoWrap", "取消自动换行") : t("preview.streamingWrap", "自动换行")}
						onClick={() => setWrapLines((v) => !v)}
					>
						<WrapText size={12} />
						<span className="inno-filebar-action-label">{t("preview.streamingWrap", "自动换行")}</span>
					</Button>
				) : null}
				<Button
					variant="secondary"
					size="xs"
					shape="pill"
					disabled={!preview.content}
					onClick={copyContent}
				>
					{copied ? <Check size={12} /> : <Copy size={12} />}
					<span className="inno-filebar-action-label">{copied ? t("common.copied", "已复制") : t("common.copy", "复制")}</span>
				</Button>
				{isStreaming ? null : (
					<IconButton
						size="xs"
						shape="pill"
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
			</WorkspaceFileBar>
			<div
				ref={scrollRef}
				onScroll={handleScroll}
				className="workspace-scroll inno-scroll-edge-fade min-h-0 flex-1 overflow-auto bg-[var(--inno-surface)]"
			>
				{preview.content ? (
					shouldFormatMarkdown ? (
						<MarkdownStreamSnapshot content={visibleContent} showCursor={isStreaming} />
					) : (
						<StreamingCodeSnapshot
							content={visibleContent}
							lineCount={lineCount}
							showCursor={isStreaming}
							wrapLines={wrapLines}
						/>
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
