import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { cloneElement, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type ReactElement, type ReactNode } from "react";
import { isLiveLayoutResizing } from "../hooks.js";
import { cn } from "./cn.js";

export type TooltipTier = "action" | "info" | "passive";

const TOOLTIP_TIER_DELAY_MS: Record<TooltipTier, number> = {
	action: 220,
	info: 380,
	passive: 520,
};

interface TooltipConfigContextValue {
	/** True when rendered inside a mounted TooltipProvider. */
	hasProvider?: boolean;
	/** Base delay configured on the nearest TooltipProvider (0 in tests disables tier delays). */
	baseDelayDuration?: number;
}

const TooltipConfigContext = createContext<TooltipConfigContextValue>({});

export type TooltipProviderProps = ComponentPropsWithoutRef<typeof TooltipPrimitive.Provider>;

/** Root provider that also shares base delay settings with tiered/custom tooltips. */
export function TooltipProvider({ delayDuration = TOOLTIP_TIER_DELAY_MS.action, skipDelayDuration = 0, ...props }: TooltipProviderProps) {
	const configValue = useMemo<TooltipConfigContextValue>(
		() => ({ hasProvider: true, baseDelayDuration: delayDuration }),
		[delayDuration],
	);
	return (
		<TooltipConfigContext.Provider value={configValue}>
			<TooltipPrimitive.Provider delayDuration={delayDuration} skipDelayDuration={skipDelayDuration} {...props} />
		</TooltipConfigContext.Provider>
	);
}

/** Resolve the effective hover delay for a semantic tooltip tier. */
export function useTooltipDelay(tier: TooltipTier = "action", overrideDelay?: number): number {
	const { baseDelayDuration } = useContext(TooltipConfigContext);
	if (overrideDelay !== undefined) return overrideDelay;
	if (baseDelayDuration === 0) return 0;
	if (tier === "action" && baseDelayDuration !== undefined) return baseDelayDuration;
	return TOOLTIP_TIER_DELAY_MS[tier];
}

function isElementTruncated(node: HTMLElement | null): boolean {
	if (!node) return false;
	const check = (el: HTMLElement) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1;
	// In JSDOM/headless environments without layout metrics, allow tooltips so unit tests stay deterministic.
	if (node.clientWidth === 0 && node.scrollWidth === 0) {
		const children = node.querySelectorAll<HTMLElement>("*");
		let hasMeasuredChild = false;
		for (const child of children) {
			if (child.clientWidth > 0 || child.scrollWidth > 0) {
				hasMeasuredChild = true;
				if (check(child)) return true;
			}
		}
		return !hasMeasuredChild;
	}
	if (check(node)) return true;
	const stem = node.querySelector<HTMLElement>(".inno-file-name-stem");
	if (stem && check(stem)) return true;
	return false;
}

const silentFocusTargets = new WeakSet<HTMLElement>();
let restoringFocus = false;

/** Radix close handlers and native dialog.close() restore focus synchronously. */
export function suppressTooltipForFocusRestoration(): void {
	// Leave focus ownership with the overlay. Only suppress hints for this close.
	restoringFocus = true;
	queueMicrotask(() => { restoringFocus = false; });
}

/** Return focus after a close without treating restoration as a tooltip request. */
export function focusWithoutTooltip(target: HTMLElement | null): void {
	if (!target) return;
	silentFocusTargets.add(target);
	try { target.focus({ preventScroll: true }); }
	finally { silentFocusTargets.delete(target); }
}

let tooltipWindowFocused = true;
let suppressTooltipUntilInteraction = false;
let ignoreNextPointerMoveAfterFocus = false;

if (typeof window !== "undefined" && typeof document !== "undefined") {
	window.addEventListener("blur", () => {
		tooltipWindowFocused = false;
		suppressTooltipUntilInteraction = true;
	});
	window.addEventListener("focus", () => {
		tooltipWindowFocused = true;
		suppressTooltipUntilInteraction = true;
		ignoreNextPointerMoveAfterFocus = true;
	});
	document.addEventListener("pointermove", (event) => {
		if (!tooltipWindowFocused || !suppressTooltipUntilInteraction) return;
		if (ignoreNextPointerMoveAfterFocus) {
			ignoreNextPointerMoveAfterFocus = false;
			return;
		}
		if (event.movementX === 0 && event.movementY === 0) return;
		suppressTooltipUntilInteraction = false;
	}, true);
	window.addEventListener("pointerdown", () => {
		if (!tooltipWindowFocused) return;
		suppressTooltipUntilInteraction = false;
		ignoreNextPointerMoveAfterFocus = false;
	}, true);
	window.addEventListener("keydown", () => {
		if (!tooltipWindowFocused) return;
		suppressTooltipUntilInteraction = false;
		ignoreNextPointerMoveAfterFocus = false;
	}, true);
}

type TooltipSide = ComponentPropsWithoutRef<typeof TooltipPrimitive.Content>["side"];
type TooltipAlign = ComponentPropsWithoutRef<typeof TooltipPrimitive.Content>["align"];

export interface TooltipProps {
	/** Short action name shown as the main line. */
	label: ReactNode;
	description?: ReactNode;
	shortcut?: ReactNode;
	children: ReactElement;
	side?: TooltipSide;
	align?: TooltipAlign;
	sideOffset?: number;
	contentClassName?: string;
	/** Semantic sensitivity tier: action (icon controls, 220ms), info (labeled controls, 380ms), passive (dense/truncated text, 520ms). */
	tier?: TooltipTier;
	/** Explicit delay override in ms. Prefer `tier` for consistent global pacing. */
	delayDuration?: number;
	/** Only open the tooltip when the trigger text is actually truncated/overflowing. */
	onlyWhenTruncated?: boolean;
	/** Allow moving the pointer across the gap into a rich preview. */
	hoverable?: boolean;
	disabled?: boolean;
	/** Keep feedback visible for an active gesture, independently of hover. */
	open?: boolean;
}

/** Shared, accessible tooltip for buttons and other single-element triggers. */
export function Tooltip({
	label,
	description,
	shortcut,
	children,
	side = "top",
	align = "center",
	sideOffset = 6,
	contentClassName = "",
	tier = "action",
	delayDuration,
	onlyWhenTruncated = false,
	hoverable = false,
	disabled = false,
	open: controlledOpen,
}: TooltipProps) {
	const { hasProvider } = useContext(TooltipConfigContext);
	const [open, setOpen] = useState(false);
	const [portalContainer, setPortalContainer] = useState<HTMLDialogElement | null>(null);
	const triggerNodeRef = useRef<HTMLElement | null>(null);
	const resolvedDelayDuration = useTooltipDelay(tier, delayDuration);
	const setTrigger = useCallback((node: HTMLElement | null) => {
		triggerNodeRef.current = node;
		// Native modal dialogs paint above body portals. Mount the tooltip at
		// the dialog root so it shares that layer and escapes the scrolling body.
		setPortalContainer(node?.closest("dialog") ?? null);
	}, []);
	const [watchPointerMovement, setWatchPointerMovement] = useState(false);
	const suppressTooltipRef = useRef(false);
	const suppressUntilPointerMoveRef = useRef(false);
	const pointerPositionRef = useRef<{ x: number; y: number } | null>(null);
	const triggerBoundsRef = useRef<{ left: number; right: number; top: number; bottom: number } | null>(null);
	const childProps = children.props as {
		onFocus?: (event: React.FocusEvent<HTMLElement>) => void;
		onBlur?: (event: React.FocusEvent<HTMLElement>) => void;
		onClick?: (event: React.MouseEvent<HTMLElement>) => void;
		onKeyDown?: (event: React.KeyboardEvent<HTMLElement>) => void;
		onPointerDown?: (event: React.PointerEvent<HTMLElement>) => void;
		onPointerLeave?: (event: React.PointerEvent<HTMLElement>) => void;
		onPointerMove?: (event: React.PointerEvent<HTMLElement>) => void;
	};
	const dismissTooltip = (pointerInteraction = false, x?: number, y?: number, target?: HTMLElement) => {
		suppressTooltipRef.current = true;
		if (pointerInteraction) {
			suppressUntilPointerMoveRef.current = true;
			if (x !== undefined && y !== undefined) pointerPositionRef.current = { x, y };
			if (target) {
				const { left, right, top, bottom } = target.getBoundingClientRect();
				triggerBoundsRef.current = { left, right, top, bottom };
			}
			setWatchPointerMovement(true);
		}
		setOpen(false);
	};
	const trigger = cloneElement(children, {
		onFocus: (event: React.FocusEvent<HTMLElement>) => {
			childProps.onFocus?.(event);
			// Restoring focus after an overlay or tab closes should not reopen the hint.
			if (restoringFocus || silentFocusTargets.has(event.currentTarget)) {
				event.preventDefault();
				setOpen(false);
			}
		},
		onBlur: (event: React.FocusEvent<HTMLElement>) => {
			childProps.onBlur?.(event);
			if (!suppressUntilPointerMoveRef.current) suppressTooltipRef.current = false;
		},
		onClick: (event: React.MouseEvent<HTMLElement>) => {
			dismissTooltip(event.detail > 0, event.clientX, event.clientY, event.currentTarget);
			childProps.onClick?.(event);
		},
		onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
			if (event.key === "Enter" || event.key === " " || event.key === "Escape") dismissTooltip();
			childProps.onKeyDown?.(event);
		},
		onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
			dismissTooltip(true, event.clientX, event.clientY, event.currentTarget);
			childProps.onPointerDown?.(event);
		},
		onPointerLeave: (event: React.PointerEvent<HTMLElement>) => {
			childProps.onPointerLeave?.(event);
			if (!hoverable) setOpen(false);
		},
		onPointerMove: (event: React.PointerEvent<HTMLElement>) => {
			// Avoid forced synchronous layout (getBoundingClientRect) on every
			// pointermove across all Tooltip triggers; bounds are measured only
			// when dismissTooltip enters pointer-watch mode.
			if (suppressUntilPointerMoveRef.current) {
				pointerPositionRef.current = { x: event.clientX, y: event.clientY };
			}
			childProps.onPointerMove?.(event);
		},
	} as never);

	useEffect(() => {
		if (disabled) setOpen(false);
	}, [disabled]);

	useEffect(() => {
		if (!watchPointerMovement) return;
		const dismissAfterPointerMoves = (event: PointerEvent) => {
			const bounds = triggerBoundsRef.current;
			if (bounds && event.clientX >= bounds.left && event.clientX <= bounds.right && event.clientY >= bounds.top && event.clientY <= bounds.bottom) {
				pointerPositionRef.current = { x: event.clientX, y: event.clientY };
				return;
			}
			const lastPosition = pointerPositionRef.current;
			if (lastPosition && lastPosition.x === event.clientX && lastPosition.y === event.clientY) return;
			pointerPositionRef.current = { x: event.clientX, y: event.clientY };
			suppressUntilPointerMoveRef.current = false;
			suppressTooltipRef.current = false;
			setWatchPointerMovement(false);
			setOpen(false);
		};
		document.addEventListener("pointermove", dismissAfterPointerMoves, true);
		return () => document.removeEventListener("pointermove", dismissAfterPointerMoves, true);
	}, [watchPointerMovement]);

	useEffect(() => {
		if (!open) return;
		const dismissOnWindowBlur = () => dismissTooltip(true, undefined, undefined, triggerNodeRef.current ?? undefined);
		window.addEventListener("blur", dismissOnWindowBlur);
		if (controlledOpen === undefined) {
			const dismissOnResize = () => setOpen(false);
			window.addEventListener("resize", dismissOnResize, { passive: true });
			return () => {
				window.removeEventListener("blur", dismissOnWindowBlur);
				window.removeEventListener("resize", dismissOnResize);
			};
		}
		return () => window.removeEventListener("blur", dismissOnWindowBlur);
	}, [controlledOpen, open]);

	if (!hasProvider) return children;

	return (
		<TooltipPrimitive.Root
			delayDuration={resolvedDelayDuration}
			disableHoverableContent={!hoverable}
			open={!disabled && (controlledOpen ?? open)}
			onOpenChange={(nextOpen) => {
				if (nextOpen && (disabled || suppressTooltipRef.current || !tooltipWindowFocused || suppressTooltipUntilInteraction || isLiveLayoutResizing())) return;
				if (nextOpen && onlyWhenTruncated && !isElementTruncated(triggerNodeRef.current)) return;
				setOpen(nextOpen);
			}}
		>
			<TooltipPrimitive.Trigger asChild ref={setTrigger}>{trigger}</TooltipPrimitive.Trigger>
			<TooltipPrimitive.Portal container={portalContainer ?? undefined}>
				<TooltipPrimitive.Content
					className={cn(
						"inno-tooltip-content relative z-[110] flex max-w-[min(320px,calc(100vw-16px))] items-center gap-3",
						!hoverable && "pointer-events-none",
						"px-2.5 py-2 border border-inno-border rounded-lg bg-inno-surface-raised shadow-inno-soft",
						"text-inno-text text-xs leading-[1.45]",
						contentClassName,
					)}
					side={side}
					align={align}
					sideOffset={sideOffset}
					collisionPadding={8}
				>
					<div className="inno-tooltip-content__copy min-w-0 [overflow-wrap:anywhere]">
						<div className="inno-tooltip-content__label font-medium">{label}</div>
						{description ? <div className="inno-tooltip-content__description mt-0.5 text-inno-text-muted">{description}</div> : null}
					</div>
					{shortcut ? (
						<kbd className="inno-tooltip-content__shortcut flex-none px-[5px] py-px border border-inno-border rounded bg-inno-surface-muted text-inno-text-muted [font:inherit] text-inno-2xs whitespace-nowrap">
							{shortcut}
						</kbd>
					) : null}
				</TooltipPrimitive.Content>
			</TooltipPrimitive.Portal>
		</TooltipPrimitive.Root>
	);
}
