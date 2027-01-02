import * as SeparatorPrimitive from "@radix-ui/react-separator";
import { forwardRef, type ComponentPropsWithoutRef, type ComponentRef } from "react";
import { cn } from "./cn.js";

type SeparatorProps = ComponentPropsWithoutRef<typeof SeparatorPrimitive.Root>;

export const Separator = forwardRef<ComponentRef<typeof SeparatorPrimitive.Root>, SeparatorProps>(
	function Separator({ className, decorative = true, orientation = "horizontal", ...props }, ref) {
		return (
			<SeparatorPrimitive.Root
				ref={ref}
				decorative={decorative}
				orientation={orientation}
				className={cn(
					"inno-ui-separator flex-none bg-inno-border",
					"data-[orientation=horizontal]:w-full data-[orientation=horizontal]:h-px",
					"data-[orientation=vertical]:w-px data-[orientation=vertical]:min-h-[1em] data-[orientation=vertical]:self-stretch",
					className,
				)}
				{...props}
			/>
		);
	},
);
