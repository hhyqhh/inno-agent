import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, ListTree, Maximize, Minus, Plus, RotateCcw } from "lucide-react";
// The core initializes pdfjsLib before the viewer module is evaluated.
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist";
import { EventBus, PDFLinkService, PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { Button, IconButton, Input, WorkingLogo } from "../ui/index.js";
import { isLiveLayoutResizing, subscribeLiveLayoutResizeEnd } from "../hooks.js";
import PdfNavigation, { type PdfOutlineItem } from "./PdfNavigation.js";
import "pdfjs-dist/web/pdf_viewer.css";

GlobalWorkerOptions.workerSrc = workerUrl;

// Match PDF.js's SCROLLBAR_PADDING (40px) so GPU-scaled preview margins match
// the post-release page-width layout without a horizontal snap on settle.
const PDF_SCROLLBAR_PADDING_PX = 40;

/** PDF.js owns page virtualization, selectable text and fixed paper geometry. */
export default function PdfPreview({ url, name }: { url: string; name: string }) {
	const { t } = useTranslation();
	const containerRef = useRef<HTMLDivElement>(null);
	const pagesRef = useRef<HTMLDivElement>(null);
	const viewerRef = useRef<PDFViewer | null>(null);
	const linkRef = useRef<PDFLinkService | null>(null);
	const [pdfDocument, setPdfDocument] = useState<PDFDocumentProxy | null>(null);
	const [outline, setOutline] = useState<PdfOutlineItem[] | null>(null);
	const [navigationOpen, setNavigationOpen] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const [ready, setReady] = useState(false);
	const [failed, setFailed] = useState(false);
	const [page, setPage] = useState(1);
	const [pageInput, setPageInput] = useState("1");
	const [pageCount, setPageCount] = useState(0);
	const [scale, setScale] = useState(1);
	const [fitWidth, setFitWidth] = useState(true);

	useEffect(() => {
		let disposed = false;
		setReady(false);
		setFailed(false);
		setPage(1);
		setPageInput("1");
		setPageCount(0);
		setFitWidth(true);
		setPdfDocument(null);
		setOutline(null);
		const scrollContainer = containerRef.current!;
		const pagesHost = pagesRef.current!;
		const eventBus = new EventBus();
		const linkService = new PDFLinkService({ eventBus, externalLinkTarget: 2, externalLinkRel: "noopener noreferrer" });
		const viewer = new PDFViewer({ container: scrollContainer, viewer: pagesHost, eventBus, linkService });
		viewerRef.current = viewer;
		linkRef.current = linkService;
		linkService.setViewer(viewer);
		let lastSettledWidth = 0;
		let lastObservedWidth = 0;
		let dragPreviewActive = false;
		let dragPreviewBaseWidth = 0;
		let dragPreviewScrollTop = 0;
		let pendingLiveResize = false;
		const initialized = () => {
			if (disposed) return;
			viewer.currentScaleValue = "page-width";
			const initialWidth = scrollContainer.clientWidth;
			if (initialWidth > 0) {
				lastSettledWidth = initialWidth;
				lastObservedWidth = initialWidth;
			}
			setPageCount(viewer.pagesCount);
			setReady(true);
		};
		const pageChanged = ({ pageNumber }: { pageNumber: number }) => {
			if (disposed) return;
			setPage(pageNumber);
			setPageInput(String(pageNumber));
		};
		const scaleChanged = ({ scale: nextScale, presetValue }: { scale: number; presetValue?: string }) => {
			if (disposed) return;
			setScale(nextScale);
			setFitWidth(presetValue === "page-width");
		};
		const renderFailed = ({ error }: { error?: unknown }) => { if (error && !disposed) setFailed(true); };
		eventBus.on("pagesinit", initialized);
		eventBus.on("pagechanging", pageChanged);
		eventBus.on("scalechanging", scaleChanged);
		eventBus.on("pagerendered", renderFailed);
		const refreshViewer = () => {
			// Recompute fit-width when the split pane changes, preserving explicit zoom.
			// PDFViewer.#setScaleUpdatePages already runs update() when scale changes;
			// avoid a second redundant update pass that re-triggers rendering work.
			if (viewer.currentScaleValue === "page-width") {
				const prevScale = viewer.currentScale;
				viewer.currentScaleValue = "page-width";
				if (viewer.currentScale === prevScale) viewer.update();
			} else {
				viewer.update();
			}
		};
		const applyDragPreviewTransform = (nextWidth: number) => {
			if (!viewer.pagesCount || viewer.currentScaleValue !== "page-width" || nextWidth <= 0) return;
			if (!dragPreviewActive) {
				const baseWidth = lastSettledWidth > 0 ? lastSettledWidth : scrollContainer.clientWidth;
				if (baseWidth <= 0) return;
				dragPreviewActive = true;
				dragPreviewBaseWidth = baseWidth;
				dragPreviewScrollTop = scrollContainer.scrollTop;
				// Pin .pdfViewer to its pre-drag layout width once so every subsequent
				// drag frame only updates a composited transform with zero internal relayout.
				pagesHost.style.width = `${baseWidth}px`;
				pagesHost.style.transformOrigin = "0 0";
				pagesHost.style.willChange = "transform";
				scrollContainer.style.overflowX = "hidden";
			}
			const baseWidth = dragPreviewBaseWidth;
			const effectiveBase = baseWidth - PDF_SCROLLBAR_PADDING_PX;
			const effectiveNext = nextWidth - PDF_SCROLLBAR_PADDING_PX;
			const rawRatio = effectiveBase > PDF_SCROLLBAR_PADDING_PX && effectiveNext > PDF_SCROLLBAR_PADDING_PX
				? effectiveNext / effectiveBase
				: nextWidth / baseWidth;
			const ratio = Math.max(0.2, Math.min(4, rawRatio));
			const tx = (nextWidth - baseWidth * ratio) / 2;
			// Anchor the vertical transform around the viewport's current top line so
			// mid-document pages stay fixed in view while scaling.
			const ty = dragPreviewScrollTop * (1 - ratio);
			pagesHost.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${ratio})`;
		};
		const clearDragPreviewTransform = () => {
			if (!dragPreviewActive) return;
			dragPreviewActive = false;
			dragPreviewBaseWidth = 0;
			pagesHost.style.transform = "";
			pagesHost.style.transformOrigin = "";
			pagesHost.style.willChange = "";
			pagesHost.style.width = "";
			scrollContainer.style.overflowX = "";
		};
		const settleLiveResize = () => {
			if (disposed || (!dragPreviewActive && !pendingLiveResize)) return;
			const wasFitWidthPreview = dragPreviewActive;
			pendingLiveResize = false;
			clearDragPreviewTransform();
			const settledWidth = scrollContainer.clientWidth || lastObservedWidth;
			// Cancelling a drag (e.g. Escape) returns to the pre-drag width; removing
			// the GPU transform already restores the crisp canvas without re-rastering.
			if (wasFitWidthPreview && lastSettledWidth > 0 && Math.abs(settledWidth - lastSettledWidth) < 0.5) {
				lastObservedWidth = settledWidth;
				return;
			}
			if (settledWidth > 0) {
				lastSettledWidth = settledWidth;
				lastObservedWidth = settledWidth;
			}
			refreshViewer();
		};
		const unsubscribeResizeEnd = subscribeLiveLayoutResizeEnd(settleLiveResize);
		const resize = new ResizeObserver((entries) => {
			// Page re-rasters change the height at constant width; only real width
			// deltas need a fit pass.
			const entry = entries?.[entries.length - 1];
			const width = entry?.contentRect.width ?? scrollContainer.clientWidth ?? 0;
			if (entry && Math.abs(width - lastObservedWidth) < 0.5) return;
			lastObservedWidth = width;
			// During a live splitter drag or window resize, skip PDF.js page resets
			// and canvas/textLayer re-rasterization completely; use a GPU-composited
			// transform preview and re-render crisply once on release.
			if (isLiveLayoutResizing()) {
				pendingLiveResize = true;
				applyDragPreviewTransform(width);
				return;
			}
			pendingLiveResize = false;
			clearDragPreviewTransform();
			if (width > 0) lastSettledWidth = width;
			refreshViewer();
		});
		resize.observe(scrollContainer);
		// React wheel listeners are passive. A local non-passive listener keeps
		// Ctrl+wheel/trackpad pinch inside the document rather than zooming app UI.
		const wheelZoom = (event: WheelEvent) => {
			if (!(event.ctrlKey || event.metaKey) || event.altKey || !viewer.pagesCount || !event.deltaY) return;
			event.preventDefault();
			event.stopPropagation();
			const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scrollContainer.clientHeight : 1);
			viewer.currentScale = Math.min(4, Math.max(0.25, viewer.currentScale * Math.exp(-delta * 0.002)));
		};
		scrollContainer.addEventListener("wheel", wheelZoom, { passive: false });
		// Keep URL loading so PDF.js can range-fetch large converted documents.
		// pdfjs-dist v6 removed isEvalSupported (eval is disabled by default).
		const task = getDocument({ url, useSystemFonts: true });
		void task.promise.then(async (document) => {
			if (disposed) return;
			setPdfDocument(document);
			linkService.setDocument(document);
			viewer.setDocument(document);
			const documentOutline = await document.getOutline().catch(() => []);
			if (!disposed) setOutline(documentOutline ?? []);
		}).catch(() => { if (!disposed) setFailed(true); });
		return () => {
			disposed = true;
			unsubscribeResizeEnd();
			clearDragPreviewTransform();
			resize.disconnect();
			scrollContainer.removeEventListener("wheel", wheelZoom);
			eventBus.off("pagesinit", initialized);
			eventBus.off("pagechanging", pageChanged);
			eventBus.off("scalechanging", scaleChanged);
			eventBus.off("pagerendered", renderFailed);
			viewer.setDocument(null!);
			linkService.setDocument(null!);
			viewerRef.current = null;
			linkRef.current = null;
			void task.destroy().catch(() => undefined);
		};
	}, [url, attempt]);

	const goToPage = (value: number) => {
		if (!viewerRef.current || !Number.isInteger(value) || value < 1 || value > pageCount) {
			setPageInput(String(page));
			return;
		}
		viewerRef.current.currentPageNumber = value;
		setPageInput(String(value));
	};
	const zoom = (factor: number) => {
		if (viewerRef.current) viewerRef.current.currentScale = Math.min(4, Math.max(0.25, viewerRef.current.currentScale * factor));
	};
	const resetZoom = () => { if (viewerRef.current) viewerRef.current.currentScale = 1; };
	const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
		if (!ready || failed || event.defaultPrevented || event.altKey || event.nativeEvent.isComposing) return;
		const target = event.target as HTMLElement;
		if (target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return;
		if (event.ctrlKey || event.metaKey) {
			if (event.key === "+" || event.key === "=") zoom(1.2);
			else if (event.key === "-" || event.key === "_") zoom(1 / 1.2);
			else if (event.key === "0") resetZoom();
			else return;
		} else if (!event.shiftKey && target.closest(".inno-pdf-scroll")) {
			if (event.key === "PageUp") goToPage(Math.max(1, page - 1));
			else if (event.key === "PageDown") goToPage(Math.min(pageCount, page + 1));
			else if (event.key === "Home") goToPage(1);
			else if (event.key === "End") goToPage(pageCount);
			else return;
		} else return;
		event.preventDefault();
		event.stopPropagation();
	};
	return <section className="inno-pdf-preview @container relative flex flex-col h-full min-h-0 text-inno-text bg-inno-workspace" aria-label={name} onKeyDownCapture={handleKeyDown}>
		<div className="inno-pdf-body relative flex flex-1 min-h-0">
			{navigationOpen && pdfDocument ? <PdfNavigation document={pdfDocument} outline={outline} page={page} navigate={goToPage} close={() => setNavigationOpen(false)} navigateOutline={(item) => { if (item.dest) void linkRef.current?.goToDestination(item.dest).catch(() => undefined); }} /> : null}
			<div className="inno-pdf-main relative flex-1 min-w-0">
				<div ref={containerRef} className="inno-pdf-scroll workspace-scroll absolute inset-0 overflow-auto overscroll-contain pb-16 focus-visible:outline-2 focus-visible:outline-inno-accent focus-visible:-outline-offset-2" tabIndex={0} aria-label={t("preview.documentPages")}>
					<div ref={pagesRef} className="pdfViewer" />
				</div>
				{!failed ? (
					<div className="inno-pdf-toolbar absolute bottom-4 left-1/2 -translate-x-1/2 z-20 inline-flex flex-nowrap items-center gap-1 max-w-[calc(100%-24px)] px-2 py-1 rounded-full border border-inno-border-strong bg-[color-mix(in_srgb,var(--inno-surface)_84%,transparent)] backdrop-blur-[16px] backdrop-saturate-150 shadow-[var(--inno-shadow-panel,var(--inno-shadow-soft))] text-xs @max-[461px]:px-1.5 @max-[461px]:py-[3px] @max-[461px]:gap-0.5" role="group" aria-label={t("preview.pdfControls")}>
						<div className="inno-pdf-control-group flex items-center gap-0.5">
							<IconButton size="xs" shape="pill" aria-label={t("preview.documentNavigation")} title={t("preview.documentNavigation")} aria-expanded={navigationOpen} disabled={!ready || failed} onClick={() => setNavigationOpen(!navigationOpen)}><ListTree size={15} /></IconButton>
						</div>
						<div className="inno-pdf-toolbar-divider w-px h-[14px] mx-0.5 bg-inno-border-strong shrink-0" aria-hidden="true" />
						<div className="inno-pdf-control-group flex items-center gap-0.5">
							<IconButton size="xs" shape="pill" aria-label={t("preview.previousPage")} title={t("preview.previousPage")} disabled={!ready || failed || page <= 1} onClick={() => goToPage(page - 1)}><ChevronUp size={15} /></IconButton>
							<Input size="sm" className="inno-pdf-page-input w-[40px] h-[24px] px-1 text-center tabular-nums rounded-full @max-[461px]:w-[34px]" aria-label={t("preview.currentPage")} inputMode="numeric" value={pageInput} disabled={!ready || failed}
								onChange={(event) => setPageInput(event.target.value)} onFocus={(event) => event.target.select()} onBlur={() => goToPage(Number(pageInput))}
								onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); goToPage(Number(pageInput)); } if (event.key === "Escape") setPageInput(String(page)); }} />
							<span className="inno-pdf-page-count min-w-[24px] text-inno-text-subtle tabular-nums text-xs @max-[461px]:min-w-[22px]" aria-live="polite">/ {pageCount || "—"}</span>
							<IconButton size="xs" shape="pill" aria-label={t("preview.nextPage")} title={t("preview.nextPage")} disabled={!ready || failed || page >= pageCount} onClick={() => goToPage(page + 1)}><ChevronDown size={15} /></IconButton>
						</div>
						<div className="inno-pdf-toolbar-divider w-px h-[14px] mx-0.5 bg-inno-border-strong shrink-0" aria-hidden="true" />
						<div className="inno-pdf-control-group flex items-center gap-0.5">
							<IconButton size="xs" shape="pill" aria-label={t("preview.zoomOut")} title={`${t("preview.zoomOut")} (Ctrl/⌘ −)`} aria-keyshortcuts="Control+- Meta+-" disabled={!ready || failed || scale <= 0.25} onClick={() => zoom(1 / 1.2)}><Minus size={14} /></IconButton>
							<Button variant="ghost" size="xs" shape="pill" className="inno-pdf-zoom min-w-[44px] text-center text-inno-text-muted tabular-nums @max-[461px]:min-w-[38px]" aria-label={t("preview.resetZoom")} title={`${t("preview.resetZoom")} (Ctrl/⌘ 0)`} aria-keyshortcuts="Control+0 Meta+0" disabled={!ready || failed} onClick={resetZoom}>{ready ? `${Math.round(scale * 100)}%` : "—"}</Button>
							<IconButton size="xs" shape="pill" aria-label={t("preview.zoomIn")} title={`${t("preview.zoomIn")} (Ctrl/⌘ +)`} aria-keyshortcuts="Control+= Meta+=" disabled={!ready || failed || scale >= 4} onClick={() => zoom(1.2)}><Plus size={14} /></IconButton>
							<IconButton size="xs" shape="pill" aria-label={t("preview.fitWidth")} title={t("preview.fitWidth")} aria-pressed={fitWidth} disabled={!ready || failed} onClick={() => { if (viewerRef.current) viewerRef.current.currentScaleValue = "page-width"; }}>
								<Maximize size={14} />
							</IconButton>
						</div>
					</div>
				) : null}
				{!ready && !failed ? <div role="status" className="inno-pdf-status absolute inset-0 flex items-center justify-center flex-wrap gap-2 p-6 bg-inno-workspace text-inno-text-muted text-sm"><WorkingLogo />{t("preview.wordOpening")}</div> : null}
				{failed ? <div role="alert" className="inno-pdf-status absolute inset-0 flex items-center justify-center flex-wrap gap-2 p-6 bg-inno-workspace text-inno-text-muted text-sm"><span>{t("preview.docxFailed")}</span><Button size="xs" shape="pill" onClick={() => setAttempt((value) => value + 1)}><RotateCcw size={14} />{t("preview.wordRetry")}</Button></div> : null}
			</div>
		</div>
	</section>;
}
