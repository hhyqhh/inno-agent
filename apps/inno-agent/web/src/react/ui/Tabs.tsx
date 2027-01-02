import * as TabsPrimitive from "@radix-ui/react-tabs";
import { motion } from "motion/react";
import { forwardRef, type HTMLAttributes, type MouseEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { cn, cva } from "./cn.js";
import { useUITransition } from "./motion.js";
import { Tooltip } from "./Tooltip.js";
export { SegmentedControl, type SegmentedControlProps } from "./SegmentedControl.js";

export interface TabItem<Value extends string> {
	value: Value;
	label: ReactNode;
	ariaLabel?: string;
	title?: string;
	disabled?: boolean;
	close?: { label: string; onClose: () => void };
	/** Right-click hook so hosts can open a shared ContextMenu for the tab. */
	onContextMenu?: (event: MouseEvent<HTMLButtonElement>) => void;
	/** Optional long-press action for segmented/rail options (e.g. force-return home). */
	onLongPress?: () => void;
	/** Optional visual replacement shown after holding briefly (150ms) before long-press fires. */
	longPressLabel?: ReactNode;
	/** Optional tooltip label shown while holding past the 150ms hint threshold. */
	longPressHintTitle?: string;
	/** Keep `longPressLabel` visible as the resting icon so state transitions morph smoothly. */
	showLongPressLabel?: boolean;
	longPressMs?: number;
	panelId?: string;
	className?: string;
}

export interface TabsProps<Value extends string> {
	/** Stable prefix used to associate each tab with its tab panel. */
	id: string;
	value: Value;
	onValueChange: (value: Value) => void;
	items: readonly TabItem<Value>[];
	ariaLabel: string;
	className?: string;
	size?: "compact" | "sm";
	spacing?: "compact" | "comfortable";
	variant?: "underline" | "pill" | "browser" | "ghost" | "steps";
}

export function getTabTriggerId(id: string, value: string): string {
	return `${id}-tab-${value}`;
}

const tabsListVariants = cva("inno-ui-tabs flex min-w-0 items-stretch", {
	variants: {
		variant: {
			underline: "inno-ui-tabs--underline items-center",
			pill: "inno-ui-tabs--pill items-center",
			browser: "inno-ui-tabs--browser items-center",
			ghost: "inno-ui-tabs--ghost h-full items-center gap-0.5 m-0 px-0.5 py-0",
			steps: "inno-ui-tabs--steps grid grid-flow-col auto-cols-[minmax(0,1fr)]",
		},
		size: {
			sm: "inno-ui-tabs--size-sm",
			compact: "inno-ui-tabs--size-compact",
		},
		spacing: {
			compact: "inno-ui-tabs--spacing-compact gap-1",
			comfortable: "inno-ui-tabs--spacing-comfortable gap-4",
		},
	},
	defaultVariants: {
		variant: "underline",
		size: "sm",
		spacing: "compact",
	},
});

const tabTriggerVariants = cva(
	[
		"inno-ui-tabs__trigger relative inline-flex min-w-0 items-center justify-center gap-1.5",
		"bg-transparent text-inno-text-muted font-medium leading-none whitespace-nowrap cursor-pointer",
		"transition-[background-color,border-color,color] duration-[var(--inno-dur-ui)] ease-inno-out",
		"enabled:hover:text-inno-text",
		"disabled:cursor-not-allowed disabled:opacity-[0.56]",
	],
	{
		variants: {
			size: {
				sm: "min-h-[36px] px-2.5 text-sm",
				compact: "min-h-[28px] px-2 text-inno-caption",
			},
			variant: {
				underline: [
					"rounded-md text-inno-text-subtle",
					"enabled:hover:bg-[color-mix(in_srgb,var(--inno-text)_4.5%,transparent)]",
					"aria-[selected=true]:text-inno-text aria-[selected=true]:enabled:hover:bg-transparent",
				],
				steps: [
					"border-0 rounded-xl min-h-[60px] p-1.5 whitespace-normal",
					"aria-[selected=true]:text-inno-accent",
					"[&:hover:not([aria-selected=true]):not(:disabled)]:bg-[color-mix(in_srgb,var(--inno-surface-muted)_65%,transparent)]",
				],
				pill: [
					"max-w-full justify-start border border-transparent rounded-full bg-transparent text-inno-text-muted font-normal",
					"enabled:hover:bg-[color-mix(in_srgb,var(--inno-text)_5%,transparent)] enabled:hover:text-inno-text",
					"aria-[selected=true]:border-transparent aria-[selected=true]:bg-transparent aria-[selected=true]:text-inno-text aria-[selected=true]:font-medium",
					"aria-[selected=true]:enabled:hover:border-transparent aria-[selected=true]:enabled:hover:bg-transparent aria-[selected=true]:enabled:hover:text-inno-text",
				],
				browser: [
					"flex-none min-h-[26px] justify-start py-0 pr-1 pl-2 border-0 rounded-lg bg-transparent",
					"text-inno-text-muted text-xs font-normal [-webkit-app-region:no-drag]",
					"enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text",
					"aria-[selected=true]:bg-inno-surface aria-[selected=true]:shadow-[inset_0_0_0_1px_var(--inno-border)] aria-[selected=true]:text-inno-text",
					"aria-[selected=true]:enabled:hover:bg-inno-surface aria-[selected=true]:enabled:hover:text-inno-text",
				],
				ghost: [
					"group/tab flex-none max-w-full h-[26px] min-h-[26px] m-0 justify-start py-0 pl-[9px] pr-[24px] border-0 rounded-[6px] bg-transparent shadow-none",
					"text-inno-text-subtle text-[length:var(--inno-font-size-body-xs)] font-medium [-webkit-app-region:no-drag]",
					"transition-[background-color,color] duration-[140ms] ease-[ease]",
					"enabled:hover:bg-[color-mix(in_srgb,var(--inno-text)_5%,transparent)] enabled:hover:text-inno-text",
					"aria-[selected=true]:bg-[color-mix(in_srgb,var(--inno-text)_8%,transparent)] aria-[selected=true]:text-inno-text",
					"aria-[selected=true]:enabled:hover:bg-[color-mix(in_srgb,var(--inno-text)_10.5%,transparent)] aria-[selected=true]:enabled:hover:text-inno-text",
				],
			},
			closable: {
				true: "inno-ui-tabs__trigger--closable gap-0.5 pr-[3px]",
				false: "",
			},
		},
		compoundVariants: [
			{ variant: "ghost", closable: true, className: "gap-1.5 pr-[24px]" },
			{ variant: "ghost", closable: false, className: "pr-[10px]" },
		],
		defaultVariants: {
			size: "sm",
			variant: "underline",
			closable: false,
		},
	},
);

/**
 * Accessible tab strip backed by `@radix-ui/react-tabs`, with `motion` sliding
 * indicators for `underline` and `pill` variants while keeping `TabPanel`
 * decoupled so triggers and panels can live in separate layout containers.
 */
export function Tabs<Value extends string>({
	id,
	value,
	onValueChange,
	items,
	ariaLabel,
	size = "sm",
	spacing = "compact",
	variant = "underline",
	className,
}: TabsProps<Value>) {
	const indicatorTransition = useUITransition("ui");
	const selectedIndex = items.findIndex((item) => item.value === value && !item.disabled);

	return (
		<TabsPrimitive.Root
			asChild
			value={value}
			onValueChange={(nextValue) => onValueChange(nextValue as Value)}
			orientation="horizontal"
			activationMode="automatic"
		>
			<TabsPrimitive.List
				id={`${id}-list`}
				loop
				aria-label={ariaLabel}
				className={cn(tabsListVariants({ variant, size, spacing }), className)}
			>
				{items.map((item, index) => {
					const selected = index === selectedIndex;
					const hasCustomItemClass = Boolean(item.className);
					const showUnderlineIndicator = variant === "underline" && selected && !hasCustomItemClass;
					const showPillIndicator = variant === "pill" && selected && !hasCustomItemClass;
					const trigger = (
						<TabsPrimitive.Trigger
							key={item.value}
							value={item.value}
							id={getTabTriggerId(id, item.value)}
							aria-controls={item.panelId ?? `${id}-panel`}
							aria-label={item.ariaLabel}
							aria-keyshortcuts={item.close ? "Delete" : undefined}
							disabled={item.disabled}
							title={item.disabled ? item.title : undefined}
							className={cn(tabTriggerVariants({ size, variant, closable: Boolean(item.close) }), item.className)}
							onMouseDown={(event) => {
								// Prevent Radix TabsTrigger from activating an inactive tab when
								// the user presses on its nested close button.
								if (event.target instanceof Element && event.target.closest("[data-inno-tab-close]")) {
									event.preventDefault();
								}
							}}
							onClick={(event) => {
								if (event.target instanceof Element && event.target.closest("[data-inno-tab-close]")) {
									event.preventDefault();
									event.currentTarget.focus({ preventScroll: true });
									item.close?.onClose();
								}
							}}
							onKeyDown={(event) => {
								if (event.key === "Delete" && item.close) {
									event.preventDefault();
									item.close.onClose();
								}
							}}
							onContextMenu={item.onContextMenu}
						>
							{showPillIndicator ? (
								<motion.span
									aria-hidden="true"
									layoutId={`${id}-pill-indicator`}
									transition={indicatorTransition}
									className="inno-ui-tabs__pill-indicator pointer-events-none absolute inset-0 z-0 rounded-full border border-inno-border bg-inno-surface shadow-[0_1px_2px_rgba(0,0,0,0.06)]"
								/>
							) : null}
							<span
								className={cn(
									"inno-ui-tabs__label relative z-[1] inline-flex items-center gap-1.5 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap",
									variant === "steps" && "overflow-visible whitespace-normal leading-[1.25] gap-2.5",
									variant === "ghost" && "flex-[0_1_auto] min-w-0 overflow-hidden [&_>_svg]:shrink-0",
									item.close && (variant === "browser" || variant === "ghost" ? "max-w-[160px]" : "max-w-[144px]"),
								)}
							>
								{item.label}
							</span>
							{item.close ? (
								<Tooltip label={item.close.label}>
									<span
										data-inno-tab-close=""
										aria-hidden="true"
										className={cn(
											"inno-ui-tabs__close relative z-[1] inline-flex w-5 h-5 flex-[0_0_20px] items-center justify-center rounded text-inno-text-subtle cursor-pointer",
											"transition-[background-color,color] duration-[var(--inno-dur-ui)] ease-inno-out hover:bg-inno-surface hover:text-inno-text",
											variant === "browser" && "w-[18px] h-[18px] flex-[0_0_18px] hover:bg-inno-surface-muted",
											variant === "ghost" && [
												"absolute right-[5px] top-1/2 -translate-y-1/2 w-[18px] h-[18px] flex-[0_0_18px] rounded-[5px] bg-transparent text-inno-text-subtle opacity-0 pointer-events-none",
												"transition-[opacity,background-color,color] duration-[120ms] ease-[ease]",
												"hover:bg-[color-mix(in_srgb,var(--inno-text)_10%,transparent)] hover:text-inno-text",
												"group-hover/tab:opacity-100 group-hover/tab:pointer-events-auto",
												"group-aria-[selected=true]/tab:opacity-100 group-aria-[selected=true]/tab:pointer-events-auto",
												"group-focus-within/tab:opacity-100 group-focus-within/tab:pointer-events-auto",
											],
										)}
										onPointerMove={(event) => {
											// The close hint is nested in the tab hint. Bubbling this
											// move arms both Radix triggers and opens overlapping hints.
											event.stopPropagation();
										}}
									>
										<X size={12} />
									</span>
								</Tooltip>
							) : null}
							{showUnderlineIndicator ? (
								<motion.span
									aria-hidden="true"
									layoutId={`${id}-underline-indicator`}
									transition={indicatorTransition}
									className="inno-ui-tabs__indicator pointer-events-none absolute inset-x-2 bottom-0 z-[1] h-[2px] rounded-full bg-inno-accent"
								/>
							) : null}
						</TabsPrimitive.Trigger>
					);
					return item.title && !item.disabled ? <Tooltip key={item.value} label={item.title} tier="info">{trigger}</Tooltip> : trigger;
				})}
			</TabsPrimitive.List>
		</TabsPrimitive.Root>
	);
}

export interface TabPanelProps extends Omit<HTMLAttributes<HTMLDivElement>, "role" | "aria-labelledby" | "tabIndex"> {
	labelledBy?: string;
	tabIndex?: number;
}

export const TabPanel = forwardRef<HTMLDivElement, TabPanelProps>(function TabPanel(
	{ labelledBy, className = "", tabIndex = 0, ...props },
	ref,
) {
	return (
		<div
			{...props}
			ref={ref}
			role="tabpanel"
			aria-labelledby={labelledBy}
			tabIndex={tabIndex}
			className={`inno-ui-tab-panel${className ? ` ${className}` : ""}`}
		/>
	);
});
