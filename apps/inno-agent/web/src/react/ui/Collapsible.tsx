import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { useReducedMotionConfig } from "motion/react";

const COLLAPSE_FALLBACK_MS = {
	ui: 180,
	// Leave 100ms headroom over the 220ms modal transition so 1-2 dropped frames
	// never trigger setSettled(true) / unmount mid-animation before transitionend.
	modal: 320,
} as const;

export interface CollapsibleProps {
	open: boolean;
	keepMounted?: boolean;
	/** Start from the closed track on initial mount and expand smoothly when `open` is true. */
	animateOnMount?: boolean;
	id?: string;
	duration?: "ui" | "modal";
	/** Override the transitionend fallback timeout (ms) when a caller customizes transition-duration. */
	fallbackMs?: number;
	className?: string;
	innerClassName?: string;
	children: ReactNode;
}

/**
 * Flicker-free collapsible disclosure using native CSS `grid-template-rows:
 * 0fr <-> 1fr` + `opacity` transitions with delayed unmount.
 *
 * Avoids Motion's `height: "auto" -> 0` exit measurement race (which can flash
 * a frame when WAAPI opacity and JS height measurement diverge on close).
 */
export const Collapsible = memo(function Collapsible({
	open,
	keepMounted = false,
	animateOnMount = false,
	id,
	duration = "modal",
	fallbackMs,
	className,
	innerClassName,
	children,
}: CollapsibleProps) {
	const resolvedFallbackMs = fallbackMs ?? COLLAPSE_FALLBACK_MS[duration];
	const reduced = useReducedMotionConfig();
	const rootRef = useRef<HTMLDivElement | null>(null);
	const [mounted, setMounted] = useState(open);
	const [state, setState] = useState<"open" | "closed">(open && !animateOnMount ? "open" : "closed");
	const [settled, setSettled] = useState(open && !animateOnMount);

	// Synchronously mount on open so the first frame paints at 0fr before
	// transitioning to 1fr on the next animation frame.
	if (open && !mounted) {
		setMounted(true);
	}
	// Re-engage overflow clipping immediately when closing starts so the
	// collapse transition never leaks content outside the shrinking track.
	if (!open && settled) {
		setSettled(false);
	}

	useEffect(() => {
		if (reduced) {
			setState(open ? "open" : "closed");
			setMounted(open);
			setSettled(open);
			return;
		}

		if (open) {
			if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
				setState("open");
				setSettled(true);
				return;
			}
			// Already open and settled on initial mount — keep overflow visible.
			if (state === "open" && settled) {
				return;
			}
			let innerFrame = 0;
			let finished = false;
			let fallbackTimer = 0;
			const el = rootRef.current;
			const finishOpen = () => {
				if (finished) return;
				finished = true;
				el?.removeEventListener("transitionend", onOpenEnd);
				if (fallbackTimer) window.clearTimeout(fallbackTimer);
				setSettled(true);
			};
			const onOpenEnd = (event: TransitionEvent) => {
				if (event.target === el && event.propertyName === "grid-template-rows") {
					finishOpen();
				}
			};
			if (keepMounted) {
				// Pre-mounted panels flip `data-state="open"` in the same commit via `visible`;
				// keep overflow clipped until `grid-template-rows` finishes settling.
				setState("open");
				el?.addEventListener("transitionend", onOpenEnd);
				fallbackTimer = window.setTimeout(finishOpen, resolvedFallbackMs);
				return () => {
					finished = true;
					el?.removeEventListener("transitionend", onOpenEnd);
					if (fallbackTimer) window.clearTimeout(fallbackTimer);
				};
			}
			// Double rAF guarantees the browser commits and paints at least one frame
			// at 0fr before flipping to 1fr; a single rAF often fires before first
			// paint of a newly mounted element and snaps to 1fr without transitioning.
			const outerFrame = window.requestAnimationFrame(() => {
				void rootRef.current?.offsetHeight;
				innerFrame = window.requestAnimationFrame(() => {
					setState("open");
					el?.addEventListener("transitionend", onOpenEnd);
					fallbackTimer = window.setTimeout(finishOpen, resolvedFallbackMs);
				});
			});
			return () => {
				finished = true;
				window.cancelAnimationFrame(outerFrame);
				if (innerFrame) window.cancelAnimationFrame(innerFrame);
				el?.removeEventListener("transitionend", onOpenEnd);
				if (fallbackTimer) window.clearTimeout(fallbackTimer);
			};
		}

		// Closing: keep DOM mounted while flipping to 0fr in the same frame,
		// then unmount after the CSS transition finishes.
		setState("closed");
		setSettled(false);
		if (!mounted || keepMounted) return;
		const el = rootRef.current;
		let finished = false;
		const finish = () => {
			if (finished) return;
			finished = true;
			el?.removeEventListener("transitionend", onEnd);
			window.clearTimeout(timer);
			setMounted(false);
		};
		const onEnd = (event: TransitionEvent) => {
			if (event.target === el && event.propertyName === "grid-template-rows") {
				finish();
			}
		};
		el?.addEventListener("transitionend", onEnd);
		const timer = window.setTimeout(finish, resolvedFallbackMs);
		return () => {
			finished = true;
			el?.removeEventListener("transitionend", onEnd);
			window.clearTimeout(timer);
		};
	}, [open, keepMounted, mounted, reduced, resolvedFallbackMs]);

	if (!mounted && !keepMounted) return null;

	// A pre-mounted panel can open in the same commit that another panel closes.
	const visible = open && (keepMounted || state === "open");
	const hidden = keepMounted && !open;

	return (
		<div
			ref={rootRef}
			id={id}
			className={`inno-ui-collapsible inno-ui-collapsible--${duration} [contain:layout_paint_style] data-[settled=true]:[contain:layout_style]${className ? ` ${className}` : ""}`}
			data-state={visible ? "open" : "closed"}
			data-settled={visible && settled ? "true" : undefined}
			aria-hidden={hidden || undefined}
			inert={hidden || undefined}
		>
			<div className={`inno-ui-collapsible-inner${innerClassName ? ` ${innerClassName}` : ""}`}>
				{children}
			</div>
		</div>
	);
});
