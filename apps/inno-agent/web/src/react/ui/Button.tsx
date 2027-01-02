import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { cn, cva } from "./cn.js";
import { Tooltip, type TooltipTier } from "./Tooltip.js";

export type ButtonVariant = "primary" | "brand" | "secondary" | "ghost" | "danger" | "link";
export type ButtonSize = "compact" | "xs" | "sm" | "md";
export type ButtonShape = "default" | "pill";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
	variant?: ButtonVariant;
	size?: ButtonSize;
	shape?: ButtonShape;
	tooltipTier?: TooltipTier;
}

const buttonVariants = cva(
	[
		"inno-ui-button inline-flex min-w-0 items-center justify-center gap-1.5 border border-transparent rounded-lg",
		"font-medium leading-none whitespace-nowrap cursor-pointer",
		"transition-[background-color,border-color,color,box-shadow] duration-[var(--inno-dur-ui)] ease-inno-out",
		"disabled:cursor-not-allowed disabled:opacity-[0.56]",
		"focus-visible:outline-none focus-visible:shadow-inno-ring",
	],
	{
		variants: {
			variant: {
				primary: [
					"inno-primary-button border-transparent bg-inno-primary text-inno-primary-fg shadow-inno-soft",
					"enabled:hover:bg-inno-primary-hover enabled:hover:text-inno-primary-fg enabled:hover:shadow-[0_2px_8px_rgba(15,23,42,0.12)]",
				],
				brand: [
					"inno-brand-button border-transparent [background:var(--inno-brand-btn-bg)] text-white shadow-[var(--inno-brand-btn-shadow)]",
					"enabled:hover:[background:var(--inno-brand-btn-bg-hover)] enabled:hover:text-white enabled:hover:shadow-[var(--inno-brand-btn-shadow-hover)]",
				],
				secondary: [
					"inno-secondary-button border-inno-border bg-inno-surface text-inno-text-muted",
					"enabled:hover:border-inno-border-strong enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text",
				],
				ghost: [
					"inno-ghost-button bg-transparent text-inno-text-muted",
					"enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text",
				],
				danger: [
					"inno-danger-button bg-inno-danger-bg text-inno-danger",
					"enabled:hover:bg-[color-mix(in_srgb,var(--inno-danger)_12%,var(--inno-surface))] enabled:hover:text-inno-danger",
				],
				link: [
					"inno-link-button border-0 bg-transparent text-inno-accent",
					"enabled:hover:underline enabled:hover:text-inno-accent",
				],
			},
			size: {
				xs: "inno-ui-button--xs min-h-[28px] px-2 text-xs",
				/* Keep text-bearing compact buttons at or above the 11px CJK readability floor
				   (12px comfortable / 11px compact) instead of --inno-font-size-2xs (10px). */
				compact: "inno-ui-button--compact min-h-[24px] px-2 text-xs [html[data-ui-scale=compact]_&]:min-h-[22px]",
				sm: "inno-ui-button--sm min-h-[32px] px-3 text-inno-caption",
				md: "inno-ui-button--md min-h-[36px] px-3.5 text-sm",
			},
			shape: {
				default: "",
				pill: "inno-ui-button--pill rounded-full",
			},
		},
		compoundVariants: [
			{ variant: "link", className: "h-auto min-h-0 p-0 rounded-sm [html[data-ui-scale=compact]_&]:min-h-0" },
		],
		defaultVariants: {
			variant: "secondary",
			size: "sm",
			shape: "default",
		},
	},
);

const iconButtonSizeClasses: Record<ButtonSize, string> = {
	compact: "w-[20px] min-h-[20px] [html[data-ui-scale=compact]_&]:min-h-[20px]",
	xs: "w-[28px]",
	sm: "w-[32px]",
	md: "w-[36px]",
};

/** Shared soft-accent pill classes for filter & choice toggle buttons (`variant="ghost"` + `shape="pill"`). */
export function filterPillClass(active: boolean): string {
	return active
		? "bg-inno-accent-soft font-medium text-inno-accent enabled:hover:bg-inno-accent-soft enabled:hover:text-inno-accent"
		: "bg-transparent font-normal text-inno-text-subtle enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text";
}

/** Standard action button. Product behavior and icon/text content stay with the caller. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
	{ variant = "secondary", size = "sm", shape = "default", type = "button", className, title, tooltipTier = "info", ...props },
	ref,
) {
	const disabled = Boolean(props.disabled || props["aria-disabled"] === true || props["aria-disabled"] === "true");
	const button = (
		<button
			ref={ref}
			type={type}
			className={cn(buttonVariants({ variant, size, shape }), className)}
			title={disabled ? title : undefined}
			{...props}
		/>
	);
	return title && !disabled ? <Tooltip label={title} tier={tooltipTier}>{button}</Tooltip> : button;
});

export interface IconButtonProps extends Omit<ButtonProps, "children"> {
	"aria-label": string;
	children: ReactNode;
}

/** Icon action button with a required accessible name and optional pill shape. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
	{ variant = "ghost", size = "sm", shape = "default", className, tooltipTier = "action", ...props },
	ref,
) {
	return (
		<Button
			ref={ref}
			variant={variant}
			size={size}
			shape={shape}
			tooltipTier={tooltipTier}
			className={cn(
				"inno-ui-icon-button flex-none p-0",
				iconButtonSizeClasses[size],
				// Danger icon buttons stay quiet/transparent at rest and tint on hover (without clearing focus-visible ring).
				variant === "danger" && "bg-transparent shadow-none enabled:hover:bg-inno-danger-bg enabled:hover:text-inno-danger",
				"aria-[pressed=true]:bg-inno-accent-soft aria-[pressed=true]:text-inno-accent",
				"aria-[pressed=true]:enabled:hover:bg-inno-accent-soft aria-[pressed=true]:enabled:hover:text-inno-accent",
				"[&[aria-expanded=true]:not([aria-pressed=true])]:bg-inno-surface-muted [&[aria-expanded=true]:not([aria-pressed=true])]:text-inno-text",
				className,
			)}
			{...props}
		/>
	);
});
