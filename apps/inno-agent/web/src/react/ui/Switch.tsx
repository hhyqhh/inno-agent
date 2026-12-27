import * as SwitchPrimitive from "@radix-ui/react-switch";
import { forwardRef, type ComponentRef } from "react";
import { cn } from "./cn.js";

export interface SwitchProps {
	checked: boolean;
	onChange: (value: boolean) => void;
	disabled?: boolean;
	"aria-label"?: string;
	className?: string;
}

/**
 * Controlled toggle switch backed by `@radix-ui/react-switch`.
 * Routes through `--inno-switch-*` tokens so light and dark themes stay synced.
 */
export const Switch = forwardRef<ComponentRef<typeof SwitchPrimitive.Root>, SwitchProps>(function Switch(
	{ checked, onChange, disabled, "aria-label": ariaLabel, className },
	ref,
) {
	return (
		<SwitchPrimitive.Root
			ref={ref}
			checked={checked}
			onCheckedChange={onChange}
			disabled={disabled}
			aria-label={ariaLabel}
			className={cn(
				"relative inline-flex h-[22px] w-[40px] shrink-0 items-center rounded-full transition-colors duration-[var(--inno-dur-ui)] ease-inno-out",
				"data-[state=checked]:bg-inno-switch-on data-[state=unchecked]:bg-inno-switch-off",
				"disabled:cursor-not-allowed disabled:opacity-45 active:scale-[0.97]",
				className,
			)}
		>
			<SwitchPrimitive.Thumb
				className="block h-[18px] w-[18px] rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.18)] transition-transform duration-[var(--inno-dur-ui)] ease-inno-out data-[state=checked]:translate-x-[20px] data-[state=unchecked]:translate-x-[2px]"
			/>
		</SwitchPrimitive.Root>
	);
});
