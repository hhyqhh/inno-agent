import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { SessionMeta } from "../../api/sessions.js";
import type { SidebarRowMode } from "./sidebar-prefs.js";
import { isLiveLayoutResizing } from "../hooks.js";

export const DEFAULT_FLAT_SESSION_ROW_HEIGHT = 50;
export const FLAT_SESSION_VIRTUALIZE_THRESHOLD = 24;
const DEFAULT_VIEWPORT_HEIGHT = 640;
const DEFAULT_OVERSCAN = 6;

/** Include the gap between sessions in both virtual spacers and off-screen jumps. */
export function measureFlatSessionRow(card: HTMLElement | null): number | null {
	if (!card) return null;
	const height = card.getBoundingClientRect().height;
	if (height < 24) return null;
	return Math.round(height + (Number.parseFloat(window.getComputedStyle(card).marginBottom) || 0));
}

const TRANSIENT_ROW_SELECTOR = ":hover, :focus-within, [data-menu-open], [aria-busy], [data-state$='-open']";

/** Prefer a resting row so transient hover, menu, busy, or inline-rename heights
 *  never shift the virtual spacer across the whole session list. */
function findStableFlatSessionRow(list: HTMLElement | null): HTMLElement | null {
	if (!list) return null;
	for (const child of Array.from(list.children)) {
		if (!(child instanceof HTMLElement)) continue;
		if (child.querySelector("input")) continue;
		let isTransient = false;
		try {
			isTransient = child.matches(TRANSIENT_ROW_SELECTOR);
		} catch {
			isTransient = false;
		}
		if (!isTransient) return child;
	}
	return null;
}

export interface VirtualWindow {
	startIndex: number;
	endIndex: number;
	paddingTop: number;
	paddingBottom: number;
}

export function computeVirtualWindow({
	totalCount,
	scrollTop,
	viewportHeight,
	rowHeight,
	overscan = DEFAULT_OVERSCAN,
}: {
	totalCount: number;
	scrollTop: number;
	viewportHeight: number;
	rowHeight: number;
	overscan?: number;
}): VirtualWindow {
	if (totalCount <= 0) {
		return { startIndex: 0, endIndex: -1, paddingTop: 0, paddingBottom: 0 };
	}
	const safeRowHeight = Math.max(24, rowHeight);
	const safeViewportHeight = viewportHeight > 0 ? viewportHeight : DEFAULT_VIEWPORT_HEIGHT;
	const safeScrollTop = Math.max(0, scrollTop);
	const visibleStart = Math.floor(safeScrollTop / safeRowHeight);
	const visibleCount = Math.max(1, Math.ceil(safeViewportHeight / safeRowHeight));
	const startIndex = Math.max(0, visibleStart - overscan);
	const endIndex = Math.min(totalCount - 1, visibleStart + visibleCount + overscan);
	return {
		startIndex,
		endIndex,
		paddingTop: startIndex * safeRowHeight,
		paddingBottom: Math.max(0, totalCount - 1 - endIndex) * safeRowHeight,
	};
}

/**
 * Windowed flat session list for the sidebar's "sessions" view.
 * Keeps DOM node count and GPU layer count bounded to the visible viewport
 * plus a small overscan buffer instead of mounting hundreds of historical rows.
 */
export function VirtualFlatSessionList({
	sessions,
	rowMode,
	active,
	scrollContainerRef,
	renderSession,
}: {
	sessions: SessionMeta[];
	rowMode?: SidebarRowMode;
	active: boolean;
	scrollContainerRef: RefObject<HTMLDivElement | null>;
	renderSession: (session: SessionMeta, showWorkspaceBadge?: boolean) => ReactNode;
}) {
	const listRef = useRef<HTMLDivElement>(null);
	const [rowHeight, setRowHeight] = useState(DEFAULT_FLAT_SESSION_ROW_HEIGHT);
	const [viewportHeight, setViewportHeight] = useState(DEFAULT_VIEWPORT_HEIGHT);
	const [windowRange, setWindowRange] = useState<{ startIndex: number; endIndex: number }>(() => {
		const initial = computeVirtualWindow({
			totalCount: sessions.length,
			scrollTop: 0,
			viewportHeight: DEFAULT_VIEWPORT_HEIGHT,
			rowHeight: DEFAULT_FLAT_SESSION_ROW_HEIGHT,
		});
		return { startIndex: initial.startIndex, endIndex: initial.endIndex };
	});

	const shouldVirtualize = sessions.length > FLAT_SESSION_VIRTUALIZE_THRESHOLD;
	const rowHeightRef = useRef(rowHeight);
	rowHeightRef.current = rowHeight;
	const viewportHeightRef = useRef(viewportHeight);
	viewportHeightRef.current = viewportHeight;
	const totalCountRef = useRef(sessions.length);
	totalCountRef.current = sessions.length;

	// Sync visible window whenever the active flat list mounts, changes length,
	// or changes measured row/viewport height.
	useLayoutEffect(() => {
		if (!active || !shouldVirtualize) return;
		const container = scrollContainerRef.current;
		const nextViewportHeight = container && container.clientHeight > 0
			? container.clientHeight
			: viewportHeightRef.current;
		if (nextViewportHeight !== viewportHeightRef.current) {
			viewportHeightRef.current = nextViewportHeight;
			setViewportHeight(nextViewportHeight);
		}
		const next = computeVirtualWindow({
			totalCount: sessions.length,
			scrollTop: container?.scrollTop ?? 0,
			viewportHeight: nextViewportHeight,
			rowHeight: rowHeightRef.current,
		});
		setWindowRange((prev) => (
			prev.startIndex === next.startIndex && prev.endIndex === next.endIndex
				? prev
				: { startIndex: next.startIndex, endIndex: next.endIndex }
		));
	}, [active, shouldVirtualize, sessions.length, rowHeight, scrollContainerRef]);

	// The scroll container belongs to the parent. Its ref is only guaranteed
	// to be attached after all layout effects have run on the initial mount.
	useEffect(() => {
		if (!active || !shouldVirtualize) return;
		const container = scrollContainerRef.current;
		if (!container) return;

		let scrollFrame: number | null = null;
		let resizeDeferTimer: ReturnType<typeof setTimeout> | null = null;

		const updateWindow = () => {
			const nextViewportHeight = container.clientHeight > 0
				? container.clientHeight
				: viewportHeightRef.current;
			if (nextViewportHeight !== viewportHeightRef.current) {
				viewportHeightRef.current = nextViewportHeight;
				setViewportHeight(nextViewportHeight);
			}
			const next = computeVirtualWindow({
				totalCount: totalCountRef.current,
				scrollTop: container.scrollTop,
				viewportHeight: nextViewportHeight,
				rowHeight: rowHeightRef.current,
			});
			setWindowRange((prev) => (
				prev.startIndex === next.startIndex && prev.endIndex === next.endIndex
					? prev
					: { startIndex: next.startIndex, endIndex: next.endIndex }
			));
		};

		const handleScroll = () => {
			if (scrollFrame !== null) return;
			if (typeof requestAnimationFrame === "function") {
				scrollFrame = requestAnimationFrame(() => {
					scrollFrame = null;
					updateWindow();
				});
			} else {
				updateWindow();
			}
		};

		// Changing line count or UI scale resizes the rows without resizing the
		// scroll viewport. Stale row heights leave blank space at the end of the list.
		const handleResize = () => {
			if (isLiveLayoutResizing() || container.closest("[data-window-expanding]")) {
				if (resizeDeferTimer !== null) clearTimeout(resizeDeferTimer);
				resizeDeferTimer = setTimeout(handleResize, 150);
				return;
			}
			if (resizeDeferTimer !== null) {
				clearTimeout(resizeDeferTimer);
				resizeDeferTimer = null;
			}
			const measured = measureFlatSessionRow(findStableFlatSessionRow(listRef.current));
			if (measured && measured !== rowHeightRef.current) {
				rowHeightRef.current = measured;
				setRowHeight(measured);
			}
			updateWindow();
		};

		handleResize();
		container.addEventListener("scroll", handleScroll, { passive: true });
		const resizeObserver = typeof ResizeObserver !== "undefined"
			? new ResizeObserver(handleResize)
			: null;
		resizeObserver?.observe(container);
		if (listRef.current) resizeObserver?.observe(listRef.current);

		return () => {
			container.removeEventListener("scroll", handleScroll);
			resizeObserver?.disconnect();
			if (scrollFrame !== null && typeof cancelAnimationFrame === "function") {
				cancelAnimationFrame(scrollFrame);
			}
			if (resizeDeferTimer !== null) clearTimeout(resizeDeferTimer);
		};
	}, [active, shouldVirtualize, scrollContainerRef, rowMode]);

	if (!shouldVirtualize) {
		return (
			<div ref={listRef} className="mt-0.5 flex flex-col">
				{sessions.map((session) => renderSession(session, true))}
			</div>
		);
	}

	const startIndex = Math.max(0, Math.min(windowRange.startIndex, Math.max(0, sessions.length - 1)));
	const endIndex = Math.max(startIndex, Math.min(windowRange.endIndex, sessions.length - 1));
	const paddingTop = startIndex * rowHeight;
	const paddingBottom = Math.max(0, sessions.length - 1 - endIndex) * rowHeight;
	const visibleSessions = sessions.slice(startIndex, endIndex + 1);

	return (
		<div
			ref={listRef}
			className="mt-0.5 flex flex-col"
			style={{
				paddingTop: paddingTop > 0 ? `${paddingTop}px` : undefined,
				paddingBottom: paddingBottom > 0 ? `${paddingBottom}px` : undefined,
			}}
		>
			{visibleSessions.map((session) => renderSession(session, true))}
		</div>
	);
}
