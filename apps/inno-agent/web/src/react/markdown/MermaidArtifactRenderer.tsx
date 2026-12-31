import { Check, Copy, Download, Maximize2, MoreHorizontal, RotateCcw, Workflow, ZoomIn, ZoomOut } from "lucide-react";
import { Fragment, useCallback, useContext, useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { mermaid, type MermaidConfig } from "@streamdown/mermaid";
import { StreamdownContext, type CustomRendererProps } from "streamdown";
import { cn, SegmentedControl, ShadowSvg, useCopyText } from "../ui/index.js";
import { useThemeStore } from "../../stores/theme-store.js";
import { sanitizeSvgMarkup } from "../../utils/sanitize-markup.js";
import { CardCollapseBody, CardTitleToggle } from "./CardHeader.js";
import {
	downloadBlob,
	MARKDOWN_CONTENT_HEADER_CLASS,
	MarkdownFullscreenDialog,
	MarkdownToolbar,
	MarkdownToolbarDivider,
	MarkdownToolbarGroup,
	ToolbarIconButton,
	ToolbarMenu,
	ToolbarMenuItem,
	markdownControlEnabled,
	markdownToolbarEnabled,
} from "./shared.js";

// Serialize Mermaid renders globally (modeled on zai-org/ZCode mermaid-block.tsx):
// Mermaid mutates global initialize/DOM state during render(), so concurrent
// renders in the same message otherwise race on theme/diagram configuration.
let mermaidRenderQueue: Promise<unknown> = Promise.resolve();
function enqueueMermaidRender<T>(task: () => Promise<T>): Promise<T> {
	const run = mermaidRenderQueue.then(task, task);
	mermaidRenderQueue = run.then(() => undefined, () => undefined);
	return run;
}

const MERMAID_COLOR_SENTINEL = "#010203";

/**
 * Normalize CSS theme tokens (including Tailwind v4 `oklab`/`color-mix`) to
 * classic `rgb()`/`rgba()` strings via a 1x1 canvas because Mermaid's internal
 * `khroma` color parser rejects modern CSS color functions.
 */
function resolveThemeCssColor(variableName: string, fallback: string): string {
	if (typeof document === "undefined" || !document.body) return fallback;
	const probe = document.createElement("span");
	probe.style.color = `var(${variableName})`;
	probe.style.position = "absolute";
	probe.style.visibility = "hidden";
	probe.style.pointerEvents = "none";
	document.body.appendChild(probe);
	try {
		const computed = getComputedStyle(probe).color;
		if (!computed) return fallback;
		const canvas = document.createElement("canvas");
		canvas.width = 1;
		canvas.height = 1;
		const ctx = canvas.getContext("2d", { willReadFrequently: true });
		if (!ctx) return fallback;
		ctx.globalCompositeOperation = "copy";
		ctx.clearRect(0, 0, 1, 1);
		ctx.fillStyle = MERMAID_COLOR_SENTINEL;
		const sentinel = ctx.fillStyle;
		ctx.fillStyle = computed;
		if (ctx.fillStyle === sentinel) return fallback;
		ctx.fillRect(0, 0, 1, 1);
		const [r = 0, g = 0, b = 0, a = 255] = ctx.getImageData(0, 0, 1, 1).data;
		const alpha = +(a / 255).toFixed(3);
		return alpha >= 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${alpha})`;
	} catch {
		return fallback;
	} finally {
		probe.remove();
	}
}

function buildMermaidConfig(colorMode: "light" | "dark"): MermaidConfig {
	const dark = colorMode === "dark";
	const background = resolveThemeCssColor("--inno-surface", dark ? "#303030" : "#ffffff");
	const surface = resolveThemeCssColor("--inno-surface-muted", dark ? "#27272a" : "#f4f4f5");
	const text = resolveThemeCssColor("--inno-text", dark ? "#f4f4f5" : "#18181b");
	const border = resolveThemeCssColor("--inno-border-strong", dark ? "#52525b" : "#d4d4d8");
	const subtle = resolveThemeCssColor("--inno-text-muted", dark ? "#a1a1aa" : "#52525b");
	return {
		// htmlLabels: false avoids `<foreignObject>` HTML labels, reducing SVG XSS
		// surface and keeping downloaded `.svg` diagrams portable across viewers.
		htmlLabels: false,
		securityLevel: "strict",
		startOnLoad: false,
		suppressErrorRendering: true,
		fontFamily: "inherit",
		theme: "base",
		themeVariables: {
			darkMode: dark,
			background: "transparent",
			primaryColor: surface,
			primaryTextColor: text,
			primaryBorderColor: border,
			lineColor: subtle,
			secondaryColor: background,
			tertiaryColor: surface,
			textColor: text,
			mainBkg: surface,
			nodeBorder: border,
			clusterBkg: background,
			clusterBorder: border,
			edgeLabelBackground: background,
			actorBkg: background,
			actorBorder: border,
			actorTextColor: text,
		},
	};
}

type MermaidView = "chart" | "code";
type MermaidPan = { x: number; y: number };

const MIN_MERMAID_ZOOM = 0.25;
const MAX_MERMAID_ZOOM = 4;
const MERMAID_ZOOM_STEP = 0.25;

function clampMermaidZoom(value: number): number {
	return Math.min(MAX_MERMAID_ZOOM, Math.max(MIN_MERMAID_ZOOM, Math.round(value * 100) / 100));
}

function getMermaidAspectRatio(svg: string): number | null {
	const viewBox = /\bviewBox\s*=\s*["']([^"']+)["']/i.exec(svg)?.[1]
		?.trim()
		.split(/[\s,]+/)
		.map(Number);
	if (!viewBox || viewBox.length < 4 || !Number.isFinite(viewBox[2]) || !Number.isFinite(viewBox[3]) || viewBox[2] <= 0 || viewBox[3] <= 0) return null;
	return viewBox[2] / viewBox[3];
}

function MermaidViewSwitcher({
	view,
	isFullscreen = false,
	onViewChange,
}: {
	view: MermaidView;
	isFullscreen?: boolean;
	onViewChange: (view: MermaidView) => void;
}) {
	const { t } = useTranslation();
	return (
		<SegmentedControl
			shape="pill"
			size="compact"
			ariaLabel={t("markdown.mermaidView", "Mermaid 视图")}
			className={
				isFullscreen
					? "shrink-0"
					: "shrink-0 @max-[355px]/card:order-3 @max-[355px]/card:w-full @max-[355px]/card:justify-center"
			}
			value={view}
			onValueChange={onViewChange}
			items={[
				{ value: "chart", ariaLabel: t("markdown.mermaidChart", "图表"), label: t("markdown.mermaidChart", "图表") },
				{ value: "code", ariaLabel: t("markdown.mermaidCode", "代码"), label: t("markdown.mermaidCode", "代码") },
			]}
		/>
	);
}

function MermaidToolbar({
	view,
	zoom,
	isFullscreen,
	moreOpen,
	moreId,
	onZoomChange,
	onReset,
	onCopy,
	onDownload,
	onFullscreen,
	onMoreOpenChange,
	canDownload,
	canReset,
	canCopy,
	copyEnabled,
	downloadEnabled,
	fullscreenEnabled,
	panZoomEnabled,
	copied,
}: {
	view: MermaidView;
	zoom: number;
	isFullscreen: boolean;
	moreOpen: boolean;
	moreId: string;
	onZoomChange: (delta: number) => void;
	onReset: () => void;
	onCopy: () => void | Promise<void>;
	onDownload: () => void;
	onFullscreen: () => void;
	onMoreOpenChange: (open: boolean) => void;
	canDownload: boolean;
	canReset: boolean;
	canCopy: boolean;
	copyEnabled: boolean;
	downloadEnabled: boolean;
	fullscreenEnabled: boolean;
	panZoomEnabled: boolean;
	copied: boolean;
}) {
	const { t } = useTranslation();
	const hasMoreActions = downloadEnabled;
	const panZoomDisabled = view === "code";
	return (
		<MarkdownToolbar label={t("markdown.mermaidView", "Mermaid 视图")}>
			{panZoomEnabled ? (
				<>
					<MarkdownToolbarGroup>
						<ToolbarIconButton label={t("markdown.zoomOut", "缩小")} disabled={panZoomDisabled || zoom <= MIN_MERMAID_ZOOM} onClick={() => onZoomChange(-MERMAID_ZOOM_STEP)}><ZoomOut size={15} /></ToolbarIconButton>
						<ToolbarIconButton label={t("markdown.zoomIn", "放大")} disabled={panZoomDisabled || zoom >= MAX_MERMAID_ZOOM} onClick={() => onZoomChange(MERMAID_ZOOM_STEP)}><ZoomIn size={15} /></ToolbarIconButton>
						<ToolbarIconButton label={t("markdown.resetView", "重置视图")} disabled={panZoomDisabled || !canReset} onClick={onReset}><RotateCcw size={15} /></ToolbarIconButton>
					</MarkdownToolbarGroup>
					<MarkdownToolbarDivider />
				</>
			) : null}
			{copyEnabled || (fullscreenEnabled && !isFullscreen) || hasMoreActions ? (
				<MarkdownToolbarGroup>
					{copyEnabled ? <ToolbarIconButton label={copied ? t("markdown.copied", "已复制") : t("markdown.copyCode", "复制代码")} copied={copied} disabled={!canCopy} onClick={onCopy}>
						{copied ? <Check size={15} /> : <Copy size={15} />}
					</ToolbarIconButton> : null}
					{fullscreenEnabled && !isFullscreen ? (
						<ToolbarIconButton label={t("markdown.fullscreen", "放大查看")} onClick={onFullscreen}>
							<Maximize2 size={15} />
						</ToolbarIconButton>
					) : null}
					{hasMoreActions ? <ToolbarMenu
						trigger={<ToolbarIconButton label={t("markdown.moreTools", "更多")} menu expanded={moreOpen} aria-controls={moreId}><MoreHorizontal size={15} /></ToolbarIconButton>}
						id={moreId}
						open={moreOpen}
						onOpenChange={onMoreOpenChange}
						label={t("markdown.moreTools", "更多")}
					>
							{downloadEnabled ? <ToolbarMenuItem label={t("markdown.downloadDiagram", "下载图表")} disabled={!canDownload} onClick={onDownload}><Download size={14} /></ToolbarMenuItem> : null}
					</ToolbarMenu> : null}
				</MarkdownToolbarGroup>
			) : null}
		</MarkdownToolbar>
	);
}

function MermaidSurface({
	view,
	code,
	svg,
	loading,
	error,
	zoom,
	pan,
	aspectRatio,
	isFullscreen,
	loadingLabel,
	errorLabel,
	chartLabel,
	onPanChange,
	onZoomSet,
}: {
	view: MermaidView;
	code: string;
	svg: string | null;
	loading: boolean;
	error: boolean;
	zoom: number;
	pan: MermaidPan;
	aspectRatio: number | null;
	isFullscreen: boolean;
	loadingLabel: string;
	errorLabel: string;
	chartLabel: string;
	onPanChange: (pan: MermaidPan) => void;
	onZoomSet: (zoom: number) => void;
}) {
	const dragRef = useRef<{ pointerId: number; startX: number; startY: number; pan: MermaidPan } | null>(null);
	// Multi-touch tracking: two active pointers switch from pan to pinch zoom.
	const activePointersRef = useRef(new Map<number, { x: number; y: number }>());
	const pinchRef = useRef<{ startDist: number; startZoom: number; startPan: MermaidPan; midX: number; midY: number } | null>(null);
	const [dragging, setDragging] = useState(false);
	const canDrag = view === "chart" && Boolean(svg) && !loading && !error;

	const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (!canDrag || (event.pointerType === "mouse" && event.button !== 0)) return;
		event.currentTarget.setPointerCapture?.(event.pointerId);
		activePointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
		if (activePointersRef.current.size === 2) {
			const [a, b] = [...activePointersRef.current.values()];
			// Zoom toward the pinch midpoint (container-relative) so the chart
			// stays anchored between the fingers instead of scaling from origin.
			const rect = event.currentTarget.getBoundingClientRect();
			pinchRef.current = {
				startDist: Math.hypot(a.x - b.x, a.y - b.y),
				startZoom: zoom,
				startPan: pan,
				midX: (a.x + b.x) / 2 - rect.left,
				midY: (a.y + b.y) / 2 - rect.top,
			};
			// A second finger ends the pan gesture so the chart does not jump.
			dragRef.current = null;
			setDragging(false);
		} else if (event.isPrimary) {
			dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, pan };
			setDragging(true);
		}
		event.preventDefault();
	};
	const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (activePointersRef.current.has(event.pointerId)) {
			activePointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
		}
		const pinch = pinchRef.current;
		if (pinch && activePointersRef.current.size >= 2) {
			const [a, b] = [...activePointersRef.current.values()];
			const dist = Math.hypot(a.x - b.x, a.y - b.y);
			if (pinch.startDist > 0 && dist > 0) {
				// Keep the pinch midpoint stationary on screen: with the transform
				// translate(pan) scale(zoom), a screen point maps to content as
				// (point - pan) / zoom, so pan must scale by the zoom ratio.
				const nextZoom = clampMermaidZoom(pinch.startZoom * (dist / pinch.startDist));
				const ratio = nextZoom / pinch.startZoom;
				onPanChange({
					x: pinch.midX - (pinch.midX - pinch.startPan.x) * ratio,
					y: pinch.midY - (pinch.midY - pinch.startPan.y) * ratio,
				});
				onZoomSet(nextZoom);
			}
			return;
		}
		const drag = dragRef.current;
		if (!drag || drag.pointerId !== event.pointerId) return;
		onPanChange({ x: drag.pan.x + event.clientX - drag.startX, y: drag.pan.y + event.clientY - drag.startY });
	};
	const stopDragging = (event: ReactPointerEvent<HTMLDivElement>) => {
		activePointersRef.current.delete(event.pointerId);
		if (activePointersRef.current.size < 2) pinchRef.current = null;
		if (dragRef.current?.pointerId !== event.pointerId) return;
		dragRef.current = null;
		setDragging(false);
		if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture?.(event.pointerId);
	};

	return (
		<div
			data-inno-mermaid-surface=""
			className={cn(
				"inno-mermaid-surface inno-markdown-mermaid-surface box-border flex min-h-[20rem] max-h-[40rem] w-full flex-1 items-stretch overflow-hidden bg-[var(--inno-content-surface)] p-4 [.inno-markdown--compact_&]:min-h-[16.25rem] [.inno-markdown--compact_&]:max-h-[16.25rem]",
				isFullscreen && "h-full min-h-0 max-h-none [.inno-markdown--compact_&]:min-h-0 [.inno-markdown--compact_&]:max-h-none",
			)}
			style={aspectRatio && !isFullscreen
				? { aspectRatio: String(aspectRatio) }
				: undefined}
		>
			{view === "code" ? (
				<pre data-inno-mermaid-source="" className="inno-mermaid-source inno-markdown-mermaid-source box-border m-0 min-h-[20rem] max-h-none w-full flex-1 overflow-auto bg-[var(--inno-content-code-surface)] px-4 py-3 font-mono text-[length:var(--inno-font-size-body-xs)] leading-[1.6] whitespace-pre text-[var(--inno-text)] [.inno-markdown--compact_&]:min-h-[16.25rem]"><code>{code}</code></pre>
			) : (
				<div
					data-inno-mermaid-chart=""
					data-inno-mermaid-draggable={canDrag ? "true" : undefined}
					data-inno-mermaid-dragging={dragging ? "true" : undefined}
					className={cn(
						"inno-mermaid-chart flex min-h-[11rem] min-w-0 flex-1 items-center justify-center",
						canDrag && "cursor-grab select-none [touch-action:none]",
						dragging && "cursor-grabbing",
					)}
					role="img"
					aria-label={chartLabel}
					onPointerDown={handlePointerDown}
					onPointerMove={handlePointerMove}
					onPointerUp={stopDragging}
					onPointerCancel={stopDragging}
				>
					{loading ? <div className="inno-mermaid-status m-auto inline-flex items-center gap-2 text-[length:var(--inno-font-size-body-xs)] text-[var(--inno-text-muted)]" role="status"><span className="inno-mermaid-spinner h-4 w-4 rounded-full border-2 border-[color-mix(in_srgb,var(--inno-accent)_18%,transparent)] border-t-[var(--inno-accent)] [animation:inno-mermaid-loading-spin_0.9s_linear_infinite]" aria-hidden="true" />{loadingLabel}</div> : null}
					{!loading && error ? <div className="inno-mermaid-status m-auto inline-flex items-center gap-2 text-[length:var(--inno-font-size-body-xs)] text-[var(--inno-text-muted)]" role="status">{errorLabel}</div> : null}
					{!loading && !error && svg ? (
						<ShadowSvg
							svg={svg}
							shadowCss=":host{display:flex;align-items:center;justify-content:center;width:100%;height:100%;}svg{display:block;width:auto !important;max-width:100% !important;height:auto !important;max-height:100% !important;}"
							className="inno-mermaid-chart-svg flex h-full min-h-0 w-full min-w-0 origin-center items-center justify-center transition-transform duration-[120ms] ease-out"
							style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
						/>
					) : null}
				</div>
			)}
		</div>
	);
}

export function MermaidArtifactRenderer({ code, isIncomplete }: CustomRendererProps) {
	const { t } = useTranslation();
	const colorMode = useThemeStore((s) => s.current);
	const streamdownContext = useContext(StreamdownContext);
	const toolbarEnabled = markdownToolbarEnabled(streamdownContext.controls, "mermaid");
	const copyEnabled = markdownControlEnabled(streamdownContext.controls, "mermaid", "copy");
	const downloadEnabled = markdownControlEnabled(streamdownContext.controls, "mermaid", "download");
	const fullscreenEnabled = markdownControlEnabled(streamdownContext.controls, "mermaid", "fullscreen");
	const panZoomEnabled = markdownControlEnabled(streamdownContext.controls, "mermaid", "panZoom");
	const renderId = `inno-mermaid-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
	const moreId = `inno-mermaid-more-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
	const bodyId = `${moreId}-body`;
	const fullscreenMoreId = `${moreId}-fullscreen`;
	const [view, setViewState] = useState<MermaidView>(() => isIncomplete ? "code" : "chart");
	const [collapsed, setCollapsed] = useState(false);
	const [svg, setSvg] = useState<string | null>(null);
	const [loading, setLoading] = useState(() => !isIncomplete && code.trim().length > 0);
	const [error, setError] = useState(false);
	const [zoom, setZoom] = useState(1);
	const [pan, setPan] = useState<MermaidPan>({ x: 0, y: 0 });
	const [fullscreen, setFullscreen] = useState(false);
	const [moreOpen, setMoreOpen] = useState(false);
	const { copied, copyText } = useCopyText();
	const viewPinnedRef = useRef(false);
	const aspectRatio = svg ? getMermaidAspectRatio(svg) : null;

	const setView = useCallback((next: MermaidView) => {
		viewPinnedRef.current = true;
		setCollapsed(false);
		setViewState(next);
	}, []);

	useEffect(() => {
		let active = true;
		if (isIncomplete || !code.trim()) {
			setSvg(null);
			setLoading(false);
			setError(false);
			setPan({ x: 0, y: 0 });
			setViewState("code");
			return () => { active = false; };
		}

		setLoading(true);
		setError(false);
		if (!viewPinnedRef.current) setViewState("chart");
		void enqueueMermaidRender(() => mermaid.getMermaid(buildMermaidConfig(colorMode)).render(renderId, code))
			.then((result) => {
				if (!active) return;
				const safeSvg = sanitizeSvgMarkup(result.svg);
				if (!safeSvg) {
					setSvg(null);
					setLoading(false);
					setError(true);
					return;
				}
				setSvg(safeSvg);
				setLoading(false);
				setZoom(1);
				setPan({ x: 0, y: 0 });
			})
			.catch(() => {
				if (!active) return;
				setSvg(null);
				setLoading(false);
				setError(true);
			});

		return () => { active = false; };
	}, [code, colorMode, isIncomplete, renderId]);

	const handleDownload = useCallback(() => {
		if (svg) {
			downloadBlob("inno-diagram.svg", new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
		} else {
			downloadBlob("inno-diagram.mmd", new Blob([code], { type: "text/plain;charset=utf-8" }));
		}
	}, [code, svg]);

	const handleCopy = useCallback(async () => {
		if (!code.trim()) return;
		await copyText(code);
	}, [code, copyText]);

	const handleReset = useCallback(() => {
		setZoom(1);
		setPan({ x: 0, y: 0 });
	}, []);

	const closeFullscreen = useCallback(() => {
		setFullscreen(false);
		setMoreOpen(false);
	}, []);
	const openFullscreen = useCallback(() => {
		setMoreOpen(false);
		setCollapsed(false);
		setFullscreen(true);
	}, []);

	const toolbar = (isFullscreen: boolean, id: string) => toolbarEnabled ? (
		<MermaidToolbar
			view={view}
			zoom={zoom}
			isFullscreen={isFullscreen}
			// Keep the background toolbar from opening a second portaled menu.
			moreOpen={moreOpen && isFullscreen === fullscreen}
			moreId={id}
			onZoomChange={(delta) => setZoom((value) => clampMermaidZoom(value + delta))}
			onReset={handleReset}
			onCopy={() => void handleCopy()}
			onDownload={handleDownload}
			onFullscreen={openFullscreen}
			onMoreOpenChange={setMoreOpen}
			canDownload={Boolean(code.trim())}
			canReset={zoom !== 1 || pan.x !== 0 || pan.y !== 0}
			canCopy={Boolean(code.trim())}
			copyEnabled={copyEnabled}
			downloadEnabled={downloadEnabled}
			fullscreenEnabled={fullscreenEnabled}
			panZoomEnabled={panZoomEnabled}
			copied={copied}
		/>
	) : null;

	const surface = (isFullscreen: boolean) => (
		<MermaidSurface
			view={view}
			code={code}
			svg={svg}
			loading={loading}
			error={error}
			zoom={zoom}
			pan={pan}
			aspectRatio={aspectRatio}
			isFullscreen={isFullscreen}
			loadingLabel={t("markdown.mermaidRendering", "正在渲染图表…")}
			errorLabel={t("markdown.mermaidRenderError", "图表暂时无法渲染，请切换到代码查看。")}
			chartLabel={t("markdown.mermaidChart", "图表")}
			onPanChange={setPan}
			onZoomSet={setZoom}
		/>
	);

		return (
			<Fragment>
				<div data-inno-mermaid-preview="" data-inno-content-block="mermaid" className={cn("inno-markdown-content-block inno-markdown-content-block--mermaid relative flex min-h-[calc(20rem+var(--inno-content-header-height))] flex-col [background:var(--inno-content-muted-surface)] shadow-none [.inno-markdown--compact_&]:min-h-[calc(16.25rem+var(--inno-content-header-height))] @container/card", loading && "is-loading")}>
					<div className={cn(MARKDOWN_CONTENT_HEADER_CLASS, "@max-[720px]/card:gap-0.5 @max-[355px]/card:h-auto @max-[355px]/card:flex-wrap @max-[355px]/card:py-1.5", collapsed && "border-b-0")}>
						<CardTitleToggle
							leadingIcon={<Workflow size={15} strokeWidth={1.8} className="shrink-0 text-inno-text-muted" aria-hidden="true" />}
							title={t("markdown.mermaidLabel", "Mermaid 图表")}
							collapsed={collapsed}
							bodyId={bodyId}
							onToggle={() => setCollapsed((prev) => !prev)}
						/>
						{toolbarEnabled && !collapsed && !isIncomplete ? <MermaidViewSwitcher view={view} onViewChange={setView} /> : null}
						{toolbar(false, moreId)}
					</div>
					<CardCollapseBody id={bodyId} open={!collapsed}>
						{surface(false)}
					</CardCollapseBody>
				</div>
				<MarkdownFullscreenDialog
					open={fullscreen}
					title={t("markdown.mermaidLabel", "Mermaid 图表")}
					titleLeading={<Workflow size={18} strokeWidth={1.8} className="shrink-0 text-inno-text-muted" aria-hidden="true" />}
					titleExtra={toolbarEnabled && !isIncomplete ? <MermaidViewSwitcher view={view} isFullscreen onViewChange={setView} /> : null}
					ariaLabel={t("markdown.mermaidFullscreen", "Mermaid 放大查看")}
				closeLabel={t("markdown.exitFullscreen", "退出全屏")}
				onClose={closeFullscreen}
				actions={toolbar(true, fullscreenMoreId)}
			>
				<div data-inno-mermaid-preview="" data-inno-content-block="mermaid" className={cn("inno-markdown-content-block inno-markdown-content-block--mermaid is-fullscreen relative m-0 flex h-full min-h-0 flex-col rounded-none border-0 [background:var(--inno-content-muted-surface)] shadow-none", loading && "is-loading")}>
					{surface(true)}
				</div>
			</MarkdownFullscreenDialog>
		</Fragment>
	);
}
