import { useLayoutEffect, useRef } from "react";
import { isReducedMotionPreferred, subscribeReducedMotionChange } from "../../../utils/reduce-motion.js";

/**
 * Commit the grid height once. Animating 0fr → 1fr would also resize the
 * conversation's bottom clearance and re-pin its scroll on every frame.
 * Only the empty surface scales. The editable layers always keep their metrics.
 */
export function useAttachmentExpansion(occupied: boolean) {
	const strip = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const node = strip.current;
		if (!node) return;
		const card = node.closest<HTMLElement>(".inno-composer-card");
		const surface = card?.querySelector<HTMLElement>(".inno-composer-surface");
		const inner = node.firstElementChild;
		const rows = occupied ? "1fr" : "0fr";
		if (!card || !surface || !(inner instanceof HTMLElement) || !node.animate
			|| !node.style.gridTemplateRows || isReducedMotionPreferred()) {
			node.style.gridTemplateRows = rows;
			return;
		}

		// The welcome stage can be centered or top-aligned. A conversation is
		// bottom-aligned. Measure the two endpoints instead of guessing an anchor.
		const before = card.getBoundingClientRect();
		node.style.gridTemplateRows = rows;
		const after = card.getBoundingClientRect();
		if (!after.height || before.height === after.height) return;

		const top = before.top - after.top;
		const bottom = before.bottom - after.bottom;
		const timing = { duration: 220, easing: "cubic-bezier(0.23, 1, 0.32, 1)" };
		const animations = [
			surface.animate([
				{ transform: `translateY(${top}px) scaleY(${before.height / after.height})` },
				{ transform: "none" },
			], timing),
		];
		function slide(element: Element, offset: number) {
			if (Math.abs(offset) < 0.5) return;
			animations.push(element.animate([{ translate: `0 ${offset}px` }, { translate: "0 0" }], timing));
		}
		for (let sibling = node.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
			slide(sibling, bottom);
		}
		const stage = card.closest(".inno-chat-welcome-stage");
		if (stage) {
			const heading = stage.querySelector(".inno-chat-welcome-heading");
			if (heading) slide(heading, top);
			const composer = card.closest(".inno-composer");
			for (let sibling = composer?.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
				slide(sibling, bottom);
			}
		}
		if (occupied) {
			inner.style.overflow = "hidden";
			animations.push(node.animate([
				{ opacity: 0, transform: `translateY(${top}px)` },
				{ opacity: 1, transform: "none" },
			], timing));
		}
		const unsubscribe = subscribeReducedMotionChange(() => {
			if (isReducedMotionPreferred()) finish();
		});
		function finish() {
			unsubscribe();
			if (inner instanceof HTMLElement) inner.style.removeProperty("overflow");
			for (const animation of animations) animation.cancel();
		}
		animations[0].onfinish = finish;
		return finish;
	}, [occupied]);
	return strip;
}
