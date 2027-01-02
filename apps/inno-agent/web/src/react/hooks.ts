import { useEffect, useRef, useState } from "react";

export function useIsCompactUiScale(): boolean {
	const [compact, setCompact] = useState(
		() => typeof document !== "undefined" && document.documentElement.dataset.uiScale === "compact",
	);
	useEffect(() => {
		if (typeof document === "undefined") return;
		const root = document.documentElement;
		const sync = () => setCompact(root.dataset.uiScale === "compact");
		const observer = new MutationObserver(sync);
		observer.observe(root, { attributes: true, attributeFilter: ["data-ui-scale"] });
		return () => observer.disconnect();
	}, []);
	return compact;
}

/** The desktop main process keeps the backend alive when a renderer vetoes quit. */
export function useUnsavedChangesGuard(active: boolean): void {
	useEffect(() => {
		if (!active) return;
		const guard = (event: BeforeUnloadEvent) => {
			event.preventDefault();
			event.returnValue = "";
		};
		window.addEventListener("beforeunload", guard);
		return () => window.removeEventListener("beforeunload", guard);
	}, [active]);
}

const TITLE_MARQUEE_SPEED_PX_PER_SECOND = 28;
// Keep minimal trailing padding (2px) so marquee end aligns naturally with the row's gap-1.5.
const TITLE_MARQUEE_END_PADDING_PX = 2;
// Active scroll occupies 80% of each leg (10%–90%), with 10% dwell at each end before reversing.
const TITLE_MARQUEE_ACTIVE_RATIO = 0.8;
const TITLE_MARQUEE_MIN_LEG_SECONDS = 1.2;

// Share a single ResizeObserver across all marquee titles and batch layout
// measurements into one animation frame so resizing a sidebar with hundreds
// of session rows does not allocate hundreds of observers or thrash layout.
type ResizeCallback = () => void;
type ResizeListener = ResizeCallback | { onWidth: (width: number) => void };
const sharedResizeListeners = new WeakMap<Element, Set<ResizeListener>>();
const pendingResizeCallbacks = new Set<ResizeCallback>();
const liveResizeEndListeners = new Set<ResizeCallback>();
let sharedResizeObserver: ResizeObserver | null = null;
let resizeFlushFrame: number | null = null;
let resizeDeferTimer: ReturnType<typeof setTimeout> | null = null;

function flushPendingResizeCallbacks(): void {
	resizeFlushFrame = null;
	resizeDeferTimer = null;
	const batch = [...pendingResizeCallbacks];
	pendingResizeCallbacks.clear();
	for (const cb of batch) cb();
}

/** Subscribe to live splitter/window resize completion so deferred viewers
 *  (e.g. PDF.js) can commit a single crisp relayout immediately on release
 *  even when the final container width equals the last drag frame. */
export function subscribeLiveLayoutResizeEnd(cb: ResizeCallback): () => void {
	liveResizeEndListeners.add(cb);
	return () => {
		liveResizeEndListeners.delete(cb);
	};
}

/** Flush deferred ResizeObserver callbacks and live-resize-end listeners once a live resize ends. */
export function flushSharedResizeCallbacks(): void {
	if (isLiveLayoutResizing()) return;
	if (pendingResizeCallbacks.size > 0) {
		if (resizeDeferTimer !== null) {
			clearTimeout(resizeDeferTimer);
			resizeDeferTimer = null;
		}
		if (resizeFlushFrame !== null && typeof cancelAnimationFrame === "function") {
			cancelAnimationFrame(resizeFlushFrame);
			resizeFlushFrame = null;
		}
		flushPendingResizeCallbacks();
	}
	if (liveResizeEndListeners.size > 0) {
		for (const cb of [...liveResizeEndListeners]) cb();
	}
}

/** True while a splitter drag or native window resize is actively running. */
export function isLiveLayoutResizing(): boolean {
	if (typeof document === "undefined") return false;
	const { body } = document;
	return body.classList.contains("inno-ui-resizing-columns")
		|| body.classList.contains("workspace-resizing")
		|| body.hasAttribute("data-window-resizing")
		|| body.hasAttribute("data-window-layout-resizing");
}

function getSharedResizeObserver(): ResizeObserver | null {
	if (typeof ResizeObserver === "undefined") return null;
	if (!sharedResizeObserver) {
		sharedResizeObserver = new ResizeObserver((entries) => {
			for (const entry of entries) {
				const listeners = sharedResizeListeners.get(entry.target);
				if (!listeners) continue;
				for (const listener of listeners) {
					// Browser-supplied widths are safe during dragging. Only callbacks
					// that need to read layout themselves must wait until it settles.
					if (typeof listener === "function") pendingResizeCallbacks.add(listener);
					else listener.onWidth(entry.contentRect.width);
				}
			}
			if (pendingResizeCallbacks.size === 0) return;
			// Defer marquee overflow measurements while dragging a column splitter
			// or resizing the window so live drags do not force per-frame layout.
			if (isLiveLayoutResizing()) {
				if (resizeFlushFrame !== null && typeof cancelAnimationFrame === "function") {
					cancelAnimationFrame(resizeFlushFrame);
					resizeFlushFrame = null;
				}
				if (resizeDeferTimer !== null) clearTimeout(resizeDeferTimer);
				resizeDeferTimer = setTimeout(flushPendingResizeCallbacks, 150);
				return;
			}
			if (resizeDeferTimer !== null) {
				clearTimeout(resizeDeferTimer);
				resizeDeferTimer = null;
			}
			if (resizeFlushFrame !== null) return;
			if (typeof requestAnimationFrame === "function") {
				resizeFlushFrame = requestAnimationFrame(flushPendingResizeCallbacks);
			} else {
				flushPendingResizeCallbacks();
			}
		});
	}
	return sharedResizeObserver;
}

export function observeSharedResize(el: Element, cb: ResizeListener): () => void {
	const observer = getSharedResizeObserver();
	if (!observer) return () => {};
	let listeners = sharedResizeListeners.get(el);
	if (!listeners) {
		listeners = new Set();
		sharedResizeListeners.set(el, listeners);
		observer.observe(el);
	}
	listeners.add(cb);
	return () => {
		if (typeof cb === "function") pendingResizeCallbacks.delete(cb);
		const current = sharedResizeListeners.get(el);
		if (!current) return;
		current.delete(cb);
		if (current.size === 0) {
			sharedResizeListeners.delete(el);
			observer.unobserve(el);
		}
	};
}

/** Batch portal positioning across ResizeObserver, viewport and scroll events. */
export function observePanelPosition(
	measure: ResizeCallback,
	targets: (Element | null | undefined)[],
	trackScroll = false,
): () => void {
	let frame: number | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let stopped = false;
	const viewport = window.visualViewport;
	function run() {
		frame = undefined;
		timer = undefined;
		if (stopped) return;
		if (isLiveLayoutResizing() || document.querySelector(".app-layout[data-window-expanding]")) {
			timer = setTimeout(run, 100);
			return;
		}
		measure();
	}
	function schedule() {
		if (stopped || frame !== undefined || timer !== undefined) return;
		if (typeof requestAnimationFrame === "function") frame = requestAnimationFrame(run);
		else timer = setTimeout(run, 16);
	}
	const stopResizeEnd = subscribeLiveLayoutResizeEnd(() => {
		if (timer === undefined) return;
		clearTimeout(timer);
		timer = undefined;
		schedule();
	});
	const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
	for (const target of new Set(targets)) if (target) observer?.observe(target);
	window.addEventListener("resize", schedule);
	viewport?.addEventListener("resize", schedule);
	if (trackScroll) {
		window.addEventListener("scroll", schedule, true);
		viewport?.addEventListener("scroll", schedule);
	}
	return () => {
		stopped = true;
		observer?.disconnect();
		stopResizeEnd();
		if (frame !== undefined) cancelAnimationFrame(frame);
		if (timer !== undefined) clearTimeout(timer);
		window.removeEventListener("resize", schedule);
		viewport?.removeEventListener("resize", schedule);
		window.removeEventListener("scroll", schedule, true);
		viewport?.removeEventListener("scroll", schedule);
	};
}

export function useTitleMarquee<T extends HTMLElement>(name: string, hovered: boolean, enabled = true) {
	const titleViewportRef = useRef<T>(null);
	const titleMeasureRef = useRef<HTMLSpanElement>(null);
	const [titleOverflowing, setTitleOverflowing] = useState(false);
	const [titleShift, setTitleShift] = useState(0);

	useEffect(() => {
		if (!enabled) {
			setTitleOverflowing((prev) => (prev ? false : prev));
			setTitleShift((prev) => (prev === 0 ? prev : 0));
			return;
		}
		const viewport = titleViewportRef.current;
		const measure = titleMeasureRef.current;
		if (!viewport || !measure) return;
		const updateTitleOverflow = () => {
			// Use subpixel viewport width (falling back to clientWidth in jsdom) and a 0.5px
			// threshold so 1-2px clips like a trailing ")" still trigger fade + marquee.
			const viewportWidth = viewport.getBoundingClientRect().width || viewport.clientWidth;
			const shift = Math.max(0, measure.getBoundingClientRect().width - viewportWidth);
			const nextOverflowing = shift > 0.5;
			const nextShift = Math.ceil(shift);
			setTitleOverflowing((prev) => (prev === nextOverflowing ? prev : nextOverflowing));
			setTitleShift((prev) => (prev === nextShift ? prev : nextShift));
		};
		updateTitleOverflow();
		const unobserveViewport = observeSharedResize(viewport, updateTitleOverflow);
		const unobserveMeasure = observeSharedResize(measure, updateTitleOverflow);
		return () => {
			unobserveViewport();
			unobserveMeasure();
		};
	}, [name, enabled]);

	const marqueeShift = titleShift + TITLE_MARQUEE_END_PADDING_PX;
	return {
		titleViewportRef,
		titleMeasureRef,
		titleOverflowing: enabled && titleOverflowing,
		marqueeActive: enabled && titleOverflowing && hovered,
		marqueeShift,
		titleMarqueeDuration: Math.max(
			TITLE_MARQUEE_MIN_LEG_SECONDS,
			marqueeShift / TITLE_MARQUEE_SPEED_PX_PER_SECOND / TITLE_MARQUEE_ACTIVE_RATIO,
		),
	};
}

export function useHorizontalOverflow<T extends HTMLElement>(text: string, weightClass?: string) {
	const ref = useRef<T>(null);
	const measureRef = useRef<HTMLSpanElement>(null);
	const [overflowWidth, setOverflowWidth] = useState(0);

	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		const measure = measureRef.current;
		if (!measure) {
			const update = () => setOverflowWidth(el.scrollWidth > el.clientWidth ? el.scrollWidth : 0);
			update();
			return observeSharedResize(el, update);
		}

		// Observe the natural width of one copy, even when the viewport is wider
		// or a running marquee has appended its duplicate. No layout reads on drag.
		let viewportWidth = el.getBoundingClientRect().width || el.clientWidth;
		let contentWidth = measure.getBoundingClientRect().width || measure.scrollWidth;
		let previous: number | undefined;
		const update = () => {
			const next = contentWidth - viewportWidth > 0.5 ? contentWidth : 0;
			if (next === previous) return;
			previous = next;
			setOverflowWidth(next);
		};
		update();
		const stopViewport = observeSharedResize(el, {
			onWidth(width) {
				viewportWidth = width;
				update();
			},
		});
		const stopMeasure = observeSharedResize(measure, {
			onWidth(width) {
				contentWidth = width;
				update();
			},
		});
		return () => {
			stopViewport();
			stopMeasure();
		};
	}, [text, weightClass]);

	return { ref, measureRef, overflowing: overflowWidth > 0, overflowWidth };
}
