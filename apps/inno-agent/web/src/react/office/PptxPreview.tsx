import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, ChevronDown, ChevronUp, Download, FileText, GalleryVertical, Maximize, Minus, Plus, Presentation, RotateCcw, Sparkles } from "lucide-react";
import { PptxScrollViewer, PptxViewer } from "@silurus/ooxml/pptx";
import { math } from "@silurus/ooxml/math";
import { useShallow } from "zustand/react/shallow";
import { useAppStore } from "../../stores/app-store.js";
import { usePluginsStore } from "../../stores/plugins-store.js";
import type { PptxPreviewResult, PptxSlide, WorkspaceFileDetail } from "../../types/workspace.js";
import { apiRawFetch } from "../../api/client.js";
import { triggerDownload } from "../../api/workspace.js";
import { sanitizeSvgMarkup } from "../../utils/sanitize-markup.js";
import {
	Button,
	DropdownMenu,
	DropdownMenuChoiceItem,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
	IconButton,
	ShadowSvg,
	Spinner,
	WorkingLogo,
} from "../ui/index.js";
import { createScrollFit, createSingleFit, PAGE_PADDING } from "./ooxml-fit.js";
import { PreviewPageInput } from "./PreviewPageInput.js";
import { useWorkspaceFileBarLeading } from "../WorkspaceFileBar.js";
import { createOoxmlFontSources } from "./ooxml-preview-utils.js";

const PdfPreview = lazy(() => import("./PdfPreview.js"));

type PptxFastViewMode = "scroll" | "single";
type PptxViewMode = PptxFastViewMode | "pdf";

function jumpToOfficeEngineInstall(): void {
	usePluginsStore.getState().requestOfficeEngineInstall();
	useAppStore.getState().setPage("plugins");
}

function versionedSourceUrl(file: WorkspaceFileDetail): string {
	if (!file.url) return "";
	const sep = file.url.includes("?") ? "&" : "?";
	const ver = encodeURIComponent(`${file.updatedAt ?? ""}:${file.size ?? ""}`);
	return `${file.url}${sep}v=${ver}`;
}

/**
 * Client-side Canvas preview for .pptx using @silurus/ooxml (Rust/WASM parser +
 * Web Worker bitmap rendering). Defaults to virtualized continuous scroll with
 * one-click toggle to single-slide mode, keeping the legacy Python SVG endpoint
 * as an opt-in fallback when Canvas rendering fails.
 */
const PptxPreview = memo(function PptxPreview({ file }: { file: WorkspaceFileDetail }) {
	const { t } = useTranslation();
	const [fastViewMode, setFastViewMode] = useState<PptxFastViewMode>("scroll");
	const fileKey = JSON.stringify([file.url, file.previewUrl, file.pdfPreviewUrl, file.path, file.updatedAt, file.size]);
	const [pdfModeKey, setPdfModeKey] = useState<string | null>(null);
	const usePdfMode = !!file.pdfPreviewUrl && pdfModeKey === fileKey;
	const activeMode: PptxViewMode = usePdfMode ? "pdf" : fastViewMode;
	const [useLegacyFallback, setUseLegacyFallback] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const [ready, setReady] = useState(false);
	const [error, setError] = useState("");
	const [slide, setSlide] = useState(1);
	const [slideInput, setSlideInput] = useState("1");
	const [slideCount, setSlideCount] = useState(0);
	const [scale, setScale] = useState(1);

	const scrollHostRef = useRef<HTMLDivElement>(null);
	const singleHostRef = useRef<HTMLDivElement>(null);
	const scrollViewerRef = useRef<PptxScrollViewer | null>(null);
	const singleViewerRef = useRef<PptxViewer | null>(null);
	const fitRef = useRef<(() => void) | null>(null);
	const manualRef = useRef<(() => void) | null>(null);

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

	const sourceUrl = useMemo(() => versionedSourceUrl(file), [file.url, file.updatedAt, file.size]);

	// Reset fallback when switching files or after a save.
	useEffect(() => {
		setUseLegacyFallback(false);
		setSlide(1);
		setSlideInput("1");
	}, [sourceUrl]);

	useEffect(() => {
		if (useLegacyFallback || usePdfMode) return;
		if (!sourceUrl) {
			setError("PPTX_FAILED");
			setReady(false);
			return;
		}
		let disposed = false;
		setReady(false);
		setError("");
		setSlideCount(0);
		setScale(1);

		if (fastViewMode === "scroll") {
			const container = scrollHostRef.current;
			if (!container) return;
			const fit = createScrollFit(container);
			const viewer = new PptxScrollViewer(container, {
				math,
				fonts: createOoxmlFontSources(),
				cjkFallback: "sc",
				regionalFormat: "zh-CN",
				mode: "worker",
				// Keep full slide layout settled before mounting and expand overscan so
				// fast top-to-bottom scrolling avoids provisional relayouts and slot churn.
				progressiveLayout: false,
				overscan: 4,
				enableTextSelection: true,
				enableZoom: true,
				refitOnResize: false,
				background: "transparent",
				gap: 16,
				paddingTop: 16,
				paddingBottom: 72,
				paddingLeft: PAGE_PADDING,
				paddingRight: PAGE_PADDING,
				onVisibleSlideChange: (topIndex, total) => {
					if (disposed) return;
					const nextSlide = topIndex + 1;
					setSlide(nextSlide);
					setSlideInput(String(nextSlide));
					if (total > 0) setSlideCount(total);
				},
				onScaleChange: (nextScale) => {
					fit.onScaleChange();
					if (!disposed && Number.isFinite(nextScale)) setScale(nextScale);
				},
				onError: (err) => {
					if (!disposed) setError(err.message || "PPTX_FAILED");
				},
			});
			scrollViewerRef.current = viewer;
			fitRef.current = fit.fitWidth;
			void viewer.load(sourceUrl)
				.then(() => {
					if (disposed) return;
					const total = viewer.slideCount;
					const current = Math.min(Math.max(1, viewer.topVisibleSlide + 1), Math.max(1, total));
					setSlideCount(total);
					setSlide(current);
					setSlideInput(String(current));
					fit.attach(viewer);
					const currentScale = viewer.getScale();
					if (Number.isFinite(currentScale) && currentScale > 0) setScale(currentScale);
					setReady(true);
				})
				.catch((err) => {
					if (disposed) return;
					setError(err instanceof Error ? err.message : "PPTX_FAILED");
				});
			return () => {
				disposed = true;
				fit.disconnect();
				fitRef.current = null;
				scrollViewerRef.current = null;
				viewer.destroy();
			};
		}

		const host = singleHostRef.current;
		if (!host) return;
		// PptxViewer reparents the canvas into an internal wrapper; creating it
		// imperatively avoids React calling removeChild on a moved node when
		// switching back to continuous scroll.
		const canvas = document.createElement("canvas");
		host.replaceChildren(canvas);
		let fit: ReturnType<typeof createSingleFit> | undefined;
		const viewer = new PptxViewer(canvas, {
			get zoomMax() { return fit?.zoomMax ?? 4; },
			math,
			fonts: createOoxmlFontSources(),
			cjkFallback: "sc",
			regionalFormat: "zh-CN",
			mode: "worker",
			progressiveLayout: false,
			enableTextSelection: true,
			onSlideChange: (index, total) => {
				if (disposed) return;
				const nextSlide = index + 1;
				setSlide(nextSlide);
				setSlideInput(String(nextSlide));
				if (total > 0) setSlideCount(total);
			},
			onScaleChange: (nextScale) => {
				if (!disposed && Number.isFinite(nextScale)) setScale(nextScale);
			},
			onError: (err) => {
				if (!disposed) setError(err.message || "PPTX_FAILED");
			},
		});
		singleViewerRef.current = viewer;
		void viewer.load(sourceUrl)
			.then(async () => {
				if (disposed) return;
				fit = createSingleFit(host, viewer, (error) => {
					if (!disposed) setError(error instanceof Error ? error.message : "PPTX_FAILED");
				});
				fitRef.current = fit.fitWidth;
				manualRef.current = fit.manual;
				await fit.fitWidth();
				if (disposed) return;
				setReady(true);
			})
			.catch((err) => {
				if (disposed) return;
				setError(err instanceof Error ? err.message : "PPTX_FAILED");
			});
		return () => {
			disposed = true;
			fit?.disconnect();
			fitRef.current = null;
			manualRef.current = null;
			singleViewerRef.current = null;
			viewer.destroy();
			canvas.remove();
			host.replaceChildren();
		};
	}, [sourceUrl, fastViewMode, attempt, useLegacyFallback, usePdfMode]);

	const downloadOriginal = useCallback(() => {
		if (file.url) triggerDownload(`${file.url}${file.url.includes("?") ? "&" : "?"}download=1`);
	}, [file.url]);

	const goToSlide = useCallback((value: number) => {
		if (!Number.isInteger(value) || value < 1 || value > slideCount) {
			setSlideInput(String(slide));
			return;
		}
		setSlide(value);
		setSlideInput(String(value));
		if (fastViewMode === "scroll") {
			scrollViewerRef.current?.scrollToSlide(value - 1, { behavior: "smooth" });
		} else {
			void singleViewerRef.current?.goToSlide(value - 1);
		}
	}, [slide, slideCount, fastViewMode]);

	const activeViewer = fastViewMode === "scroll" ? scrollViewerRef.current : singleViewerRef.current;
	const zoomIn = useCallback(() => { manualRef.current?.(); void activeViewer?.zoomIn(); }, [activeViewer]);
	const zoomOut = useCallback(() => { manualRef.current?.(); void activeViewer?.zoomOut(); }, [activeViewer]);
	const resetZoom = useCallback(() => { manualRef.current?.(); void activeViewer?.setScale(1); }, [activeViewer]);
	const fitWidth = useCallback(() => { fitRef.current?.(); }, []);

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
			if (event.key === "PageUp" || (fastViewMode === "single" && event.key === "ArrowLeft")) goToSlide(Math.max(1, slide - 1));
			else if (event.key === "PageDown" || (fastViewMode === "single" && event.key === "ArrowRight")) goToSlide(Math.min(slideCount, slide + 1));
			else if (event.key === "Home") goToSlide(1);
			else if (event.key === "End") goToSlide(slideCount);
			else return;
		} else return;
		event.preventDefault();
		event.stopPropagation();
	};

	const handleSelectMode = useCallback((mode: string) => {
		if (mode === "scroll" || mode === "single") {
			setFastViewMode(mode);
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
			if (file.pdfPreviewUrl) setPdfModeKey(fileKey);
		}
	}, [file.pdfPreviewUrl, fileKey, pluginState.hasLoaded, pluginState.installing, pluginState.officeAvailable]);

	const leadingControl = useMemo(() => {
		const needsInstall = pluginState.hasLoaded && !pluginState.officeAvailable;
		const triggerContent = pluginState.installing ? (
			<>
				<Spinner size={12} />
				<span>{t("preview.wordInstallingEngine", { percent: Math.round(pluginState.installPercent) })}</span>
			</>
		) : activeMode === "pdf" ? (
			<>
				<Sparkles size={13} className="text-[var(--inno-accent)]" />
				<span>{t("preview.wordPdfView")}</span>
			</>
		) : activeMode === "scroll" ? (
			<>
				<GalleryVertical size={14} />
				<span>{t("preview.pptxScrollView")}</span>
			</>
		) : (
			<>
				<Presentation size={14} />
				<span>{t("preview.pptxSingleView")}</span>
			</>
		);
		const triggerAriaLabel = activeMode === "pdf"
			? t("preview.wordPdfView")
			: activeMode === "scroll"
				? t("preview.pptxScrollView")
				: t("preview.pptxSingleView");
		return (
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						variant="ghost"
						size="xs"
						shape="pill"
						aria-label={triggerAriaLabel}
					>
						{triggerContent}
						<ChevronDown size={12} className="opacity-60" />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start" className="w-72">
					<DropdownMenuLabel>{t("preview.pptxFastGroupLabel", "极速预览")}</DropdownMenuLabel>
					<DropdownMenuRadioGroup value={activeMode} onValueChange={handleSelectMode}>
						<DropdownMenuChoiceItem
							value="scroll"
							icon={<GalleryVertical size={14} />}
							label={t("preview.pptxScrollView")}
							description={t("preview.pptxScrollViewDesc", "纵向流畅浏览全部幻灯片")}
						/>
						<DropdownMenuChoiceItem
							value="single"
							icon={<Presentation size={14} />}
							label={t("preview.pptxSingleView")}
							description={t("preview.pptxSingleViewDesc", "逐页聚焦，支持方向键切换")}
						/>
						{file.pdfPreviewUrl ? (
							<>
								<DropdownMenuSeparator />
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
											: t("preview.pptxPdfViewDesc", "LibreOffice 原生排版、大纲目录与精准渲染")
									}
								/>
							</>
						) : null}
					</DropdownMenuRadioGroup>
				</DropdownMenuContent>
			</DropdownMenu>
		);
	}, [activeMode, file.pdfPreviewUrl, handleSelectMode, pluginState.hasLoaded, pluginState.installPercent, pluginState.installing, pluginState.officeAvailable, t]);

	const hostedInFileBar = useWorkspaceFileBarLeading(useLegacyFallback ? null : leadingControl);

	if (useLegacyFallback) {
		return <LegacySvgPptxPreview file={file} onExitFallback={() => setUseLegacyFallback(false)} />;
	}

	if (usePdfMode && file.pdfPreviewUrl) {
		return (
			<div className="flex h-full min-h-0 flex-col">
				{!hostedInFileBar ? <div className="inno-doc-standalone-bar flex items-center justify-start px-3 py-1.5 border-b border-inno-border bg-inno-surface">{leadingControl}</div> : null}
				<div className="min-h-0 flex-1">
					<PptxPdfPreview
						file={file}
						pdfPreviewUrl={file.pdfPreviewUrl}
						onSwitchToFast={() => setPdfModeKey(null)}
					/>
				</div>
			</div>
		);
	}

	return (
		<section className="inno-pdf-preview @container relative flex flex-col h-full min-h-0 text-inno-text bg-inno-workspace" aria-label={file.name} onKeyDownCapture={handleKeyDown}>
			{!hostedInFileBar ? <div className="inno-doc-standalone-bar flex items-center justify-start px-3 py-1.5 border-b border-inno-border bg-inno-surface">{leadingControl}</div> : null}
			<div className="inno-pdf-body relative flex flex-1 min-h-0">
				<div className="inno-pdf-main relative flex-1 min-w-0">
					{fastViewMode === "scroll" ? (
						<div key="scroll" ref={scrollHostRef} className="inno-ooxml-host workspace-scroll absolute inset-0 overflow-hidden focus-visible:outline-2 focus-visible:outline-inno-accent focus-visible:-outline-offset-2" tabIndex={0} aria-label={t("preview.documentPages")} />
					) : (
						<div key="single" ref={singleHostRef} className="inno-ooxml-single-stage workspace-scroll absolute inset-0 flex items-center justify-center overflow-auto px-4 pt-4 pb-[68px] overscroll-contain focus-visible:outline-2 focus-visible:outline-inno-accent focus-visible:-outline-offset-2 [&_canvas]:block [&_canvas]:max-w-full [&_canvas]:shadow-inno-soft" tabIndex={0} aria-label={t("preview.documentPages")} />
					)}
					{ready && !error ? (
						<div className="inno-pdf-toolbar absolute bottom-4 left-1/2 -translate-x-1/2 z-20 inline-flex flex-nowrap items-center gap-1 max-w-[calc(100%-24px)] px-2 py-1 rounded-full border border-inno-border-strong bg-[color-mix(in_srgb,var(--inno-surface)_84%,transparent)] backdrop-blur-[16px] backdrop-saturate-150 shadow-[var(--inno-shadow-panel,var(--inno-shadow-soft))] text-xs @max-[461px]:px-1.5 @max-[461px]:py-[3px] @max-[461px]:gap-0.5" role="group" aria-label={t("preview.pdfControls")}>
							<div className="inno-pdf-control-group flex items-center gap-0.5">
								<IconButton
									size="xs"
									shape="pill"
									aria-label={t("preview.previousPage")}
									title={t("preview.previousPage")}
									disabled={slide <= 1}
									onClick={() => goToSlide(slide - 1)}
								>
									<ChevronUp size={15} />
								</IconButton>
								<PreviewPageInput value={slideInput} page={slide} onChange={setSlideInput} onNavigate={goToSlide} />
								<span className="inno-pdf-page-count min-w-[24px] text-inno-text-subtle tabular-nums text-xs @max-[461px]:min-w-[22px]" aria-live="polite">/ {slideCount || "—"}</span>
								<IconButton
									size="xs"
									shape="pill"
									aria-label={t("preview.nextPage")}
									title={t("preview.nextPage")}
									disabled={slide >= slideCount}
									onClick={() => goToSlide(slide + 1)}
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
								{file.url ? (
									<IconButton
										size="xs"
										shape="pill"
										aria-label={t("files.download", "Download")}
										title={t("files.download", "Download")}
										onClick={downloadOriginal}
									>
										<Download size={14} />
									</IconButton>
								) : null}
							</div>
						</div>
					) : null}
					{!ready && !error ? (
						<div role="status" className="inno-pdf-status absolute inset-0 flex items-center justify-center flex-wrap gap-2 p-6 bg-inno-workspace text-inno-text-muted text-sm">
							<WorkingLogo />
							{t("preview.pptxLoading", "Rendering slides...")}
						</div>
					) : null}
					{error ? (
						<div role="alert" className="inno-pdf-status absolute inset-0 flex items-center justify-center flex-wrap gap-2 p-6 bg-inno-workspace text-inno-text-muted text-sm flex-col text-center">
							<div className="font-medium text-[var(--inno-text)]">{file.name}</div>
							<div className="text-xs text-[var(--inno-danger)]">
								{error === "PPTX_FAILED" ? t("preview.pptxFailed", "Failed to render presentation") : error}
							</div>
							<div className="flex flex-wrap justify-center gap-2">
								<Button size="xs" shape="pill" onClick={() => setAttempt((value) => value + 1)}>
									<RotateCcw size={14} />
									{t("preview.wordRetry")}
								</Button>
								{file.pdfPreviewUrl ? (
									<Button variant="secondary" size="xs" shape="pill" onClick={() => handleSelectMode("pdf")}>
										<FileText size={14} />
										{t("preview.wordPdfView")}
									</Button>
								) : null}
								{file.previewUrl ? (
									<Button variant="secondary" size="xs" shape="pill" onClick={() => setUseLegacyFallback(true)}>
										{t("preview.pptxUseLegacySvg")}
									</Button>
								) : null}
								{file.url ? (
									<Button variant="secondary" size="xs" shape="pill" onClick={downloadOriginal}>
										<Download size={14} />
										{t("files.download", "Download")}
									</Button>
								) : null}
							</div>
						</div>
					) : null}
				</div>
			</div>
		</section>
	);
});

export default PptxPreview;

/** High-fidelity PDF preview via LibreOffice Impress, matching Word's PDF view. */
function PptxPdfPreview({
	file,
	pdfPreviewUrl,
	onSwitchToFast,
}: {
	file: WorkspaceFileDetail;
	pdfPreviewUrl: string;
	onSwitchToFast: () => void;
}) {
	const { t } = useTranslation();
	const [attempt, setAttempt] = useState(0);
	const key = JSON.stringify([pdfPreviewUrl, file.path, file.updatedAt, file.size, attempt]);
	const [result, setResult] = useState({ key: "", url: "", errorCode: "" });

	useEffect(() => {
		const controller = new AbortController();

		(async () => {
			try {
				const sep = pdfPreviewUrl.includes("?") ? "&" : "?";
				const response = await apiRawFetch(`${pdfPreviewUrl}${sep}metadata=1`, { signal: controller.signal, cache: "no-store" });
				if (!response.ok) {
					const body = await response.json().catch(() => ({})) as { code?: string };
					throw new Error(body.code ?? "WORD_PREVIEW_FAILED");
				}
				const preview = await response.json() as { url?: string };
				if (!preview.url?.startsWith("/api/workspace/word-preview?")) throw new Error("WORD_PREVIEW_FAILED");
				if (controller.signal.aborted) return;
				setResult({ key, url: preview.url, errorCode: "" });
			} catch (error) {
				if (!controller.signal.aborted) setResult({ key, url: "", errorCode: error instanceof Error ? error.message : "WORD_PREVIEW_FAILED" });
			}
		})();
		return () => {
			controller.abort();
		};
	}, [key, pdfPreviewUrl]);

	if (result.key !== key) {
		return (
			<div role="status" className="flex h-full items-center justify-center gap-2 text-sm text-[var(--inno-text-muted)]">
				<WorkingLogo />
				{t("preview.pptxLoading", "Rendering slides...")}
			</div>
		);
	}
	if (result.errorCode) {
		const isMissingEngine = result.errorCode === "WORD_ENGINE_UNAVAILABLE";
		const messageKey = isMissingEngine ? "preview.wordEngineMissing"
			: result.errorCode === "WORD_ENGINE_INCOMPATIBLE" ? "preview.wordEngineIncompatible"
			: result.errorCode === "WORD_PREVIEW_BUSY" ? "preview.wordBusy"
			: result.errorCode === "WORD_PREVIEW_TOO_LARGE" ? "preview.wordTooLarge" : "preview.pptxFailed";
		return (
			<div role="alert" className="flex h-full items-center justify-center bg-[var(--inno-workspace-bg)] p-8">
				<div className="w-full max-w-xs space-y-4 text-center">
					{isMissingEngine ? (
						<div className="mx-auto flex h-9 w-9 items-center justify-center text-[var(--inno-text-subtle)]" aria-hidden="true">
							<FileText size={28} strokeWidth={1.4} />
						</div>
					) : null}
					<div className="space-y-1">
						<div className="text-sm font-medium text-[var(--inno-text)]">{file.name}</div>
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
						<Button variant="ghost" size="xs" shape="pill" onClick={onSwitchToFast}>
							{t("preview.wordSwitchToFast")}
						</Button>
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

/** Legacy server-side Python SVG fallback, kept only when client Canvas rendering fails. */
function LegacySvgPptxPreview({ file, onExitFallback }: { file: WorkspaceFileDetail; onExitFallback: () => void }) {
	const { t } = useTranslation();
	const [slides, setSlides] = useState<PptxSlide[]>([]);
	const [aspect, setAspect] = useState<number>(16 / 9);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState("");

	useEffect(() => {
		if (!file.previewUrl) {
			setError(t("preview.pptxFailed", "Failed to render presentation"));
			setLoading(false);
			return;
		}
		const controller = new AbortController();
		setLoading(true);
		setError("");
		setSlides([]);
		apiRawFetch(file.previewUrl, { signal: controller.signal })
			.then(async (res) => {
				if (!res.ok) {
					const body = await res.json().catch(() => ({}));
					throw new Error((body as { error?: string }).error || res.statusText);
				}
				return res.json() as Promise<PptxPreviewResult>;
			})
			.then((res) => {
				if (controller.signal.aborted) return;
				setSlides(res.slides);
				if (res.canvasPx && res.canvasPx[1] > 0) setAspect(res.canvasPx[0] / res.canvasPx[1]);
			})
			.catch((e) => {
				if (!controller.signal.aborted) setError(e instanceof Error ? e.message : t("preview.pptxFailed", "Failed to render presentation"));
			})
			.finally(() => { if (!controller.signal.aborted) setLoading(false); });
		return () => controller.abort();
	}, [file.previewUrl]);

	const downloadOriginal = () => {
		if (file.url) triggerDownload(`${file.url}${file.url.includes("?") ? "&" : "?"}download=1`);
	};

	if (loading) {
		return (
			<div role="status" className="flex h-full items-center justify-center gap-2 text-sm text-[var(--inno-text-muted)]">
				<WorkingLogo />
				{t("preview.pptxLoading", "Rendering slides...")}
			</div>
		);
	}
	if (error) {
		return (
			<div role="alert" className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-[var(--inno-text-muted)]">
				<div className="font-medium text-[var(--inno-text)]">{file.name}</div>
				<div className="text-xs text-[var(--inno-danger)]">{error}</div>
				<div className="flex flex-wrap justify-center gap-2">
					<Button size="xs" shape="pill" onClick={onExitFallback}>{t("preview.wordSwitchToFast")}</Button>
					<Button variant="secondary" size="xs" shape="pill" onClick={downloadOriginal}>
						<Download size={14} />
						{t("files.download", "Download")}
					</Button>
				</div>
			</div>
		);
	}

	return (
		<div className="workspace-scroll h-full overflow-auto bg-[var(--inno-workspace-bg)] p-4">
			<div className="mb-3 flex items-center justify-between gap-2">
				<div className="text-xs text-[var(--inno-text-muted)]">
					{t("preview.pptxCount", "{{count}} slides", { count: slides.length })}
				</div>
				<div className="flex items-center gap-2">
					<Button variant="ghost" size="xs" shape="pill" onClick={onExitFallback}>
						{t("preview.wordSwitchToFast")}
					</Button>
					<Button variant="secondary" size="xs" shape="pill" onClick={downloadOriginal}>
						<Download size={14} />
						{t("files.download", "Download")}
					</Button>
				</div>
			</div>
			<div className="mx-auto flex max-w-4xl flex-col gap-4">
				{slides.map((slide) => (
					<div
						key={slide.index}
						className="overflow-hidden rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface)] shadow-sm"
						style={{
							contentVisibility: "auto",
							containIntrinsicSize: `auto ${Math.max(180, Math.round(640 / aspect))}px`,
							contain: "layout style paint",
						}}
					>
						<div className="flex items-center justify-between border-b border-[var(--inno-border)] bg-[var(--inno-surface)] px-3 py-1">
							<span className="text-xs font-medium text-[var(--inno-text-subtle)]">
								{t("preview.pptxSlide", "Slide {{n}}", { n: slide.index })}
							</span>
						</div>
						<PptxSlideSvg svg={slide.svg} aspect={aspect} />
					</div>
				))}
			</div>
		</div>
	);
}

const PptxSlideSvg = memo(function PptxSlideSvg({ svg, aspect }: { svg: string; aspect: number }) {
	const sanitized = useMemo(() => sanitizeSvgMarkup(svg) ?? "", [svg]);
	return (
		<ShadowSvg
			svg={sanitized}
			shadowCss="svg{display:block;width:100%;height:100%;}"
			className="pptx-slide w-full bg-white"
			style={{ aspectRatio: String(aspect) }}
		/>
	);
});
