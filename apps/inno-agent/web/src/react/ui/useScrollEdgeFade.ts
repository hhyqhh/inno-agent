import { useEffect, useRef, type RefObject } from "react";

const EDGE_THRESHOLD = 1;

function syncScrollEdgeFade(el: HTMLElement): void {
	const hasTop = el.scrollTop > EDGE_THRESHOLD;
	const hasBottom = el.scrollTop + el.clientHeight < el.scrollHeight - EDGE_THRESHOLD;
	if (hasTop) el.setAttribute("data-scroll-fade-top", "true");
	else el.removeAttribute("data-scroll-fade-top");
	if (hasBottom) el.setAttribute("data-scroll-fade-bottom", "true");
	else el.removeAttribute("data-scroll-fade-bottom");
}

/**
 * Dynamically toggles `data-scroll-fade-top` and `data-scroll-fade-bottom`
 * on a scrollable element so edge feathering only appears when content is
 * scrolled away from the top or extends past the bottom.
 */
export function useScrollEdgeFade<T extends HTMLElement = HTMLDivElement>(
	externalRef?: RefObject<T | null>,
): RefObject<T | null> {
	const internalRef = useRef<T | null>(null);
	const targetRef = externalRef ?? internalRef;

	useEffect(() => {
		const el = targetRef.current;
		if (!el) return;

		const update = () => syncScrollEdgeFade(el);
		update();

		el.addEventListener("scroll", update, { passive: true });
		let resizeObserver: ResizeObserver | undefined;
		if (typeof ResizeObserver !== "undefined") {
			resizeObserver = new ResizeObserver(update);
			resizeObserver.observe(el);
			for (const child of Array.from(el.children)) {
				resizeObserver.observe(child);
			}
		}

		let mutationObserver: MutationObserver | undefined;
		if (typeof MutationObserver !== "undefined") {
			mutationObserver = new MutationObserver(() => {
				if (resizeObserver) {
					resizeObserver.disconnect();
					resizeObserver.observe(el);
					for (const child of Array.from(el.children)) {
						resizeObserver.observe(child);
					}
				}
				update();
			});
			mutationObserver.observe(el, { childList: true, subtree: true });
		}

		return () => {
			el.removeEventListener("scroll", update);
			resizeObserver?.disconnect();
			mutationObserver?.disconnect();
			el.removeAttribute("data-scroll-fade-top");
			el.removeAttribute("data-scroll-fade-bottom");
		};
	}, [targetRef]);

	return targetRef;
}
