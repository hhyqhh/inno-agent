import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, ListTree, Maximize, Minus, Plus, RotateCcw } from "lucide-react";
// The core initializes pdfjsLib before the viewer module is evaluated.
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist";
import { EventBus, PDFLinkService, PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { Button, IconButton, WorkingLogo } from "../ui/index.js";
import { createTextLayerRestorer } from "./pdf-text-layers.js";
import { PreviewPageInput } from "./PreviewPageInput.js";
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
	const zoomLabelRef = useRef<HTMLSpanElement>(null);
	const viewerRef = useRef<PDFViewer | null>(null);
	const zoomRef = useRef<{ zoom: (factor: number) => void; reset: () => void; fit: () => void } | null>(null);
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
		const viewport = scrollContainer.parentElement!;
		const controller = new AbortController();
		const textLayers = createTextLayerRestorer(pagesHost);
		for (const event of ["pointerdown", "keydown", "beforematch", "copy"]) {
			scrollContainer.addEventListener(event, textLayers.finish, { capture: true, signal: controller.signal });
		}
		const eventBus = new EventBus();
		const linkService = new PDFLinkService({ eventBus, externalLinkTarget: 2, externalLinkRel: "noopener noreferrer" });
		// PDF.js 6 accepts abortSignal for its own scroll and resize listeners.
		const viewerOptions = { container: scrollContainer, viewer: pagesHost, eventBus, linkService, abortSignal: controller.signal };
		const viewer = new PDFViewer(viewerOptions);
		viewerRef.current = viewer;
		linkRef.current = linkService;
		linkService.setViewer(viewer);
		let fitting = true;
		let settledWidth = 0;
		let observedWidth = 0;
		let displayScale = 1;
		let preview: { top: number; height: number; gutter: number } | null = null;
		let pendingResize = false;

		// Keep PDF.js at 100% in fit mode. Scaling the scrollport and its hit
		// targets together preserves the native canvas, text ranges, page offsets
		// and links. PDF.js still sees its own unscaled scroll coordinates.
		const fitScale = (width: number) => {
			const page = viewer.getPageView(viewer.currentPageNumber - 1);
			if (!page || width <= PDF_SCROLLBAR_PADDING_PX) return 1;
			return Math.min(1, (width - PDF_SCROLLBAR_PADDING_PX) * page.scale / page.width);
		};
		const sizeScrollport = (ratio: number) => {
			const size = ratio === 1 ? "" : `${100 / ratio}%`;
			scrollContainer.style.width = size;
			scrollContainer.style.height = size;
			scrollContainer.style.transform = ratio === 1 ? "" : `scale(${ratio})`;
		};
		const showPreviewScale = (value: number) => {
			const label = zoomLabelRef.current;
			const percent = `${Math.round(value * 100)}%`;
			if (label && label.textContent !== percent) label.textContent = percent;
		};
		const clearPreview = () => {
			if (!preview) return;
			preview = null;
			showPreviewScale(displayScale);
			pagesHost.style.transform = "";
			pagesHost.style.width = "";
			pagesHost.style.willChange = "";
			scrollContainer.style.overflowX = "";
		};
		const applyFit = (width: number) => {
			if (!viewer.pagesCount || width <= 0) return;
			settledWidth = observedWidth = width;
			displayScale = fitScale(width);
			sizeScrollport(displayScale);
			setScale(displayScale);
		};
		const initialized = () => {
			if (disposed) return;
			applyFit(viewport.clientWidth);
			setPageCount(viewer.pagesCount);
			setReady(true);
		};
		const pageChanged = ({ pageNumber }: { pageNumber: number }) => {
			if (disposed) return;
			setPage(pageNumber);
			setPageInput(String(pageNumber));
		};
		const scaleChanged = ({ scale: nextScale }: { scale: number }) => {
			if (disposed || (fitting && nextScale === 1)) return;
			// An outline destination can carry its own explicit zoom.
			if (fitting) {
				fitting = false;
				setFitWidth(false);
				clearPreview();
				sizeScrollport(1);
			}
			displayScale = nextScale;
			setScale(nextScale);
		};
		const manualZoom = (next: number) => {
			fitting = false;
			setFitWidth(false);
			clearPreview();
			sizeScrollport(1);
			displayScale = Math.min(4, Math.max(0.25, next));
			setScale(displayScale);
			viewer.currentScale = displayScale;
		};
		const zoom = (factor: number) => manualZoom(displayScale * factor);
		zoomRef.current = {
			zoom,
			reset: () => {
				const wasAtOne = viewer.currentScale === 1;
				manualZoom(1);
				if (wasAtOne) viewer.update();
			},
			fit: () => {
				fitting = true;
				setFitWidth(true);
				clearPreview();
				applyFit(viewport.clientWidth);
				if (viewer.currentScale !== 1) viewer.currentScale = 1;
				else viewer.update();
			},
		};
		const renderFailed = ({ error }: { error?: unknown }) => { if (error && !disposed) setFailed(true); };
		eventBus.on("pagesinit", initialized);
		eventBus.on("pagechanging", pageChanged);
		eventBus.on("scalechanging", scaleChanged);
		eventBus.on("pagerendered", renderFailed);
		const previewResize = (width: number, height: number) => {
			if (!fitting || !settledWidth || !viewer.pagesCount) return;
			if (!preview) {
				preview = { top: scrollContainer.scrollTop, height: scrollContainer.scrollHeight, gutter: scrollContainer.clientLeft };
				pagesHost.style.width = `${settledWidth / displayScale}px`;
				pagesHost.style.willChange = "transform";
				scrollContainer.style.overflowX = "hidden";
			}
			const nextScale = fitScale(width);
			showPreviewScale(nextScale);
			const ratio = nextScale / displayScale;
			// The frozen page stack starts after the left stable gutter. Near
			// the last page the wider visible range must stop at the document end.
			const tx = (width - settledWidth * ratio) / (2 * displayScale) - preview.gutter;
			const maxTop = Math.max(0, preview.height - height / nextScale);
			const ty = preview.top - Math.min(preview.top, maxTop) * ratio;
			pagesHost.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${ratio})`;
		};
		const commitResize = (width: number) => {
			if (pendingResize) textLayers.restore(viewer.currentPageNumber);
			pendingResize = false;
			clearPreview();
			observedWidth = width;
			if (width <= 0 || !viewer.pagesCount || Math.abs(width - settledWidth) < 0.5) return;
			if (fitting) applyFit(width);
			else settledWidth = width;
			// Only newly visible pages need rendering. Changing PDF.js scale here
			// would clear selection and rebuild every loaded text layer.
			viewer.update();
		};
		const unsubscribeResizeEnd = subscribeLiveLayoutResizeEnd(() => {
			if (!disposed && pendingResize) commitResize(viewport.clientWidth);
		});
		const resize = new ResizeObserver((entries) => {
			const bounds = entries?.at(-1)?.contentRect;
			const width = bounds?.width ?? viewport.clientWidth;
			if (width <= 0 || Math.abs(width - observedWidth) < 0.5) return;
			observedWidth = width;
			if (isLiveLayoutResizing() || viewport.closest("[data-animate-width]")) {
				pendingResize = true;
				// ResizeObserver already runs between layout and paint. Queuing another
				// frame here clips the previous, wider page on every fast reversal.
				previewResize(width, bounds?.height ?? viewport.clientHeight);
			} else commitResize(width);
		});
		resize.observe(viewport);
		let wheelRaf = 0;
		let pendingWheelFactor = 1;
		// React wheel listeners are passive. A local non-passive listener keeps
		// Ctrl+wheel/trackpad pinch inside the document rather than zooming app UI.
		const wheelZoom = (event: WheelEvent) => {
			if (!(event.ctrlKey || event.metaKey) || event.altKey || !viewer.pagesCount || !event.deltaY) return;
			event.preventDefault();
			event.stopPropagation();
			const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scrollContainer.clientHeight : 1);
			pendingWheelFactor *= Math.exp(-delta * 0.002);
			if (!wheelRaf) {
				wheelRaf = window.requestAnimationFrame(() => {
					wheelRaf = 0;
					const factor = pendingWheelFactor;
					pendingWheelFactor = 1;
					if (!disposed) zoom(factor);
				});
			}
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
			controller.abort();
			textLayers.finish();
			zoomRef.current = null;
			clearPreview();
			sizeScrollport(1);
			resize.disconnect();
			if (wheelRaf) {
				window.cancelAnimationFrame(wheelRaf);
				wheelRaf = 0;
			}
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
	const zoom = (factor: number) => zoomRef.current?.zoom(factor);
	const resetZoom = () => zoomRef.current?.reset();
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
	return <section className="inno-pdf-preview inno-pdf-js @container relative flex flex-col h-full min-h-0 text-inno-text bg-inno-workspace" aria-label={name} onKeyDownCapture={handleKeyDown}>
		<div className="inno-pdf-body relative flex flex-1 min-h-0">
			{navigationOpen && pdfDocument ? <PdfNavigation document={pdfDocument} outline={outline} page={page} navigate={goToPage} close={() => setNavigationOpen(false)} navigateOutline={(item) => { if (item.dest) void linkRef.current?.goToDestination(item.dest).catch(() => undefined); }} /> : null}
			<div className="inno-pdf-main relative flex-1 min-w-0">
				<div ref={containerRef} className="inno-pdf-scroll workspace-scroll origin-top-left absolute inset-0 overflow-auto overscroll-contain pb-16 focus-visible:outline-2 focus-visible:outline-inno-accent focus-visible:-outline-offset-2" tabIndex={0} aria-label={t("preview.documentPages")}>
					<div ref={pagesRef} className="pdfViewer origin-top-left" />
				</div>
				{!failed ? (
					<div className="inno-pdf-toolbar absolute bottom-4 left-1/2 -translate-x-1/2 z-20 inline-flex w-max flex-wrap justify-center items-center gap-1 max-w-[calc(100%-24px)] px-2 py-1 rounded-full @max-[340px]:rounded-2xl @max-[340px]:w-[182px] border border-inno-border-strong bg-[color-mix(in_srgb,var(--inno-surface)_84%,transparent)] backdrop-blur-[16px] backdrop-saturate-150 shadow-[var(--inno-shadow-panel,var(--inno-shadow-soft))] text-xs @max-[461px]:px-1.5 @max-[461px]:py-[3px] @max-[461px]:gap-0.5" role="group" aria-label={t("preview.pdfControls")}>
						<div className="inno-pdf-control-group flex items-center gap-0.5">
							<IconButton size="xs" shape="pill" aria-label={t("preview.documentNavigation")} title={t("preview.documentNavigation")} aria-expanded={navigationOpen} disabled={!ready || failed} onClick={() => setNavigationOpen(!navigationOpen)}><ListTree size={15} /></IconButton>
						</div>
						<div className="inno-pdf-toolbar-divider w-px h-[14px] mx-0.5 bg-inno-border-strong shrink-0" aria-hidden="true" />
						<div className="inno-pdf-control-group flex items-center gap-0.5">
							<IconButton size="xs" shape="pill" aria-label={t("preview.previousPage")} title={t("preview.previousPage")} disabled={!ready || failed || page <= 1} onClick={() => goToPage(page - 1)}><ChevronUp size={15} /></IconButton>
							<PreviewPageInput value={pageInput} page={page} onChange={setPageInput} onNavigate={goToPage} disabled={!ready || failed} />
							<span className="inno-pdf-page-count min-w-[24px] text-inno-text-subtle tabular-nums text-xs @max-[461px]:min-w-[22px]" aria-live="polite">/ {pageCount || "—"}</span>
							<IconButton size="xs" shape="pill" aria-label={t("preview.nextPage")} title={t("preview.nextPage")} disabled={!ready || failed || page >= pageCount} onClick={() => goToPage(page + 1)}><ChevronDown size={15} /></IconButton>
						</div>
						<div className="inno-pdf-toolbar-divider w-px h-[14px] mx-0.5 bg-inno-border-strong shrink-0 @max-[340px]:hidden" aria-hidden="true" />
						<div className="inno-pdf-control-group flex items-center gap-0.5">
							<IconButton size="xs" shape="pill" aria-label={t("preview.zoomOut")} title={`${t("preview.zoomOut")} (Ctrl/⌘ −)`} aria-keyshortcuts="Control+- Meta+-" disabled={!ready || failed || scale <= 0.25} onClick={() => zoom(1 / 1.2)}><Minus size={14} /></IconButton>
							<Button variant="ghost" size="xs" shape="pill" className="inno-pdf-zoom w-[48px] px-0 text-center text-inno-text-muted tabular-nums" aria-label={t("preview.resetZoom")} title={`${t("preview.resetZoom")} (Ctrl/⌘ 0)`} aria-keyshortcuts="Control+0 Meta+0" disabled={!ready || failed} onClick={resetZoom}>
								<span ref={zoomLabelRef}>{ready ? `${Math.round(scale * 100)}%` : "—"}</span>
							</Button>
							<IconButton size="xs" shape="pill" aria-label={t("preview.zoomIn")} title={`${t("preview.zoomIn")} (Ctrl/⌘ +)`} aria-keyshortcuts="Control+= Meta+=" disabled={!ready || failed || scale >= 4} onClick={() => zoom(1.2)}><Plus size={14} /></IconButton>
							<IconButton size="xs" shape="pill" aria-label={t("preview.fitWidth")} title={t("preview.fitWidth")} aria-pressed={fitWidth} disabled={!ready || failed} onClick={() => zoomRef.current?.fit()}>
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
