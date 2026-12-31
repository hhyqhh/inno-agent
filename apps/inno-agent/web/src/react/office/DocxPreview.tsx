import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, ChevronDown, ChevronUp, FileText, Maximize, Minus, Plus, RotateCcw, Sparkles, Zap } from "lucide-react";
import { DocxScrollViewer } from "@silurus/ooxml/docx";
import { math } from "@silurus/ooxml/math";
import { useShallow } from "zustand/react/shallow";
import { apiRawFetch } from "../../api/client.js";
import { useAppStore } from "../../stores/app-store.js";
import { usePluginsStore } from "../../stores/plugins-store.js";
import type { WorkspaceFileDetail } from "../../types/workspace.js";
import {
	Button,
	DropdownMenu,
	DropdownMenuChoiceItem,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuTrigger,
	IconButton,
	Input,
	Spinner,
	WorkingLogo,
} from "../ui/index.js";
import { useWorkspaceFileBarLeading } from "../WorkspaceFileBar.js";
import { createOoxmlFontSources, normalizeDocxForOoxmlPreview } from "./ooxml-preview-utils.js";

const PdfPreview = lazy(() => import("./PdfPreview.js"));

function jumpToOfficeEngineInstall(): void {
	usePluginsStore.getState().requestOfficeEngineInstall();
	useAppStore.getState().setPage("plugins");
}

function isLegacyDocFile(file: WorkspaceFileDetail): boolean {
	if (file.format?.toLowerCase() === "doc") return true;
	return file.name.toLowerCase().endsWith(".doc");
}

function versionedSourceUrl(file: WorkspaceFileDetail): string {
	if (!file.url) return "";
	const sep = file.url.includes("?") ? "&" : "?";
	const ver = encodeURIComponent(`${file.updatedAt ?? ""}:${file.size ?? ""}`);
	return `${file.url}${sep}v=${ver}`;
}

/**
 * Word preview:
 * - Modern .docx defaults to @silurus/ooxml (Rust/WASM + Web Worker Canvas + OMML math),
 *   requiring no LibreOffice installation.
 * - Legacy .doc (or explicit user toggle / error fallback) uses the existing LibreOffice PDF pipeline.
 */
export default function DocxPreview({ file }: { file: WorkspaceFileDetail }) {
	const { t } = useTranslation();
	const legacyDoc = isLegacyDocFile(file);
	const fileKey = JSON.stringify([file.url, file.previewUrl, file.path, file.updatedAt, file.size]);
	const [pdfModeKey, setPdfModeKey] = useState<string | null>(null);
	const usePdfMode = legacyDoc || !file.url || pdfModeKey === fileKey;

	const pluginState = usePluginsStore(
		useShallow((s) => ({
			hasLoaded: s.hasLoaded,
			officeAvailable: s.isOfficeAvailable(),
			installing: s.isOfficeInstalling(),
			installPercent: s.officeInstallProgress?.percent ?? 0,
		})),
	);

	useEffect(() => {
		const plugins = usePluginsStore.getState();
		if (!plugins.hasLoaded && !plugins.isLoading) {
			void plugins.load().catch(() => undefined);
		}
	}, []);

	const handleSelectMode = useCallback((mode: string) => {
		if (mode === "fast") {
			setPdfModeKey(null);
			return;
		}
		if (mode === "pdf") {
			if (pluginState.installing) {
				jumpToOfficeEngineInstall();
				return;
			}
			if (pluginState.hasLoaded && !pluginState.officeAvailable) {
				jumpToOfficeEngineInstall();
				return;
			}
			if (file.previewUrl) setPdfModeKey(fileKey);
		}
	}, [file.previewUrl, fileKey, pluginState.hasLoaded, pluginState.installing, pluginState.officeAvailable]);

	const leadingControl = useMemo(() => {
		if (legacyDoc) {
			return (
				<span className="text-xs text-[var(--inno-text-subtle)]">
					{t("preview.wordLegacyMeta", "Word 97–2003 文档")}
				</span>
			);
		}
		if (!file.previewUrl) return null;
		const triggerContent = pluginState.installing ? (
			<>
				<Spinner size={12} />
				<span>{t("preview.wordInstallingEngine", { percent: Math.round(pluginState.installPercent) })}</span>
			</>
		) : usePdfMode ? (
			<>
				<Sparkles size={13} className="text-[var(--inno-accent)]" />
				<span>{t("preview.wordPdfView")}</span>
			</>
		) : (
			<>
				<Zap size={13} />
				<span>{t("preview.wordFastView")}</span>
			</>
		);
		const needsInstall = pluginState.hasLoaded && !pluginState.officeAvailable;
		return (
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						variant="ghost"
						size="xs"
						shape="pill"
						aria-label={usePdfMode ? t("preview.wordSwitchToFast") : t("preview.wordSwitchToPdf")}
					>
						{triggerContent}
						<ChevronDown size={12} className="opacity-60" />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start" className="w-72">
					<DropdownMenuLabel>{t("preview.wordViewMenuLabel", "预览模式")}</DropdownMenuLabel>
					<DropdownMenuRadioGroup value={usePdfMode ? "pdf" : "fast"} onValueChange={handleSelectMode}>
						<DropdownMenuChoiceItem
							value="fast"
							icon={<Zap size={14} />}
							label={t("preview.wordFastView")}
							description={t("preview.wordFastViewDesc", "纯前端即时渲染，无需额外依赖")}
						/>
						<DropdownMenuChoiceItem
							value="pdf"
							icon={<Sparkles size={14} className="text-[var(--inno-accent)]" />}
							label={
								<span className="flex w-full items-center justify-between gap-2">
									<span>{t("preview.wordPdfView")}</span>
									{pluginState.installing ? (
										<span className="text-[length:var(--inno-font-size-micro)] font-medium tabular-nums text-[var(--inno-accent)]">
											{Math.round(pluginState.installPercent)}%
										</span>
									) : needsInstall ? (
										<span className="inline-flex items-center gap-0.5 text-[length:var(--inno-font-size-micro)] font-medium text-[var(--inno-accent)]">
											{t("preview.wordInstallAction", "去安装")}
											<ArrowRight size={11} />
										</span>
									) : null}
								</span>
							}
							description={
								needsInstall
									? t("preview.wordPdfInstallDesc", "需要 LibreOffice 引擎 · 点击前往插件页自动下载")
									: t("preview.wordPdfViewDesc", "LibreOffice 原生分页、目录大纲与精准排版")
							}
						/>
					</DropdownMenuRadioGroup>
				</DropdownMenuContent>
			</DropdownMenu>
		);
	}, [file.previewUrl, handleSelectMode, legacyDoc, pluginState.hasLoaded, pluginState.installPercent, pluginState.installing, pluginState.officeAvailable, t, usePdfMode]);

	const hostedInFileBar = useWorkspaceFileBarLeading(leadingControl);

	if (usePdfMode) {
		return (
			<div className="flex h-full min-h-0 flex-col">
				{!hostedInFileBar && leadingControl ? <div className="inno-doc-standalone-bar flex items-center justify-start px-3 py-1.5 border-b border-inno-border bg-inno-surface">{leadingControl}</div> : null}
				<div className="min-h-0 flex-1">
					<WordPdfPreview
						file={file}
						legacyDoc={legacyDoc}
						canSwitchToFast={!legacyDoc && !!file.url}
						onSwitchToFast={() => setPdfModeKey(null)}
					/>
				</div>
			</div>
		);
	}
	return (
		<div className="flex h-full min-h-0 flex-col">
			{!hostedInFileBar && leadingControl ? <div className="inno-doc-standalone-bar flex items-center justify-start px-3 py-1.5 border-b border-inno-border bg-inno-surface">{leadingControl}</div> : null}
			<div className="min-h-0 flex-1">
				<OoxmlDocxPreview
					file={file}
					onSwitchToPdf={file.previewUrl ? () => handleSelectMode("pdf") : undefined}
				/>
			</div>
		</div>
	);
}

function OoxmlDocxPreview({
	file,
	onSwitchToPdf,
}: {
	file: WorkspaceFileDetail;
	onSwitchToPdf?: () => void;
}) {
	const { t } = useTranslation();
	const [attempt, setAttempt] = useState(0);
	const [ready, setReady] = useState(false);
	const [error, setError] = useState("");
	const [page, setPage] = useState(1);
	const [pageInput, setPageInput] = useState("1");
	const [pageCount, setPageCount] = useState(0);
	const [scale, setScale] = useState(1);

	const hostRef = useRef<HTMLDivElement>(null);
	const viewerRef = useRef<DocxScrollViewer | null>(null);
	const sourceUrl = useMemo(() => versionedSourceUrl(file), [file.url, file.updatedAt, file.size]);

	useEffect(() => {
		const container = hostRef.current;
		if (!container || !sourceUrl) {
			setError("DOCX_FAILED");
			setReady(false);
			return;
		}
		let disposed = false;
		const controller = new AbortController();
		setReady(false);
		setError("");
		setPage(1);
		setPageInput("1");
		setPageCount(0);
		setScale(1);

		const viewer = new DocxScrollViewer(container, {
			math,
			fonts: createOoxmlFontSources(),
			cjkFallback: "sc",
			regionalFormat: "zh-CN",
			mode: "worker",
			// Wait for authoritative pagination instead of provisional progressive pages,
			// and buffer 3 pages around the viewport to keep rapid scrolling stable.
			progressiveLayout: false,
			overscan: 3,
			enableTextSelection: true,
			enableZoom: true,
			refitOnResize: true,
			background: "transparent",
			gap: 16,
			paddingTop: 16,
			paddingBottom: 72,
			paddingLeft: 16,
			paddingRight: 16,
			onVisiblePageChange: (topIndex, total) => {
				if (disposed) return;
				const nextPage = topIndex + 1;
				setPage(nextPage);
				setPageInput(String(nextPage));
				if (total > 0) setPageCount(total);
			},
			onScaleChange: (nextScale) => {
				if (!disposed && Number.isFinite(nextScale)) setScale(nextScale);
			},
			onError: (err) => {
				if (!disposed) setError(err.message || "DOCX_FAILED");
			},
		});
		viewerRef.current = viewer;

		void apiRawFetch(sourceUrl, { signal: controller.signal })
			.then(async (res) => {
				if (!res.ok) throw new Error(res.statusText || "DOCX_FAILED");
				const raw = await res.arrayBuffer();
				if (disposed || controller.signal.aborted) return;
				const normalized = normalizeDocxForOoxmlPreview(raw);
				await viewer.load(normalized);
			})
			.then(() => {
				if (disposed || controller.signal.aborted) return;
				const total = viewer.pageCount;
				const current = Math.min(Math.max(1, viewer.topVisiblePage + 1), Math.max(1, total));
				setPageCount(total);
				setPage(current);
				setPageInput(String(current));
				const currentScale = viewer.getScale();
				if (Number.isFinite(currentScale) && currentScale > 0) setScale(currentScale);
				setReady(true);
			})
			.catch((err) => {
				if (disposed || controller.signal.aborted) return;
				setError(err instanceof Error ? err.message : "DOCX_FAILED");
			});

		return () => {
			disposed = true;
			controller.abort();
			viewerRef.current = null;
			viewer.destroy();
		};
	}, [sourceUrl, attempt]);

	const goToPage = useCallback((value: number) => {
		if (!Number.isInteger(value) || value < 1 || value > pageCount) {
			setPageInput(String(page));
			return;
		}
		setPage(value);
		setPageInput(String(value));
		viewerRef.current?.scrollToPage(value - 1, { behavior: "smooth" });
	}, [page, pageCount]);

	const zoomIn = useCallback(() => { viewerRef.current?.zoomIn(); }, []);
	const zoomOut = useCallback(() => { viewerRef.current?.zoomOut(); }, []);
	const resetZoom = useCallback(() => { viewerRef.current?.setScale(1); }, []);
	const fitWidth = useCallback(() => { viewerRef.current?.fitWidth(); }, []);

	const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
		if (!ready || error || event.defaultPrevented || event.altKey || event.nativeEvent.isComposing) return;
		const target = event.target as HTMLElement;
		if (target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return;
		if (event.ctrlKey || event.metaKey) {
			if (event.key === "+" || event.key === "=") zoomIn();
			else if (event.key === "-" || event.key === "_") zoomOut();
			else if (event.key === "0") resetZoom();
			else return;
		} else if (!event.shiftKey) {
			if (event.key === "PageUp") goToPage(Math.max(1, page - 1));
			else if (event.key === "PageDown") goToPage(Math.min(pageCount, page + 1));
			else if (event.key === "Home") goToPage(1);
			else if (event.key === "End") goToPage(pageCount);
			else return;
		} else return;
		event.preventDefault();
		event.stopPropagation();
	};

	return (
		<section className="inno-pdf-preview @container relative flex flex-col h-full min-h-0 text-inno-text bg-inno-workspace" aria-label={file.name} onKeyDownCapture={handleKeyDown}>
			<div className="inno-pdf-body relative flex flex-1 min-h-0">
				<div className="inno-pdf-main relative flex-1 min-w-0">
					<div ref={hostRef} className="inno-ooxml-host workspace-scroll absolute inset-0 overflow-hidden focus-visible:outline-2 focus-visible:outline-inno-accent focus-visible:-outline-offset-2" tabIndex={0} aria-label={t("preview.documentPages")} />
					{ready && !error ? (
						<div className="inno-pdf-toolbar absolute bottom-4 left-1/2 -translate-x-1/2 z-20 inline-flex flex-nowrap items-center gap-1 max-w-[calc(100%-24px)] px-2 py-1 rounded-full border border-inno-border-strong bg-[color-mix(in_srgb,var(--inno-surface)_84%,transparent)] backdrop-blur-[16px] backdrop-saturate-150 shadow-[var(--inno-shadow-panel,var(--inno-shadow-soft))] text-xs @max-[461px]:px-1.5 @max-[461px]:py-[3px] @max-[461px]:gap-0.5" role="group" aria-label={t("preview.pdfControls")}>
							<div className="inno-pdf-control-group flex items-center gap-0.5">
								<IconButton
									size="xs"
									shape="pill"
									aria-label={t("preview.previousPage")}
									title={t("preview.previousPage")}
									disabled={page <= 1}
									onClick={() => goToPage(page - 1)}
								>
									<ChevronUp size={15} />
								</IconButton>
								<Input
									size="sm"
									className="inno-pdf-page-input w-[40px] h-[24px] px-1 text-center tabular-nums rounded-full @max-[461px]:w-[34px]"
									aria-label={t("preview.currentPage")}
									inputMode="numeric"
									value={pageInput}
									onChange={(event) => setPageInput(event.target.value)}
									onFocus={(event) => event.target.select()}
									onBlur={() => goToPage(Number(pageInput))}
									onKeyDown={(event) => {
										if (event.key === "Enter") { event.preventDefault(); goToPage(Number(pageInput)); }
										if (event.key === "Escape") setPageInput(String(page));
									}}
								/>
								<span className="inno-pdf-page-count min-w-[24px] text-inno-text-subtle tabular-nums text-xs @max-[461px]:min-w-[22px]" aria-live="polite">/ {pageCount || "—"}</span>
								<IconButton
									size="xs"
									shape="pill"
									aria-label={t("preview.nextPage")}
									title={t("preview.nextPage")}
									disabled={page >= pageCount}
									onClick={() => goToPage(page + 1)}
								>
									<ChevronDown size={15} />
								</IconButton>
							</div>
							<div className="inno-pdf-toolbar-divider w-px h-[14px] mx-0.5 bg-inno-border-strong shrink-0" aria-hidden="true" />
							<div className="inno-pdf-control-group flex items-center gap-0.5">
								<IconButton
									size="xs"
									shape="pill"
									aria-label={t("preview.zoomOut")}
									title={`${t("preview.zoomOut")} (Ctrl/⌘ −)`}
									aria-keyshortcuts="Control+- Meta+-"
									disabled={scale <= 0.25}
									onClick={zoomOut}
								>
									<Minus size={14} />
								</IconButton>
								<Button
									variant="ghost"
									size="xs"
									shape="pill"
									className="inno-pdf-zoom min-w-[44px] text-center text-inno-text-muted tabular-nums @max-[461px]:min-w-[38px]"
									aria-label={t("preview.resetZoom")}
									title={`${t("preview.resetZoom")} (Ctrl/⌘ 0)`}
									aria-keyshortcuts="Control+0 Meta+0"
									onClick={resetZoom}
								>
									{`${Math.round(scale * 100)}%`}
								</Button>
								<IconButton
									size="xs"
									shape="pill"
									aria-label={t("preview.zoomIn")}
									title={`${t("preview.zoomIn")} (Ctrl/⌘ +)`}
									aria-keyshortcuts="Control+= Meta+="
									disabled={scale >= 4}
									onClick={zoomIn}
								>
									<Plus size={14} />
								</IconButton>
								<IconButton
									size="xs"
									shape="pill"
									aria-label={t("preview.fitWidth")}
									title={t("preview.fitWidth")}
									onClick={fitWidth}
								>
									<Maximize size={14} />
								</IconButton>
							</div>
						</div>
					) : null}
					{!ready && !error ? (
						<div role="status" className="inno-pdf-status absolute inset-0 flex items-center justify-center flex-wrap gap-2 p-6 bg-inno-workspace text-inno-text-muted text-sm">
							<WorkingLogo />
							{t("preview.wordOpening")}
						</div>
					) : null}
					{error ? (
						<div role="alert" className="inno-pdf-status absolute inset-0 flex items-center justify-center flex-wrap gap-2 p-6 bg-inno-workspace text-inno-text-muted text-sm flex-col text-center">
							<div className="font-medium text-[var(--inno-text)]">{file.name}</div>
							<div>{t("preview.docxFailed")}</div>
							<div className="flex flex-wrap justify-center gap-2">
								<Button size="xs" shape="pill" onClick={() => setAttempt((value) => value + 1)}>
									<RotateCcw size={14} />
									{t("preview.wordRetry")}
								</Button>
								{onSwitchToPdf ? (
									<Button variant="secondary" size="xs" shape="pill" onClick={onSwitchToPdf}>
										<FileText size={14} />
										{t("preview.wordPdfView")}
									</Button>
								) : null}
							</div>
						</div>
					) : null}
				</div>
			</div>
		</section>
	);
}

/** Fixed-page PDF fallback via LibreOffice for legacy .doc or explicit PDF view. */
function WordPdfPreview({
	file,
	legacyDoc,
	canSwitchToFast,
	onSwitchToFast,
}: {
	file: WorkspaceFileDetail;
	legacyDoc: boolean;
	canSwitchToFast: boolean;
	onSwitchToFast: () => void;
}) {
	const { t } = useTranslation();
	const [attempt, setAttempt] = useState(0);
	const key = JSON.stringify([file.previewUrl, file.path, file.updatedAt, file.size, attempt]);
	const [result, setResult] = useState({ key: "", url: "", errorCode: "" });

	useEffect(() => {
		const controller = new AbortController();

		(async () => {
			try {
				if (!file.previewUrl) throw new Error("WORD_PREVIEW_FAILED");
				const response = await apiRawFetch(`${file.previewUrl}&metadata=1`, { signal: controller.signal, cache: "no-store" });
				if (!response.ok) {
					const body = await response.json().catch(() => ({})) as { code?: string };
					throw new Error(body.code ?? "WORD_PREVIEW_FAILED");
				}
				const preview = await response.json() as { url?: string };
				if (!preview.url?.startsWith("/api/workspace/word-preview?")) throw new Error("WORD_PREVIEW_FAILED");
				if (controller.signal.aborted) return;
				// Let the browser stream/range-load the PDF instead of waiting for a full Blob copy.
				setResult({ key, url: preview.url, errorCode: "" });
			} catch (error) {
				if (!controller.signal.aborted) setResult({ key, url: "", errorCode: error instanceof Error ? error.message : "WORD_PREVIEW_FAILED" });
			}
		})();
		return () => {
			controller.abort();
		};
	}, [key, file.previewUrl]);

	if (result.key !== key) {
		return (
			<div role="status" className="flex h-full items-center justify-center gap-2 text-sm text-[var(--inno-text-muted)]">
				<WorkingLogo />
				{t("preview.wordOpening")}
			</div>
		);
	}
	if (result.errorCode) {
		const isMissingEngine = result.errorCode === "WORD_ENGINE_UNAVAILABLE";
		const messageKey = isMissingEngine ? "preview.wordEngineMissing"
			: result.errorCode === "WORD_ENGINE_INCOMPATIBLE" ? "preview.wordEngineIncompatible"
			: result.errorCode === "WORD_PREVIEW_BUSY" ? "preview.wordBusy"
			: result.errorCode === "WORD_PREVIEW_TOO_LARGE" ? "preview.wordTooLarge" : "preview.docxFailed";
		return (
			<div role="alert" className="flex h-full items-center justify-center bg-[var(--inno-workspace-bg)] p-8">
				<div className="w-full max-w-xs space-y-4 text-center">
					{isMissingEngine ? (
						<div className="mx-auto flex h-9 w-9 items-center justify-center text-[var(--inno-text-subtle)]" aria-hidden="true">
							<FileText size={28} strokeWidth={1.4} />
						</div>
					) : null}
					<div className="space-y-1">
						<div className="text-sm font-medium text-[var(--inno-text)]">
							{isMissingEngine && legacyDoc ? t("preview.wordLegacyUnsupported", "无法直接预览此 .doc 文件") : file.name}
						</div>
						<p className="text-xs leading-relaxed text-[var(--inno-text-subtle)]">
							{t(messageKey)}
						</p>
					</div>
					<div className="flex flex-wrap items-center justify-center gap-2 pt-1">
						{isMissingEngine ? (
							<Button
								variant="primary"
								size="xs"
								shape="pill"
								className="inno-filebar-edit-pill border-transparent bg-inno-text px-3 text-inno-surface enabled:hover:bg-inno-text enabled:hover:text-inno-surface enabled:hover:opacity-[0.88]"
								onClick={jumpToOfficeEngineInstall}
							>
								{t("preview.wordInstallEngine", "前往安装 LibreOffice")}
							</Button>
						) : null}
						<Button variant="ghost" size="xs" shape="pill" onClick={() => setAttempt((value) => value + 1)}>
							<RotateCcw size={13} />
							{t("preview.wordRetry")}
						</Button>
						{canSwitchToFast ? (
							<Button variant="ghost" size="xs" shape="pill" onClick={onSwitchToFast}>
								{t("preview.wordSwitchToFast")}
							</Button>
						) : null}
					</div>
				</div>
			</div>
		);
	}

	return (
		<div className="flex h-full min-h-0 flex-col">
			<div className="min-h-0 flex-1">
				<Suspense fallback={<div role="status" className="flex h-full items-center justify-center gap-2 text-sm text-[var(--inno-text-muted)]"><WorkingLogo /></div>}>
					<PdfPreview key={key} url={result.url} name={file.name} />
				</Suspense>
			</div>
		</div>
	);
}
