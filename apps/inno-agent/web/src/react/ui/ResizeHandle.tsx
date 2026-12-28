import { useEffect, useRef, useState } from "react";
import { flushSharedResizeCallbacks } from "../hooks.js";
import { Separator } from "./Separator.js";

export interface ResizePoint { clientX: number; clientY: number }

/** Over-drag distance past a panel's minimum size that immediately collapses it. */
export const RESIZE_COLLAPSE_THRESHOLD = 100;

interface ResizeHandleProps {
	axis?: "x" | "y";
	value: number;
	min: number;
	max: number | (() => number);
	onValueChange: (value: number) => void;
	onValueCommit?: (value: number) => void;
	collapseThreshold?: number;
	onCollapse?: () => void;
	onResizeStart?: () => void;
	onResizeEnd?: (point: ResizePoint | null) => void;
	"aria-label": string;
	"aria-controls"?: string;
}

const resolveMax = (max: number | (() => number)) => (typeof max === "function" ? max() : max);

/** Edge splitter with pointer capture, keyboard sizing and cancel. */
export function ResizeHandle(props: ResizeHandleProps) {
	const axis = props.axis ?? "x";
	const current = useRef(props);
	current.current = props;
	const start = useRef<{ pointerId: number; coordinate: number; value: number; lastValue: number; element: HTMLElement } | null>(null);
	const [resizing, setResizing] = useState(false);
	const clamp = (value: number) => Math.max(current.current.min, Math.min(resolveMax(current.current.max), Math.round(value)));

	useEffect(() => {
		if (!resizing) return;
		let frame = 0;
		let latestCoordinate = 0;
		const bodyClass = axis === "y" ? "inno-ui-resizing-rows" : "inno-ui-resizing-columns";
		const coordinate = (point: ResizePoint) => axis === "y" ? point.clientY : point.clientX;
		const applyMove = (position: number) => {
			frame = 0;
			if (!start.current) return;
			const rawValue = start.current.value + position - start.current.coordinate;
			const collapseThreshold = current.current.collapseThreshold ?? RESIZE_COLLAPSE_THRESHOLD;
			if (current.current.onCollapse && rawValue <= current.current.min - collapseThreshold) {
				const initial = start.current;
				start.current = null;
				if (initial.element.hasPointerCapture?.(initial.pointerId)) initial.element.releasePointerCapture(initial.pointerId);
				// Remove the body resize class BEFORE triggering onCollapse so CSS
				// collapse transitions are not swallowed by `transition: none !important`.
				document.body.classList.remove(bodyClass);
				// Keep the panel at its clamped minimum width while collapsing so it
				// does not flash back to its pre-drag width during the exit transition;
				// the owner restores the saved width once collapsed or on reopen.
				setResizing(false);
				current.current.onResizeEnd?.(null);
				current.current.onCollapse();
				return;
			}
			const value = clamp(rawValue);
			start.current.lastValue = value;
			current.current.onValueChange(value);
		};
		const move = (event: PointerEvent) => {
			if (!start.current || event.pointerId !== start.current.pointerId) return;
			event.preventDefault();
			// Pointer events arrive at the input device's rate, faster than frames;
			// one layout update per frame keeps the drag from stacking whole-app
			// renders on every event.
			latestCoordinate = coordinate(event);
			if (frame === 0) frame = requestAnimationFrame(() => applyMove(latestCoordinate));
		};
		const flushPendingMove = () => {
			if (frame !== 0) {
				cancelAnimationFrame(frame);
				frame = 0;
				applyMove(latestCoordinate);
			}
		};
		const finish = (cancel: boolean, point: ResizePoint | null) => {
			if (frame !== 0) {
				cancelAnimationFrame(frame);
				frame = 0;
			}
			const initial = start.current;
			if (!initial) return;
			start.current = null;
			if (initial.element.hasPointerCapture?.(initial.pointerId)) initial.element.releasePointerCapture(initial.pointerId);
			if (cancel) current.current.onValueChange(initial.value);
			else if (initial.lastValue !== initial.value) current.current.onValueCommit?.(initial.lastValue);
			setResizing(false);
			current.current.onResizeEnd?.(point);
		};
		const up = (event: PointerEvent) => {
			if (event.pointerId === start.current?.pointerId) {
				if (frame !== 0) {
					cancelAnimationFrame(frame);
					frame = 0;
				}
				applyMove(coordinate(event));
				finish(false, event);
			}
		};
		const cancel = (event: PointerEvent) => {
			if (event.pointerId === start.current?.pointerId) finish(true, event);
		};
		// Chromium/Electron can drop pointer capture mid-drag while the button is
		// still pressed, or deliver lostpointercapture without a preceding pointerup
		// when releasing across regions. Keep dragging while pressed, and commit the
		// latest dragged width instead of rolling back once released.
		const lostCapture = (event: PointerEvent) => {
			if (event.pointerId !== start.current?.pointerId) return;
			if (event.buttons !== 0) return;
			flushPendingMove();
			finish(false, event);
		};
		const blur = () => {
			flushPendingMove();
			finish(false, null);
		};
		const key = (event: KeyboardEvent) => {
			if (event.key === "Escape") { event.preventDefault(); finish(true, null); }
		};
		document.body.classList.add(bodyClass);
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", up);
		window.addEventListener("pointercancel", cancel);
		window.addEventListener("lostpointercapture", lostCapture);
		window.addEventListener("blur", blur);
		window.addEventListener("keydown", key);
		return () => {
			if (frame !== 0) cancelAnimationFrame(frame);
			document.body.classList.remove(bodyClass);
			// Clear stale overflow fade masks right on release instead of waiting for the 150ms drag debounce.
			if (axis === "x") flushSharedResizeCallbacks();
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", up);
			window.removeEventListener("pointercancel", cancel);
			window.removeEventListener("lostpointercapture", lostCapture);
			window.removeEventListener("blur", blur);
			window.removeEventListener("keydown", key);
			if (start.current) {
				current.current.onValueChange(start.current.value);
				start.current = null;
				current.current.onResizeEnd?.(null);
			}
		};
	}, [axis, resizing]);

	return (
		<Separator
			decorative={false}
			orientation={axis === "y" ? "horizontal" : "vertical"}
			tabIndex={0}
			className={[
				"inno-ui-resize-handle absolute z-[3] touch-none select-none [-webkit-app-region:no-drag] bg-transparent",
				"data-[orientation=vertical]:top-0 data-[orientation=vertical]:-right-[6px] data-[orientation=vertical]:bottom-0 data-[orientation=vertical]:w-[7px] data-[orientation=vertical]:outline-none data-[orientation=vertical]:cursor-col-resize",
				"data-[orientation=horizontal]:inset-x-3 data-[orientation=horizontal]:bottom-0 data-[orientation=horizontal]:top-auto data-[orientation=horizontal]:w-auto data-[orientation=horizontal]:h-3 data-[orientation=horizontal]:cursor-row-resize",
				"data-[orientation=horizontal]:before:content-[''] data-[orientation=horizontal]:before:absolute data-[orientation=horizontal]:before:inset-x-0 data-[orientation=horizontal]:before:bottom-1 data-[orientation=horizontal]:before:w-6 data-[orientation=horizontal]:before:h-0.5 data-[orientation=horizontal]:before:mx-auto data-[orientation=horizontal]:before:rounded-full data-[orientation=horizontal]:before:bg-inno-border-strong",
				"after:content-[''] after:absolute after:top-0 after:left-0 after:bottom-0 after:w-px after:opacity-0 after:transition-opacity after:duration-[var(--inno-dur-fast)] after:ease-inno-out motion-reduce:after:transition-none",
				"data-[orientation=horizontal]:after:inset-x-0 data-[orientation=horizontal]:after:bottom-0 data-[orientation=horizontal]:after:top-auto data-[orientation=horizontal]:after:w-auto data-[orientation=horizontal]:after:h-px data-[orientation=horizontal]:after:bg-[linear-gradient(to_right,transparent,var(--inno-accent),transparent)]",
				"hover:after:opacity-100 hover:after:delay-[140ms]",
				"data-[resizing]:after:opacity-100 data-[resizing]:after:delay-0",
			].join(" ")}
			aria-label={props["aria-label"]}
			aria-controls={props["aria-controls"]}
			aria-valuemin={props.min}
			aria-valuemax={resolveMax(props.max)}
			aria-valuenow={props.value}
			data-resizing={resizing || undefined}
			onPointerDown={(event) => {
				if (event.button !== 0 || start.current) return;
				event.preventDefault();
				event.currentTarget.focus();
				start.current = {
					pointerId: event.pointerId,
					coordinate: axis === "y" ? event.clientY : event.clientX,
					value: props.value,
					lastValue: props.value,
					element: event.currentTarget,
				};
				event.currentTarget.setPointerCapture?.(event.pointerId);
				props.onResizeStart?.();
				setResizing(true);
			}}
			onKeyDown={(event) => {
				const step = event.shiftKey ? 32 : 8;
				const next = event.key === (axis === "y" ? "ArrowUp" : "ArrowLeft") ? props.value - step
					: event.key === (axis === "y" ? "ArrowDown" : "ArrowRight") ? props.value + step
						: event.key === "Home" ? props.min : event.key === "End" ? resolveMax(props.max) : null;
				if (next === null) return;
				event.preventDefault();
				const value = clamp(next);
				props.onValueChange(value);
				if (value !== props.value) props.onValueCommit?.(value);
			}}
		/>
	);
}
