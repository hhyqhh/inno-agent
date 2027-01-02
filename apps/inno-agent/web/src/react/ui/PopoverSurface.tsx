import { forwardRef, type HTMLAttributes } from "react";
import { isMacDesktop } from "../../platform/desktop-bridge.js";
import { cn } from "./cn.js";

/** Minimum top viewport inset so anchored overlays clear the macOS traffic lights (`y: 18..30px`). */
export const MAC_TITLEBAR_COLLISION_TOP = 40;

type CollisionPadding = number | Partial<Record<"top" | "right" | "bottom" | "left", number>>;

/** Lift top collision padding to clear macOS Electron's hidden titlebar traffic lights. */
export function withMacTopCollisionPadding(padding: CollisionPadding): CollisionPadding {
	if (!isMacDesktop()) return padding;
	if (typeof padding === "number") {
		return {
			top: Math.max(padding, MAC_TITLEBAR_COLLISION_TOP),
			right: padding,
			bottom: padding,
			left: padding,
		};
	}
	return {
		...padding,
		top: Math.max(padding.top ?? 0, MAC_TITLEBAR_COLLISION_TOP),
	};
}

/** Shared visual shell classes for anchored and portal-rendered popovers/menus. */
export const POPOVER_SURFACE_CLASS =
	"inno-popover-surface border border-inno-border rounded-xl bg-inno-bg shadow-inno-soft text-inno-text";

/** Shared visual shell for anchored and portal-rendered popovers. */
export const PopoverSurface = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function PopoverSurface(
	{ className, ...props },
	ref,
) {
	return <div ref={ref} className={cn(POPOVER_SURFACE_CLASS, className)} {...props} />;
});

