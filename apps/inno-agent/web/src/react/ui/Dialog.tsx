import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { focusWithoutTooltip, suppressTooltipForFocusRestoration } from "./Tooltip.js";

/**
 * Shared modal dialog; Escape and backdrop clicks report through onClose.
 * With `scoped` the dialog renders in place instead of the body top layer, so
 * CSS positions it inside the surrounding panel (e.g. the workspace preview
 * pane) and the mask covers only that panel.
 */
export function Dialog({ children, label, className, onClose, scoped = false, role }: {
	children: ReactNode;
	label: string;
	className?: string;
	/** Render in place and confine the modal to the surrounding panel. */
	scoped?: boolean;
	role?: "dialog" | "alertdialog";
	onClose: () => void;
}) {
	const ref = useRef<HTMLDialogElement>(null);
	const close = useRef(onClose);
	close.current = onClose;
	useLayoutEffect(() => {
		const dialog = ref.current;
		if (!dialog) return;
		if (!scoped) {
			// React's autoFocus prop does not emit an HTML autofocus attribute, so
			// native showModal() would otherwise focus the first focusable control
			// (often a close IconButton with a Tooltip). Promote [data-autofocus]
			// before showModal() so initial focus lands directly on it without
			// firing a transient focus event on the close button.
			const autoFocusTarget = dialog.querySelector<HTMLElement>("[data-autofocus]");
			if (autoFocusTarget && !autoFocusTarget.hasAttribute("autofocus")) {
				autoFocusTarget.setAttribute("autofocus", "");
			}
			// Suppress tooltip on programmatic initial focus (e.g. when showModal() lands on a close IconButton).
			suppressTooltipForFocusRestoration();
			if (typeof dialog.showModal === "function") dialog.showModal();
			else dialog.open = true;
			return () => {
				if (!dialog.open) return;
				suppressTooltipForFocusRestoration();
				if (typeof dialog.close === "function") dialog.close();
				else dialog.open = false;
			};
		}
		// Mirror showModal() modality inside the panel: everything outside this
		// dialog except its own ancestors becomes inert, focus moves in on open
		// and returns to the trigger on close. show() keeps the dialog in the
		// ancestor's coordinate space, which is what lets CSS center it there.
		const previousFocus = document.activeElement;
		const inertNodes: Array<[HTMLElement, boolean]> = [];
		const isolate = (parent: Element) => {
			for (const node of parent.children) {
				if (!(node instanceof HTMLElement) || node === dialog) continue;
				if (node.contains(dialog)) { isolate(node); continue; }
				inertNodes.push([node, node.inert]);
				node.inert = true;
			}
		};
		isolate(document.body);
		if (typeof dialog.show === "function") dialog.show();
		else dialog.open = true;
		const focusTarget = dialog.querySelector<HTMLElement>(
			"[autofocus]:not(:disabled), [data-autofocus]:not(:disabled), button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])",
		);
		focusWithoutTooltip(focusTarget ?? dialog);
		const escape = (event: KeyboardEvent) => {
			if (event.key === "Escape" && !event.defaultPrevented && !Array.from(document.querySelectorAll("dialog[open]")).some((node) => node !== dialog && !node.contains(dialog))) {
				event.preventDefault(); close.current();
			}
		};
		window.addEventListener("keydown", escape);
		return () => {
			window.removeEventListener("keydown", escape);
			if (dialog.open) {
				if (typeof dialog.close === "function") dialog.close();
				else dialog.open = false;
			}
			inertNodes.forEach(([node, inert]) => { node.inert = inert; });
			if (previousFocus instanceof HTMLElement) focusWithoutTooltip(previousFocus);
		};
	}, [scoped]);
	const backdropPointerDownRef = useRef(false);
	const dialogClassName = [
		"inno-dialog",
		scoped ? "inno-dialog--scoped" : "",
		className ?? "",
	].filter(Boolean).join(" ");
	const dialogElement = <dialog ref={ref} role={role} aria-label={label} aria-modal={true} tabIndex={-1} className={dialogClassName}
		onCancel={(event) => { event.preventDefault(); onClose(); }}
		onPointerDown={(event) => { backdropPointerDownRef.current = event.target === event.currentTarget; }}
		onClick={(event) => {
			// Require pointerdown on the backdrop too so dragging text selection out of an input never dismisses the dialog.
			const startedOnBackdrop = backdropPointerDownRef.current;
			backdropPointerDownRef.current = false;
			if (event.target === event.currentTarget && (startedOnBackdrop || event.detail === 0)) onClose();
		}}>
		{children}
	</dialog>;
	return scoped ? dialogElement : createPortal(dialogElement, document.body);
}
