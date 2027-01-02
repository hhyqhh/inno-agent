import { useEffect, useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { useBtwStore } from "../../stores/btw-store.js";
import {
	constrainBtwGeometry,
	defaultBtwGeometry,
	moveBtwGeometry,
	resizeBtwGeometry,
	type BtwResizeEdge,
	type BtwViewportSize,
} from "../../utils/btw-window.js";
import type { BtwWindowGeometry } from "../../types/btw.js";
import { BTW_DRAG_MOVE_THRESHOLD, type DragState, type ResizeState } from "./btw-helpers.js";

interface UseBtwWindowGeometryOptions {
	isDocked: boolean;
	visible: boolean;
	windowInitialized: boolean;
	geometry: BtwWindowGeometry;
	sessionId: string | null;
}

export function useBtwWindowGeometry({
	isDocked,
	visible,
	windowInitialized,
	geometry,
	sessionId,
}: UseBtwWindowGeometryOptions) {
	const windowRef = useRef<HTMLDivElement | null>(null);
	const dragRef = useRef<DragState | null>(null);
	const resizeRef = useRef<ResizeState | null>(null);
	const visualGeometryRef = useRef<BtwWindowGeometry | null>(null);
	const geometryFrameRef = useRef<number | null>(null);

	useEffect(() => () => {
		dragRef.current = null;
		resizeRef.current = null;
		if (geometryFrameRef.current !== null && typeof window !== "undefined") {
			window.cancelAnimationFrame(geometryFrameRef.current);
		}
		geometryFrameRef.current = null;
	}, []);

	const getViewport = (): BtwViewportSize | null => {
		const layer = windowRef.current?.parentElement;
		if (!layer) return null;
		return {
			width: layer.clientWidth,
			height: layer.clientHeight,
			composerClearance: 88,
		};
	};

	const getInteractionGeometry = (): BtwWindowGeometry | null => {
		const source = visualGeometryRef.current ?? useBtwStore.getState().windowGeometry;
		const viewport = getViewport();
		return viewport ? constrainBtwGeometry(source, viewport) : null;
	};

	// Pointer events can arrive much faster than React can reconcile a panel
	// containing markdown. Keep drag/resize frames local to the DOM and commit
	// one geometry update when the pointer is released.
	const applyVisualGeometry = (next: BtwWindowGeometry) => {
		const element = windowRef.current;
		if (!element) return;
		element.style.left = `${next.x}px`;
		element.style.top = `${next.y}px`;
		element.style.width = `${next.width}px`;
		element.style.height = `${next.height}px`;
	};

	const cancelGeometryFrame = () => {
		if (geometryFrameRef.current === null) return;
		if (typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
			window.cancelAnimationFrame(geometryFrameRef.current);
		}
		geometryFrameRef.current = null;
	};

	const scheduleVisualGeometry = (next: BtwWindowGeometry) => {
		visualGeometryRef.current = { ...next };
		if (geometryFrameRef.current !== null) return;
		if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
			applyVisualGeometry(next);
			return;
		}
		geometryFrameRef.current = window.requestAnimationFrame(() => {
			geometryFrameRef.current = null;
			if (visualGeometryRef.current) applyVisualGeometry(visualGeometryRef.current);
		});
	};

	const commitVisualGeometry = (next: BtwWindowGeometry) => {
		cancelGeometryFrame();
		visualGeometryRef.current = { ...next };
		applyVisualGeometry(next);
		useBtwStore.getState().setWindowGeometry(next);
		visualGeometryRef.current = null;
	};

	useLayoutEffect(() => {
		if (!visible) return;
		const layer = windowRef.current?.parentElement;
		if (!layer) return;
		let rafId = 0;
		const updateGeometry = () => {
			rafId = 0;
			const viewport = getViewport();
			if (!viewport) return;
			const btw = useBtwStore.getState();
			const current = btw.windowGeometry;
			const next = btw.windowInitialized
				? constrainBtwGeometry(current, viewport)
				: defaultBtwGeometry(viewport);
			if (
				current.x !== next.x || current.y !== next.y ||
				current.width !== next.width || current.height !== next.height
			) {
				btw.setWindowGeometry(next);
			}
		};
		updateGeometry();
		if (typeof ResizeObserver === "undefined") return;
		// Omit btw.geometry from dependencies so updating geometry does not tear
		// down and recreate the ResizeObserver on every resize frame; coalesce
		// observer callbacks into one rAF.
		const observer = new ResizeObserver(() => {
			if (rafId === 0) rafId = window.requestAnimationFrame(updateGeometry);
		});
		observer.observe(layer);
		return () => {
			if (rafId !== 0) window.cancelAnimationFrame(rafId);
			observer.disconnect();
		};
	}, [visible, windowInitialized]);

	const finishDrag = () => {
		const drag = dragRef.current;
		if (!drag) return;
		dragRef.current = null;
		if (!drag.active || !sessionId) return;
		commitVisualGeometry(drag.latestGeometry);
		useBtwStore.getState().flushPersistence(sessionId);
	};

	const finishResize = () => {
		const resize = resizeRef.current;
		if (!resize) return;
		const next = resize.latestGeometry;
		resizeRef.current = null;
		if (!sessionId) return;
		commitVisualGeometry(next);
		useBtwStore.getState().flushPersistence(sessionId);
	};

	const finishHandlersRef = useRef({ finishDrag, finishResize });
	finishHandlersRef.current = { finishDrag, finishResize };

	// Always terminate drag/resize if pointer is released outside the chat pane
	// or window (prevents stale drag state from "re-attaching" on re-entry).
	useEffect(() => {
		if (isDocked || !visible) return;
		const onGlobalEnd = () => {
			if (dragRef.current) finishHandlersRef.current.finishDrag();
			if (resizeRef.current) finishHandlersRef.current.finishResize();
		};
		window.addEventListener("pointerup", onGlobalEnd, true);
		window.addEventListener("pointercancel", onGlobalEnd, true);
		window.addEventListener("blur", onGlobalEnd);
		return () => {
			window.removeEventListener("pointerup", onGlobalEnd, true);
			window.removeEventListener("pointercancel", onGlobalEnd, true);
			window.removeEventListener("blur", onGlobalEnd);
		};
	}, [isDocked, visible]);

	const beginDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (isDocked) return;
		const current = getInteractionGeometry();
		if (event.button !== 0 || !current || resizeRef.current) return;
		if ((event.target as HTMLElement).closest("button, input, textarea, a")) return;
		dragRef.current = {
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			geometry: current,
			latestGeometry: { ...current },
			active: false,
		};
		event.currentTarget.setPointerCapture(event.pointerId);
		event.preventDefault();
	};

	const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
		const drag = dragRef.current;
		if (!drag || drag.pointerId !== event.pointerId) return;
		if ((event.buttons & 1) === 0) {
			if (event.currentTarget.hasPointerCapture(event.pointerId)) {
				event.currentTarget.releasePointerCapture(event.pointerId);
			}
			finishDrag();
			return;
		}
		if (!drag.active) {
			const movedX = event.clientX - drag.startX;
			const movedY = event.clientY - drag.startY;
			if (Math.hypot(movedX, movedY) <= BTW_DRAG_MOVE_THRESHOLD) return;
			drag.active = true;
		}
		const viewport = getViewport();
		if (!viewport) return;
		const nextGeometry = moveBtwGeometry(
			drag.geometry,
			event.clientX - drag.startX,
			event.clientY - drag.startY,
			viewport,
		);
		drag.latestGeometry = nextGeometry;
		scheduleVisualGeometry(nextGeometry);
	};

	const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
		const drag = dragRef.current;
		if (!drag || drag.pointerId !== event.pointerId) return;
		if (event.currentTarget.hasPointerCapture(event.pointerId)) {
			event.currentTarget.releasePointerCapture(event.pointerId);
		}
		finishDrag();
	};

	const beginResize = (event: ReactPointerEvent<HTMLDivElement>, edge: BtwResizeEdge) => {
		const current = getInteractionGeometry();
		if (event.button !== 0 || !current || dragRef.current) return;
		resizeRef.current = {
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			geometry: current,
			latestGeometry: { ...current },
			edge,
		};
		event.currentTarget.setPointerCapture(event.pointerId);
		event.stopPropagation();
		event.preventDefault();
	};

	const moveResize = (event: ReactPointerEvent<HTMLDivElement>) => {
		const resize = resizeRef.current;
		if (!resize || resize.pointerId !== event.pointerId) return;
		if ((event.buttons & 1) === 0) {
			if (event.currentTarget.hasPointerCapture(event.pointerId)) {
				event.currentTarget.releasePointerCapture(event.pointerId);
			}
			finishResize();
			return;
		}
		const viewport = getViewport();
		if (!viewport) return;
		const nextGeometry = resizeBtwGeometry(
			resize.geometry,
			resize.edge,
			event.clientX - resize.startX,
			event.clientY - resize.startY,
			viewport,
		);
		resize.latestGeometry = nextGeometry;
		scheduleVisualGeometry(nextGeometry);
	};

	const endResize = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (resizeRef.current?.pointerId !== event.pointerId) return;
		if (event.currentTarget.hasPointerCapture(event.pointerId)) {
			event.currentTarget.releasePointerCapture(event.pointerId);
		}
		finishResize();
	};

	const cancelInteractions = () => {
		dragRef.current = null;
		resizeRef.current = null;
	};

	return {
		windowRef,
		renderGeometry: visualGeometryRef.current ?? geometry,
		beginDrag,
		moveDrag,
		endDrag,
		beginResize,
		moveResize,
		endResize,
		cancelInteractions,
	};
}
