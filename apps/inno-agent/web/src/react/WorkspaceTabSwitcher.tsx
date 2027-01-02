import { memo, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, Clock3, Layers, List, PanelsTopLeft, Search, X } from "lucide-react";
import { getWorkspaceTabRecency } from "../stores/workspace-surface.js";
import type { BtwTabState } from "../types/btw.js";
import type { TerminalTabSnapshot } from "../stores/terminal-store.js";
import { TERMINAL_STATUS_DOT } from "./terminal/TerminalDrawer.js";
import { splitFileName } from "./FileName.js";
import {
	splitHighlightSegments,
	WORKSPACE_TAB_ICONS,
	type WorkspaceTabIconKind,
} from "./workspace-tab-icons.js";
import {
	AUTO_GROUP_THRESHOLD,
	buildSwitcherEntries,
	filterAndSortSwitcherEntries,
	GROUP_ORDER,
	type SwitcherBtwTabInput,
	type SwitcherEntry,
	type SwitcherFileTabInput,
	type SwitcherStreamingPreviewInput,
	type SwitcherSubagentTab,
	type TabGroupKey,
	type TabSortMode,
} from "./workspace-tab-switcher-model.js";
import {
	Button,
	cn,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuOptionItem,
	DropdownMenuRadioGroup,
	DropdownMenuTrigger,
	IconButton,
	Input,
	Popover,
	PopoverContent,
	PopoverTrigger,
	Spinner,
} from "./ui/index.js";

export type { TabSortMode };

export interface WorkspaceTabSwitcherProps {
	activeKey: string;
	orderedTabKeys: readonly string[];
	conversationTab: boolean;
	conversationTitle: string;
	fileTabs: readonly SwitcherFileTabInput[];
	streamingPreview: SwitcherStreamingPreviewInput | null;
	btwTabs: readonly SwitcherBtwTabInput[];
	terminalTabs: readonly TerminalTabSnapshot[];
	subagentTabs: readonly SwitcherSubagentTab[];
	onCloseSubagent: (key: string) => void;
	btwTabTitle?: (tab: BtwTabState) => string;
	terminalTabTitle: (tab: TerminalTabSnapshot) => string;
	workspaces: readonly { id: string; name: string }[];
	hasConversation: boolean;
	sessionId: string | null;
	collapsed?: boolean;
	resizing?: boolean;
	onSelect: (key: string) => void;
	onClosePreview: (key: string) => void;
	onCloseStream: () => void;
	onCloseBtw: (tabId: string) => void;
	onCloseTerminal: (tabId: string) => void;
	onNewBtw: () => void;
	onNewTerminal: () => void;
	onNewStartPage: () => void;
}

const EMPTY_SWITCHER_ENTRIES: SwitcherEntry[] = [];
const EMPTY_GROUPED_SECTIONS: Array<{ group: TabGroupKey | null; items: SwitcherEntry[] }> = [];

function HighlightedText({ text, query }: { text: string; query: string }) {
	const segments = splitHighlightSegments(text, query);
	if (segments.length === 1 && !segments[0].match) return <>{text}</>;
	return (
		<>
			{segments.map((segment, index) =>
				segment.match ? (
					<mark
						key={index}
						className="rounded-[2px] bg-[color-mix(in_srgb,var(--inno-accent)_18%,transparent)] text-inno-accent"
					>
						{segment.text}
					</mark>
				) : (
					<span key={index}>
						{segment.text}
					</span>
				),
			)}
		</>
	);
}

function TabArtIcon({ kind, isLoading, size = 26, className }: { kind: WorkspaceTabIconKind; isLoading?: boolean; size?: number; className?: string }) {
	if (isLoading) {
		return (
			<span
				className={cn("inline-flex shrink-0 items-center justify-center rounded-md bg-inno-surface-muted text-inno-text-subtle", className)}
				style={{ width: size, height: size }}
				aria-hidden="true"
			>
				<Spinner size={14} />
			</span>
		);
	}
	return (
		<img
			src={WORKSPACE_TAB_ICONS[kind]}
			alt=""
			width={size}
			height={size}
			draggable={false}
			className={cn("shrink-0 object-contain select-none", className)}
		/>
	);
}

export const WorkspaceTabSwitcher = memo(function WorkspaceTabSwitcher({
	activeKey,
	orderedTabKeys,
	conversationTab,
	conversationTitle,
	fileTabs,
	streamingPreview,
	btwTabs,
	terminalTabs,
	subagentTabs,
	onCloseSubagent,
	btwTabTitle,
	terminalTabTitle,
	workspaces,
	hasConversation,
	sessionId,
	collapsed = false,
	resizing = false,
	onSelect,
	onClosePreview,
	onCloseStream,
	onCloseBtw,
	onCloseTerminal,
	onNewBtw,
	onNewTerminal,
	onNewStartPage,
}: WorkspaceTabSwitcherProps) {
	const { t } = useTranslation();
	const listboxId = useId();
	const searchInputRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const sortTriggerRef = useRef<HTMLButtonElement>(null);
	const closingForActionRef = useRef(false);
	const selectedSortRef = useRef(false);

	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(-1);
	const [sortPref, setSortPref] = useState<"auto" | TabSortMode>("auto");
	const [openAutoMode, setOpenAutoMode] = useState<TabSortMode>("order");
	const [sortOpen, setSortOpen] = useState(false);
	const [recencySnapshot, setRecencySnapshot] = useState<ReadonlyMap<string, number>>(() => new Map());

	// The tab strip stays mounted while hidden/inert during workspace collapse.
	// Force-close the portaled popover synchronously on collapse or splitter drag
	// so it never orphans at the collapsed anchor, and clear local state so
	// reopening the workspace later does not unexpectedly re-show it.
	const shouldForceClose = collapsed || resizing;
	const effectiveOpen = !shouldForceClose && open;
	const effectiveSortOpen = effectiveOpen && sortOpen;

	useEffect(() => {
		if (!shouldForceClose) return;
		if (open) setOpen(false);
		if (sortOpen) setSortOpen(false);
	}, [open, shouldForceClose, sortOpen]);

	const totalOpenTabs = orderedTabKeys.length + (streamingPreview ? 1 : 0) + (conversationTab ? 1 : 0);
	// Snapshot the auto-selected mode when opening so closing tabs across the
	// threshold (7 -> 6) never tears down group headers mid-interaction.
	const effectiveMode: TabSortMode = sortPref === "auto" ? openAutoMode : sortPref;

	const optionDomId = (key: string) => `${listboxId}-opt-${encodeURIComponent(key)}`;

	const handleOpenChange = (nextOpen: boolean) => {
		if (nextOpen && shouldForceClose) return;
		if (nextOpen) {
			closingForActionRef.current = false;
			setQuery("");
			setActiveIndex(-1);
			setSortOpen(false);
			setOpenAutoMode(totalOpenTabs >= AUTO_GROUP_THRESHOLD ? "group" : "order");
			setRecencySnapshot(new Map(getWorkspaceTabRecency(sessionId)));
		} else {
			setSortOpen(false);
		}
		setOpen(nextOpen);
	};

	const closeForAction = (action: () => void) => {
		closingForActionRef.current = true;
		action();
		handleOpenChange(false);
	};

	const clearQuery = () => {
		setQuery("");
		setActiveIndex(-1);
		if (listRef.current) listRef.current.scrollTop = 0;
		searchInputRef.current?.focus({ preventScroll: true });
	};

	const allEntries = useMemo(
		() => {
			if (!effectiveOpen) return EMPTY_SWITCHER_ENTRIES;
			return buildSwitcherEntries({
				orderedTabKeys,
				conversationTab,
				conversationTitle,
				fileTabs,
				streamingPreview,
				btwTabs,
				terminalTabs,
				subagentTabs,
				onCloseSubagent,
				btwTabTitle,
				terminalTabTitle,
				workspaces,
				t,
				onClosePreview,
				onCloseStream,
				onCloseBtw,
				onCloseTerminal,
			});
		},
		[
			btwTabTitle,
			btwTabs,
			conversationTab,
			conversationTitle,
			effectiveOpen,
			fileTabs,
			onCloseBtw,
			onClosePreview,
			onCloseStream,
			onCloseTerminal,
			orderedTabKeys,
			streamingPreview,
			t,
			terminalTabTitle,
			terminalTabs,
			subagentTabs,
			onCloseSubagent,
			workspaces,
		],
	);

	const normalizedQuery = query.trim().toLowerCase();
	const filteredEntries = useMemo(
		() => (effectiveOpen ? filterAndSortSwitcherEntries(allEntries, query, effectiveMode, recencySnapshot) : EMPTY_SWITCHER_ENTRIES),
		[allEntries, effectiveMode, effectiveOpen, query, recencySnapshot],
	);

	const shouldSplitGroups = effectiveMode === "group" && !normalizedQuery;
	const groupedSections = useMemo(() => {
		if (!effectiveOpen) return EMPTY_GROUPED_SECTIONS;
		if (!shouldSplitGroups) return [{ group: null as TabGroupKey | null, items: filteredEntries }];
		return GROUP_ORDER.map((group) => ({
			group,
			items: filteredEntries.filter((entry) => entry.group === group),
		})).filter((section) => section.items.length > 0);
	}, [effectiveOpen, filteredEntries, shouldSplitGroups]);

	const flatRows = useMemo(
		() => (effectiveOpen ? groupedSections.flatMap((section) => section.items) : EMPTY_SWITCHER_ENTRIES),
		[effectiveOpen, groupedSections],
	);

	const clampedActiveIndex = activeIndex >= 0 && activeIndex < flatRows.length ? activeIndex : -1;
	const activeOptionId = clampedActiveIndex >= 0 ? optionDomId(flatRows[clampedActiveIndex].key) : undefined;

	const groupLabels: Record<TabGroupKey, string> = {
		chat: t("workspaceTabs.conversation", "会话"),
		files: t("workspaceTabs.filesAndPages", "文件与页面"),
		ask: t("btw.title"),
		terminal: t("terminal.title"),
		subagent: t("subagent.pane.tabPrefix", "子代理"),
	};

	const sortLabels: Record<TabSortMode, string> = {
		order: t("workspaceTabs.sortOrder", "标签顺序"),
		recent: t("workspaceTabs.sortRecent", "最近使用"),
		group: t("workspaceTabs.sortGroup", "按类型分组"),
	};

	const moveActive = (nextIndex: number) => {
		if (!flatRows.length) return;
		const wrapped = ((nextIndex % flatRows.length) + flatRows.length) % flatRows.length;
		setActiveIndex(wrapped);
		const targetEl = listRef.current?.querySelector<HTMLElement>(`[id="${CSS.escape(optionDomId(flatRows[wrapped].key))}"]`);
		targetEl?.scrollIntoView?.({ block: "nearest" });
	};

	const handleCloseEntry = (entry: SwitcherEntry, rowIndex?: number) => {
		if (!entry.closable || !entry.onClose) return;
		entry.onClose();
		if (rowIndex !== undefined && activeIndex >= 0) {
			const remaining = flatRows.length - 1;
			setActiveIndex(remaining > 0 ? Math.min(rowIndex, remaining - 1) : -1);
		}
		searchInputRef.current?.focus({ preventScroll: true });
	};

	const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
		if (event.nativeEvent.isComposing || effectiveSortOpen) return;
		if (event.key === "ArrowDown") {
			event.preventDefault();
			moveActive(clampedActiveIndex < 0 ? 0 : clampedActiveIndex + 1);
			return;
		}
		if (event.key === "ArrowUp") {
			event.preventDefault();
			moveActive(clampedActiveIndex < 0 ? flatRows.length - 1 : clampedActiveIndex - 1);
			return;
		}
		if ((event.key === "Home" || event.key === "End") && !query && flatRows.length > 0) {
			event.preventDefault();
			moveActive(event.key === "Home" ? 0 : flatRows.length - 1);
			return;
		}
		if (event.key === "Enter" && flatRows.length > 0) {
			event.preventDefault();
			const target = flatRows[clampedActiveIndex < 0 ? 0 : clampedActiveIndex];
			closeForAction(() => onSelect(target.key));
			return;
		}
		if (event.key === "Delete" && clampedActiveIndex >= 0) {
			const input = event.currentTarget;
			const cursorAtEnd = input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
			const target = flatRows[clampedActiveIndex];
			if (cursorAtEnd && target.closable) {
				event.preventDefault();
				handleCloseEntry(target, clampedActiveIndex);
			}
		}
	};

	const handleSortChange = (value: string) => {
		if (value === "order" || value === "recent" || value === "group") {
			selectedSortRef.current = true;
			setSortPref(value);
			setActiveIndex(-1);
			setSortOpen(false);
			if (listRef.current) listRef.current.scrollTop = 0;
		}
	};

	let runningIndex = 0;

	return (
		<Popover open={effectiveOpen} onOpenChange={handleOpenChange}>
			<PopoverTrigger asChild>
				<IconButton
					size="xs"
					className={cn(
						"inno-workspace-vertical-trigger shrink-0",
						effectiveOpen && "is-open bg-inno-accent-soft text-inno-accent [&[aria-expanded=true]:not([aria-pressed=true])]:bg-inno-accent-soft [&[aria-expanded=true]:not([aria-pressed=true])]:text-inno-accent",
					)}
					title={t("workspaceTabs.expandAll", "展开所有标签页")}
					aria-label={t("workspaceTabs.expandAll", "展开所有标签页")}
					aria-expanded={effectiveOpen}
					aria-haspopup="dialog"
				>
					<List size={15} strokeWidth={1.8} />
				</IconButton>
			</PopoverTrigger>
			<PopoverContent
				align="start"
				sideOffset={6}
				collisionPadding={10}
				role="dialog"
				aria-label={t("workspaceTabs.openTabs", "打开的标签页")}
				className="inno-workspace-vertical-popover z-[60] flex w-[min(336px,calc(100vw-20px))] max-h-[min(530px,var(--radix-popover-content-available-height,calc(100dvh-64px)))] flex-col overflow-hidden rounded-2xl border border-inno-border bg-inno-bg p-0 shadow-inno-soft"
				onOpenAutoFocus={(event) => {
					event.preventDefault();
					searchInputRef.current?.focus({ preventScroll: true });
					if (listRef.current) {
						listRef.current.scrollTop = 0;
						listRef.current.querySelector<HTMLElement>(".is-active")?.scrollIntoView?.({ block: "nearest" });
					}
				}}
				onCloseAutoFocus={(event) => {
					if (closingForActionRef.current || collapsed) {
						event.preventDefault();
						closingForActionRef.current = false;
					}
				}}
				onFocusOutside={(event) => {
					const target = event.detail?.originalEvent?.target ?? event.target;
					if (target instanceof Element && target.closest(".inno-workspace-tab-sort-menu")) {
						event.preventDefault();
					}
				}}
				onPointerDownOutside={(event) => {
					const target = event.detail?.originalEvent?.target ?? event.target;
					if (target instanceof Element && target.closest(".inno-workspace-tab-sort-menu")) {
						event.preventDefault();
					}
				}}
				onEscapeKeyDown={(event) => {
					if (effectiveSortOpen) {
						event.preventDefault();
						return;
					}
					if (query) {
						event.preventDefault();
						clearQuery();
					}
				}}
			>
				<div className="inno-workspace-vertical-search mx-3 mt-3 mb-1 flex h-9 flex-none items-center gap-2 rounded-lg bg-inno-surface-muted px-3 text-inno-text-subtle">
					<Search size={14} strokeWidth={1.8} className="shrink-0" aria-hidden="true" />
					<Input
						ref={searchInputRef}
						variant="bare"
						type="text"
						role="combobox"
						autoComplete="off"
						aria-autocomplete="list"
						aria-controls={listboxId}
						aria-expanded={effectiveOpen}
						aria-activedescendant={activeOptionId}
						className="inno-workspace-vertical-search-input min-w-0 flex-1 text-inno-caption"
						value={query}
						onChange={(event) => {
							setSortOpen(false);
							setQuery(event.target.value);
							setActiveIndex(-1);
							if (listRef.current) listRef.current.scrollTop = 0;
						}}
						onKeyDown={handleSearchKeyDown}
						placeholder={t("workspaceTabs.searchPlaceholder", "搜索打开的标签页…")}
						aria-label={t("workspaceTabs.filterLabel", "筛选标签")}
					/>
					{query ? (
						<IconButton
							size="compact"
							className="h-5 w-5 rounded-md text-inno-text-subtle enabled:hover:bg-inno-border enabled:hover:text-inno-text"
							aria-label={t("workspaceTabs.clearSearch", "清空搜索")}
							onClick={clearQuery}
						>
							<X size={13} />
						</IconButton>
					) : (
						<kbd className="inline-flex h-[18px] flex-none items-center rounded-md border border-inno-border bg-inno-surface px-1.5 font-sans text-inno-2xs font-medium leading-none text-inno-text-subtle">
							Esc
						</kbd>
					)}
				</div>

				<div className="flex flex-none items-center justify-between px-4 pt-2 pb-1.5 text-xs text-inno-text-subtle">
					<span className="inline-flex items-center gap-1.5 font-medium">
						<span>{normalizedQuery ? t("workspaceTabs.searchResults", "搜索结果") : t("workspaceTabs.opened", "已打开")}</span>
						<b className="inno-workspace-vertical-count inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-md bg-inno-surface-muted px-1.5 text-inno-micro font-medium leading-none tabular-nums text-inno-text-muted">
							{filteredEntries.length}
						</b>
					</span>
					<DropdownMenu open={effectiveSortOpen} onOpenChange={setSortOpen}>
						<DropdownMenuTrigger asChild>
							<Button
								ref={sortTriggerRef}
								variant="ghost"
								size="compact"
								className={cn(
									"-mr-1.5 gap-1 rounded-md px-1.5 text-xs font-medium text-inno-text-subtle",
									effectiveSortOpen && "bg-inno-accent-soft text-inno-accent",
								)}
								aria-label={t("workspaceTabs.sortLabel", "排序方式")}
							>
								<span>{sortLabels[effectiveMode]}</span>
								<ChevronDown size={13} className={cn("transition-transform duration-[var(--inno-dur-fast)]", effectiveSortOpen && "rotate-180")} aria-hidden="true" />
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent
							align="end"
							sideOffset={4}
							className="inno-workspace-tab-sort-menu z-[70] w-[156px]"
							onCloseAutoFocus={(event) => {
								event.preventDefault();
								if (selectedSortRef.current) {
									selectedSortRef.current = false;
									searchInputRef.current?.focus({ preventScroll: true });
								} else {
									sortTriggerRef.current?.focus({ preventScroll: true });
								}
							}}
						>
							<DropdownMenuRadioGroup value={effectiveMode} onValueChange={handleSortChange}>
								<DropdownMenuOptionItem value="order" icon={<PanelsTopLeft size={14} />} label={sortLabels.order} />
								<DropdownMenuOptionItem value="recent" icon={<Clock3 size={14} />} label={sortLabels.recent} />
								<DropdownMenuOptionItem value="group" icon={<Layers size={14} />} label={sortLabels.group} />
							</DropdownMenuRadioGroup>
						</DropdownMenuContent>
					</DropdownMenu>
				</div>

				<div
					ref={listRef}
					id={listboxId}
					role="listbox"
					aria-label={t("workspaceTabs.listLabel", "标签列表")}
					className="inno-workspace-vertical-list inno-stable-scroll flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-2 pb-1"
					onPointerMove={() => {
						if (activeIndex !== -1) setActiveIndex(-1);
					}}
				>
					{flatRows.length === 0 ? (
						<div className="py-6 text-center text-inno-caption text-inno-text-subtle">
							<div>{t("workspaceTabs.noMatchingTabs", "没有匹配的标签页")}</div>
							{query ? (
								<Button variant="link" size="compact" className="mt-1.5" onClick={clearQuery}>
									{t("workspaceTabs.clearSearch", "清空搜索")}
								</Button>
							) : null}
						</div>
					) : (
						groupedSections.map((section, sectionIdx) => {
							const groupLabelId = section.group ? `${listboxId}-group-${section.group}` : undefined;
							return (
								<div
									key={section.group ?? "flat"}
									role={section.group ? "group" : undefined}
									aria-labelledby={groupLabelId}
									className={cn("inno-workspace-vertical-group flex flex-col gap-0.5", sectionIdx > 0 && "mt-2.5")}
								>
									{section.group ? (
										<div
											id={groupLabelId}
											className="inno-workspace-vertical-group-label px-2.5 pt-0.5 pb-1 text-inno-micro font-medium text-inno-text-subtle"
										>
											{groupLabels[section.group]}
										</div>
									) : null}
									{section.items.map((entry) => {
										const rowIndex = runningIndex++;
										const isCurrent = entry.key === activeKey;
										const isNavFocused = rowIndex === clampedActiveIndex;
										const showSubtitle = Boolean(
											entry.subtitle
											&& (entry.showSubtitleByDefault || (normalizedQuery && entry.subtitle.toLowerCase().includes(normalizedQuery))),
										);
										const { stem, extension } = entry.isFile ? splitFileName(entry.title) : { stem: entry.title, extension: "" };
										return (
											<div
												key={entry.key}
												id={optionDomId(entry.key)}
												role="option"
												aria-selected={isCurrent}
												data-nav-focus={isNavFocused || undefined}
												title={entry.tooltip}
												className={cn(
													"inno-workspace-vertical-item group/vtab relative flex cursor-pointer scroll-my-2 items-center gap-2.5 rounded-lg bg-transparent px-2.5 text-inno-caption text-inno-text transition-[background-color,color] duration-[var(--inno-dur-fast)] ease-inno-out hover:bg-inno-surface-muted",
													showSubtitle ? "h-[52px]" : "h-[42px]",
													isCurrent && "is-active",
													isNavFocused && "bg-inno-surface-muted shadow-[inset_0_0_0_1.5px_color-mix(in_srgb,var(--inno-accent)_65%,transparent)]",
												)}
												onClick={() => closeForAction(() => onSelect(entry.key))}
											>
												<TabArtIcon
													kind={entry.iconKind}
													isLoading={entry.isLoading}
													size={26}
													className="transition-transform duration-[var(--inno-dur-ui)] ease-inno-out group-hover/vtab:-translate-y-px group-hover/vtab:scale-[1.04] motion-reduce:transform-none"
												/>
												<span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-0.5">
													<span className="flex min-w-0 items-center gap-1.5 font-normal">
														{entry.terminalStatus && !showSubtitle ? (
															<span className={cn("inline-block h-1.5 w-1.5 shrink-0 rounded-full", TERMINAL_STATUS_DOT[entry.terminalStatus])} />
														) : null}
														<span className="min-w-0 truncate">
															<HighlightedText text={stem} query={query} />
														</span>
														{extension ? (
															<span className="-ml-1.5 flex-none whitespace-nowrap">
																<HighlightedText text={extension} query={query} />
															</span>
														) : null}
														{entry.isDirty ? (
															<span
																className="-ml-0.5 flex-none text-sm leading-none text-inno-accent"
																aria-label={t("files.unsavedChanges")}
															>
																•
															</span>
														) : null}
													</span>
													{showSubtitle ? (
														<span className="flex min-w-0 items-center gap-1.5 text-inno-micro font-normal text-inno-text-subtle">
															{entry.terminalStatus ? (
																<span className={cn("inline-block h-1.5 w-1.5 shrink-0 rounded-full", TERMINAL_STATUS_DOT[entry.terminalStatus])} />
															) : null}
															<span className="min-w-0 truncate">
																<HighlightedText text={entry.subtitle} query={query} />
															</span>
														</span>
													) : null}
												</span>
												<span className="relative grid h-6 w-6 flex-none place-items-center text-inno-text">
													{isCurrent ? (
														<Check
															size={15}
															strokeWidth={2.25}
															className={cn(
																entry.closable && "group-hover/vtab:invisible group-focus-within/vtab:invisible group-data-[nav-focus=true]/vtab:invisible [@media(hover:none)]:invisible",
															)}
															aria-hidden="true"
														/>
													) : null}
													{entry.closable ? (
														<IconButton
															size="compact"
															tabIndex={-1}
															className={cn(
																"inno-workspace-vertical-close absolute inset-0 h-6 w-6 rounded-md text-inno-text-subtle opacity-0 pointer-events-none transition-[opacity,background-color,color] duration-[var(--inno-dur-fast)]",
																"group-hover/vtab:opacity-100 group-hover/vtab:pointer-events-auto",
																"group-focus-within/vtab:opacity-100 group-focus-within/vtab:pointer-events-auto",
																"group-data-[nav-focus=true]/vtab:opacity-100 group-data-[nav-focus=true]/vtab:pointer-events-auto",
																"[@media(hover:none)]:opacity-100 [@media(hover:none)]:pointer-events-auto",
																"enabled:hover:bg-[color-mix(in_srgb,var(--inno-text)_10%,transparent)] enabled:hover:text-inno-text",
															)}
															aria-label={entry.closeLabel}
															onClick={(event) => {
																event.stopPropagation();
																handleCloseEntry(entry, rowIndex);
															}}
														>
															<X size={13} />
														</IconButton>
													) : null}
												</span>
											</div>
										);
									})}
								</div>
							);
						})
					)}
				</div>

				<div className="inno-workspace-vertical-footer mt-1 flex-none border-t border-inno-border bg-inno-surface-raised px-3 pt-2.5 pb-3">
					<div className="mb-1.5 px-1 text-xs font-medium text-inno-text-subtle">
						{t("workspaceTabs.newSection", "新建")}
					</div>
					<div className="flex items-center gap-1">
						{hasConversation ? (
							<Button
								type="button"
								variant="ghost"
								size="xs"
								className="inno-workspace-vertical-action h-8 flex-[1.28] gap-1.5 rounded-lg px-2 text-xs font-medium text-inno-text enabled:hover:bg-inno-accent-soft enabled:hover:text-inno-accent"
								aria-label={t("workspaceTabs.newBtw", "新建随便问问")}
								onClick={() => closeForAction(onNewBtw)}
							>
								<TabArtIcon kind="ask" size={20} />
								<span>{t("workspaceTabs.quickAsk", "随便问问")}</span>
							</Button>
						) : null}
						<Button
							type="button"
							variant="ghost"
							size="xs"
							className="inno-workspace-vertical-action h-8 flex-1 gap-1.5 rounded-lg px-2 text-xs font-medium text-inno-text enabled:hover:bg-inno-accent-soft enabled:hover:text-inno-accent"
							aria-label={t("terminal.newTab")}
							onClick={() => closeForAction(onNewTerminal)}
						>
							<TabArtIcon kind="terminal" size={20} />
							<span>{t("workspaceTabs.quickTerminal", "终端")}</span>
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="xs"
							className="inno-workspace-vertical-action h-8 flex-1 gap-1.5 rounded-lg px-2 text-xs font-medium text-inno-text enabled:hover:bg-inno-accent-soft enabled:hover:text-inno-accent"
							aria-label={t("workspaceTabs.newStartPage", "新建起始页")}
							onClick={() => closeForAction(onNewStartPage)}
						>
							<TabArtIcon kind="start" size={20} />
							<span>{t("workspaceTabs.quickStart", "起始页")}</span>
						</Button>
					</div>
				</div>
			</PopoverContent>
		</Popover>
	);
});
