import { forwardRef, type InputHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { cn, cva } from "./cn.js";

export type InputSize = "sm" | "md";
export type InputVariant = "default" | "bare";

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
	size?: InputSize;
	variant?: InputVariant;
	hasLeadingAdornment?: boolean;
	hasTrailingAdornment?: boolean;
}

const inputVariants = cva(
	[
		"inno-ui-input min-w-0 text-inno-text font-normal leading-[1.25]",
		"placeholder:text-inno-text-subtle",
		"transition-[background-color,border-color,color,box-shadow] duration-[var(--inno-dur-ui)] ease-inno-out",
		"focus-visible:outline-none focus-visible:shadow-none",
		"disabled:cursor-not-allowed disabled:opacity-[0.56]",
	],
	{
		variants: {
			variant: {
				default: [
					"w-full rounded-lg border border-inno-border bg-inno-surface px-2.5",
					"enabled:hover:border-inno-border-strong focus-visible:border-inno-border-strong",
				],
				bare: [
					"inno-ui-input--bare w-auto h-auto min-h-0 p-0 border-0 rounded-none bg-transparent shadow-none",
					"enabled:hover:border-transparent focus-visible:border-transparent",
				],
			},
			size: {
				md: "inno-ui-input--md text-sm",
				sm: "inno-ui-input--sm text-xs",
			},
		},
		compoundVariants: [
			{ variant: "default", size: "md", className: "h-[32px]" },
			{ variant: "default", size: "sm", className: "h-[28px]" },
		],
		defaultVariants: {
			variant: "default",
			size: "md",
		},
	},
);

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
	{ size = "md", variant = "default", hasLeadingAdornment = false, hasTrailingAdornment = false, className, ...props },
	ref,
) {
	return (
		<input
			ref={ref}
			className={cn(
				inputVariants({ variant, size }),
				hasLeadingAdornment && variant !== "bare" && "inno-ui-input--has-leading-adornment pl-[28px]",
				hasTrailingAdornment && variant !== "bare" && "inno-ui-input--has-trailing-adornment pr-[28px]",
				className,
			)}
			{...props}
		/>
	);
});

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
	variant?: InputVariant;
}

const textareaVariants = cva(
	[
		"inno-ui-textarea w-full min-w-0 text-sm font-normal leading-[1.4] text-inno-text",
		"placeholder:text-inno-text-subtle",
		"transition-[background-color,border-color,color,box-shadow] duration-[var(--inno-dur-ui)] ease-inno-out",
		"focus-visible:outline-none focus-visible:shadow-none",
		"disabled:cursor-not-allowed disabled:opacity-[0.56]",
	],
	{
		variants: {
			variant: {
				default: [
					"rounded-lg border border-inno-border bg-inno-surface px-2.5 py-1.5",
					"enabled:hover:border-inno-border-strong focus-visible:border-inno-border-strong",
				],
				bare: [
					"inno-ui-textarea--bare h-auto min-h-0 p-0 border-0 rounded-none bg-transparent shadow-none",
					"enabled:hover:border-transparent focus-visible:border-transparent",
				],
			},
		},
		defaultVariants: {
			variant: "default",
		},
	},
);

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
	{ variant = "default", className, ...props },
	ref,
) {
	return <textarea ref={ref} className={cn(textareaVariants({ variant }), className)} {...props} />;
});

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {}

export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox({ className, ...props }, ref) {
	return (
		<input
			ref={ref}
			type="checkbox"
			className={cn(
				"inno-ui-checkbox appearance-none inline-grid place-content-center w-[15px] h-[15px] flex-none",
				"border border-inno-border-strong rounded bg-inno-surface cursor-pointer bg-center bg-no-repeat bg-[length:11px_11px]",
				"transition-[background-color,border-color,box-shadow] duration-[var(--inno-dur-fast)] ease-inno-out",
				"[&:hover:not(:disabled):not(:checked):not([aria-checked=true]):not([aria-checked=mixed])]:border-inno-text-subtle",
				"checked:border-inno-switch-on checked:bg-inno-switch-on",
				"aria-[checked=true]:border-inno-switch-on aria-[checked=true]:bg-inno-switch-on",
				"aria-[checked=mixed]:border-inno-switch-on aria-[checked=mixed]:bg-inno-switch-on",
				"focus-visible:outline-none focus-visible:shadow-inno-ring",
				"disabled:cursor-not-allowed disabled:opacity-[0.56]",
				className,
			)}
			{...props}
		/>
	);
});

export interface RadioProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {}

export const Radio = forwardRef<HTMLInputElement, RadioProps>(function Radio({ className, ...props }, ref) {
	return (
		<input
			ref={ref}
			type="radio"
			className={cn(
				"inno-ui-radio appearance-none inline-grid place-content-center w-[15px] h-[15px] flex-none",
				"border border-inno-border-strong rounded-full bg-inno-surface cursor-pointer bg-center bg-no-repeat bg-[length:11px_11px]",
				"transition-[background-color,border-color,box-shadow] duration-[var(--inno-dur-fast)] ease-inno-out",
				"[&:hover:not(:disabled):not(:checked)]:border-inno-text-subtle",
				"checked:border-inno-accent checked:bg-inno-accent",
				"focus-visible:outline-none focus-visible:shadow-inno-ring",
				"disabled:cursor-not-allowed disabled:opacity-[0.56]",
				className,
			)}
			{...props}
		/>
	);
});
