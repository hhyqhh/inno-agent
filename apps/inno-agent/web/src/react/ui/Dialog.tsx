import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { isMacDesktop } from "../../platform/desktop-bridge.js";
import { cn } from "./cn.js";
import { focusWithoutTooltip, suppressTooltipForFocusRestoration } from "./Tooltip.js";

/**
 * True when any modal dialog (either a Radix top-layer dialog or a native
 * `<dialog open>`) is currently mounted, excluding an optional node and its
 * descendants. Used by SettingsOverlay and scoped Dialogs to avoid closing
 * underneath an active top-layer modal.
 */
export function hasOpenModalDialog(exclude?: Element | null): boolean {
	if (typeof document === "undefined") return false;
	return Array.from(document.querySelectorAll('dialog[open], [data-inno-dialog="true"]')).some(
		(node) => node !== exclude && (!exclude || !node.contains(exclude)),
	);
}

/**
 * Shared modal dialog; Escape and backdrop clicks report through onClose.
 * Global modals use Radix Dialog for focus trapping, focus restoration, and
 * outside-interaction dismissal. With `scoped`, the dialog renders in place
 * using native `<dialog>` + `inert` so CSS confines the mask and layout to
 * the surrounding panel (e.g. the workspace preview pane).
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
	if (scoped) {
		return (
			<ScopedDialog label={label} className={className} role={role} onClose={onClose}>
				{children}
			</ScopedDialog>
		);
	}
	return (
		<GlobalDialog label={label} className={className} role={role} onClose={onClose}>
			{children}
		</GlobalDialog>
	);
}

function GlobalDialog({ children, label, className, onClose, role }: {
	children: ReactNode;
	label: string;
	className?: string;
	role?: "dialog" | "alertdialog";
	onClose: () => void;
}) {
	const contentRef = useRef<HTMLDivElement>(null);
	const backdropPointerDownRef = useRef(false);
	const classTokens = className ? className.split(/\s+/) : [];
	const isPromptDialog = classTokens.includes("inno-prompt-dialog");
	const isSearchOverlay = classTokens.includes("inno-search-overlay");
	const isConfirmDialog = classTokens.includes("inno-confirm-dialog");
	// Reserve macOS Electron hidden-titlebar clearance so tall modals never sit beneath the native traffic lights.
	const hasMacWindowControls = isMacDesktop();
	const overlayClassName = cn(
		"inno-dialog-overlay fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/40",
		hasMacWindowControls && "pt-[var(--inno-window-chrome-height)]",
		isPromptDialog && "inno-dialog-overlay--prompt z-[90]",
		isSearchOverlay && "inno-dialog-overlay--search z-[250] p-6 bg-[color-mix(in_srgb,var(--inno-background)_65%,transparent)] backdrop-blur-[3px]",
		isSearchOverlay && hasMacWindowControls && "pt-[var(--inno-window-chrome-height)]",
	);
	const contentClassName = cn(
		"inno-dialog max-w-full max-h-full outline-none",
		isPromptDialog && "m-0 p-0 border-0 bg-transparent",
		isConfirmDialog && "m-0",
		className,
	);

	return (
		<DialogPrimitive.Root open onOpenChange={(nextOpen) => { if (!nextOpen) onClose(); }}>
			<DialogPrimitive.Portal>
				<DialogPrimitive.Overlay
					className={overlayClassName}
					onPointerDown={(event) => {
						// Ignore backdrop presses while a higher Radix DismissableLayer (e.g. an open Select
						// inside the dialog) has disabled pointer events on DialogContent, so clicking outside
						// dismisses the inner layer first instead of closing both the layer and the dialog.
						backdropPointerDownRef.current =
							event.target === event.currentTarget && contentRef.current?.style.pointerEvents !== "none";
					}}
					onClick={(event) => {
						// Require pointerdown on the backdrop too so dragging text selection out of an input never dismisses the dialog.
						const startedOnBackdrop = backdropPointerDownRef.current;
						backdropPointerDownRef.current = false;
						if (event.target === event.currentTarget && (startedOnBackdrop || event.detail === 0)) {
							onClose();
						}
					}}
				>
					<DialogPrimitive.Content
						ref={contentRef}
						role={role ?? "dialog"}
						aria-label={label}
						aria-describedby={undefined}
						data-inno-dialog="true"
						className={contentClassName}
						onPointerDownOutside={(event) => {
							// Overlay onPointerDown/onClick owns backdrop dismissal so text-selection drags never close the dialog.
							event.preventDefault();
						}}
						onOpenAutoFocus={(event) => {
							// Suppress tooltip on programmatic initial focus (e.g. when focus lands on a close IconButton).
							suppressTooltipForFocusRestoration();
							const autoFocusTarget = contentRef.current?.querySelector<HTMLElement>(
								"[data-autofocus]:not(:disabled), [autofocus]:not(:disabled)",
							);
							if (autoFocusTarget) {
								event.preventDefault();
								focusWithoutTooltip(autoFocusTarget);
							}
						}}
						onCloseAutoFocus={() => {
							suppressTooltipForFocusRestoration();
						}}
					>
						<DialogPrimitive.Title className="sr-only">{label}</DialogPrimitive.Title>
						{children}
					</DialogPrimitive.Content>
				</DialogPrimitive.Overlay>
			</DialogPrimitive.Portal>
		</DialogPrimitive.Root>
	);
}

function ScopedDialog({ children, label, className, onClose, role }: {
	children: ReactNode;
	label: string;
	className?: string;
	role?: "dialog" | "alertdialog";
	onClose: () => void;
}) {
	const ref = useRef<HTMLDialogElement>(null);
	const close = useRef(onClose);
	close.current = onClose;
	useLayoutEffect(() => {
		const dialog = ref.current;
		if (!dialog) return;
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
			if (event.key === "Escape" && !event.defaultPrevented && !hasOpenModalDialog(dialog)) {
				event.preventDefault();
				close.current();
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
	}, []);
	const backdropPointerDownRef = useRef(false);
	const dialogClassName = cn(
		"inno-dialog inno-dialog--scoped absolute inset-0 z-[60] flex items-center justify-center",
		"w-full h-full max-w-none max-h-none m-0 p-4 border-0 bg-black/40 text-inno-text [&:not([open])]:hidden",
		className,
	);
	return (
		<dialog
			ref={ref}
			role={role}
			aria-label={label}
			aria-modal={true}
			tabIndex={-1}
			className={dialogClassName}
			onCancel={(event) => { event.preventDefault(); onClose(); }}
			onPointerDown={(event) => { backdropPointerDownRef.current = event.target === event.currentTarget; }}
			onClick={(event) => {
				// Require pointerdown on the backdrop too so dragging text selection out of an input never dismisses the dialog.
				const startedOnBackdrop = backdropPointerDownRef.current;
				backdropPointerDownRef.current = false;
				if (event.target === event.currentTarget && (startedOnBackdrop || event.detail === 0)) onClose();
			}}
		>
			{children}
		</dialog>
	);
}
