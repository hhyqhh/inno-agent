import { forwardRef, useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { X } from "lucide-react";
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

export function Tabs<Value extends string>({
	id,
	value,
	onValueChange,
	items,
	ariaLabel,
	size = "sm",
	spacing = "compact",
	variant = "underline",
	className = "",
}: TabsProps<Value>) {
	const buttons = useRef<Array<HTMLButtonElement | null>>([]);
	const selectedIndex = items.findIndex((item) => item.value === value && !item.disabled);
	const firstEnabledIndex = items.findIndex((item) => !item.disabled);

	return (
		<div
			id={`${id}-list`}
			role="tablist"
			aria-label={ariaLabel}
			className={`inno-ui-tabs inno-ui-tabs--${variant} inno-ui-tabs--size-${size} inno-ui-tabs--spacing-${spacing}${className ? ` ${className}` : ""}`}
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
						className={`inno-ui-tabs__trigger${item.close ? " inno-ui-tabs__trigger--closable" : ""}${item.className ? ` ${item.className}` : ""}`}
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
						<span className="inno-ui-tabs__label">{item.label}</span>
						{item.close ? (
							<Tooltip label={item.close.label}>
								<span data-inno-tab-close="" aria-hidden="true" className="inno-ui-tabs__close"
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
			className={`inno-ui-segmented-control inno-ui-segmented-control--${variant}${resolvedShape === "pill" ? " inno-ui-segmented-control--pill" : ""}${size === "compact" ? " inno-ui-segmented-control--compact" : ""}${fullWidth ? " inno-ui-segmented-control--full-width" : ""}${className ? ` ${className}` : ""}`}
		>
			{thumb ? (
				<span
					aria-hidden="true"
					className="inno-ui-segmented-control__thumb"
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
						className="inno-ui-segmented-control__option"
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
								className="inno-ui-segmented-control__label-stack"
								data-show-hint={isLongPressHint || item.showLongPressLabel ? "true" : undefined}
							>
								<span className="inno-ui-segmented-control__label--default">{item.label}</span>
								<span className="inno-ui-segmented-control__label--hint" aria-hidden="true">{item.longPressLabel}</span>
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
