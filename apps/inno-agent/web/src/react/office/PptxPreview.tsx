import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, Download, GalleryVertical, Maximize, Minus, Plus, Presentation, RotateCcw } from "lucide-react";
import { PptxScrollViewer, PptxViewer } from "@silurus/ooxml/pptx";
import { math } from "@silurus/ooxml/math";
import type { PptxPreviewResult, PptxSlide, WorkspaceFileDetail } from "../../types/workspace.js";
import { triggerDownload } from "../../api/workspace.js";
import { Button, IconButton, Input, Spinner } from "../ui/index.js";
import { createOoxmlFontSources } from "./ooxml-preview-utils.js";
import "./pdf-preview.css";

type PptxViewMode = "scroll" | "single";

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
	const [viewMode, setViewMode] = useState<PptxViewMode>("scroll");
	const [useLegacyFallback, setUseLegacyFallback] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const [ready, setReady] = useState(false);
	const [error, setError] = useState("");
	const [slide, setSlide] = useState(1);
	const [slideInput, setSlideInput] = useState("1");
	const [slideCount, setSlideCount] = useState(0);
	const [scale, setScale] = useState(1);

	const scrollHostRef = useRef<HTMLDivElement>(null);
	const singleCanvasRef = useRef<HTMLCanvasElement>(null);
	const scrollViewerRef = useRef<PptxScrollViewer | null>(null);
	const singleViewerRef = useRef<PptxViewer | null>(null);

	const sourceUrl = useMemo(() => versionedSourceUrl(file), [file.url, file.updatedAt, file.size]);

	// Reset fallback when switching files or after a save.
	useEffect(() => {
		setUseLegacyFallback(false);
		setSlide(1);
		setSlideInput("1");
	}, [sourceUrl]);

	useEffect(() => {
		if (useLegacyFallback) return;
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

		if (viewMode === "scroll") {
			const container = scrollHostRef.current;
			if (!container) return;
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
				refitOnResize: true,
				background: "transparent",
				gap: 16,
				paddingTop: 16,
				paddingBottom: 16,
				paddingLeft: 16,
				paddingRight: 16,
				onVisibleSlideChange: (topIndex, total) => {
					if (disposed) return;
					const nextSlide = topIndex + 1;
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
			scrollViewerRef.current = viewer;
			void viewer.load(sourceUrl)
				.then(() => {
					if (disposed) return;
					const total = viewer.slideCount;
					const current = Math.min(Math.max(1, viewer.topVisibleSlide + 1), Math.max(1, total));
					setSlideCount(total);
					setSlide(current);
					setSlideInput(String(current));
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
				scrollViewerRef.current = null;
				viewer.destroy();
			};
		}

		const canvas = singleCanvasRef.current;
		if (!canvas) return;
		const viewer = new PptxViewer(canvas, {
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
				await viewer.fitWidth().catch(() => undefined);
				if (disposed) return;
				setReady(true);
			})
			.catch((err) => {
				if (disposed) return;
				setError(err instanceof Error ? err.message : "PPTX_FAILED");
			});
		return () => {
			disposed = true;
			singleViewerRef.current = null;
			viewer.destroy();
		};
	}, [sourceUrl, viewMode, attempt, useLegacyFallback]);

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
		if (viewMode === "scroll") {
			scrollViewerRef.current?.scrollToSlide(value - 1, { behavior: "smooth" });
		} else {
			void singleViewerRef.current?.goToSlide(value - 1);
		}
	}, [slide, slideCount, viewMode]);

	const activeViewer = viewMode === "scroll" ? scrollViewerRef.current : singleViewerRef.current;
	const zoomIn = useCallback(() => { void activeViewer?.zoomIn(); }, [activeViewer]);
	const zoomOut = useCallback(() => { void activeViewer?.zoomOut(); }, [activeViewer]);
	const resetZoom = useCallback(() => { void activeViewer?.setScale(1); }, [activeViewer]);
	const fitWidth = useCallback(() => { void activeViewer?.fitWidth(); }, [activeViewer]);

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
			if (event.key === "PageUp" || (viewMode === "single" && event.key === "ArrowLeft")) goToSlide(Math.max(1, slide - 1));
			else if (event.key === "PageDown" || (viewMode === "single" && event.key === "ArrowRight")) goToSlide(Math.min(slideCount, slide + 1));
			else if (event.key === "Home") goToSlide(1);
			else if (event.key === "End") goToSlide(slideCount);
			else return;
		} else return;
		event.preventDefault();
		event.stopPropagation();
	};

	if (useLegacyFallback) {
		return <LegacySvgPptxPreview file={file} onExitFallback={() => setUseLegacyFallback(false)} />;
	}

	const nextMode: PptxViewMode = viewMode === "scroll" ? "single" : "scroll";

	return (
		<section className="inno-pdf-preview" aria-label={file.name} onKeyDownCapture={handleKeyDown}>
			<div className="inno-pdf-toolbar" role="group" aria-label={t("preview.pdfControls")}>
				<div className="inno-pdf-control-group">
					<IconButton
						size="xs"
						aria-label={t("preview.previousPage")}
						title={t("preview.previousPage")}
						disabled={!ready || !!error || slide <= 1}
						onClick={() => goToSlide(slide - 1)}
					>
						<ChevronUp size={16} />
					</IconButton>
					<Input
						size="sm"
						className="inno-pdf-page-input"
						aria-label={t("preview.currentPage")}
						inputMode="numeric"
						value={slideInput}
						disabled={!ready || !!error}
						onChange={(event) => setSlideInput(event.target.value)}
						onFocus={(event) => event.target.select()}
						onBlur={() => goToSlide(Number(slideInput))}
						onKeyDown={(event) => {
							if (event.key === "Enter") { event.preventDefault(); goToSlide(Number(slideInput)); }
							if (event.key === "Escape") setSlideInput(String(slide));
						}}
					/>
					<span className="inno-pdf-page-count" aria-live="polite">/ {slideCount || "—"}</span>
					<IconButton
						size="xs"
						aria-label={t("preview.nextPage")}
						title={t("preview.nextPage")}
						disabled={!ready || !!error || slide >= slideCount}
						onClick={() => goToSlide(slide + 1)}
					>
						<ChevronDown size={16} />
					</IconButton>
				</div>
				<div className="inno-pdf-control-group">
					<IconButton
						size="xs"
						aria-label={t("preview.zoomOut")}
						title={`${t("preview.zoomOut")} (Ctrl/⌘ −)`}
						aria-keyshortcuts="Control+- Meta+-"
						disabled={!ready || !!error || scale <= 0.25}
						onClick={zoomOut}
					>
						<Minus size={16} />
					</IconButton>
					<Button
						variant="ghost"
						size="xs"
						className="inno-pdf-zoom"
						aria-label={t("preview.resetZoom")}
						title={`${t("preview.resetZoom")} (Ctrl/⌘ 0)`}
						aria-keyshortcuts="Control+0 Meta+0"
						disabled={!ready || !!error}
						onClick={resetZoom}
					>
						{ready ? `${Math.round(scale * 100)}%` : "—"}
					</Button>
					<IconButton
						size="xs"
						aria-label={t("preview.zoomIn")}
						title={`${t("preview.zoomIn")} (Ctrl/⌘ +)`}
						aria-keyshortcuts="Control+= Meta+="
						disabled={!ready || !!error || scale >= 4}
						onClick={zoomIn}
					>
						<Plus size={16} />
					</IconButton>
					<Button
						variant="ghost"
						size="xs"
						aria-label={t("preview.fitWidth")}
						title={t("preview.fitWidth")}
						disabled={!ready || !!error}
						onClick={fitWidth}
					>
						<Maximize size={16} />
						<span className="inno-pdf-fit-label">{t("preview.fitWidth")}</span>
					</Button>
					<Button
						variant="ghost"
						size="xs"
						aria-label={nextMode === "single" ? t("preview.pptxSingleView") : t("preview.pptxScrollView")}
						title={nextMode === "single" ? t("preview.pptxSingleView") : t("preview.pptxScrollView")}
						disabled={!ready || !!error}
						onClick={() => setViewMode(nextMode)}
					>
						{nextMode === "single" ? <Presentation size={16} /> : <GalleryVertical size={16} />}
						<span className="inno-pdf-fit-label">
							{nextMode === "single" ? t("preview.pptxSingleView") : t("preview.pptxScrollView")}
						</span>
					</Button>
					{file.url ? (
						<IconButton
							size="xs"
							aria-label={t("files.download", "Download")}
							title={t("files.download", "Download")}
							onClick={downloadOriginal}
						>
							<Download size={16} />
						</IconButton>
					) : null}
				</div>
			</div>
			<div className="inno-pdf-body">
				<div className="inno-pdf-main">
					{viewMode === "scroll" ? (
						<div ref={scrollHostRef} className="inno-ooxml-host workspace-scroll" tabIndex={0} aria-label={t("preview.documentPages")} />
					) : (
						<div className="inno-ooxml-single-stage workspace-scroll" tabIndex={0} aria-label={t("preview.documentPages")}>
							<canvas ref={singleCanvasRef} />
						</div>
					)}
					{!ready && !error ? (
						<div role="status" className="inno-pdf-status">
							<Spinner size={16} />
							{t("preview.pptxLoading", "Rendering slides...")}
						</div>
					) : null}
					{error ? (
						<div role="alert" className="inno-pdf-status flex-col text-center">
							<div className="font-medium text-[var(--inno-text)]">{file.name}</div>
							<div className="text-xs text-[var(--inno-danger)]">
								{error === "PPTX_FAILED" ? t("preview.pptxFailed", "Failed to render presentation") : error}
							</div>
							<div className="flex flex-wrap justify-center gap-2">
								<Button size="xs" onClick={() => setAttempt((value) => value + 1)}>
									<RotateCcw size={14} />
									{t("preview.wordRetry")}
								</Button>
								{file.previewUrl ? (
									<Button variant="secondary" size="xs" onClick={() => setUseLegacyFallback(true)}>
										{t("preview.pptxUseLegacySvg")}
									</Button>
								) : null}
								{file.url ? (
									<Button variant="secondary" size="xs" onClick={downloadOriginal}>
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
		let cancelled = false;
		setLoading(true);
		setError("");
		setSlides([]);
		fetch(file.previewUrl)
			.then(async (res) => {
				if (!res.ok) {
					const body = await res.json().catch(() => ({}));
					throw new Error((body as { error?: string }).error || res.statusText);
				}
				return res.json() as Promise<PptxPreviewResult>;
			})
			.then((res) => {
				if (cancelled) return;
				setSlides(res.slides);
				if (res.canvasPx && res.canvasPx[1] > 0) setAspect(res.canvasPx[0] / res.canvasPx[1]);
			})
			.catch((e) => {
				if (!cancelled) setError(e instanceof Error ? e.message : t("preview.pptxFailed", "Failed to render presentation"));
			})
			.finally(() => { if (!cancelled) setLoading(false); });
		return () => { cancelled = true; };
	}, [file.previewUrl]);

	const downloadOriginal = () => {
		if (file.url) triggerDownload(`${file.url}${file.url.includes("?") ? "&" : "?"}download=1`);
	};

	if (loading) {
		return (
			<div role="status" className="flex h-full items-center justify-center gap-2 text-sm text-[var(--inno-text-muted)]">
				<Spinner size={16} />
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
					<Button size="xs" onClick={onExitFallback}>{t("preview.wordSwitchToFast")}</Button>
					<Button variant="secondary" size="xs" onClick={downloadOriginal}>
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
					<Button variant="ghost" size="xs" onClick={onExitFallback}>
						{t("preview.wordSwitchToFast")}
					</Button>
					<Button variant="secondary" size="xs" onClick={downloadOriginal}>
						<Download size={14} />
						{t("files.download", "Download")}
					</Button>
				</div>
			</div>
			<div className="mx-auto flex max-w-4xl flex-col gap-4">
				{slides.map((slide) => (
					<div
						key={slide.index}
						className="overflow-hidden rounded-lg border border-[var(--inno-border)] bg-white shadow-sm"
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
	const markup = useMemo(() => ({ __html: svg }), [svg]);
	return <div className="pptx-slide w-full" style={{ aspectRatio: String(aspect) }} dangerouslySetInnerHTML={markup} />;
});
