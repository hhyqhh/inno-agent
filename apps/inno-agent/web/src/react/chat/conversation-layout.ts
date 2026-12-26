import { isLiveLayoutResizing } from "../hooks.js";

/** Keep the visible text anchored when the chat lane rewraps. No React state or
 * synthetic scroll input is needed; the browser's layout supplies the geometry. */
export function observeConversationLayout(
	scroll: HTMLElement,
	content: HTMLElement,
	shouldFollow: () => boolean,
	followBottom: () => void,
): () => void {
	let frame: number | null = null;
	let width = scroll.clientWidth;
	let height = scroll.clientHeight;
	let anchor: { node: Node; rect: () => DOMRect | undefined; top: number } | null = null;
	// Tracks the last scrollTop written by compensateAnchor so its async scroll
	// event does not re-capture an anchor mid-expand while frame === null.
	let programmaticScrollTop: number | null = null;

	const captureAnchor = () => {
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
		const message = Array.from(content.children).find((child) => child.getBoundingClientRect().bottom > y);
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
		if (frame === null && width === scroll.clientWidth && height === scroll.clientHeight) captureAnchor();
	};
	const observer = new ResizeObserver(() => {
		// When only content height changed (e.g. trace expand/collapse), update
		// scrollTop synchronously before paint so neither pinned prose nor an
		// unpinned reading anchor lags 1 frame behind layout.
		if (scroll.clientWidth === width && scroll.clientHeight === height) {
			if (shouldFollow()) {
				if (frame !== null) {
					cancelAnimationFrame(frame);
					frame = null;
				}
				followBottom();
				anchor = null;
				programmaticScrollTop = null;
				return;
			}
			// After ceiling clamping exits bottom-pinning (or while unpinned),
			// let an active disclosure expand downward instead of compensating
			// against a 100px-below-top prose anchor that pushes the clicked
			// header off the top edge of the viewport.
			if (scroll.dataset.disclosureAnimating === "true") {
				if (frame !== null) {
					cancelAnimationFrame(frame);
					frame = null;
				}
				anchor = null;
				programmaticScrollTop = null;
				return;
			}
			if (!isLiveLayoutResizing()) {
				if (frame !== null) {
					cancelAnimationFrame(frame);
					frame = null;
				}
				compensateAnchor();
				return;
			}
		}
		if (frame !== null) return;
		frame = requestAnimationFrame(() => {
			frame = null;
			if (shouldFollow()) {
				followBottom();
				anchor = null;
			} else {
				compensateAnchor();
			}
			width = scroll.clientWidth;
			height = scroll.clientHeight;
		});
	});
	if (!shouldFollow()) captureAnchor();
	observer.observe(scroll);
	observer.observe(content);
	scroll.addEventListener("scroll", onScroll, { passive: true });
	return () => {
		observer.disconnect();
		scroll.removeEventListener("scroll", onScroll);
		if (frame !== null) cancelAnimationFrame(frame);
	};
}
