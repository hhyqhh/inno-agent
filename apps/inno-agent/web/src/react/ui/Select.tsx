import * as SelectPrimitive from "@radix-ui/react-select";
import { Check, ChevronDown, ChevronUp } from "lucide-react";
import { forwardRef, type ComponentPropsWithoutRef, type ComponentRef, type ReactNode } from "react";
import { cn } from "./cn.js";
import { POPOVER_SURFACE_CLASS, withMacTopCollisionPadding } from "./PopoverSurface.js";
import { Tooltip, suppressTooltipForFocusRestoration } from "./Tooltip.js";

export const Select = SelectPrimitive.Root;
export const SelectGroup = SelectPrimitive.Group;
export const SelectValue = SelectPrimitive.Value;

type SelectTriggerProps = ComponentPropsWithoutRef<typeof SelectPrimitive.Trigger>;

export const SelectTrigger = forwardRef<ComponentRef<typeof SelectPrimitive.Trigger>, SelectTriggerProps>(
	function SelectTrigger({ className, children, title, disabled, ...props }, ref) {
		const trigger = (
			<SelectPrimitive.Trigger
				ref={ref}
				disabled={disabled}
				title={disabled ? title : undefined}
				className={cn(
					"inno-ui-select-trigger inline-flex min-w-0 min-h-[32px] items-center justify-between gap-2",
					"px-[9px] py-[5px] border border-inno-border rounded-lg bg-inno-surface text-inno-text text-left",
					"transition-[background-color,border-color] duration-[var(--inno-dur-ui)] ease-inno-out",
					"enabled:hover:border-inno-border-strong enabled:hover:bg-inno-surface-muted",
					"data-[state=open]:border-inno-border-strong data-[state=open]:bg-inno-surface-muted",
					className,
				)}
				{...props}
			>
				{children}
				<SelectPrimitive.Icon className="inno-ui-select-trigger-icon inline-flex flex-none text-inno-text-subtle" aria-hidden="true">
					<ChevronDown size={14} />
				</SelectPrimitive.Icon>
			</SelectPrimitive.Trigger>
		);
		return title && !disabled ? <Tooltip label={title} tier="info">{trigger}</Tooltip> : trigger;
	},
);

type SelectContentProps = ComponentPropsWithoutRef<typeof SelectPrimitive.Content> & {
	/** Optional portal mount node (e.g. inside a native top-layer `<dialog>`). */
	container?: HTMLElement | null;
};

export const SelectContent = forwardRef<ComponentRef<typeof SelectPrimitive.Content>, SelectContentProps>(
	function SelectContent({ className, children, collisionPadding = 8, position = "popper", sideOffset = 4, onCloseAutoFocus, container, ...props }, ref) {
		return (
			<SelectPrimitive.Portal container={container}>
				<SelectPrimitive.Content
					ref={ref}
					className={cn(
						POPOVER_SURFACE_CLASS,
						"inno-ui-select-content z-[100] min-w-[var(--radix-select-trigger-width)]",
						"max-h-[min(var(--radix-select-content-available-height,420px),calc(100dvh-16px))]",
						"overflow-hidden p-1 outline-none [transform-origin:var(--radix-select-content-transform-origin,center)]",
						className,
					)}
					collisionPadding={withMacTopCollisionPadding(collisionPadding)}
					position={position}
					sideOffset={sideOffset}
					onCloseAutoFocus={(event) => {
						suppressTooltipForFocusRestoration();
						onCloseAutoFocus?.(event);
					}}
					{...props}
				>
					<SelectPrimitive.ScrollUpButton className="inno-ui-select-scroll-button flex h-[18px] items-center justify-center text-inno-text-subtle">
						<ChevronUp size={14} />
					</SelectPrimitive.ScrollUpButton>
					<SelectPrimitive.Viewport className="inno-ui-select-viewport max-h-[min(320px,calc(100dvh-24px))] overflow-y-auto">{children}</SelectPrimitive.Viewport>
					<SelectPrimitive.ScrollDownButton className="inno-ui-select-scroll-button flex h-[18px] items-center justify-center text-inno-text-subtle">
						<ChevronDown size={14} />
					</SelectPrimitive.ScrollDownButton>
				</SelectPrimitive.Content>
			</SelectPrimitive.Portal>
		);
	},
);

type SelectItemProps = ComponentPropsWithoutRef<typeof SelectPrimitive.Item>;

export const SelectItem = forwardRef<ComponentRef<typeof SelectPrimitive.Item>, SelectItemProps>(
	function SelectItem({ className, children, title, disabled, ...props }, ref) {
		const item = (
			<SelectPrimitive.Item
				ref={ref}
				className={cn(
					"inno-ui-select-item group/sel relative flex min-h-[32px] items-center gap-2 py-1.5 pr-[30px] pl-2",
					"rounded-md text-inno-text text-xs leading-[1.4] outline-none select-none",
					"data-[state=checked]:bg-transparent data-[state=checked]:text-inno-text",
					"[&[data-highlighted]:not([data-disabled])]:bg-inno-surface-muted [&[data-highlighted]:not([data-disabled])]:text-inno-text",
					"data-[disabled]:cursor-not-allowed data-[disabled]:opacity-[0.56]",
					className,
				)}
				disabled={disabled}
				title={disabled ? title : undefined}
				{...props}
			>
				{children}
				<SelectPrimitive.ItemIndicator className="inno-ui-select-indicator absolute right-2 inline-flex w-[14px] items-center justify-center text-inno-text-muted" aria-hidden="true">
					<Check size={14} />
				</SelectPrimitive.ItemIndicator>
			</SelectPrimitive.Item>
		);
		return title && !disabled ? <Tooltip label={title} tier="info">{item}</Tooltip> : item;
	},
);

type SelectOptionProps = Omit<SelectItemProps, "children"> & {
	icon?: ReactNode;
	label: ReactNode;
};

/** Complete single-line option for the standard Select component. */
export function SelectOption({ icon, label, ...props }: SelectOptionProps) {
	return (
		<SelectItem {...props}>
			{icon ? <span className="inno-ui-select-option-icon inline-flex flex-none text-inno-text-subtle" aria-hidden="true">{icon}</span> : null}
			<SelectPrimitive.ItemText>{label}</SelectPrimitive.ItemText>
		</SelectItem>
	);
}

type SelectLabelProps = ComponentPropsWithoutRef<typeof SelectPrimitive.Label>;

export const SelectLabel = forwardRef<ComponentRef<typeof SelectPrimitive.Label>, SelectLabelProps>(
	function SelectLabel({ className, ...props }, ref) {
		return <SelectPrimitive.Label ref={ref} className={cn("inno-ui-select-label block px-2 py-[5px] text-inno-text-subtle text-inno-micro font-medium", className)} {...props} />;
	},
);

type SelectSeparatorProps = ComponentPropsWithoutRef<typeof SelectPrimitive.Separator>;

export const SelectSeparator = forwardRef<ComponentRef<typeof SelectPrimitive.Separator>, SelectSeparatorProps>(
	function SelectSeparator({ className, ...props }, ref) {
		return <SelectPrimitive.Separator ref={ref} className={cn("inno-ui-menu-separator h-px mx-0.5 my-1 border-0 bg-inno-border", className)} {...props} />;
	},
);
