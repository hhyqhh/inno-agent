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
	initialHeight = DEFAULT_FALLBACK_VIEWPORT_PX,
): VirtualListWindow {
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const virtualized = itemCount > threshold;
	const [viewport, setViewport] = useState(() => ({ first: 0, rows: Math.ceil(initialHeight / rowHeight) }));

	useEffect(() => {
		if (!virtualized) return;
		const el = scrollRef.current;
		if (!el) return;

		let rafId: number | null = null;
		// Read height at mount and on resize only. Sub-row scrolls and horizontal
		// panning leave the mounted range unchanged, even on a large spreadsheet.
		let height = el.clientHeight || initialHeight;
		const sync = () => {
			rafId = null;
			const first = Math.floor(el.scrollTop / rowHeight);
			const rows = Math.ceil(height / rowHeight);
			setViewport((prev) => prev.first === first && prev.rows === rows ? prev : { first, rows });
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
		const ro = typeof ResizeObserver === "function" ? new ResizeObserver(([entry]) => {
			height = entry?.borderBoxSize?.[0]?.blockSize || el.clientHeight || initialHeight;
			schedule();
		}) : null;
		ro?.observe(el);
		return () => {
			el.removeEventListener("scroll", schedule);
			ro?.disconnect();
			if (rafId !== null && typeof cancelAnimationFrame === "function") {
				cancelAnimationFrame(rafId);
			}
		};
	}, [virtualized, initialHeight, rowHeight]);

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

	const visibleCount = viewport.rows + overscan * 2;
	// A filtered list can shrink before the browser emits the clamped scroll position.
	const startIndex = Math.max(0, Math.min(itemCount - visibleCount, viewport.first - overscan));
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
