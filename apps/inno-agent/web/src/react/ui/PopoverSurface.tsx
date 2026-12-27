import { forwardRef, type HTMLAttributes } from "react";
import { cn } from "./cn.js";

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

