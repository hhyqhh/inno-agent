import { useEffect, useRef, type RefObject } from "react";
import { isLiveLayoutResizing } from "../hooks.js";

const EDGE_THRESHOLD = 1;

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

		let lastTop: boolean | null = null;
		let lastBottom: boolean | null = null;
		let frameId = 0;
		let deferTimer: ReturnType<typeof setTimeout> | null = null;

		const sync = () => {
			const hasTop = el.scrollTop > EDGE_THRESHOLD;
			const hasBottom = el.scrollTop + el.clientHeight < el.scrollHeight - EDGE_THRESHOLD;
			// Skip DOM attribute writes when edge state is unchanged to avoid
			// unnecessary style invalidations during scroll and resize.
			if (hasTop !== lastTop) {
				lastTop = hasTop;
				if (hasTop) el.setAttribute("data-scroll-fade-top", "true");
				else el.removeAttribute("data-scroll-fade-top");
			}
			if (hasBottom !== lastBottom) {
				lastBottom = hasBottom;
				if (hasBottom) el.setAttribute("data-scroll-fade-bottom", "true");
				else el.removeAttribute("data-scroll-fade-bottom");
			}
		};

		const handleResizeObservation = () => {
			// During live window/column drags, base.css disables the fade mask
			// anyway; defer reading scrollHeight until the drag pauses so we
			// never force extra layout work mid-drag.
			if (isLiveLayoutResizing()) {
				if (deferTimer !== null) clearTimeout(deferTimer);
				deferTimer = setTimeout(() => {
					deferTimer = null;
					sync();
				}, 150);
				return;
			}
			if (deferTimer !== null) {
				clearTimeout(deferTimer);
				deferTimer = null;
			}
			// ResizeObserver already fires once per frame after Chromium's layout
			// pass, so reading scrollHeight here avoids forcing a pre-layout reflow
			// in the next frame's requestAnimationFrame.
			sync();
		};

		const scheduleMutationSync = () => {
			if (isLiveLayoutResizing()) {
				if (frameId) {
					cancelAnimationFrame(frameId);
					frameId = 0;
				}
				if (deferTimer !== null) clearTimeout(deferTimer);
				deferTimer = setTimeout(() => {
					deferTimer = null;
					sync();
				}, 150);
				return;
			}
			if (frameId) return;
			frameId = requestAnimationFrame(() => {
				frameId = 0;
				sync();
			});
		};

		sync();

		el.addEventListener("scroll", sync, { passive: true });
		let resizeObserver: ResizeObserver | undefined;
		if (typeof ResizeObserver !== "undefined") {
			resizeObserver = new ResizeObserver(handleResizeObservation);
			resizeObserver.observe(el);
		}

		let mutationObserver: MutationObserver | undefined;
		if (typeof MutationObserver !== "undefined") {
			mutationObserver = new MutationObserver(scheduleMutationSync);
			mutationObserver.observe(el, { childList: true, subtree: true });
		}

		return () => {
			if (frameId) cancelAnimationFrame(frameId);
			if (deferTimer !== null) clearTimeout(deferTimer);
			el.removeEventListener("scroll", sync);
			resizeObserver?.disconnect();
			mutationObserver?.disconnect();
			el.removeAttribute("data-scroll-fade-top");
			el.removeAttribute("data-scroll-fade-bottom");
		};
	}, [targetRef]);

	return targetRef;
}
