import { AlertTriangle, ZoomIn, ZoomOut } from "lucide-react";
import { type CSSProperties, type PointerEvent as ReactPointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, cn, IconButton } from "../ui/index.js";
import { MARKDOWN_PREVIEW_STATUS_CLASS, MARKDOWN_PREVIEW_STATUS_ERROR_CLASS } from "./shared.js";
import { injectPreviewNavigationGuard, injectRestrictedHead, INTERACTIVE_PREVIEW_CSP, RESTRICTED_PREVIEW_CSP } from "../../utils/sanitize-markup.js";

export const SVG_PREVIEW_STYLE = "<style>html,body{height:100%;margin:0}body{display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box}svg{display:block;width:100% !important;height:auto !important;max-width:100% !important;max-height:100% !important}</style>";

export const MIN_SVG_ZOOM = 0.25;
export const MAX_SVG_ZOOM = 4;
export const SVG_ZOOM_STEP = 0.25;
const INITIAL_SVG_PAN = { x: 0, y: 0 };
const MAX_INLINE_SVG_WIDTH = 480;

export type SvgPan = { x: number; y: number };

export function useSvgZoom(source: string) {
	const [zoom, setZoom] = useState(1);
	const [pan, setPan] = useState<SvgPan>(INITIAL_SVG_PAN);

	useEffect(() => {
		setZoom(1);
		setPan(INITIAL_SVG_PAN);
	}, [source]);

	useEffect(() => {
		if (zoom <= 1) setPan((prev) => (prev.x === 0 && prev.y === 0 ? prev : INITIAL_SVG_PAN));
	}, [zoom]);

	const onZoomChange = useCallback((delta: number) => {
		setZoom((value) => Math.min(MAX_SVG_ZOOM, Math.max(MIN_SVG_ZOOM, Math.round((value + delta) * 100) / 100)));
	}, []);
	const onReset = useCallback(() => {
		setZoom(1);
		setPan(INITIAL_SVG_PAN);
	}, []);

	return { zoom, pan, onZoomChange, onPanChange: setPan, onReset };
}

type SvgPreviewDimensions = {
	aspectRatio: number;
};

function getSvgPreviewDimensions(svg: string): SvgPreviewDimensions | null {
	const width = /\bwidth\s*=\s*["']([0-9]+(?:\.[0-9]+)?)(?:\s*px)?["']/i.exec(svg)?.[1];
	const height = /\bheight\s*=\s*["']([0-9]+(?:\.[0-9]+)?)(?:\s*px)?["']/i.exec(svg)?.[1];
	const widthValue = width ? Number(width) : null;
	const heightValue = height ? Number(height) : null;
	if (widthValue && heightValue && Number.isFinite(widthValue) && Number.isFinite(heightValue) && widthValue > 0 && heightValue > 0) {
		return { aspectRatio: widthValue / heightValue };
	}

	const viewBox = /\bviewBox\s*=\s*["']([^"']+)["']/i.exec(svg)?.[1]
		?.trim()
		.split(/[\s,]+/)
		.map(Number);
	if (viewBox && viewBox.length >= 4 && Number.isFinite(viewBox[2]) && Number.isFinite(viewBox[3]) && viewBox[2] > 0 && viewBox[3] > 0) {
		return { aspectRatio: viewBox[2] / viewBox[3] };
	}

	return null;
}

export function RestrictedHtmlFrame({
	html,
	title,
	className = "",
	allowScripts = false,
	style,
}: {
	html: string;
	title: string;
	className?: string;
	allowScripts?: boolean;
	style?: CSSProperties;
}) {
	const srcDoc = useMemo(() => {
		const body = allowScripts ? injectPreviewNavigationGuard(html) : html;
		return injectRestrictedHead(body, allowScripts ? INTERACTIVE_PREVIEW_CSP : RESTRICTED_PREVIEW_CSP);
	}, [allowScripts, html]);
	return (
		<iframe
			title={title}
			sandbox={allowScripts ? "allow-scripts" : ""}
			srcDoc={srcDoc}
			className={cn("inno-markdown-preview-frame block h-full min-h-[16rem] w-full border-0 bg-[var(--inno-content-surface)]", className)}
			style={style}
		/>
	);
}

export function SvgPreviewError({ message }: { message: string }) {
	return (
		<div className={cn(MARKDOWN_PREVIEW_STATUS_CLASS, MARKDOWN_PREVIEW_STATUS_ERROR_CLASS)} data-inno-preview-error="svg" role="alert">
			<AlertTriangle className="inno-markdown-preview-status-icon flex-none" size={16} strokeWidth={1.8} aria-hidden="true" />
			<span>{message}</span>
		</div>
	);
}

export interface SvgPreviewFrameProps {
	svg: string | null;
	title: string;
	invalidMessage: string;
	zoom: number;
	pan: SvgPan;
	onPanChange: (nextPan: SvgPan) => void;
	onZoomChange: (delta: number) => void;
	onReset: () => void;
	showZoomControls?: boolean;
	isFullscreen?: boolean;
}

export function SvgPreviewFrame({
	svg,
	title,
	invalidMessage,
	zoom,
	pan,
	onPanChange,
	onZoomChange,
	onReset,
	showZoomControls = true,
	isFullscreen = false,
}: SvgPreviewFrameProps) {
	const { t } = useTranslation();
	const [dragging, setDragging] = useState(false);
	const dragRef = useRef<{ startX: number; startY: number; origin: SvgPan } | null>(null);

	if (!svg) return <SvgPreviewError message={invalidMessage} />;
	const dimensions = getSvgPreviewDimensions(svg);
	const isZoomed = zoom > 1;
	const viewIsReset = zoom === 1 && pan.x === 0 && pan.y === 0;
	const transform = viewIsReset
		? undefined
		: { transform: pan.x === 0 && pan.y === 0 ? `scale(${zoom})` : `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})` };

	// Only capture pointer drag when zoomed in so unzoomed previews never
	// hijack vertical chat scrolling or touch gestures.
	const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (!isZoomed || event.button === 2) return;
		if (event.target instanceof Element && event.target.closest("[data-inno-svg-zoom]")) return;
		dragRef.current = { startX: event.clientX, startY: event.clientY, origin: pan };
		event.currentTarget.setPointerCapture?.(event.pointerId);
		setDragging(true);
		event.preventDefault();
	};
	const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
		const drag = dragRef.current;
		if (!drag) return;
		onPanChange({
			x: drag.origin.x + event.clientX - drag.startX,
			y: drag.origin.y + event.clientY - drag.startY,
		});
	};
	const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (!dragRef.current) return;
		dragRef.current = null;
		setDragging(false);
		if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture?.(event.pointerId);
	};

	return (
		<div
			data-zoom={isZoomed ? "true" : "false"}
			className={cn(
				"inno-markdown-svg-pan-surface group/svg relative box-border flex h-full min-h-[16rem] w-full items-center justify-center overflow-hidden select-none",
				isZoomed ? "cursor-grab [touch-action:none]" : "cursor-default [touch-action:auto]",
				dragging && "is-dragging cursor-grabbing",
				isFullscreen && "h-full min-h-0",
			)}
			onDoubleClick={(event) => {
				if (event.target instanceof Element && event.target.closest("[data-inno-svg-zoom]")) return;
				onReset();
			}}
			onPointerDown={startDrag}
			onPointerMove={moveDrag}
			onPointerUp={endDrag}
			onPointerCancel={endDrag}
			onLostPointerCapture={() => {
				dragRef.current = null;
				setDragging(false);
			}}
		>
			<div
				className={cn(
					"inno-markdown-svg-preview relative box-border flex-none min-h-0 mx-auto overflow-visible bg-[var(--inno-content-surface)]",
					!dimensions && "is-fallback min-h-[16rem]",
					isFullscreen && "h-full min-h-0 max-h-none w-full aspect-auto",
				)}
				style={dimensions && !isFullscreen ? {
					aspectRatio: String(dimensions.aspectRatio),
					width: `min(100%, ${MAX_INLINE_SVG_WIDTH}px)`,
				} : undefined}
			>
				<RestrictedHtmlFrame
					title={title}
					html={`${SVG_PREVIEW_STYLE}${svg}`}
					className={cn(
						"inno-markdown-svg-preview-frame min-h-0 pointer-events-none origin-center transition-transform duration-[120ms] ease-out",
						dragging && "transition-none",
					)}
					style={transform}
				/>
			</div>
			{showZoomControls ? (
				<div
					data-inno-svg-zoom=""
					className={cn(
						// Avoid backdrop-blur over the sandboxed OOPIF SVG iframe: animating opacity
						// with backdrop-filter forces a full-surface GPU readback every frame.
						"absolute bottom-3 left-1/2 z-[2] flex items-center gap-0.5 rounded-full border border-inno-border bg-inno-surface p-1 shadow-[0_3px_12px_rgba(15,23,42,0.1)] [contain:layout_style] will-change-[opacity,transform]",
						"transition-[opacity,transform] duration-[var(--inno-dur-ui)] ease-inno-out motion-reduce:transition-none",
						!viewIsReset
							? "pointer-events-auto opacity-100 [transform:translate3d(-50%,0,0)]"
							: "pointer-events-none opacity-0 [transform:translate3d(-50%,4px,0)] group-hover/svg:pointer-events-auto group-hover/svg:opacity-100 group-hover/svg:[transform:translate3d(-50%,0,0)] group-focus-within/svg:pointer-events-auto group-focus-within/svg:opacity-100 group-focus-within/svg:[transform:translate3d(-50%,0,0)] [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100 [@media(hover:none)]:[transform:translate3d(-50%,0,0)]",
					)}
				>
					<IconButton
						size="compact"
						shape="pill"
						className="h-6 w-6 text-inno-text-muted enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-accent"
						aria-label={t("markdown.zoomOut", "缩小")}
						disabled={zoom <= MIN_SVG_ZOOM}
						onClick={() => onZoomChange(-SVG_ZOOM_STEP)}
					>
						<ZoomOut size={13} />
					</IconButton>
					<Button
						variant="ghost"
						size="compact"
						shape="pill"
						className="h-6 min-w-[46px] px-2 text-xs font-medium tabular-nums text-inno-text-muted enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-accent"
						aria-label={t("markdown.resetView", "重置视图")}
						disabled={viewIsReset}
						onClick={onReset}
					>
						{Math.round(zoom * 100)}%
					</Button>
					<IconButton
						size="compact"
						shape="pill"
						className="h-6 w-6 text-inno-text-muted enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-accent"
						aria-label={t("markdown.zoomIn", "放大")}
						disabled={zoom >= MAX_SVG_ZOOM}
						onClick={() => onZoomChange(SVG_ZOOM_STEP)}
					>
						<ZoomIn size={13} />
					</IconButton>
				</div>
			) : null}
		</div>
	);
}
