import { isLiveLayoutResizing, subscribeLiveLayoutResizeEnd } from "../hooks.js";

/** OOXML provides native fit and zoom, but its zoomMax also limits manual
 * magnification. Keep that range independent from the automatic fit ceiling. */
interface ScrollViewer {
	getScale(): number;
	setScale(scale: number): void;
	fitWidth(): void;
}

export const PAGE_PADDING = 16;

export function createScrollFit(host: HTMLElement) {
	let viewer: ScrollViewer | undefined;
	let naturalWidth = 0;
	let automatic = true;
	let fitting = false;
	let pendingResize = false;
	const unsubscribeResizeEnd = subscribeLiveLayoutResizeEnd(() => {
		if (!pendingResize) return;
		pendingResize = false;
		fit();
	});
	const resize = new ResizeObserver(() => {
		if (isLiveLayoutResizing()) {
			pendingResize = true;
			return;
		}
		fit();
	});

	function fit() {
		if (!viewer || !automatic) return;
		// The library measures the inner scrollport, excluding its stable gutters.
		const scroll = host.firstElementChild?.firstElementChild;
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
		} finally { fitting = false; }
	}

	return {
		attach(instance: ScrollViewer) {
			viewer = instance;
			fit();
			resize.observe(host);
		},
		onScaleChange() {
			if (!fitting && naturalWidth) automatic = false;
		},
		fitWidth() {
			automatic = true;
			fit();
		},
		disconnect() {
			unsubscribeResizeEnd();
			resize.disconnect();
			viewer = undefined;
		},
	};
}

/** The single-slide viewer repaints the whole slide on fitWidth. Coalesce
 * resize notifications instead of queuing a worker render for each frame. */
export function createSingleFit(host: HTMLElement, viewer: { fitWidth(): Promise<void> }, onError: (error: unknown) => void) {
	let automatic = true;
	let width = host.clientWidth;
	let timer: number | undefined;
	let fitting = false;
	const fitWidth = async () => {
		window.clearTimeout(timer);
		automatic = true;
		width = host.clientWidth;
		fitting = true;
		try { await viewer.fitWidth(); } catch (error) { onError(error); } finally { fitting = false; }
	};
	const resize = new ResizeObserver(() => {
		window.clearTimeout(timer);
		if (!automatic || host.clientWidth === width || !host.clientWidth) return;
		timer = window.setTimeout(() => { void fitWidth(); }, 80);
	});
	resize.observe(host);
	return {
		get zoomMax() { return fitting ? 1 : 4; },
		fitWidth,
		manual() {
			automatic = false;
			window.clearTimeout(timer);
		},
		disconnect() {
			resize.disconnect();
			window.clearTimeout(timer);
		},
	};
}
