import { useEffect, useRef, useState } from "react";
import { observeSharedResize } from "../hooks.js";

// Reference ZCode's TaskTitleOverflowText: 24px right-edge fade when idle,
// 1s hover dwell before scrolling, seamless duplicate-track loop at 40px/s
// with a fixed 2s head pause, and a synced mask that keeps the title head sharp.
const TITLE_MARQUEE_GAP_PX = 24;
const TITLE_MARQUEE_PIXELS_PER_SECOND = 40;
const TITLE_MARQUEE_MIN_DURATION_SECONDS = 6;
const TITLE_MARQUEE_PAUSE_SECONDS = 2;
const TITLE_MARQUEE_HOVER_DELAY_MS = 1_000;
const TITLE_MARQUEE_MASK_FADE_IN_SECONDS = 0.15;
const TITLE_RIGHT_FADE_MASK = "linear-gradient(to right, #000 0, #000 calc(100% - 24px), transparent 100%)";
const TITLE_BOTH_EDGES_FADE_MASK = "linear-gradient(to right, transparent 0, #000 24px, #000 calc(100% - 24px), transparent 100%)";

function createMaskKeyframe(maskImage: string, offset: number): Keyframe {
	return { maskImage, offset, webkitMaskImage: maskImage };
}

export function SessionTitleOverflowText({ text, weightClass }: { text: string; weightClass: string }) {
	const textRef = useRef<HTMLDivElement>(null);
	const originalTextRef = useRef<HTMLSpanElement>(null);
	const marqueeTrackRef = useRef<HTMLSpanElement>(null);
	const [overflowState, setOverflowState] = useState({
		distance: 0,
		duration: TITLE_MARQUEE_MIN_DURATION_SECONDS,
		isOverflowing: false,
	});
	// Mount the duplicate track copy only while the marquee animation is running;
	// keeping it mounted when idle exposes a repeated title whenever the sidebar
	// widens before ResizeObserver clears isOverflowing (and adds needless DOM nodes).
	const [isMarqueeActive, setIsMarqueeActive] = useState(false);
	const { distance, duration, isOverflowing } = overflowState;

	useEffect(() => {
		const textElement = textRef.current;
		const originalTextElement = originalTextRef.current;
		if (!textElement || !originalTextElement) return;

		const updateOverflow = () => {
			// Measure the single original copy (subpixel with integer fallback for jsdom)
			// so mounting the duplicate track copy never inflates scrollWidth.
			const viewportWidth = textElement.getBoundingClientRect().width || textElement.clientWidth;
			const contentWidth = originalTextElement.getBoundingClientRect().width || originalTextElement.scrollWidth;
			const nextIsOverflowing = contentWidth - viewportWidth > 0.5;
			const nextDistance = nextIsOverflowing ? contentWidth + TITLE_MARQUEE_GAP_PX : 0;
			const nextDuration = nextIsOverflowing
				? Math.max(TITLE_MARQUEE_MIN_DURATION_SECONDS, nextDistance / TITLE_MARQUEE_PIXELS_PER_SECOND)
				: TITLE_MARQUEE_MIN_DURATION_SECONDS;
			setOverflowState((current) =>
				current.isOverflowing === nextIsOverflowing
					&& current.distance === nextDistance
					&& current.duration === nextDuration
					? current
					: { distance: nextDistance, duration: nextDuration, isOverflowing: nextIsOverflowing },
			);
		};

		updateOverflow();
		const unobserveViewport = observeSharedResize(textElement, updateOverflow);
		const unobserveOriginal = observeSharedResize(originalTextElement, updateOverflow);
		return () => {
			unobserveViewport();
			unobserveOriginal();
		};
	}, [text, weightClass]);

	useEffect(() => {
		const textElement = textRef.current;
		const marqueeTrack = marqueeTrackRef.current;
		if (
			!isOverflowing
			|| !textElement
			|| !marqueeTrack
			|| typeof marqueeTrack.animate !== "function"
			|| typeof textElement.animate !== "function"
		) {
			return;
		}

		const reducedMotionQuery = typeof window.matchMedia === "function"
			? window.matchMedia("(prefers-reduced-motion: reduce)")
			: null;
		const hoverTarget = textElement.closest<HTMLElement>("[data-session-id]") ?? textElement;
		let animations: Animation[] = [];
		let startTimer: number | null = null;

		const stopMarquee = () => {
			if (startTimer !== null) {
				window.clearTimeout(startTimer);
				startTimer = null;
			}
			for (const animation of animations) animation.cancel();
			animations = [];
			setIsMarqueeActive(false);
		};
		const startMarquee = () => {
			if (reducedMotionQuery?.matches) return;
			stopMarquee();
			const totalDuration = duration + TITLE_MARQUEE_PAUSE_SECONDS;
			const movementEndOffset = duration / totalDuration;
			const maskFadeInEndOffset = Math.min(movementEndOffset, TITLE_MARQUEE_MASK_FADE_IN_SECONDS / totalDuration);
			// Drop the left fade right as the original title tail clears the edge so the
			// 24px gap never ghosts and the duplicate head stays crisp during the 2s pause.
			const originalTailArrivalOffset = Math.max(
				maskFadeInEndOffset,
				(duration * ((distance - TITLE_MARQUEE_GAP_PX) / distance)) / totalDuration,
			);
			const animationOptions: KeyframeAnimationOptions = {
				duration: totalDuration * 1_000,
				easing: "linear",
				iterations: Infinity,
			};
			const trackAnimation = marqueeTrack.animate(
				[
					{ offset: 0, transform: "translate3d(0, 0, 0)" },
					{ offset: movementEndOffset, transform: `translate3d(-${distance}px, 0, 0)` },
					{ offset: 1, transform: `translate3d(-${distance}px, 0, 0)` },
				],
				animationOptions,
			);
			const maskAnimation = textElement.animate(
				[
					createMaskKeyframe(TITLE_RIGHT_FADE_MASK, 0),
					createMaskKeyframe(TITLE_BOTH_EDGES_FADE_MASK, maskFadeInEndOffset),
					createMaskKeyframe(TITLE_BOTH_EDGES_FADE_MASK, originalTailArrivalOffset),
					createMaskKeyframe(TITLE_RIGHT_FADE_MASK, originalTailArrivalOffset),
					createMaskKeyframe(TITLE_RIGHT_FADE_MASK, 1),
				],
				animationOptions,
			);
			animations = [trackAnimation, maskAnimation];
			setIsMarqueeActive(true);
		};
		const scheduleMarquee = () => {
			if (reducedMotionQuery?.matches) return;
			stopMarquee();
			startTimer = window.setTimeout(() => {
				startTimer = null;
				startMarquee();
			}, TITLE_MARQUEE_HOVER_DELAY_MS);
		};
		const handleMotionPreferenceChange = (event: MediaQueryListEvent) => {
			if (event.matches) stopMarquee();
		};

		hoverTarget.addEventListener("mouseenter", scheduleMarquee);
		hoverTarget.addEventListener("mouseleave", stopMarquee);
		reducedMotionQuery?.addEventListener?.("change", handleMotionPreferenceChange);
		return () => {
			hoverTarget.removeEventListener("mouseenter", scheduleMarquee);
			hoverTarget.removeEventListener("mouseleave", stopMarquee);
			reducedMotionQuery?.removeEventListener?.("change", handleMotionPreferenceChange);
			stopMarquee();
		};
	}, [distance, duration, isOverflowing]);

	return (
		<div
			ref={textRef}
			className={`inno-sidebar-title min-w-0 flex-1 overflow-hidden whitespace-nowrap text-inno-caption leading-[18px] text-[var(--inno-sidebar-title-rest)] [html[data-ui-scale=compact]_&]:leading-[16px] ${weightClass}${isOverflowing ? " inno-session-overflow-fade [mask-image:linear-gradient(to_right,#000_0,#000_calc(100%-24px),transparent_100%)]" : ""}`}
			data-overflowing={isOverflowing ? "true" : undefined}
		>
			<span
				ref={marqueeTrackRef}
				data-session-title-marquee-track="true"
				className="flex w-max min-w-max items-center gap-6"
			>
				<span ref={originalTextRef} data-session-title-copy="original" className="shrink-0">
					{text}
				</span>
				{isOverflowing && isMarqueeActive ? (
					<span aria-hidden="true" data-session-title-copy="duplicate" className="shrink-0">
						{text}
					</span>
				) : null}
			</span>
		</div>
	);
}
