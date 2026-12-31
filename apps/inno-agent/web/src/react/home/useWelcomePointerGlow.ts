import { useEffect, type RefObject } from "react";
import { isReducedMotionPreferred, subscribeReducedMotionChange } from "../../utils/reduce-motion.js";

/**
 * Tracks pointer position over the welcome stage on fine-pointer desktop devices
 * without triggering React re-renders or synchronous resize reflows.
 */
export function useWelcomePointerGlow(stageRef: RefObject<HTMLElement | null>, active = true): void {
	useEffect(() => {
		if (!active || typeof window === "undefined" || typeof window.matchMedia !== "function") return;
		const media = window.matchMedia("(any-hover: hover) and (any-pointer: fine)");
		const stage = stageRef.current;
		if (!stage) return;

		let frame = 0;
		let clientX = 0;
		let clientY = 0;
		let x = 0;
		let y = 0;
		let cardRect: DOMRect | undefined;
		let stageBounds: DOMRect | undefined;
		let orbEl: HTMLElement | null = null;
		let rimEl: HTMLElement | null = null;
		let bottomBound = 0;
		let stale = true;
		let glideActive = false;
		let lastTime = 0;

		const invalidate = () => {
			stale = true;
		};

		const end = () => {
			if (frame) {
				cancelAnimationFrame(frame);
				frame = 0;
			}
			glideActive = false;
			lastTime = 0;
			stage.removeAttribute("data-glide");
		};

		const step = (time: number) => {
			frame = 0;
			const card = stage.querySelector<HTMLElement>(".inno-composer-card");
			if (!card) return;
			if (stale || !cardRect || !stageBounds || !orbEl?.isConnected || !rimEl?.isConnected) {
				cardRect = card.getBoundingClientRect();
				stageBounds = stage.getBoundingClientRect();
				orbEl = stage.querySelector<HTMLElement>(".inno-welcome-glide-orb");
				rimEl = card.querySelector<HTMLElement>(".inno-composer-rim-glow");
				const skills = stage.querySelector<HTMLElement>(".inno-skill-bar");
				bottomBound = (skills?.getBoundingClientRect().bottom ?? cardRect.bottom) + 12;
				stale = false;
			}
			if (
				!cardRect.width
				|| clientY > bottomBound
				|| clientY < Math.max(stageBounds.top, cardRect.top - 205)
				|| clientX < cardRect.left - 106
				|| clientX > cardRect.right + 106
			) {
				end();
				return;
			}
			const k = glideActive ? 1 - Math.exp(-Math.min(75, Math.max(0, time - lastTime)) / 62) : 1;
			lastTime = time;
			x += (clientX - x) * k;
			y += (clientY - y) * k;
			// Write directly to empty leaf nodes so moving the pointer never invalidates
			// inherited CSS variables across the welcome page or composer bubbles.
			if (orbEl) {
				orbEl.style.transform = `translate(-50%, -50%) translate3d(${(x - stageBounds.left).toFixed(1)}px, ${(Math.min(y, cardRect.bottom + 8) - stageBounds.top).toFixed(1)}px, 0)`;
			}
			if (rimEl) {
				rimEl.style.setProperty("--rim-x", `${(x - cardRect.left).toFixed(1)}px`);
				rimEl.style.setProperty("--rim-y", `${(y - cardRect.top).toFixed(1)}px`);
			}
			if (!glideActive) {
				stage.setAttribute("data-glide", "");
				glideActive = true;
			}
			if (Math.abs(x - clientX) + Math.abs(y - clientY) > 0.45) {
				frame = requestAnimationFrame(step);
			}
		};

		const onPointerMove = (event: PointerEvent) => {
			if (!media.matches || isReducedMotionPreferred() || event.pointerType === "touch" || event.buttons) {
				end();
				return;
			}
			const target = event.target;
			if (target instanceof Element && (target.closest(".inno-home-brief, .inno-home-divider"))) {
				end();
				return;
			}
			clientX = event.clientX;
			clientY = event.clientY;
			if (!frame) frame = requestAnimationFrame(step);
		};

		const onTransition = (event: TransitionEvent) => {
			if (event.target instanceof Element && event.target.matches(".inno-chat-welcome-stage")) {
				end();
				invalidate();
			}
		};

		let resizeObserver: ResizeObserver | undefined;
		if (typeof ResizeObserver === "function") {
			resizeObserver = new ResizeObserver(invalidate);
			resizeObserver.observe(stage);
		}
		const layoutRoot = stage.closest(".app-layout");
		let mutationObserver: MutationObserver | undefined;
		if (layoutRoot && typeof MutationObserver === "function") {
			mutationObserver = new MutationObserver(invalidate);
			mutationObserver.observe(layoutRoot, { attributes: true, attributeFilter: ["class"] });
		}

		stage.addEventListener("pointermove", onPointerMove, { passive: true });
		for (const ev of ["pointerleave", "pointercancel", "pointerdown", "focusin"] as const) {
			stage.addEventListener(ev, end);
		}
		for (const ev of ["transitionstart", "transitionend", "transitioncancel"] as const) {
			stage.addEventListener(ev, onTransition);
		}
		window.addEventListener("blur", end);
		media.addEventListener?.("change", end);
		const unsubscribeMotion = subscribeReducedMotionChange(() => {
			if (isReducedMotionPreferred()) end();
		});

		return () => {
			end();
			resizeObserver?.disconnect();
			mutationObserver?.disconnect();
			stage.removeEventListener("pointermove", onPointerMove);
			for (const ev of ["pointerleave", "pointercancel", "pointerdown", "focusin"] as const) {
				stage.removeEventListener(ev, end);
			}
			for (const ev of ["transitionstart", "transitionend", "transitioncancel"] as const) {
				stage.removeEventListener(ev, onTransition);
			}
			window.removeEventListener("blur", end);
			media.removeEventListener?.("change", end);
			unsubscribeMotion();
		};
	}, [active, stageRef]);
}
