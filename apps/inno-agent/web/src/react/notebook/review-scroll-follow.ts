import { isReducedMotionPreferred } from "../../utils/reduce-motion.js";

/**
 * Keeps an expanding/collapsing review row visually anchored while its height animates.
 *
 * The prototype (Inno-Review.html `#motion`) drives `scrollTop` from the animation progress so the
 * opened card grows in place, is clamped fully into view, and rows above it shrinking never yank it
 * away from the pointer. Here the height is animated with CSS, so instead of reading animation
 * progress we re-measure the row every frame and apply the minimal scroll delta that keeps it at
 * its desired viewport position. User scroll gestures (wheel/touch/pointer) cancel the follow.
 */
export function followRowGrowth({
	container,
	article,
	startTop,
	opening,
	durationMs = 340,
}: {
	container: HTMLElement;
	article: HTMLElement;
	/** Viewport `top` of the row right before the toggle (stable anchor while closing). */
	startTop: number;
	opening: boolean;
	durationMs?: number;
}): () => void {
	const applyOnce = (): boolean => {
		const view = container.getBoundingClientRect();
		if (!article.isConnected || view.height <= 0) return false;
		const rect = article.getBoundingClientRect();
		let desiredTop = startTop;
		if (opening) {
			const minTop = view.top + 10;
			const visibleHeight = Math.min(view.height - 22, rect.height);
			const maxTop = Math.max(minTop, view.bottom - 12 - visibleHeight);
			desiredTop = Math.min(Math.max(startTop, minTop), maxTop);
		}
		const delta = rect.top - desiredTop;
		if (Math.abs(delta) > 0.5) container.scrollTop += delta;
		return true;
	};

	if (isReducedMotionPreferred()) {
		applyOnce();
		return () => undefined;
	}

	const abort = new AbortController();
	const startedAt = performance.now();
	let frame = 0;
	let finished = false;

	const stop = () => {
		if (finished) return;
		finished = true;
		window.cancelAnimationFrame(frame);
		abort.abort();
	};

	for (const type of ["wheel", "pointerdown", "touchstart"] as const) {
		container.addEventListener(type, stop, { passive: true, signal: abort.signal });
	}

	const tick = (now: number) => {
		if (finished) return;
		if (!applyOnce()) {
			stop();
			return;
		}
		if (now - startedAt < durationMs) {
			frame = window.requestAnimationFrame(tick);
		} else {
			stop();
		}
	};
	frame = window.requestAnimationFrame(tick);

	return stop;
}
