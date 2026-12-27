import { Command } from "cmdk";
import { Check, Search, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from "react";
import { cn } from "./cn.js";
import { Popover, PopoverContent, PopoverTrigger } from "./Popover.js";
import { MenuOption } from "./Menu.js";
import { Separator } from "./Separator.js";
import { Tooltip } from "./Tooltip.js";

export interface SearchableSelectOption {
	value: string;
	label: string;
	searchText?: string;
	title?: string;
	description?: ReactNode;
	icon?: ReactNode;
	disabled?: boolean;
	className?: string;
}

export interface SearchableSelectSection {
	id: string;
	label?: string;
	options: readonly SearchableSelectOption[];
}

export interface SearchableSelectAction {
	id: string;
	label: ReactNode;
	icon?: ReactNode;
	selected?: boolean;
	disabled?: boolean;
	closeOnSelect?: boolean;
	onSelect: () => void;
}

interface SearchableSelectProps {
	trigger: ReactElement;
	sections: readonly SearchableSelectSection[];
	value?: string | null;
	open?: boolean;
	onValueChange: (value: string) => void;
	onOpenChange?: (open: boolean) => void;
	searchPlaceholder: string;
	clearSearchLabel?: string;
	emptyMessage: ReactNode;
	ariaLabel: string;
	triggerTooltip?: ReactNode;
	triggerTooltipDescription?: ReactNode;
	actions?: readonly SearchableSelectAction[];
	/** Replaces the default search/list panel for a distinct state such as item creation. */
	customContent?: ReactNode;
	initialFocusRef?: RefObject<HTMLInputElement | null>;
	contentClassName?: string;
	searchClassName?: string;
	optionClassName?: string;
	actionClassName?: string;
	maxListHeight?: number;
	side?: "top" | "right" | "bottom" | "left";
	align?: "start" | "center" | "end";
	sideOffset?: number;
	collisionPadding?: number;
}

function filterOption(_value: string, search: string, keywords?: string[]): number {
	const normalized = search.trim().toLocaleLowerCase();
	if (!normalized) return 1;
	const searchable = (keywords ?? []).join(" ").toLocaleLowerCase();
	return searchable.includes(normalized) ? 1 : 0;
}

/**
 * Standard searchable single-choice panel backed by `cmdk` inside a Radix
 * Popover. Search filtering, listbox ARIA, keyboard movement, scroll-into-view,
 * selected marks, and footer actions stay consistent while callers provide only
 * options and product-specific actions.
 */
export function SearchableSelect({
	trigger,
	sections,
	value = null,
	open,
	onValueChange,
	onOpenChange,
	searchPlaceholder,
	clearSearchLabel = "Clear search",
	emptyMessage,
	ariaLabel,
	triggerTooltip,
	triggerTooltipDescription,
	actions = [],
	customContent,
	initialFocusRef,
	contentClassName = "",
	searchClassName = "",
	optionClassName = "",
	actionClassName = "",
	maxListHeight = 280,
	side = "bottom",
	align = "start",
	sideOffset = 6,
	collisionPadding = 8,
}: SearchableSelectProps) {
	const searchRef = useRef<HTMLInputElement>(null);
	const [internalOpen, setInternalOpen] = useState(false);
	const [query, setQuery] = useState("");
	const isControlled = open !== undefined;
	const isOpen = isControlled ? open : internalOpen;
	const hasCustomContent = customContent !== undefined && customContent !== null;
	const nonEmptySections = sections.filter((section) => section.options.length > 0);

	useEffect(() => {
		if (isOpen && hasCustomContent) initialFocusRef?.current?.focus();
	}, [hasCustomContent, initialFocusRef, isOpen]);

	useEffect(() => {
		if (!isOpen) setQuery("");
	}, [isOpen]);

	const changeOpen = (nextOpen: boolean) => {
		if (!isControlled) setInternalOpen(nextOpen);
		if (!nextOpen) setQuery("");
		onOpenChange?.(nextOpen);
	};

	const choose = (option: SearchableSelectOption) => {
		if (option.disabled) return;
		onValueChange(option.value);
		changeOpen(false);
	};

	return (
		<Popover open={isOpen} onOpenChange={changeOpen}>
			{triggerTooltip ? (
				<Tooltip label={triggerTooltip} description={triggerTooltipDescription} tier="info">
					<PopoverTrigger asChild>{trigger}</PopoverTrigger>
				</Tooltip>
			) : <PopoverTrigger asChild>{trigger}</PopoverTrigger>}
			<PopoverContent
				align={align}
				side={side}
				sideOffset={sideOffset}
				collisionPadding={collisionPadding}
				aria-label={ariaLabel}
				className={cn(
					"inno-ui-searchable-select flex w-[min(320px,calc(100vw-16px))] min-w-[min(280px,calc(100vw-16px))]",
					"max-h-[min(var(--radix-popover-content-available-height,420px),calc(100dvh-16px))] min-h-0",
					"flex-col gap-1.5 overflow-hidden p-[7px] [transform-origin:var(--radix-popover-content-transform-origin,center)]",
					contentClassName,
				)}
				onOpenAutoFocus={(event) => {
					const target = initialFocusRef?.current ?? searchRef.current;
					if (target) {
						event.preventDefault();
						target.focus();
					}
				}}
			>
				{customContent ?? (
					<Command
						label={ariaLabel}
						loop
						filter={filterOption}
						className="inno-ui-searchable-select-command flex min-h-0 flex-auto flex-col gap-1.5"
					>
						<div
							className={cn(
								"inno-ui-searchable-select-search flex flex-none h-[32px] items-center gap-[7px] px-2",
								"border border-transparent rounded-[9px] bg-inno-surface-muted text-inno-text-subtle",
								"focus-within:border-inno-border-strong focus-within:shadow-none",
								searchClassName,
							)}
						>
							<Search size={14} aria-hidden="true" />
							<Command.Input
								ref={searchRef}
								value={query}
								onValueChange={setQuery}
								placeholder={searchPlaceholder}
								aria-label={searchPlaceholder}
								className="w-full min-w-0 flex-auto border-0 outline-none bg-transparent text-inno-text text-xs placeholder:text-inno-text-subtle focus:outline-none focus:shadow-none focus-visible:outline-none focus-visible:shadow-none"
							/>
							{query ? (
								<button
									type="button"
									className="inno-ui-searchable-select-clear inline-flex w-5 h-5 flex-none items-center justify-center p-0 border-0 rounded-md bg-transparent text-inno-text-subtle cursor-pointer hover:bg-inno-surface hover:text-inno-text"
									aria-label={clearSearchLabel}
									onClick={() => {
										setQuery("");
										searchRef.current?.focus();
									}}
								>
									<X size={13} />
								</button>
							) : null}
						</div>
						<Command.List
							aria-label={ariaLabel}
							className="inno-ui-searchable-select-list flex min-h-0 flex-auto flex-col gap-0.5 overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable] [&>div]:w-full [&>div]:min-w-0"
							style={{ maxHeight: maxListHeight }}
						>
							<Command.Empty className="inno-ui-searchable-select-empty px-2 py-[18px] text-inno-text-subtle text-xs text-center">{emptyMessage}</Command.Empty>
							{nonEmptySections.map((section, sectionIndex) => (
								<div key={section.id} className="inno-ui-searchable-select-section w-full min-w-0">
									{sectionIndex > 0 ? <Command.Separator className="inno-ui-separator inno-ui-searchable-select-separator flex-none h-px w-full bg-inno-border mx-0.5 my-1" /> : null}
									<Command.Group
										heading={section.label}
										className="inno-ui-searchable-select-group [&_[cmdk-group-items]]:w-full [&_[cmdk-group-items]]:min-w-0 [&_[cmdk-group-items]]:flex [&_[cmdk-group-items]]:flex-col [&_[cmdk-group-items]]:gap-0.5 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-[5px] [&_[cmdk-group-heading]]:pb-[3px] [&_[cmdk-group-heading]]:text-inno-text-subtle [&_[cmdk-group-heading]]:text-inno-micro [&_[cmdk-group-heading]]:font-medium"
									>
										{section.options.map((option) => {
											const selected = option.value === value;
											const keywords = option.searchText ? [option.label, option.searchText] : [option.label];
											return (
												<Command.Item
													key={option.value}
													value={option.value}
													keywords={keywords}
													disabled={option.disabled}
													data-checked={selected || undefined}
													className={cn(
														"inno-menu-option inno-ui-searchable-select-option",
														"flex w-full min-w-0 items-center gap-[9px] min-h-[34px] flex-none border-0 rounded-lg bg-transparent",
														"px-2.5 py-1.5 text-inno-text text-inno-caption font-normal leading-[1.4] text-left cursor-pointer outline-none",
														"transition-[background-color,color] duration-[var(--inno-dur-ui)] ease-inno-out",
														"data-[disabled=true]:opacity-45 data-[disabled=true]:cursor-not-allowed",
														"aria-[disabled=true]:opacity-45 aria-[disabled=true]:cursor-not-allowed",
														"[&:hover:not([aria-disabled=true]):not([data-disabled=true])]:bg-inno-surface-muted",
														"[&[data-selected=true]:not([aria-disabled=true]):not([data-disabled=true])]:bg-inno-surface-muted",
														"data-[checked=true]:bg-transparent data-[checked=true]:text-inno-text",
														"[&[data-checked=true]:hover:not([aria-disabled=true]):not([data-disabled=true])]:bg-inno-surface-muted",
														"[&[data-checked=true][data-selected=true]:not([aria-disabled=true]):not([data-disabled=true])]:bg-inno-surface-muted",
														optionClassName,
														option.className,
													)}
													title={option.title ?? (typeof option.description === "string" ? option.description : undefined)}
													onSelect={() => choose(option)}
												>
													{option.icon ? <span className="inno-ui-searchable-select-icon inline-flex w-4 h-[18px] flex-none items-center justify-center text-inno-text-subtle" aria-hidden="true">{option.icon}</span> : null}
													<span className="inno-ui-searchable-select-copy flex min-w-0 flex-auto flex-col gap-px">
														<span className="inno-ui-searchable-select-label min-w-0 overflow-hidden font-normal text-ellipsis whitespace-nowrap">{option.label}</span>
														{option.description ? <span className="inno-ui-searchable-select-description min-w-0 overflow-hidden text-inno-text-subtle text-inno-micro leading-[1.35] text-ellipsis whitespace-nowrap">{option.description}</span> : null}
													</span>
													{selected ? <Check size={15} className="inno-ui-searchable-select-check flex-none text-inno-text-muted" aria-hidden="true" /> : null}
												</Command.Item>
											);
										})}
									</Command.Group>
								</div>
							))}
						</Command.List>
						{actions.length ? (
							<div className="inno-ui-searchable-select-actions flex flex-none flex-col gap-0.5 pt-0">
								<Separator decorative={false} className="inno-ui-searchable-select-actions-separator mb-[3px]" />
								{actions.map((action) => (
									<MenuOption
										key={action.id}
										aria-pressed={action.selected}
										data-selected={action.selected || undefined}
										className={cn(
											"inno-ui-searchable-select-action min-h-[34px] flex-none px-2.5 py-1.5 gap-[9px] text-inno-caption font-normal leading-[1.4]",
											"enabled:hover:bg-inno-surface-muted",
											"data-[selected=true]:bg-transparent data-[selected=true]:text-inno-text data-[selected=true]:enabled:hover:bg-inno-surface-muted",
											actionClassName,
										)}
										disabled={action.disabled}
										onClick={() => {
											action.onSelect();
											if (action.closeOnSelect !== false) changeOpen(false);
										}}
									>
										{action.icon ? <span className="inno-ui-searchable-select-icon inline-flex w-4 h-[18px] flex-none items-center justify-center text-inno-text-subtle" aria-hidden="true">{action.icon}</span> : null}
										<span className="inno-ui-searchable-select-label min-w-0 flex-auto overflow-hidden font-normal text-ellipsis whitespace-nowrap">{action.label}</span>
										{action.selected ? <Check size={15} className="inno-ui-searchable-select-check flex-none text-inno-text-muted" aria-hidden="true" /> : null}
									</MenuOption>
								))}
							</div>
						) : null}
					</Command>
				)}
			</PopoverContent>
		</Popover>
	);
}
