const SCROLL_ANCHOR_THROTTLE_MS = 80;

function findFirstVisibleChild(children: HTMLCollection, probeY: number): Element | undefined {
	let lo = 0;
	let hi = children.length - 1;
	let found = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >>> 1;
		if (children[mid]!.getBoundingClientRect().bottom > probeY) {
			found = mid;
			hi = mid - 1;
		} else {
			lo = mid + 1;
		}
	}
	return found >= 0 ? children[found] : undefined;
}

/** Keep the visible text anchored when the chat lane rewraps. No React state or
 * synthetic scroll input is needed; the browser's layout supplies the geometry. */
export function observeConversationLayout(
	scroll: HTMLElement,
	content: HTMLElement,
	shouldFollow: () => boolean,
	followBottom: () => void,
	onRevealDisclosure?: () => boolean,
	onLayoutSettled?: () => void,
): () => void {
	let width = scroll.clientWidth;
	let height = scroll.clientHeight;
	let anchor: { node: Node; rect: () => DOMRect | undefined; top: number } | null = null;
	let anchorScrollTop = 0;
	// Tracks the last scrollTop written by compensateAnchor so its async scroll
	// event does not re-capture an anchor mid-expand or mid-resize.
	let programmaticScrollTop: number | null = null;
	let lastScrollCaptureAt = Number.NEGATIVE_INFINITY;
	let scrollCaptureTimer: ReturnType<typeof setTimeout> | null = null;

	const clearPendingScrollCapture = () => {
		if (scrollCaptureTimer !== null) {
			clearTimeout(scrollCaptureTimer);
			scrollCaptureTimer = null;
		}
	};

	const captureAnchor = () => {
		anchorScrollTop = scroll.scrollTop;
		const viewport = scroll.getBoundingClientRect();
		const lane = content.getBoundingClientRect();
		const x = Math.max(viewport.left + 1, Math.min(viewport.right - 1, (lane.left + lane.right) / 2));
		const y = viewport.top + Math.min(100, viewport.height / 3);
		const range = document.caretRangeFromPoint?.(x, y);
		if (range && content.contains(range.startContainer)) {
			const node = range.startContainer;
			if (node.nodeType === Node.TEXT_NODE && range.startOffset < (node.textContent?.length ?? 0)) {
				range.setEnd(node, range.startOffset + 1);
			}
			const rect = () => range.getClientRects()[0];
			const bounds = rect();
			if (bounds?.height) {
				anchor = { node, rect, top: bounds.top - viewport.top };
				return;
			}
		}
		// Images, empty lines and non-text messages may not expose a caret.
		// Binary-search children in O(log N) instead of allocating & scanning all rows.
		const message = findFirstVisibleChild(content.children, y);
		anchor = message ? { node: message, rect: () => message.getBoundingClientRect(), top: message.getBoundingClientRect().top - viewport.top } : null;
	};

	const compensateAnchor = () => {
		const bounds = anchor?.node.isConnected && content.contains(anchor.node) ? anchor.rect() : undefined;
		if (bounds && anchor) {
			const scrollViewportTop = scroll.getBoundingClientRect().top;
			const delta = bounds.top - scrollViewportTop - anchor.top;
			// Scale the deadzone to half a physical pixel (0.25 CSS px at DPR 2,
			// 0.5 at DPR 1) so single-device-pixel drift is corrected immediately
			// without triggering redundant writes on exact half-step ties.
			const dpr = typeof window !== "undefined" && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
			if (Math.abs(delta) > 0.5 / dpr) {
				const prevScrollTop = scroll.scrollTop;
				const desiredScrollTop = prevScrollTop + delta;
				scroll.scrollTop = desiredScrollTop;
				const actualScrollTop = scroll.scrollTop;
				anchorScrollTop = actualScrollTop;
				if (actualScrollTop !== prevScrollTop) {
					programmaticScrollTop = actualScrollTop;
				}
				// Re-baseline only when clamping occurred (at 0 or maxScroll);
				// overwriting anchor.top on subpixel rounding accumulates drift.
				if (Math.abs(actualScrollTop - desiredScrollTop) > 1) {
					anchor.top = (anchor.rect()?.top ?? bounds.top) - scrollViewportTop;
				}
			}
		} else captureAnchor();
	};

	const onScroll = () => {
		// Skip layout reads (getBoundingClientRect + caretRangeFromPoint) while
		// pinned to bottom or while a disclosure animation is active; a toggle
		// expanding above the 100px probe line must not latch onto prose below
		// and shove its header off-screen after ceiling clamping releases pinning.
		if (shouldFollow() || scroll.dataset.disclosureAnimating === "true") {
			clearPendingScrollCapture();
			lastScrollCaptureAt = Number.NEGATIVE_INFINITY;
			anchor = null;
			programmaticScrollTop = null;
			return;
		}
		// Ignore the async scroll event emitted by compensateAnchor's own write;
		// re-capturing mid-expand latches onto shifted geometry and drifts.
		if (programmaticScrollTop !== null) {
			const isSelf = Math.abs(scroll.scrollTop - programmaticScrollTop) < 0.25;
			programmaticScrollTop = null;
			if (isSelf) return;
		}
		// A resize can emit scroll before ResizeObserver; keep the pre-resize
		// anchor until the new geometry has been reconciled.
		if (width !== scroll.clientWidth || height !== scroll.clientHeight) return;
		const now = typeof performance !== "undefined" ? performance.now() : Date.now();
		if (now - lastScrollCaptureAt >= SCROLL_ANCHOR_THROTTLE_MS) {
			clearPendingScrollCapture();
			lastScrollCaptureAt = now;
			captureAnchor();
			return;
		}
		// Between expensive caret probes, move the expected screen position
		// by the user's scroll delta. ResizeObserver can still compensate for
		// images or previously skipped history rows changing height above it.
		if (anchor) {
			const top = scroll.scrollTop;
			anchor.top -= top - anchorScrollTop;
			anchorScrollTop = top;
		}
		if (scrollCaptureTimer === null) {
			const remaining = Math.max(16, SCROLL_ANCHOR_THROTTLE_MS - (now - lastScrollCaptureAt));
			scrollCaptureTimer = setTimeout(() => {
				scrollCaptureTimer = null;
				if (shouldFollow() || scroll.dataset.disclosureAnimating === "true") return;
				if (width === scroll.clientWidth && height === scroll.clientHeight) {
					lastScrollCaptureAt = typeof performance !== "undefined" ? performance.now() : Date.now();
					captureAnchor();
				}
			}, remaining);
		}
	};
	const observer = new ResizeObserver(() => {
		const viewportChanged = scroll.clientWidth !== width || scroll.clientHeight !== height;
		width = scroll.clientWidth;
		height = scroll.clientHeight;

		// ResizeObserver runs after layout and before paint. Always reconcile
		// scrollTop synchronously here (including during width transitions and
		// live sidebar/workspace drags): deferring to rAF paints one stale frame
		// with overflow-anchor: none, causing visible vertical jitter/flashes on
		// every rewrap frame. Writing scrollTop does not trigger re-layout.
		if (shouldFollow()) {
			clearPendingScrollCapture();
			lastScrollCaptureAt = Number.NEGATIVE_INFINITY;
			followBottom();
			anchor = null;
			programmaticScrollTop = null;
			return;
		}
		// Let an active expand-down disclosure (e.g. QuestionCard) scroll only by
		// bottom overflow instead of compensating against prose above or below it.
		if (!viewportChanged && onRevealDisclosure?.()) {
			anchor = null;
			programmaticScrollTop = null;
			return;
		}
		// After ceiling clamping exits bottom-pinning (or while unpinned during a
		// trace/question collapse or expand), suppress anchor compensation so
		// shrinking/growing below a header cannot latch onto prose below and pull
		// the header above it downward or off-screen.
		if (!viewportChanged && scroll.dataset.disclosureAnimating === "true") {
			anchor = null;
			programmaticScrollTop = null;
			onLayoutSettled?.();
			return;
		}
		compensateAnchor();
		onLayoutSettled?.();
	});
	if (!shouldFollow()) captureAnchor();
	observer.observe(scroll);
	observer.observe(content);
	scroll.addEventListener("scroll", onScroll, { passive: true });
	return () => {
		clearPendingScrollCapture();
		observer.disconnect();
		scroll.removeEventListener("scroll", onScroll);
	};
}
