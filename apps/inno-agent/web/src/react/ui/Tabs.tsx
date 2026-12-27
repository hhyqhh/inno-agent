import { forwardRef, useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { cn, cva } from "./cn.js";
import { Tooltip } from "./Tooltip.js";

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

interface SelectableControlProps<Value extends string> {
	value: Value;
	onValueChange: (value: Value) => void;
	items: readonly TabItem<Value>[];
	ariaLabel: string;
	className?: string;
}

export interface TabsProps<Value extends string> extends SelectableControlProps<Value> {
	/** Stable prefix used to associate each tab with its tab panel. */
	id: string;
	size?: "compact" | "sm";
	spacing?: "compact" | "comfortable";
	variant?: "underline" | "pill" | "browser" | "steps";
}

export function getTabTriggerId(id: string, value: string): string {
	return `${id}-tab-${value}`;
}

type ButtonRefs = { current: Array<HTMLButtonElement | null> };

function moveToNextEnabled<Value extends string>(
	event: KeyboardEvent<HTMLButtonElement>,
	items: readonly TabItem<Value>[],
	currentIndex: number,
	buttons: ButtonRefs,
	onValueChange: (value: Value) => void,
	includeVerticalKeys = true,
) {
	let nextIndex: number | null = null;
	if (event.key === "Home") nextIndex = items.findIndex((item) => !item.disabled);
	else if (event.key === "End") {
		for (let index = items.length - 1; index >= 0; index -= 1) {
			if (!items[index]?.disabled) {
				nextIndex = index;
				break;
			}
		}
	} else if (event.key === "ArrowRight" || (includeVerticalKeys && event.key === "ArrowDown")) {
		for (let offset = 1; offset <= items.length; offset += 1) {
			const index = (currentIndex + offset) % items.length;
			if (!items[index]?.disabled) {
				nextIndex = index;
				break;
			}
		}
	} else if (event.key === "ArrowLeft" || (includeVerticalKeys && event.key === "ArrowUp")) {
		for (let offset = 1; offset <= items.length; offset += 1) {
			const index = (currentIndex - offset + items.length) % items.length;
			if (!items[index]?.disabled) {
				nextIndex = index;
				break;
			}
		}
	}

	if (nextIndex === null || nextIndex < 0 || nextIndex === currentIndex) return;
	event.preventDefault();
	buttons.current[nextIndex]?.focus();
	const nextItem = items[nextIndex];
	if (nextItem) onValueChange(nextItem.value);
}

const tabsListVariants = cva("inno-ui-tabs flex min-w-0 items-stretch", {
	variants: {
		variant: {
			underline: "inno-ui-tabs--underline",
			pill: "inno-ui-tabs--pill",
			browser: "inno-ui-tabs--browser items-center",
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
		"inno-ui-tabs__trigger inline-flex min-w-0 items-center justify-center gap-1.5",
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
				underline: "border-0 border-b-2 border-transparent rounded-t-md aria-[selected=true]:border-b-inno-accent aria-[selected=true]:text-inno-accent",
				steps: [
					"relative border-0 rounded-xl min-h-[60px] p-1.5 whitespace-normal",
					"aria-[selected=true]:text-inno-accent",
					"[&:hover:not([aria-selected=true]):not(:disabled)]:bg-[color-mix(in_srgb,var(--inno-surface-muted)_65%,transparent)]",
				],
				pill: [
					"max-w-full justify-start border border-transparent rounded-md bg-transparent text-inno-text-muted font-normal",
					"enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text",
					"aria-[selected=true]:border-transparent aria-[selected=true]:bg-inno-surface-muted aria-[selected=true]:text-inno-text",
					"aria-[selected=true]:enabled:hover:border-transparent aria-[selected=true]:enabled:hover:bg-inno-surface-muted aria-[selected=true]:enabled:hover:text-inno-text",
				],
				browser: [
					"flex-none min-h-[26px] justify-start py-0 pr-1 pl-2 border-0 rounded-lg bg-transparent",
					"text-inno-text-muted text-xs font-normal [-webkit-app-region:no-drag]",
					"enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text",
					"aria-[selected=true]:bg-inno-surface aria-[selected=true]:shadow-[inset_0_0_0_1px_var(--inno-border)] aria-[selected=true]:text-inno-text",
					"aria-[selected=true]:enabled:hover:bg-inno-surface aria-[selected=true]:enabled:hover:text-inno-text",
				],
			},
			closable: {
				true: "inno-ui-tabs__trigger--closable gap-0.5 pr-[3px]",
				false: "",
			},
		},
		defaultVariants: {
			size: "sm",
			variant: "underline",
			closable: false,
		},
	},
);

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
	const buttons = useRef<Array<HTMLButtonElement | null>>([]);
	const selectedIndex = items.findIndex((item) => item.value === value && !item.disabled);
	const firstEnabledIndex = items.findIndex((item) => !item.disabled);

	return (
		<div
			id={`${id}-list`}
			role="tablist"
			aria-label={ariaLabel}
			className={cn(tabsListVariants({ variant, size, spacing }), className)}
		>
			{items.map((item, index) => {
				const selected = index === selectedIndex;
				const trigger = (
					<button
						key={item.value}
						ref={(element) => { buttons.current[index] = element; }}
						type="button"
						id={getTabTriggerId(id, item.value)}
						role="tab"
						aria-selected={selected}
						aria-controls={item.panelId ?? `${id}-panel`}
						aria-label={item.ariaLabel}
						aria-keyshortcuts={item.close ? "Delete" : undefined}
						tabIndex={selected || (selectedIndex < 0 && index === firstEnabledIndex) ? 0 : -1}
						disabled={item.disabled}
						title={item.disabled ? item.title : undefined}
						className={cn(tabTriggerVariants({ size, variant, closable: Boolean(item.close) }), item.className)}
						onClick={(event) => {
							if (event.target instanceof Element && event.target.closest("[data-inno-tab-close]")) {
								event.preventDefault();
								event.currentTarget.focus({ preventScroll: true });
								item.close?.onClose();
								return;
							}
							onValueChange(item.value);
						}}
						onKeyDown={(event) => {
							if (event.key === "Delete" && item.close) {
								event.preventDefault();
								item.close.onClose();
								return;
							}
							moveToNextEnabled(event, items, index, buttons, onValueChange, false);
						}}
						onContextMenu={item.onContextMenu}
					>
						<span
							className={cn(
								"inno-ui-tabs__label inline-flex items-center gap-1.5 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap",
								variant === "steps" && "overflow-visible whitespace-normal leading-[1.25] gap-2.5",
								item.close && (variant === "browser" ? "max-w-[160px]" : "max-w-[144px]"),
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
										"inno-ui-tabs__close inline-flex w-5 h-5 flex-[0_0_20px] items-center justify-center rounded text-inno-text-subtle cursor-pointer",
										"transition-[background-color,color] duration-[var(--inno-dur-ui)] ease-inno-out hover:bg-inno-surface hover:text-inno-text",
										variant === "browser" && "w-[18px] h-[18px] flex-[0_0_18px] hover:bg-inno-surface-muted",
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
					</button>
				);
				return item.title && !item.disabled ? <Tooltip key={item.value} label={item.title} tier="info">{trigger}</Tooltip> : trigger;
			})}
		</div>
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

export type SegmentedControlProps<Value extends string> = SelectableControlProps<Value> & {
	variant?: "default" | "toolbar" | "rail";
	shape?: "default" | "pill";
	size?: "default" | "compact";
	disabled?: boolean;
	orientation?: "horizontal" | "vertical";
	/** Rail only: keep trailing options mounted while collapsing to the first. */
	collapsed?: boolean;
	/** Preview an option without committing navigation or a persistent selection. */
	onValuePreview?: (value: Value) => void;
	tooltipSide?: "top" | "right" | "bottom" | "left";
	tooltipSideOffset?: number;
	/** Hide resting hover tooltips (e.g. while a rail preview popover is open). */
	suppressTooltip?: boolean;
	/** Stretch the control across its container and divide width evenly across options. */
	fullWidth?: boolean;
};

const segmentedRootVariants = cva(
	[
		"inno-ui-segmented-control relative inline-flex flex-none items-center gap-0.5 p-0.5",
		"border border-inno-border rounded-lg bg-inno-surface-muted aria-[orientation=vertical]:flex-col",
	],
	{
		variants: {
			variant: {
				default: "inno-ui-segmented-control--default",
				toolbar: [
					"inno-ui-segmented-control--toolbar gap-0 p-[0.125rem] border-0 rounded-[0.5rem]",
					"bg-[color-mix(in_srgb,var(--inno-content-border)_60%,transparent)]",
				],
				rail: [
					"inno-ui-segmented-control--rail group/rail box-border w-[36px] h-[36px] gap-1 overflow-hidden p-px",
					"border border-transparent rounded-full bg-transparent [contain:layout_style_paint]",
					"transition-[height,background-color,border-color] duration-[180ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
					"data-[option-count=2]:h-[72px] data-[option-count=2]:border-inno-border data-[option-count=2]:bg-[color-mix(in_srgb,var(--inno-sidebar-active)_60%,transparent)]",
					"before:content-[''] before:absolute before:top-px before:left-px before:box-border before:w-[32px] before:h-[32px]",
					"before:border before:border-inno-border before:rounded-full before:bg-inno-surface-raised",
					"before:shadow-[0_1px_3px_color-mix(in_srgb,var(--inno-text)_10%,transparent)] before:will-change-[transform,opacity]",
					"before:transition-[transform,opacity,background-color,border-color] before:duration-[var(--inno-dur-ui)] before:ease-inno-out motion-reduce:before:transition-none",
					"data-[selected-index=1]:before:[transform:translateY(36px)] data-[option-count=1]:before:opacity-0 data-[selected-index=-1]:before:opacity-0",
				],
			},
			shape: {
				default: "",
				pill: [
					"inno-ui-segmented-control--pill p-[3px] gap-0.5 border-none rounded-full",
					"bg-[color-mix(in_srgb,var(--inno-text)_6%,transparent)] aria-[disabled=true]:opacity-60",
				],
			},
			size: {
				default: "",
				compact: "inno-ui-segmented-control--compact",
			},
			fullWidth: {
				true: "inno-ui-segmented-control--full-width flex w-full",
				false: "",
			},
		},
		defaultVariants: {
			variant: "default",
			shape: "pill",
			size: "default",
			fullWidth: false,
		},
	},
);

const segmentedOptionVariants = cva(
	[
		"inno-ui-segmented-control__option relative z-[1] overflow-hidden inline-flex min-w-0",
		"items-center justify-center gap-1.5 bg-transparent",
		"text-inno-text-subtle text-xs font-medium leading-none whitespace-nowrap cursor-pointer",
		"transition-[background-color,border-color,color,box-shadow] duration-[var(--inno-dur-ui)] ease-inno-out",
		"enabled:hover:text-inno-text",
		"disabled:cursor-not-allowed disabled:opacity-[0.56]",
		"data-[long-press-hint=true]:scale-[0.94] data-[long-press-hint=true]:text-inno-accent",
	],
	{
		variants: {
			variant: {
				default: [
					"min-h-[26px] px-2 border border-transparent rounded-md",
					"aria-[checked=true]:border-inno-border aria-[checked=true]:bg-inno-surface aria-[checked=true]:text-inno-text aria-[checked=true]:shadow-inno-soft",
					"aria-[checked=true]:enabled:hover:bg-inno-surface aria-[checked=true]:enabled:hover:text-inno-text",
				],
				toolbar: [
					"w-auto min-w-[var(--inno-content-control-size)] h-[var(--inno-content-control-size)] min-h-[var(--inno-content-control-size)]",
					"flex-none gap-[0.35rem] px-2 border-0 rounded-[0.4rem] text-inno-micro font-medium text-inno-text-muted",
					"enabled:hover:bg-[var(--inno-content-control-hover)] enabled:hover:text-inno-text",
					"aria-[checked=true]:bg-inno-surface aria-[checked=true]:text-inno-text aria-[checked=true]:shadow-[0_1px_3px_color-mix(in_srgb,var(--inno-text)_14%,transparent)]",
					"aria-[checked=true]:enabled:hover:bg-inno-surface aria-[checked=true]:enabled:hover:text-inno-text",
				],
				rail: [
					"w-[32px] h-[32px] min-h-[32px] flex-[0_0_32px] p-0 border-0 rounded-full bg-transparent shadow-none opacity-100 translate-y-0",
					"transition-[opacity,transform,translate,color,background-color] duration-[var(--inno-dur-modal)] ease-inno-in-out motion-reduce:transition-none",
					"aria-[checked=true]:bg-transparent aria-[checked=true]:shadow-none aria-[checked=true]:enabled:hover:bg-transparent",
					"aria-[hidden=true]:opacity-0 aria-[hidden=true]:-translate-y-1 aria-[hidden=true]:pointer-events-none",
					"focus-visible:-outline-offset-2",
					"group-data-[option-count=1]/rail:hover:bg-[color-mix(in_srgb,var(--inno-sidebar-active)_60%,transparent)]",
				],
			},
			shape: {
				default: "",
				pill: [
					"min-h-[28px] px-3 border-none rounded-full bg-transparent shadow-none",
					"aria-[checked=true]:border-none aria-[checked=true]:bg-[var(--inno-settings-control-bg,var(--inno-surface))] aria-[checked=true]:text-inno-text aria-[checked=true]:font-medium aria-[checked=true]:shadow-[0_1px_3px_rgba(0,0,0,0.08)]",
					"aria-[checked=true]:enabled:hover:bg-[var(--inno-settings-control-bg,var(--inno-surface))]",
				],
			},
			size: {
				default: "",
				compact: "min-h-[24px] px-2.5",
			},
			fullWidth: {
				true: "flex-1",
				false: "",
			},
			hasThumb: {
				true: [
					"aria-[checked=true]:border-transparent aria-[checked=true]:bg-transparent aria-[checked=true]:shadow-none",
					"aria-[checked=true]:enabled:hover:border-transparent aria-[checked=true]:enabled:hover:bg-transparent aria-[checked=true]:enabled:hover:shadow-none",
				],
				false: "",
			},
		},
		defaultVariants: {
			variant: "default",
			shape: "pill",
			size: "default",
			fullWidth: false,
			hasThumb: false,
		},
	},
);

/** Single-choice control with radio semantics and arrow-key selection. */
export function SegmentedControl<Value extends string>({
	value,
	onValueChange,
	items,
	ariaLabel,
	variant = "default",
	shape,
	size = "default",
	disabled = false,
	orientation = "horizontal",
	collapsed = false,
	onValuePreview,
	tooltipSide,
	tooltipSideOffset,
	suppressTooltip = false,
	fullWidth = false,
	className = "",
}: SegmentedControlProps<Value>) {
	const groupRef = useRef<HTMLDivElement | null>(null);
	const buttons = useRef<Array<HTMLButtonElement | null>>([]);
	const longPressHintTimerRef = useRef<number | null>(null);
	const longPressTimerRef = useRef<number | null>(null);
	const suppressClickValueRef = useRef<Value | null>(null);
	const [longPressHintValue, setLongPressHintValue] = useState<Value | null>(null);
	const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null);

	const clearLongPress = () => {
		if (longPressHintTimerRef.current !== null) {
			window.clearTimeout(longPressHintTimerRef.current);
			longPressHintTimerRef.current = null;
		}
		if (longPressTimerRef.current !== null) {
			window.clearTimeout(longPressTimerRef.current);
			longPressTimerRef.current = null;
		}
		setLongPressHintValue(null);
	};

	useEffect(() => () => {
		if (longPressHintTimerRef.current !== null) {
			window.clearTimeout(longPressHintTimerRef.current);
		}
		if (longPressTimerRef.current !== null) {
			window.clearTimeout(longPressTimerRef.current);
		}
	}, []);

	// Removing the file option on hover close cut off its fade before the rail
	// finished shrinking. Keep its node, but exclude it from all interaction.
	const visibleItems = variant === "rail" && collapsed ? items.slice(0, 1) : items;
	const selectedIndex = visibleItems.findIndex((item) => item.value === value && (disabled || !item.disabled));
	const firstEnabledIndex = disabled ? -1 : visibleItems.findIndex((item) => !item.disabled);

	// Measure the active option so CSS can glide the pill thumb smoothly on default horizontal controls.
	useLayoutEffect(() => {
		if (variant !== "default" || orientation !== "horizontal" || selectedIndex < 0) {
			setThumb(null);
			return;
		}
		const measure = () => {
			const btn = buttons.current[selectedIndex];
			if (!btn || btn.offsetWidth === 0) {
				setThumb(null);
				return;
			}
			setThumb((prev) =>
				prev && prev.left === btn.offsetLeft && prev.width === btn.offsetWidth
					? prev
					: { left: btn.offsetLeft, width: btn.offsetWidth },
			);
		};
		measure();
		const el = groupRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	}, [variant, orientation, selectedIndex, items.length, fullWidth]);

	const resolvedShape = shape ?? (variant === "default" ? "pill" : "default");

	return (
		<div
			ref={groupRef}
			role="radiogroup"
			aria-label={ariaLabel}
			aria-orientation={orientation}
			aria-disabled={disabled || undefined}
			data-option-count={visibleItems.length}
			data-selected-index={selectedIndex}
			data-has-thumb={thumb ? "true" : undefined}
			className={cn(segmentedRootVariants({ variant, shape: resolvedShape, size, fullWidth }), className)}
		>
			{thumb ? (
				<span
					aria-hidden="true"
					className={cn(
						"inno-ui-segmented-control__thumb pointer-events-none absolute top-0.5 bottom-0.5 left-0 z-0",
						"border border-inno-border rounded-md bg-inno-surface shadow-inno-soft",
						"transition-[transform,width] duration-[var(--inno-dur-modal)] ease-inno-out motion-reduce:transition-none",
						resolvedShape === "pill" && "top-[3px] bottom-[3px] border-none rounded-full bg-[var(--inno-settings-control-bg,var(--inno-surface))] shadow-[0_1px_3px_rgba(0,0,0,0.08),0_0.5px_1px_rgba(0,0,0,0.04)]",
					)}
					style={{ transform: `translateX(${thumb.left}px)`, width: `${thumb.width}px` }}
				/>
			) : null}
			{items.map((item, index) => {
				const selected = index === selectedIndex;
				const collapsedOption = index >= visibleItems.length;
				const longPressMs = item.longPressMs ?? 550;
				const isLongPressHint = longPressHintValue === item.value;
				const option = (
					<button
						key={item.value}
						ref={(element) => { buttons.current[index] = element; }}
						type="button"
						role="radio"
						aria-checked={selected}
						aria-label={item.ariaLabel}
						aria-hidden={collapsedOption || undefined}
						inert={collapsedOption || undefined}
						tabIndex={!disabled && !collapsedOption && (selected || (selectedIndex < 0 && index === firstEnabledIndex)) ? 0 : -1}
						disabled={disabled || item.disabled || collapsedOption}
						title={disabled || item.disabled ? item.title : undefined}
						data-long-press-hint={isLongPressHint ? "true" : undefined}
						className={cn(segmentedOptionVariants({ variant, shape: resolvedShape, size, fullWidth, hasThumb: Boolean(thumb) }))}
						onPointerEnter={() => { if (!collapsedOption) onValuePreview?.(item.value); }}
						onFocus={() => { if (!collapsedOption) onValuePreview?.(item.value); }}
						onPointerDown={(event) => {
							if (collapsedOption || item.disabled || !item.onLongPress || event.button !== 0) return;
							clearLongPress();
							suppressClickValueRef.current = null;
							const hintDelay = Math.min(150, Math.max(0, longPressMs - 100));
							longPressHintTimerRef.current = window.setTimeout(() => {
								longPressHintTimerRef.current = null;
								setLongPressHintValue(item.value);
							}, hintDelay);
							longPressTimerRef.current = window.setTimeout(() => {
								longPressTimerRef.current = null;
								suppressClickValueRef.current = item.value;
								setLongPressHintValue(null);
								item.onLongPress?.();
							}, longPressMs);
						}}
						onPointerUp={clearLongPress}
						onPointerLeave={clearLongPress}
						onPointerCancel={clearLongPress}
						onClick={(event) => {
							if (disabled || item.disabled) return;
							if (suppressClickValueRef.current === item.value) {
								suppressClickValueRef.current = null;
								event.preventDefault();
								return;
							}
							onValueChange(item.value);
						}}
						onKeyDown={(event) => {
							if (disabled) return;
							moveToNextEnabled(event, visibleItems, index, buttons, onValueChange);
						}}
					>
						{item.longPressLabel ? (
							<span
								className="inno-ui-segmented-control__label-stack group/hint relative inline-flex items-center justify-center"
								data-show-hint={isLongPressHint || item.showLongPressLabel ? "true" : undefined}
							>
								<span className="inno-ui-segmented-control__label--default inline-flex items-center justify-center transition-[opacity,transform,scale] duration-[150ms] ease-inno-out group-data-[show-hint=true]/hint:opacity-0 group-data-[show-hint=true]/hint:scale-75">{item.label}</span>
								<span className="inno-ui-segmented-control__label--hint absolute inset-0 inline-flex items-center justify-center opacity-0 scale-75 pointer-events-none transition-[opacity,transform,scale] duration-[150ms] ease-inno-out group-data-[show-hint=true]/hint:opacity-100 group-data-[show-hint=true]/hint:scale-100" aria-hidden="true">{item.longPressLabel}</span>
							</span>
						) : item.label}
					</button>
				);
				const tooltipLabel = isLongPressHint && item.longPressHintTitle ? item.longPressHintTitle : item.title;
				// Keep Tooltip mounted when an option collapses so React reuses the button DOM node for exit transitions.
				const tooltipOpen = collapsedOption
					? false
					: isLongPressHint && item.longPressHintTitle
						? true
						: suppressTooltip
							? false
							: undefined;
				return tooltipLabel && !item.disabled ? (
					<Tooltip key={item.value} label={tooltipLabel} side={tooltipSide} sideOffset={tooltipSideOffset} tier="info" open={tooltipOpen}>
						{option}
					</Tooltip>
				) : option;
			})}
		</div>
	);
}
