import { useEffect, useRef, useState, type RefObject } from "react";

export interface VirtualListWindow {
	scrollRef: RefObject<HTMLDivElement | null>;
	virtualized: boolean;
	startIndex: number;
	endIndex: number;
	topSpacerPx: number;
	bottomSpacerPx: number;
}

const DEFAULT_FALLBACK_VIEWPORT_PX = 600;

/**
 * Lightweight fixed-row-height window virtualization for large CSV tables and
 * flat search/filter file lists. Below `threshold` items, renders everything
 * naturally with zero spacer overhead.
 */
export function useVirtualListWindow(
	itemCount: number,
	rowHeight: number,
	overscan = 10,
	threshold = 60,
): VirtualListWindow {
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const virtualized = itemCount > threshold;
	const [viewport, setViewport] = useState({ scrollTop: 0, height: DEFAULT_FALLBACK_VIEWPORT_PX });

	useEffect(() => {
		if (!virtualized) return;
		const el = scrollRef.current;
		if (!el) return;

		let rafId: number | null = null;
		const sync = () => {
			rafId = null;
			const nextTop = el.scrollTop;
			const nextHeight = el.clientHeight > 0 ? el.clientHeight : DEFAULT_FALLBACK_VIEWPORT_PX;
			setViewport((prev) => (prev.scrollTop === nextTop && prev.height === nextHeight ? prev : { scrollTop: nextTop, height: nextHeight }));
		};
		const schedule = () => {
			if (rafId !== null) return;
			if (typeof requestAnimationFrame === "function") {
				rafId = requestAnimationFrame(sync);
			} else {
				sync();
			}
		};

		sync();
		el.addEventListener("scroll", schedule, { passive: true });
		const ro = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
		ro?.observe(el);
		return () => {
			el.removeEventListener("scroll", schedule);
			ro?.disconnect();
			if (rafId !== null && typeof cancelAnimationFrame === "function") {
				cancelAnimationFrame(rafId);
			}
		};
	}, [virtualized]);

	if (!virtualized) {
		return {
			scrollRef,
			virtualized: false,
			startIndex: 0,
			endIndex: itemCount,
			topSpacerPx: 0,
			bottomSpacerPx: 0,
		};
	}

	const startIndex = Math.max(0, Math.floor(viewport.scrollTop / rowHeight) - overscan);
	const visibleCount = Math.ceil(viewport.height / rowHeight) + overscan * 2;
	const endIndex = Math.min(itemCount, startIndex + visibleCount);
	return {
		scrollRef,
		virtualized: true,
		startIndex,
		endIndex,
		topSpacerPx: startIndex * rowHeight,
		bottomSpacerPx: Math.max(0, (itemCount - endIndex) * rowHeight),
	};
}
