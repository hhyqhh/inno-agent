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

	const onScroll = () => {
		// A resize can emit scroll before ResizeObserver; keep the pre-resize
		// anchor until the new geometry has been reconciled.
		if (frame === null && width === scroll.clientWidth && height === scroll.clientHeight) captureAnchor();
	};
	const observer = new ResizeObserver(() => {
		// When pinned to bottom and only content height changed (e.g. trace
		// expand/collapse animations), pin synchronously before paint instead of
		// deferring to the next rAF so scrollTop never lags 1 frame behind.
		if (scroll.clientWidth === width && scroll.clientHeight === height && shouldFollow()) {
			if (frame !== null) {
				cancelAnimationFrame(frame);
				frame = null;
			}
			followBottom();
			anchor = null;
			return;
		}
		if (frame !== null) return;
		frame = requestAnimationFrame(() => {
			frame = null;
			if (shouldFollow()) {
				followBottom();
				anchor = null;
			} else {
				const bounds = anchor?.node.isConnected && content.contains(anchor.node) ? anchor.rect() : undefined;
				if (bounds && anchor) {
					const delta = bounds.top - scroll.getBoundingClientRect().top - anchor.top;
					if (Math.abs(delta) > 0.5) scroll.scrollTop += delta;
					// Account for clamping at either end of a short conversation.
					anchor.top = (anchor.rect()?.top ?? bounds.top) - scroll.getBoundingClientRect().top;
				} else captureAnchor();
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
