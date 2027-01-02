import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import { Check, ChevronRight } from "lucide-react";
import { forwardRef, type ComponentPropsWithoutRef, type ComponentRef, type ReactNode } from "react";
import { cn } from "./cn.js";
import { POPOVER_SURFACE_CLASS, withMacTopCollisionPadding } from "./PopoverSurface.js";
import { Tooltip, suppressTooltipForFocusRestoration } from "./Tooltip.js";

const MENU_OPTION_BASE = [
	"inno-menu-option flex w-full min-w-0 items-center gap-2 border-0 rounded-lg bg-transparent text-inno-text text-left cursor-pointer",
	"transition-[background-color,color] duration-[var(--inno-dur-ui)] ease-inno-out",
	"[&[data-highlighted]:not([data-disabled])]:bg-inno-surface-muted",
	// `.is-selected` marks transient keyboard/pointer focus in command palettes (not persisted check state).
	"[&.is-selected]:bg-inno-surface-muted",
	// Selected/checked rows stay transparent with body text color; only hover/highlight adds neutral fill (see DESIGN.md).
	"aria-[checked=true]:bg-transparent aria-[checked=true]:text-inno-text",
	"data-[state=checked]:bg-transparent data-[state=checked]:text-inno-text",
	"data-[selected=true]:bg-transparent data-[selected=true]:text-inno-text",
	// Keep disabled styles in @layer utilities so they beat `cursor-pointer` above
	// (the legacy @layer components fallback in ui-overlays.css loses to utilities).
	"disabled:cursor-not-allowed disabled:opacity-[0.56]",
	"[&[data-disabled]:not([data-disabled=false])]:cursor-not-allowed [&[data-disabled]:not([data-disabled=false])]:opacity-[0.56]",
	"aria-[disabled=true]:cursor-not-allowed aria-[disabled=true]:opacity-[0.56]",
];

// Plain MenuOption rows (e.g. ModelPicker, SearchPanel, SlashCommandPalette) are
// not Radix menu items and rely on `:hover` for pre-selection feedback. Keep the
// hover fill in @layer utilities so `bg-transparent` on MENU_OPTION_BASE does not
// shadow the @layer components rule in ui-overlays.css; Radix DropdownMenu items
// intentionally omit `:hover` so pointer-grace on subtriggers never highlights two rows.
const MENU_OPTION_HOVER =
	"[&:hover:not(:disabled):not([data-disabled='']):not([data-disabled='true']):not([aria-disabled='true'])]:bg-inno-surface-muted";

const MENU_ITEM_BASE = [
	...MENU_OPTION_BASE,
	"inno-ui-menu-item relative min-h-[32px] px-2 py-1.5 text-inno-caption leading-[1.4] select-none",
	"focus:outline-none focus:shadow-none",
	"[&:hover:not([data-highlighted])]:bg-transparent",
];

const MENU_CONTENT_BASE = [
	POPOVER_SURFACE_CLASS,
	"inno-ui-menu-content z-[100] min-w-[160px] max-h-[min(var(--radix-dropdown-menu-content-available-height,420px),calc(100dvh-16px))]",
	"overflow-y-auto p-1 outline-none [transform-origin:var(--radix-dropdown-menu-content-transform-origin,center)]",
];

export function DropdownMenu(props: Omit<ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Root>, "modal">) {
	// Match the shared Popover: an outside click dismisses the menu and still
	// reaches its target. Radix's modal default consumes that first click.
	return <DropdownMenuPrimitive.Root {...props} modal={false} />;
}
export const DropdownMenuGroup = DropdownMenuPrimitive.Group;
export const DropdownMenuRadioGroup = DropdownMenuPrimitive.RadioGroup;
export const DropdownMenuSub = DropdownMenuPrimitive.Sub;
export const DropdownMenuItemIndicator = DropdownMenuPrimitive.ItemIndicator;

type DropdownMenuTriggerProps = ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Trigger>;

export const DropdownMenuTrigger = forwardRef<ComponentRef<typeof DropdownMenuPrimitive.Trigger>, DropdownMenuTriggerProps>(
	function DropdownMenuTrigger({ title, disabled, ...props }, ref) {
		const trigger = <DropdownMenuPrimitive.Trigger ref={ref} disabled={disabled} title={disabled ? title : undefined} {...props} />;
		return title && !disabled ? <Tooltip label={title} tier="info">{trigger}</Tooltip> : trigger;
	},
);

type MenuOptionProps = ComponentPropsWithoutRef<"button"> & {
	/** Controlled lists share one highlight between pointer and keyboard navigation. */
	highlighted?: boolean;
};

/** Plain button row for caller-controlled candidate and option lists. */
export const MenuOption = forwardRef<HTMLButtonElement, MenuOptionProps>(function MenuOption(
	{ className, type = "button", title, highlighted, ...props },
	ref,
) {
	const disabled = Boolean(props.disabled || props["aria-disabled"] === true || props["aria-disabled"] === "true");
	const option = (
		<button
			ref={ref}
			type={type}
			data-highlighted={highlighted || undefined}
			className={cn(MENU_OPTION_BASE, highlighted === undefined ? MENU_OPTION_HOVER : "transition-[color]", className)}
			title={disabled ? title : undefined}
			{...props}
		/>
	);
	return title && !disabled ? <Tooltip label={title} tier="info">{option}</Tooltip> : option;
});

type DropdownMenuSubTriggerProps = ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.SubTrigger>;

export const DropdownMenuSubTrigger = forwardRef<ComponentRef<typeof DropdownMenuPrimitive.SubTrigger>, DropdownMenuSubTriggerProps>(
	function DropdownMenuSubTrigger({ className, children, title, ...props }, ref) {
		const disabled = Boolean(props.disabled || props["aria-disabled"] === true || props["aria-disabled"] === "true");
		const trigger = (
			<DropdownMenuPrimitive.SubTrigger
				ref={ref}
				className={cn(MENU_ITEM_BASE, "inno-ui-menu-subtrigger justify-start data-[state=open]:bg-inno-surface-muted", className)}
				{...props}
				title={disabled ? title : undefined}
			>
				{children}
				<ChevronRight className="inno-ui-menu-subtrigger-icon ml-auto flex-none text-inno-text-subtle [.inno-ui-menu-subtrigger-value+&]:ml-0.5" size={14} aria-hidden="true" />
			</DropdownMenuPrimitive.SubTrigger>
		);
		return title && !disabled ? <Tooltip label={title} tier="info">{trigger}</Tooltip> : trigger;
	},
);

type DropdownMenuContentProps = ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Content>;

export const DropdownMenuContent = forwardRef<ComponentRef<typeof DropdownMenuPrimitive.Content>, DropdownMenuContentProps>(
	function DropdownMenuContent({ className, collisionPadding = 8, sideOffset = 4, loop = true, onCloseAutoFocus, ...props }, ref) {
		return (
			<DropdownMenuPrimitive.Portal>
				<DropdownMenuPrimitive.Content
					ref={ref}
					className={cn(MENU_CONTENT_BASE, className)}
					collisionPadding={withMacTopCollisionPadding(collisionPadding)}
					sideOffset={sideOffset}
					loop={loop}
					onCloseAutoFocus={(event) => {
						suppressTooltipForFocusRestoration();
						onCloseAutoFocus?.(event);
					}}
					{...props}
				/>
			</DropdownMenuPrimitive.Portal>
		);
	},
);

type DropdownMenuItemProps = ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Item> & {
	variant?: "default" | "danger";
};

export const DropdownMenuItem = forwardRef<ComponentRef<typeof DropdownMenuPrimitive.Item>, DropdownMenuItemProps>(
	function DropdownMenuItem({ className, variant = "default", title, ...props }, ref) {
		const disabled = Boolean(props.disabled || props["aria-disabled"] === true || props["aria-disabled"] === "true");
		const item = (
			<DropdownMenuPrimitive.Item
				ref={ref}
				className={cn(
					MENU_ITEM_BASE,
					variant === "danger" && [
						"is-danger text-inno-danger [&_.inno-ui-menu-item-icon]:text-inno-danger",
						"[&:hover:not(:disabled):not([data-disabled])]:bg-inno-danger-bg [&:hover:not(:disabled):not([data-disabled])]:text-inno-danger",
						"[&[data-highlighted]:not([data-disabled])]:bg-inno-danger-bg [&[data-highlighted]:not([data-disabled])]:text-inno-danger",
					],
					"[&[data-tone=danger]]:text-inno-danger [&[data-tone=danger]_.inno-ui-menu-item-icon]:text-inno-danger [&[data-tone=danger][data-highlighted]:not([data-disabled])]:bg-inno-danger-bg [&[data-tone=danger][data-highlighted]:not([data-disabled])]:text-inno-danger",
					className,
				)}
				title={disabled ? title : undefined}
				{...props}
			/>
		);
		return title && !disabled ? <Tooltip label={title} tier="info">{item}</Tooltip> : item;
	},
);

type DropdownMenuCheckboxItemProps = ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.CheckboxItem>;

export const DropdownMenuCheckboxItem = forwardRef<ComponentRef<typeof DropdownMenuPrimitive.CheckboxItem>, DropdownMenuCheckboxItemProps>(
	function DropdownMenuCheckboxItem({ className, children, title, ...props }, ref) {
		const disabled = Boolean(props.disabled || props["aria-disabled"] === true || props["aria-disabled"] === "true");
		const item = (
			<DropdownMenuPrimitive.CheckboxItem
				ref={ref}
				className={cn(
					MENU_ITEM_BASE,
					"inno-ui-menu-item--checkable pl-[30px]",
					"[&[data-highlighted]:not([data-disabled])]:bg-inno-surface-muted [&[data-highlighted]:not([data-disabled])]:text-inno-text",
					className,
				)}
				title={disabled ? title : undefined}
				{...props}
			>
				{children}
				<DropdownMenuPrimitive.ItemIndicator className="inno-ui-menu-item-indicator absolute left-2 inline-flex w-[14px] h-[14px] items-center justify-center text-inno-text-muted" aria-hidden="true">
					<Check size={14} />
				</DropdownMenuPrimitive.ItemIndicator>
			</DropdownMenuPrimitive.CheckboxItem>
		);
		return title && !disabled ? <Tooltip label={title} tier="info">{item}</Tooltip> : item;
	},
);

type DropdownMenuRadioItemProps = ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.RadioItem>;

export const DropdownMenuRadioItem = forwardRef<ComponentRef<typeof DropdownMenuPrimitive.RadioItem>, DropdownMenuRadioItemProps>(
	function DropdownMenuRadioItem({ className, children, title, ...props }, ref) {
		const disabled = Boolean(props.disabled || props["aria-disabled"] === true || props["aria-disabled"] === "true");
		const item = (
			<DropdownMenuPrimitive.RadioItem
				ref={ref}
				className={cn(
					MENU_ITEM_BASE,
					"inno-ui-menu-item--checkable inno-ui-menu-radio-item pl-[30px]",
					"[&[data-highlighted]:not([data-disabled])]:bg-inno-surface-muted [&[data-highlighted]:not([data-disabled])]:text-inno-text",
					className,
				)}
				title={disabled ? title : undefined}
				{...props}
			>
				{children}
				<DropdownMenuPrimitive.ItemIndicator
					className="inno-ui-menu-item-indicator absolute left-2 inline-flex w-[14px] h-[14px] items-center justify-center text-inno-text-muted"
					aria-hidden="true"
				>
					<Check size={14} />
				</DropdownMenuPrimitive.ItemIndicator>
			</DropdownMenuPrimitive.RadioItem>
		);
		return title && !disabled ? <Tooltip label={title} tier="info">{item}</Tooltip> : item;
	},
);

type DropdownMenuChoiceItemProps = Omit<DropdownMenuRadioItemProps, "children"> & {
	icon?: ReactNode;
	label: ReactNode;
	description?: ReactNode;
};

/** Complete, data-shaped radio row for settings and workspace menus. */
export function DropdownMenuChoiceItem({ icon, label, description, className, ...props }: DropdownMenuChoiceItemProps) {
	return (
		<DropdownMenuRadioItem
			className={cn(
				"inno-ui-menu-choice min-h-[46px] items-center gap-[9px] px-2.5 py-1.5",
				"[&_.inno-ui-menu-item-indicator]:static [&_.inno-ui-menu-item-indicator]:ml-auto [&_.inno-ui-menu-item-indicator]:flex-none",
				className,
			)}
			{...props}
		>
			{icon ? <span className="inno-ui-menu-choice-icon inline-flex w-4 h-[18px] flex-none items-center justify-center text-inno-text-subtle" aria-hidden="true">{icon}</span> : null}
			<span className="inno-ui-menu-choice-copy flex min-w-0 flex-auto flex-col gap-0.5">
				<span className="inno-ui-menu-choice-label text-inno-caption font-normal leading-[1.4]">{label}</span>
				{description ? <span className="inno-ui-menu-choice-description text-inno-text-subtle text-inno-micro leading-[1.45]">{description}</span> : null}
			</span>
		</DropdownMenuRadioItem>
	);
}

type DropdownMenuOptionItemProps = Omit<DropdownMenuRadioItemProps, "children"> & {
	icon?: ReactNode;
	label: ReactNode;
};

/** Compact single-line radio row for model, theme, and other short options. */
export function DropdownMenuOptionItem({ icon, label, className, ...props }: DropdownMenuOptionItemProps) {
	return (
		<DropdownMenuRadioItem
			className={cn(
				"inno-ui-menu-option-row min-h-[32px] items-center gap-2 px-2 py-1.5",
				"[&_.inno-ui-menu-item-indicator]:static [&_.inno-ui-menu-item-indicator]:ml-auto [&_.inno-ui-menu-item-indicator]:flex-none",
				className,
			)}
			{...props}
		>
			{icon ? <span className="inno-ui-menu-choice-icon inline-flex w-4 h-4 mt-0 flex-none items-center justify-center text-inno-text-subtle" aria-hidden="true">{icon}</span> : null}
			<span className="inno-ui-menu-option-row-label min-w-0 flex-auto overflow-hidden text-ellipsis whitespace-nowrap">{label}</span>
		</DropdownMenuRadioItem>
	);
}

type DropdownMenuSubItemProps = Omit<DropdownMenuSubTriggerProps, "children"> & {
	icon?: ReactNode;
	label: ReactNode;
	value?: ReactNode;
};

/** Submenu trigger row with optional icon, label, current-value hint, and trailing chevron. */
export function DropdownMenuSubItem({ icon, label, value, ...props }: DropdownMenuSubItemProps) {
	return (
		<DropdownMenuSubTrigger {...props}>
			{icon ? <span className="inno-ui-menu-item-icon inline-flex w-4 flex-none items-center justify-center text-inno-text-subtle" aria-hidden="true">{icon}</span> : null}
			<span className="inno-ui-menu-item-label min-w-0 flex-auto">{label}</span>
			{value ? <span className="inno-ui-menu-subtrigger-value flex-none ml-auto text-inno-text-subtle text-xs whitespace-nowrap">{value}</span> : null}
		</DropdownMenuSubTrigger>
	);
}

type DropdownMenuActionItemProps = Omit<DropdownMenuItemProps, "children"> & {
	icon?: ReactNode;
	label: ReactNode;
	shortcut?: ReactNode;
};

/** Complete action row for common icon + label + shortcut menu items. */
export function DropdownMenuActionItem({ icon, label, shortcut, ...props }: DropdownMenuActionItemProps) {
	return (
		<DropdownMenuItem {...props}>
			{icon ? <span className="inno-ui-menu-item-icon inline-flex w-4 flex-none items-center justify-center text-inno-text-subtle" aria-hidden="true">{icon}</span> : null}
			<span className="inno-ui-menu-item-label min-w-0 flex-auto">{label}</span>
			{shortcut ? <span className="inno-ui-menu-shortcut ml-auto text-inno-text-subtle text-inno-micro">{shortcut}</span> : null}
		</DropdownMenuItem>
	);
}

type DropdownMenuLabelProps = ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Label>;

export const DropdownMenuLabel = forwardRef<ComponentRef<typeof DropdownMenuPrimitive.Label>, DropdownMenuLabelProps>(
	function DropdownMenuLabel({ className, ...props }, ref) {
		return <DropdownMenuPrimitive.Label ref={ref} className={cn("inno-ui-menu-label block px-2 py-[5px] text-inno-text-subtle text-inno-micro font-medium", className)} {...props} />;
	},
);

type DropdownMenuSeparatorProps = ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Separator>;

export const DropdownMenuSeparator = forwardRef<ComponentRef<typeof DropdownMenuPrimitive.Separator>, DropdownMenuSeparatorProps>(
	function DropdownMenuSeparator({ className, ...props }, ref) {
		return <DropdownMenuPrimitive.Separator ref={ref} className={cn("inno-ui-menu-separator h-px mx-0.5 my-1 border-0 bg-inno-border", className)} {...props} />;
	},
);

type DropdownMenuSubContentProps = ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.SubContent>;

export const DropdownMenuSubContent = forwardRef<ComponentRef<typeof DropdownMenuPrimitive.SubContent>, DropdownMenuSubContentProps>(
	function DropdownMenuSubContent({ className, collisionPadding = 8, sideOffset = 4, ...props }, ref) {
		return (
			<DropdownMenuPrimitive.Portal>
				<DropdownMenuPrimitive.SubContent
					ref={ref}
					className={cn(
						MENU_CONTENT_BASE,
						// Long option labels must shrink to the space beside the parent menu, even below its usual minimum.
						"min-w-[min(160px,var(--radix-dropdown-menu-content-available-width))] max-w-[var(--radix-dropdown-menu-content-available-width)]",
						className,
					)}
					collisionPadding={withMacTopCollisionPadding(collisionPadding)}
					sideOffset={sideOffset}
					{...props}
				/>
			</DropdownMenuPrimitive.Portal>
		);
	},
);
