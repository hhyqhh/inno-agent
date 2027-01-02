import { isLiveLayoutResizing, subscribeLiveLayoutResizeEnd } from "../hooks.js";

/** OOXML provides native fit and zoom, but its zoomMax also limits manual
 * magnification. Keep that range independent from the automatic fit ceiling. */
interface ScrollViewer {
	getScale(): number;
	setScale(scale: number): void;
	fitWidth(): void;
}

interface SingleViewer {
	fitWidth(): Promise<void>;
	getScale?(): number;
}

interface ScrollPreviewState {
	scroll: HTMLElement;
	settledHostWidth: number;
	gutterWidth: number;
	baseScale: number;
	savedStyle: {
		width: string;
		height: string;
		right: string;
		bottom: string;
		transform: string;
		transformOrigin: string;
		willChange: string;
		overflowX: string;
	};
}

interface SinglePreviewState {
	wrapper: HTMLElement;
	baseAvailWidth: number;
	naturalWidth: number;
	baseScale: number;
	savedStyle: {
		transform: string;
		transformOrigin: string;
		willChange: string;
	};
}

export const PAGE_PADDING = 16;

function isPanelLiveResizing(host: HTMLElement): boolean {
	return isLiveLayoutResizing() || Boolean(host.closest("[data-animate-width]"));
}

function getScrollHost(host: HTMLElement): HTMLElement | null {
	const el = host.firstElementChild?.firstElementChild;
	return el instanceof HTMLElement ? el : null;
}

function readObservedSize(entries: readonly ResizeObserverEntry[] | undefined, host: HTMLElement): { width: number; height: number } {
	const rect = entries?.at(-1)?.contentRect;
	return {
		width: rect?.width || host.clientWidth,
		height: rect?.height || host.clientHeight,
	};
}

export function createScrollFit(host: HTMLElement) {
	let viewer: ScrollViewer | undefined;
	let naturalWidth = 0;
	let automatic = true;
	let fitting = false;
	let pendingResize = false;
	let settledHostWidth = 0;
	let settledGutterWidth = 0;
	let preview: ScrollPreviewState | null = null;

	function captureSettledMetrics() {
		const hostWidth = host.clientWidth;
		if (hostWidth <= 0) return;
		const scroll = getScrollHost(host);
		settledHostWidth = hostWidth;
		settledGutterWidth = scroll && scroll.clientWidth > 0 ? Math.max(0, hostWidth - scroll.clientWidth) : 0;
	}

	function clearPreview() {
		if (!preview) return;
		Object.assign(preview.scroll.style, preview.savedStyle);
		preview = null;
	}

	function previewResize(nextHostWidth: number, nextHostHeight: number) {
		if (!viewer || !automatic || !naturalWidth || nextHostWidth <= 0) return;
		if (!preview) {
			const scroll = getScrollHost(host);
			const baseScale = viewer.getScale();
			if (!scroll || !Number.isFinite(baseScale) || baseScale <= 0) return;
			const baseHostWidth = settledHostWidth > 0 ? settledHostWidth : scroll.offsetWidth || nextHostWidth;
			const gutterWidth = settledHostWidth > 0
				? settledGutterWidth
				: scroll.clientWidth > 0 ? Math.max(0, baseHostWidth - scroll.clientWidth) : 0;
			preview = {
				scroll,
				settledHostWidth: baseHostWidth,
				gutterWidth,
				baseScale,
				savedStyle: {
					width: scroll.style.width,
					height: scroll.style.height,
					right: scroll.style.right,
					bottom: scroll.style.bottom,
					transform: scroll.style.transform,
					transformOrigin: scroll.style.transformOrigin,
					willChange: scroll.style.willChange,
					overflowX: scroll.style.overflowX,
				},
			};
			// Pin the scroll host to its pre-drag width so @silurus/ooxml does not
			// reposition page slots underneath the live GPU transform.
			scroll.style.width = `${baseHostWidth}px`;
			scroll.style.right = "auto";
			scroll.style.transformOrigin = "0 0";
			scroll.style.willChange = "transform";
			scroll.style.overflowX = "hidden";
		}
		const availWidth = nextHostWidth - preview.gutterWidth - 2 * PAGE_PADDING;
		if (availWidth <= 0) return;
		const nextScale = Math.min(1, availWidth / naturalWidth);
		const ratio = nextScale / preview.baseScale;
		if (!Number.isFinite(ratio) || ratio <= 0) return;
		const tx = (nextHostWidth - preview.settledHostWidth * ratio) / 2;
		if (nextHostHeight > 0) {
			preview.scroll.style.height = `${nextHostHeight / ratio}px`;
			preview.scroll.style.bottom = "auto";
		}
		preview.scroll.style.transform = `translate3d(${tx}px, 0, 0) scale(${ratio})`;
	}

	const unsubscribeResizeEnd = subscribeLiveLayoutResizeEnd(() => {
		if (!pendingResize && !preview) return;
		pendingResize = false;
		clearPreview();
		fit();
	});
	const resize = new ResizeObserver((entries) => {
		const { width, height } = readObservedSize(entries, host);
		if (isPanelLiveResizing(host)) {
			pendingResize = true;
			previewResize(width, height);
			return;
		}
		clearPreview();
		fit();
	});

	function fit() {
		clearPreview();
		if (!viewer || !automatic) return;
		// The library measures the inner scrollport, excluding its stable gutters.
		const scroll = getScrollHost(host);
		const width = (scroll?.clientWidth || host.clientWidth) - 2 * PAGE_PADDING;
		if (width <= 0) return;
		fitting = true;
		try {
			if (!naturalWidth) {
				// The window may have resized while the worker was loading.
				viewer.fitWidth();
				const ratio = viewer.getScale();
				if (!Number.isFinite(ratio) || ratio <= 0) return;
				naturalWidth = width / ratio;
			}
			const next = Math.min(1, width / naturalWidth);
			if (Math.abs(viewer.getScale() - next) >= 0.0001) viewer.setScale(next);
			captureSettledMetrics();
		} finally { fitting = false; }
	}

	return {
		attach(instance: ScrollViewer) {
			viewer = instance;
			fit();
			resize.observe(host);
		},
		onScaleChange() {
			if (!fitting && naturalWidth) {
				automatic = false;
				clearPreview();
			}
		},
		fitWidth() {
			automatic = true;
			fit();
		},
		disconnect() {
			unsubscribeResizeEnd();
			resize.disconnect();
			clearPreview();
			viewer = undefined;
		},
	};
}

/** The single-slide viewer repaints the whole slide on fitWidth. Coalesce
 * resize notifications instead of queuing a worker render for each frame,
 * while scaling the existing slide wrapper via GPU transform during live drags. */
export function createSingleFit(host: HTMLElement, viewer: SingleViewer, onError: (error: unknown) => void) {
	let automatic = true;
	let width = host.clientWidth;
	let settledWrapperWidth = 0;
	let settledScale = 0;
	let timer: number | undefined;
	let fitting = false;
	let pendingResize = false;
	let preview: SinglePreviewState | null = null;

	function captureSettledMetrics() {
		width = host.clientWidth;
		const wrapper = host.firstElementChild;
		settledWrapperWidth = wrapper instanceof HTMLElement ? wrapper.offsetWidth : 0;
		const scale = viewer.getScale?.();
		settledScale = typeof scale === "number" && Number.isFinite(scale) && scale > 0 ? scale : 0;
	}

	function clearPreview() {
		if (!preview) return;
		Object.assign(preview.wrapper.style, preview.savedStyle);
		preview = null;
	}

	function previewResize(nextHostWidth: number) {
		if (!automatic || nextHostWidth <= 0) return;
		const nextAvailWidth = nextHostWidth - 2 * PAGE_PADDING;
		if (nextAvailWidth <= 0) return;
		if (!preview) {
			const wrapper = host.firstElementChild;
			if (!(wrapper instanceof HTMLElement)) return;
			const baseAvailWidth = Math.max(1, (width || nextHostWidth) - 2 * PAGE_PADDING);
			const baseWrapperWidth = settledWrapperWidth || wrapper.offsetWidth;
			const baseScale = settledScale || (viewer.getScale?.() ?? 0);
			const naturalWidth = baseWrapperWidth > 0 && baseScale > 0 ? baseWrapperWidth / baseScale : 0;
			preview = {
				wrapper,
				baseAvailWidth,
				naturalWidth,
				baseScale,
				savedStyle: {
					transform: wrapper.style.transform,
					transformOrigin: wrapper.style.transformOrigin,
					willChange: wrapper.style.willChange,
				},
			};
			wrapper.style.transformOrigin = "center center";
			wrapper.style.willChange = "transform";
		}
		const ratio = preview.naturalWidth > 0 && preview.baseScale > 0
			? Math.min(1, nextAvailWidth / preview.naturalWidth) / preview.baseScale
			: nextAvailWidth / preview.baseAvailWidth;
		if (!Number.isFinite(ratio) || ratio <= 0) return;
		preview.wrapper.style.transform = `scale(${ratio})`;
	}

	const fitWidth = async () => {
		window.clearTimeout(timer);
		pendingResize = false;
		clearPreview();
		automatic = true;
		width = host.clientWidth;
		fitting = true;
		try {
			await viewer.fitWidth();
			captureSettledMetrics();
		} catch (error) {
			onError(error);
		} finally {
			fitting = false;
		}
	};

	const unsubscribeResizeEnd = subscribeLiveLayoutResizeEnd(() => {
		if (!pendingResize && !preview) return;
		pendingResize = false;
		clearPreview();
		if (automatic && host.clientWidth > 0) void fitWidth();
	});

	const resize = new ResizeObserver((entries) => {
		window.clearTimeout(timer);
		const { width: nextWidth } = readObservedSize(entries, host);
		if (!automatic || nextWidth <= 0) return;
		if (isPanelLiveResizing(host)) {
			pendingResize = true;
			previewResize(nextWidth);
			return;
		}
		clearPreview();
		if (nextWidth === width) return;
		timer = window.setTimeout(() => { void fitWidth(); }, 80);
	});
	resize.observe(host);
	return {
		get zoomMax() { return fitting ? 1 : 4; },
		fitWidth,
		manual() {
			automatic = false;
			pendingResize = false;
			clearPreview();
			window.clearTimeout(timer);
		},
		disconnect() {
			unsubscribeResizeEnd();
			resize.disconnect();
			clearPreview();
			window.clearTimeout(timer);
		},
	};
}
