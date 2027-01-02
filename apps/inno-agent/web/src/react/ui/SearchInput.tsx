import { forwardRef, type ReactNode } from "react";
import { Search, X } from "lucide-react";
import { IconButton } from "./Button.js";
import { cn } from "./cn.js";
import { Input, type InputProps } from "./FormControls.js";

export interface SearchInputProps
	extends Omit<InputProps, "variant" | "hasLeadingAdornment" | "hasTrailingAdornment" | "size"> {
	/** Wrapper className (width, visibility, margins, etc.). */
	containerClassName?: string;
	/** Height preset: "sm" = h-8 (default), "md" = h-9. */
	size?: "sm" | "md";
	/** Callback when the clear button is clicked. Shown automatically when value is non-empty. */
	onClear?: () => void;
	/** Accessible label and tooltip for the clear button. */
	clearLabel?: string;
	/** Optional keyboard shortcut hint (e.g. "/") shown when empty. */
	shortcutHint?: string;
	/** Custom trailing element shown when empty (takes precedence over shortcutHint). */
	trailing?: ReactNode;
}

export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
	{
		containerClassName,
		className,
		size = "sm",
		value,
		onClear,
		clearLabel = "Clear",
		shortcutHint,
		trailing,
		type = "text",
		...props
	},
	ref,
) {
	const hasValue = typeof value === "string" ? value.length > 0 : Boolean(value);

	return (
		<div
			className={cn(
				"flex items-center gap-1.5 rounded-full border border-[var(--inno-border)] bg-[var(--inno-surface)] px-3 transition-colors duration-[var(--inno-dur-ui)] focus-within:border-[var(--inno-border-strong)]",
				size === "md" ? "h-9" : "h-8",
				containerClassName,
			)}
		>
			<Search
				size={size === "md" ? 14 : 13}
				aria-hidden="true"
				className="shrink-0 text-[var(--inno-text-subtle)]"
			/>
			<Input
				ref={ref}
				type={type}
				variant="bare"
				size={size}
				value={value}
				className={cn("h-full min-w-0 flex-1", size === "md" ? "text-sm" : "text-xs", className)}
				{...props}
			/>
			{hasValue && onClear ? (
				<IconButton
					size="compact"
					shape="pill"
					aria-label={clearLabel}
					title={clearLabel}
					onClick={onClear}
				>
					<X size={12} />
				</IconButton>
			) : trailing ? (
				trailing
			) : shortcutHint ? (
				<kbd className="shrink-0 rounded border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-1.5 py-0.5 font-sans text-xs leading-none text-[var(--inno-text-subtle)]">
					{shortcutHint}
				</kbd>
			) : null}
		</div>
	);
});
