import * as PopoverPrimitive from "@radix-ui/react-popover";
import { forwardRef, type ComponentPropsWithoutRef, type ComponentRef } from "react";
import { cn } from "./cn.js";
import { POPOVER_SURFACE_CLASS, withMacTopCollisionPadding } from "./PopoverSurface.js";
import { Tooltip, suppressTooltipForFocusRestoration } from "./Tooltip.js";

export const Popover = PopoverPrimitive.Root;
export const PopoverAnchor = PopoverPrimitive.Anchor;
export const PopoverClose = PopoverPrimitive.Close;

type PopoverTriggerProps = ComponentPropsWithoutRef<typeof PopoverPrimitive.Trigger>;

export const PopoverTrigger = forwardRef<ComponentRef<typeof PopoverPrimitive.Trigger>, PopoverTriggerProps>(
	function PopoverTrigger({ title, disabled, ...props }, ref) {
		const trigger = <PopoverPrimitive.Trigger ref={ref} disabled={disabled} title={disabled ? title : undefined} {...props} />;
		return title && !disabled ? <Tooltip label={title} tier="info">{trigger}</Tooltip> : trigger;
	},
);

type PopoverContentProps = ComponentPropsWithoutRef<typeof PopoverPrimitive.Content> & {
	/** Optional portal mount target (e.g. a node inside a native top-layer `<dialog>`). */
	container?: HTMLElement | null;
};

export const PopoverContent = forwardRef<ComponentRef<typeof PopoverPrimitive.Content>, PopoverContentProps>(
	function PopoverContent({ className, collisionPadding = 8, sideOffset = 8, container, onCloseAutoFocus, ...props }, ref) {
		return (
			<PopoverPrimitive.Portal container={container ?? undefined}>
				<PopoverPrimitive.Content
					ref={ref}
					className={cn(
						POPOVER_SURFACE_CLASS,
						"inno-ui-popover-content z-[100] max-w-[min(480px,calc(100vw-16px))] [transform-origin:var(--radix-popover-content-transform-origin,center)]",
						className,
					)}
					collisionPadding={withMacTopCollisionPadding(collisionPadding)}
					sideOffset={sideOffset}
					onCloseAutoFocus={(event) => {
						suppressTooltipForFocusRestoration();
						onCloseAutoFocus?.(event);
					}}
					{...props}
				/>
			</PopoverPrimitive.Portal>
		);
	},
);
