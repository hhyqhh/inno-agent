import { useReducedMotionConfig, type Transition } from "motion/react";
import { useLayoutEffect, useRef } from "react";
import { isReducedMotionPreferred, subscribeReducedMotionChange } from "../../utils/reduce-motion.js";

const UI_MS = 160;
const MODAL_MS = 220;

// Match app.css's UI/modal durations and --inno-ease-in-out. CSS media rules
// cannot stop JS height/rotation animations, so resolve the preference here.
// Workbench layout projections share the sidebar grid's easing. Mixing this
// with the modal curve makes nested tabs and the new-tab button reverse course.
export function useUITransition(kind: "ui" | "modal" | "layout" = "ui"): Transition {
	const reduced = useReducedMotionConfig();
	return { duration: reduced ? 0 : (kind === "ui" ? UI_MS : MODAL_MS) / 1000, ease: kind === "layout" ? [0.4, 0, 0.2, 1] : [0.77, 0, 0.175, 1] };
}

type ViewEffect = "page" | "sheet" | "tab" | "shuffle" | "next" | "previous";
type ViewKey = string | number | boolean;

const easeOut = "cubic-bezier(0.23, 1, 0.32, 1)";

export function animateView(root: HTMLElement, effect: ViewEffect, direction: number) {
	if (isReducedMotionPreferred() || !root.animate) return;
	const animations: Animation[] = [];
	const enter = (element: Element, first: Keyframe, duration: number, delay = 0) => {
		// No forwards fill: a finished animation must not leave a containing block
		// around sticky headers, menus or drag overlays. Only include `scale: 1`
		// when the caller explicitly scales an icon-only lead element so text views
		// avoid Chromium's post-scale subpixel rasterization snap.
		const target: Keyframe = { opacity: 1 };
		if ("translate" in first) target.translate = "0 0";
		if ("scale" in first) target.scale = 1;
		animations.push(element.animate([first, target], {
			duration, easing: easeOut, delay, fill: "backwards",
		}));
	};

	if (effect === "shuffle") {
		Array.from(root.children).slice(0, 3).forEach((tile, index) => {
			enter(tile, { opacity: 0.15, translate: "0 7px" }, MODAL_MS, index * 24);
		});
	} else if (effect === "next" || effect === "previous") {
		enter(root, { opacity: 0.25, translate: effect === "next" ? "9px 0" : "-9px 0" }, UI_MS);
	} else if (effect === "sheet") {
		enter(root, { opacity: 0.25, translate: direction > 0 ? "0 12px" : "0 -6px" }, MODAL_MS);
		const body = root.querySelector("[data-view-body]");
		if (body && direction > 0) enter(body, { opacity: 0.35, translate: "0 7px" }, MODAL_MS, 32);
	} else if (effect === "page" && direction !== 0) {
		enter(root, { opacity: 0.22, translate: direction > 0 ? "14px 0" : "-10px 0" }, MODAL_MS);
		if (direction > 0) {
			const lead = root.querySelector("[data-view-lead]");
			const body = root.querySelector("[data-view-body]");
			if (lead) enter(lead, { opacity: 0.5, scale: 0.88 }, MODAL_MS, 24);
			if (body) enter(body, { opacity: 0.4, translate: "0 6px" }, MODAL_MS, 32);
		}
	} else {
		enter(root.querySelector("[data-view-body]") ?? root, { opacity: 0.42, translate: "0 4px" }, UI_MS);
	}

	const cancel = () => { for (const animation of animations) animation.cancel(); };
	const unsubscribe = subscribeReducedMotionChange(() => {
		if (isReducedMotionPreferred()) cancel();
	});
	return () => { unsubscribe(); cancel(); };
}

/**
 * Animate committed navigation only, never the initial mount or a data refresh.
 * A depth denotes a drill-down scroll pane. Returning restores its parent offset
 * before paint, even when animations are disabled.
 */
export function useViewMotion(view: ViewKey, effect: ViewEffect, depth?: number) {
	const ref = useRef<HTMLDivElement>(null);
	const previous = useRef({ view, depth });
	const offsets = useRef<number[]>([]);
	useLayoutEffect(() => {
		const node = ref.current;
		const old = previous.current;
		previous.current = { view, depth };
		if (!node) return;
		const changed = old.view !== view || old.depth !== depth;
		const direction = (depth ?? 0) - (old.depth ?? 0);
		const remember = () => {
			if (depth !== undefined) offsets.current[depth] = node.scrollTop;
		};
		if (depth !== undefined) {
			if (changed) node.scrollTop = direction < 0 ? offsets.current[depth] ?? 0 : 0;
			node.addEventListener("scroll", remember);
		}
		const stop = changed ? animateView(node, effect, direction) : undefined;
		return () => {
			node.removeEventListener("scroll", remember);
			stop?.();
		};
	}, [view, effect, depth]);
	return ref;
}
