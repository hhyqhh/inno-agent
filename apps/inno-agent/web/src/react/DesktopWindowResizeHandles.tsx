import { useCallback, useEffect, useRef } from "react";
import { getDesktopBridge, isDesktopApp } from "../platform/desktop-bridge.js";
import { isProgrammaticWindowExpanding } from "../stores/window-expansion.js";
import { flushSharedResizeCallbacks } from "./hooks.js";

const EDGES = ["n", "s", "e", "w", "ne", "nw", "se", "sw"] as const;
const EDGE_CLASSES: Record<(typeof EDGES)[number], string> = {
	n: "top-0 inset-x-3 h-1.5 cursor-ns-resize",
	s: "bottom-0 inset-x-3 h-1.5 cursor-ns-resize",
	e: "right-0 inset-y-3 w-1.5 cursor-ew-resize",
	w: "left-0 inset-y-3 w-1.5 cursor-ew-resize",
	ne: "top-0 right-0 w-3 h-3 cursor-nesw-resize",
	nw: "top-0 left-0 w-3 h-3 cursor-nwse-resize",
	se: "bottom-0 right-0 w-3 h-3 cursor-nwse-resize",
	sw: "bottom-0 left-0 w-3 h-3 cursor-nesw-resize",
};
const RESIZE_SETTLE_DEBOUNCE_MS = 100;
type ResizeAction = "end" | "cancel";

function isMacOS(): boolean {
	if (typeof navigator === "undefined") return false;
	return /Mac/i.test(navigator.platform || navigator.userAgent);
}

/** Invisible inner hit targets supplement the OS's thin window border on non-macOS desktops.
 *  macOS already provides generous native outer resize hit areas with compositor-level
 *  responsiveness, so intercepting edges via JS+IPC there only adds latency. */
export function DesktopWindowResizeHandles({ disabled = false }: { disabled?: boolean }) {
	const desktop = isDesktopApp();
	const mac = isMacOS();
	const resizeWindow = getDesktopBridge()?.resizeWindow;
	const handlesEnabled = Boolean(resizeWindow) && !disabled && !mac;
	const gesture = useRef<{ pointerId: number; element: HTMLElement } | null>(null);
	const frame = useRef(0);
	const finish = useCallback((action: ResizeAction) => {
		const active = gesture.current;
		if (!active) return;
		gesture.current = null;
		if (frame.current) cancelAnimationFrame(frame.current);
		frame.current = 0;
		resizeWindow?.(action);
		if (active.element.hasPointerCapture?.(active.pointerId)) active.element.releasePointerCapture(active.pointerId);
		delete document.body.dataset.windowResizing;
		document.body.style.removeProperty("--inno-window-resize-cursor");
		flushSharedResizeCallbacks();
	}, [resizeWindow]);

	useEffect(() => {
		if (!desktop) return;
		let settleTimer = 0;
		let isLayoutResizing = false;
		const clearLayoutResizing = () => {
			if (!isLayoutResizing) return;
			isLayoutResizing = false;
			delete document.body.dataset.windowLayoutResizing;
			flushSharedResizeCallbacks();
		};
		const resize = () => {
			// Programmatic expansion (opening a preview or sidebar) needs its
			// smooth layout transition; skip suppression while it is in flight.
			// Manual native window resizes in either direction (shrink or expand)
			// must suppress width/right transitions so the chat shell and header
			// controls stay locked to the window edge without trailing gaps.
			if (settleTimer) {
				window.clearTimeout(settleTimer);
				settleTimer = 0;
			}
			if (isProgrammaticWindowExpanding()) {
				clearLayoutResizing();
				return;
			}
			if (!isLayoutResizing) {
				isLayoutResizing = true;
				document.body.dataset.windowLayoutResizing = "";
			}
			// Debounce release so brief pauses during rapid back-and-forth window
			// dragging do not toggle mask-image/clip-path/transition styles every few frames.
			settleTimer = window.setTimeout(() => {
				settleTimer = 0;
				clearLayoutResizing();
			}, RESIZE_SETTLE_DEBOUNCE_MS);
		};
		window.addEventListener("resize", resize);
		return () => {
			window.removeEventListener("resize", resize);
			if (settleTimer) window.clearTimeout(settleTimer);
			clearLayoutResizing();
		};
	}, [desktop]);

	useEffect(() => {
		if (!handlesEnabled || !resizeWindow) return;
		const move = (event: PointerEvent) => {
			if (event.pointerId !== gesture.current?.pointerId) return;
			event.preventDefault();
			// IPC updates are capped at paint rate. The main process reads the
			// screen cursor itself; renderer-local X/Y shift during left/top resize.
			if (!frame.current) frame.current = requestAnimationFrame(() => {
				frame.current = 0;
				if (gesture.current) resizeWindow("update");
			});
		};
		const up = (event: PointerEvent) => {
			if (event.pointerId === gesture.current?.pointerId) finish("end");
		};
		const cancel = (event: PointerEvent) => {
			if (event.pointerId === gesture.current?.pointerId) finish("cancel");
		};
		const blur = () => finish("cancel");
		const key = (event: KeyboardEvent) => { if (event.key === "Escape") finish("cancel"); };
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", up);
		window.addEventListener("pointercancel", cancel);
		window.addEventListener("lostpointercapture", cancel);
		window.addEventListener("blur", blur);
		window.addEventListener("keydown", key);
		return () => {
			finish("cancel");
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", up);
			window.removeEventListener("pointercancel", cancel);
			window.removeEventListener("lostpointercapture", cancel);
			window.removeEventListener("blur", blur);
			window.removeEventListener("keydown", key);
		};
	}, [finish, handlesEnabled, resizeWindow]);

	if (!handlesEnabled || !resizeWindow) return null;
	return <div className="inno-window-resize-targets fixed inset-0 z-[1100] pointer-events-none" aria-hidden="true">
		{EDGES.map((edge) => <div key={edge} data-edge={edge} className={`inno-window-resize-target inno-window-resize-target--${edge} absolute pointer-events-auto [-webkit-app-region:no-drag] ${EDGE_CLASSES[edge]}`}
			onPointerDown={(event) => {
				if (event.button !== 0 || gesture.current) return;
				event.preventDefault();
				gesture.current = { pointerId: event.pointerId, element: event.currentTarget };
				event.currentTarget.setPointerCapture?.(event.pointerId);
				document.body.style.setProperty("--inno-window-resize-cursor", getComputedStyle(event.currentTarget).cursor);
				document.body.dataset.windowResizing = edge;
				resizeWindow("start", edge);
			}}
		/>)}
	</div>;
}
