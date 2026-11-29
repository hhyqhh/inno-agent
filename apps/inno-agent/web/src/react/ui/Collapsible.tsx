import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { useReducedMotion } from "motion/react";

const COLLAPSE_FALLBACK_MS = {
	ui: 180,
	modal: 240,
} as const;

export interface CollapsibleProps {
	open: boolean;
	id?: string;
	duration?: "ui" | "modal";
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
	id,
	duration = "modal",
	className,
	innerClassName,
	children,
}: CollapsibleProps) {
	const reduced = useReducedMotion();
	const rootRef = useRef<HTMLDivElement | null>(null);
	const [mounted, setMounted] = useState(open);
	const [state, setState] = useState<"open" | "closed">(open ? "open" : "closed");

	// Synchronously mount on open so the first frame paints at 0fr before
	// transitioning to 1fr on the next animation frame.
	if (open && !mounted) {
		setMounted(true);
	}

	useEffect(() => {
		if (reduced) {
			setState(open ? "open" : "closed");
			setMounted(open);
			return;
		}

		if (open) {
			if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
				setState("open");
				return;
			}
			const frame = window.requestAnimationFrame(() => {
				// Force style commit at 0fr before flipping to 1fr so the opening
				// transition always runs from 0fr instead of snapping to 1fr.
				void rootRef.current?.offsetHeight;
				setState("open");
			});
			return () => window.cancelAnimationFrame(frame);
		}

		// Closing: keep DOM mounted while flipping to 0fr in the same frame,
		// then unmount after the CSS transition finishes.
		setState("closed");
		if (!mounted) return;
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
		const timer = window.setTimeout(finish, COLLAPSE_FALLBACK_MS[duration]);
		return () => {
			finished = true;
			el?.removeEventListener("transitionend", onEnd);
			window.clearTimeout(timer);
		};
	}, [open, mounted, reduced, duration]);

	if (!mounted) return null;

	return (
		<div
			ref={rootRef}
			id={id}
			className={`inno-ui-collapsible inno-ui-collapsible--${duration}${className ? ` ${className}` : ""}`}
			data-state={state}
		>
			<div className={`inno-ui-collapsible-inner${innerClassName ? ` ${innerClassName}` : ""}`}>
				{children}
			</div>
		</div>
	);
});
