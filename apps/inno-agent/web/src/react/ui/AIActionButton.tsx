import { Feather, type LucideIcon } from "lucide-react";
import { Button, type ButtonProps } from "./Button.js";
import { cn } from "./cn.js";
import { Spinner } from "./Spinner.js";

type AIActionButtonProps = Omit<ButtonProps, "variant" | "size" | "shape"> & {
	busy?: boolean;
	icon?: LucideIcon;
};

/** A secondary action beside the content it helps edit. */
export function AIActionButton({
	busy = false,
	icon: Icon = Feather,
	disabled,
	className,
	children,
	...props
}: AIActionButtonProps) {
	return (
		<Button
			{...props}
			variant="secondary"
			size="xs"
			shape="pill"
			disabled={disabled || busy}
			aria-busy={busy}
			className={cn(
				"group/assist shrink-0 gap-1.5 px-3 text-inno-text",
				"enabled:active:bg-inno-surface-muted aria-busy:opacity-100",
				className,
			)}
		>
			{busy ? (
				<Spinner size={14} className="text-inno-text-muted motion-reduce:animate-none" />
			) : (
				<Icon
					size={14}
					strokeWidth={1.75}
					aria-hidden="true"
					className="shrink-0 text-inno-text-muted transition-colors duration-[var(--inno-dur-fast)] group-[:enabled:hover]/assist:text-inno-accent group-focus-visible/assist:text-inno-accent"
				/>
			)}
			{children}
		</Button>
	);
}
