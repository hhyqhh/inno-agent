import { useEffect, useRef, useState } from "react";
import { flushSharedResizeCallbacks } from "../hooks.js";
import { Separator } from "./Separator.js";

export interface ResizePoint { clientX: number; clientY: number }

interface ResizeHandleProps {
	axis?: "x" | "y";
	value: number;
	min: number;
	max: number | (() => number);
	onValueChange: (value: number) => void;
	onValueCommit?: (value: number) => void;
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
		const coordinate = (point: ResizePoint) => axis === "y" ? point.clientY : point.clientX;
		const applyMove = (position: number) => {
			frame = 0;
			if (!start.current) return;
			const value = clamp(start.current.value + position - start.current.coordinate);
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
		const bodyClass = axis === "y" ? "inno-ui-resizing-rows" : "inno-ui-resizing-columns";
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
			className="inno-ui-resize-handle"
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
