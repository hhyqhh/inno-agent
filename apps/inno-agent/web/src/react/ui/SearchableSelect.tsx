import { Command } from "cmdk";
import { Check, Search, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from "react";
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
				className={`inno-ui-searchable-select${contentClassName ? ` ${contentClassName}` : ""}`}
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
						className="inno-ui-searchable-select-command"
					>
						<div className={`inno-ui-searchable-select-search${searchClassName ? ` ${searchClassName}` : ""}`}>
							<Search size={14} aria-hidden="true" />
							<Command.Input
								ref={searchRef}
								value={query}
								onValueChange={setQuery}
								placeholder={searchPlaceholder}
								aria-label={searchPlaceholder}
							/>
							{query ? (
								<button
									type="button"
									className="inno-ui-searchable-select-clear"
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
							className="inno-ui-searchable-select-list"
							style={{ maxHeight: maxListHeight }}
						>
							<Command.Empty className="inno-ui-searchable-select-empty">{emptyMessage}</Command.Empty>
							{nonEmptySections.map((section, sectionIndex) => (
								<div key={section.id} className="inno-ui-searchable-select-section">
									{sectionIndex > 0 ? <Command.Separator className="inno-ui-separator inno-ui-searchable-select-separator" /> : null}
									<Command.Group heading={section.label} className="inno-ui-searchable-select-group">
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
													className={`inno-menu-option inno-ui-searchable-select-option${optionClassName ? ` ${optionClassName}` : ""}${option.className ? ` ${option.className}` : ""}`}
													title={option.title ?? (typeof option.description === "string" ? option.description : undefined)}
													onSelect={() => choose(option)}
												>
													{option.icon ? <span className="inno-ui-searchable-select-icon" aria-hidden="true">{option.icon}</span> : null}
													<span className="inno-ui-searchable-select-copy">
														<span className="inno-ui-searchable-select-label">{option.label}</span>
														{option.description ? <span className="inno-ui-searchable-select-description">{option.description}</span> : null}
													</span>
													{selected ? <Check size={15} className="inno-ui-searchable-select-check" aria-hidden="true" /> : null}
												</Command.Item>
											);
										})}
									</Command.Group>
								</div>
							))}
						</Command.List>
						{actions.length ? (
							<div className="inno-ui-searchable-select-actions">
								<Separator decorative={false} className="inno-ui-searchable-select-actions-separator" />
								{actions.map((action) => (
									<MenuOption
										key={action.id}
										aria-pressed={action.selected}
										data-selected={action.selected || undefined}
										className={`inno-ui-searchable-select-action${actionClassName ? ` ${actionClassName}` : ""}`}
										disabled={action.disabled}
										onClick={() => {
											action.onSelect();
											if (action.closeOnSelect !== false) changeOpen(false);
										}}
									>
										{action.icon ? <span className="inno-ui-searchable-select-icon" aria-hidden="true">{action.icon}</span> : null}
										<span className="inno-ui-searchable-select-label">{action.label}</span>
										{action.selected ? <Check size={15} className="inno-ui-searchable-select-check" aria-hidden="true" /> : null}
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
