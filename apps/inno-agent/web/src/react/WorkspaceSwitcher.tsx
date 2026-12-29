import {
	useUITransition,
	IconButton,
	Input,
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "./ui/index.js";
import { useId, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { motion } from "motion/react";
import {
	ArrowUpDown,
	Check,
	ChevronDown,
	Folder,
	FolderInput,
	FolderPlus,
	FolderSearch,
	LoaderCircle,
	Search,
	Settings2,
	X,
} from "lucide-react";
import type { WorkspaceMeta } from "../api/workspaces.js";
import { WorkspaceFolderIcon } from "./home/WorkspaceFolderIcon.js";

export type WorkspaceChoice =
	| { kind: "workspace"; workspaceId: string }
	| { kind: "temp" }
	| { kind: "new"; name: string };

export type WorkspaceSelectionKind = "workspace" | "temp" | "new";
type WorkspaceSortMode = "recent" | "name";

const WORKSPACE_SORT_STORAGE_KEY = "inno.workspaceSwitcherSort";

function readSortMode(): WorkspaceSortMode {
	if (typeof window === "undefined") return "recent";
	try {
		return window.localStorage.getItem(WORKSPACE_SORT_STORAGE_KEY) === "name" ? "name" : "recent";
	} catch {
		return "recent";
	}
}

function writeSortMode(mode: WorkspaceSortMode): void {
	if (typeof window === "undefined") return;
	try {
		window.localStorage.setItem(WORKSPACE_SORT_STORAGE_KEY, mode);
	} catch {
		// Ignore storage failures in restricted contexts.
	}
}

function parseTimestamp(value?: string): number {
	if (!value) return 0;
	const ms = Date.parse(value);
	return Number.isNaN(ms) ? 0 : ms;
}

function workspaceSubtitle(workspace: WorkspaceMeta): string {
	return workspace.purpose?.trim() || workspace.relPath;
}

interface WorkspaceSwitcherProps {
	/** All registered workspaces. Channel-native workspaces are always hidden. */
	workspaces: WorkspaceMeta[];
	/** The workspace currently represented by the surrounding session or draft. */
	selectedWorkspaceId: string | null;
	/** Draft-only selection when there is no bound workspace yet. */
	selectedKind: WorkspaceSelectionKind;
	newWorkspaceName?: string;
	busy?: boolean;
	disabled?: boolean;
	/** Active-conversation mode: only choose an existing workspace; no create/import/edit actions. */
	conversationMode?: boolean;
	/** Visual appearance: compact pill by default, borderless row in sidebar, or heading trigger in start page header. */
	appearance?: "default" | "sidebar" | "header";
	className?: string;
	onChange: (choice: WorkspaceChoice) => void;
	onCreate?: (initialName?: string) => void;
	onEdit?: (workspace: WorkspaceMeta) => void;
	/** Import a workspace from a .zip archive picked via the menu action. */
	onImport?: (file: File) => void;
}

/**
 * Dedicated workspace selector popover: fixed temporary-workspace row at top,
 * searchable & sortable workspace list with layered folder icons, hover edit
 * action per workspace, and fixed create/import footer.
 */
export function WorkspaceSwitcher({
	workspaces,
	selectedWorkspaceId,
	selectedKind,
	newWorkspaceName = "",
	busy = false,
	disabled = false,
	conversationMode = false,
	appearance = "default",
	className = "",
	onChange,
	onCreate,
	onEdit,
	onImport,
}: WorkspaceSwitcherProps) {
	const uiTransition = useUITransition();
	const { t, i18n } = useTranslation();
	const uid = useId().replaceAll(":", "");
	const searchInputRef = useRef<HTMLInputElement | null>(null);
	const listRef = useRef<HTMLDivElement | null>(null);
	const importInputRef = useRef<HTMLInputElement | null>(null);

	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(-1);
	const [sortMode, setSortMode] = useState<WorkspaceSortMode>(readSortMode);

	const selectedWorkspace = useMemo(
		() => (selectedWorkspaceId ? workspaces.find((workspace) => workspace.id === selectedWorkspaceId) : undefined),
		[selectedWorkspaceId, workspaces],
	);
	const tempWorkspace = useMemo(() => workspaces.find((workspace) => workspace.isTemp), [workspaces]);

	const resolvedKind: WorkspaceSelectionKind = selectedWorkspace?.isTemp
		? "temp"
		: selectedWorkspaceId
			? "workspace"
			: selectedKind;

	const triggerLabel = resolvedKind === "temp"
		? t("workspace.tempWorkspaceLabel")
		: resolvedKind === "new"
			? newWorkspaceName.trim() || t("workspace.newWorkspace")
			: selectedWorkspace?.name ?? t("workspace.selectWorkspace");

	const trimmedQuery = query.trim();
	const normalizedQuery = trimmedQuery.toLowerCase();
	const locale = i18n?.language || "zh-CN";

	const filteredWorkspaces = useMemo(() => {
		return workspaces
			.filter((workspace) => !workspace.id.startsWith("channel-") && !workspace.isTemp)
			.filter((workspace) => {
				if (!normalizedQuery) return true;
				const haystack = [
					workspace.name,
					workspace.relPath,
					workspace.purpose ?? "",
					...(workspace.skillNames ?? []),
				].join(" ").toLowerCase();
				return haystack.includes(normalizedQuery);
			})
			.sort((a, b) => {
				if (sortMode === "name") {
					return a.name.localeCompare(b.name, locale);
				}
				const diff = parseTimestamp(b.updatedAt || b.createdAt) - parseTimestamp(a.updatedAt || a.createdAt);
				return diff !== 0 ? diff : a.name.localeCompare(b.name, locale);
			});
	}, [workspaces, normalizedQuery, sortMode, locale]);

	const showTempRow = Boolean(tempWorkspace) || !conversationMode;
	const tempOptionLabel = tempWorkspace?.name || t("workspace.tempWorkspaceLabel");
	const navEntries = useMemo(() => {
		const entries: Array<{ kind: "temp" } | { kind: "workspace"; workspace: WorkspaceMeta }> = [];
		if (showTempRow) entries.push({ kind: "temp" });
		for (const workspace of filteredWorkspaces) {
			entries.push({ kind: "workspace", workspace });
		}
		return entries;
	}, [showTempRow, filteredWorkspaces]);

	const handleOpenChange = (nextOpen: boolean) => {
		setOpen(nextOpen);
		if (nextOpen) {
			setQuery("");
			setActiveIndex(-1);
		}
	};

	const close = () => setOpen(false);

	const choose = (choice: WorkspaceChoice) => {
		if (conversationMode) {
			const choiceWorkspaceId = choice.kind === "workspace"
				? choice.workspaceId
				: choice.kind === "temp"
					? tempWorkspace?.id
					: undefined;
			if (choiceWorkspaceId && selectedWorkspace?.id === choiceWorkspaceId) {
				close();
				return;
			}
		} else if (choice.kind === "temp" && resolvedKind === "temp") {
			close();
			return;
		} else if (choice.kind === "workspace" && resolvedKind === "workspace" && selectedWorkspace?.id === choice.workspaceId) {
			close();
			return;
		}
		onChange(choice);
		close();
	};

	const toggleSortMode = () => {
		const next: WorkspaceSortMode = sortMode === "recent" ? "name" : "recent";
		setSortMode(next);
		writeSortMode(next);
		setActiveIndex(-1);
		// Reordered rows keep their workspace.id keys, so reset scroll offset to avoid jumping mid-list.
		if (listRef.current) listRef.current.scrollTop = 0;
	};

	const handleCreate = (initialName?: string) => {
		close();
		const cleaned = initialName?.trim();
		if (onCreate) {
			onCreate(cleaned || undefined);
		} else if (cleaned) {
			choose({ kind: "new", name: cleaned });
		}
	};

	const pickImportArchive = () => {
		close();
		importInputRef.current?.click();
	};

	const handleImportFile = (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (file && onImport) onImport(file);
	};

	const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.nativeEvent.isComposing) return;
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			if (navEntries.length === 0) return;
			event.preventDefault();
			const step = event.key === "ArrowDown" ? 1 : -1;
			const nextIndex = activeIndex < 0
				? (step < 0 ? navEntries.length - 1 : (filteredWorkspaces.length > 0 && showTempRow ? 1 : 0))
				: (activeIndex + step + navEntries.length) % navEntries.length;
			setActiveIndex(nextIndex);
			listRef.current?.querySelector<HTMLElement>(`[data-idx="${nextIndex}"]`)?.scrollIntoView({ block: "nearest" });
			return;
		}
		if (event.key === "Enter") {
			event.preventDefault();
			const entry = activeIndex >= 0
				? navEntries[activeIndex]
				: (filteredWorkspaces[0]
					? { kind: "workspace" as const, workspace: filteredWorkspaces[0] }
					: (showTempRow && (!normalizedQuery || tempOptionLabel.toLowerCase().includes(normalizedQuery))
						? { kind: "temp" as const }
						: null));
			if (!entry) return;
			if (entry.kind === "temp") choose({ kind: "temp" });
			else choose({ kind: "workspace", workspaceId: entry.workspace.id });
		}
	};

	const showFooter = !conversationMode && Boolean(onCreate || onImport);
	const tempSelected = resolvedKind === "temp";

	return (
		<div className={`inno-workspace-switcher relative min-w-0${appearance === "header" ? " -ml-1" : ""} ${className}`}>
			<Popover open={open} onOpenChange={handleOpenChange}>
				<PopoverTrigger asChild>
					<button
						type="button"
						className={`inno-workspace-switcher-trigger inline-flex cursor-pointer items-center text-left transition-[background-color,border-color,color] duration-[var(--inno-dur-ui)] ease-inno-out disabled:cursor-wait disabled:opacity-[0.62] ${
							appearance === "header"
								? "max-w-full gap-2 rounded-full border-0 bg-transparent px-1.5 py-0.5 text-[clamp(14px,3.2cqw,16px)] font-semibold tracking-[0.01em] text-inno-text enabled:hover:bg-inno-surface-muted aria-[expanded=true]:bg-inno-surface-muted"
								: appearance === "sidebar"
									? "max-w-full gap-1.5 rounded-full border-0 bg-transparent px-2 py-1 text-sm font-medium text-inno-text enabled:hover:bg-inno-surface-muted aria-[expanded=true]:bg-inno-surface-muted"
									: "inno-composer-subrow-control max-w-[min(100%,320px)] gap-1.5 rounded-[15px] border border-inno-border bg-inno-surface px-[11px] py-[5px] text-xs font-medium text-inno-text-muted shadow-[0_1px_2px_color-mix(in_srgb,var(--inno-text)_8%,transparent)] enabled:hover:border-inno-border-strong enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text aria-[expanded=true]:border-inno-border-strong aria-[expanded=true]:bg-inno-surface-muted aria-[expanded=true]:text-inno-text [.inno-conversation-header_&]:rounded-lg [.inno-conversation-header_&]:border-transparent [.inno-conversation-header_&]:bg-transparent [.inno-conversation-header_&]:shadow-none [.inno-conversation-header_&]:enabled:hover:border-transparent [.inno-conversation-header_&]:enabled:hover:bg-inno-surface-muted [.inno-conversation-header_&]:enabled:hover:text-inno-text [.inno-conversation-header_&]:aria-[expanded=true]:border-transparent [.inno-conversation-header_&]:aria-[expanded=true]:bg-inno-surface-muted [.inno-conversation-header_&]:aria-[expanded=true]:text-inno-text"
						}`}
						aria-label={triggerLabel}
						disabled={disabled || busy}
					>
						<span className="inno-workspace-switcher-folder inline-flex flex-none items-center justify-center text-inno-text-subtle" aria-hidden="true">
							{resolvedKind === "workspace" && selectedWorkspace ? (
								<WorkspaceFolderIcon
									variant="layered"
									size={appearance === "header" ? 26 : 18}
									icon={selectedWorkspace.icon}
									toneKey={selectedWorkspace.id}
									label={selectedWorkspace.name}
									skills={[...(selectedWorkspace.skillNames ?? []), ...(selectedWorkspace.privateSkillNames ?? [])]}
								/>
							) : resolvedKind === "temp" ? (
								<WorkspaceFolderIcon variant="layered" size={appearance === "header" ? 26 : 18} isTemp />
							) : (
								<Folder size={15} />
							)}
						</span>
						<span className="inno-workspace-switcher-label block min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{triggerLabel}</span>
						{busy ? (
							<LoaderCircle size={13} className="inno-workspace-switcher-spinner flex-none animate-[spin_0.8s_linear_infinite] motion-reduce:animate-none" aria-hidden="true" />
						) : (
							<motion.span
								className={`inno-workspace-switcher-chevron inline-flex shrink-0${appearance === "header" ? " text-inno-text-subtle" : ""}`}
								animate={{ rotate: open ? 180 : 0 }}
								transition={uiTransition}
							>
								<ChevronDown size={appearance === "header" ? 14 : 13} aria-hidden="true" />
							</motion.span>
						)}
					</button>
				</PopoverTrigger>

				<PopoverContent
					align="start"
					side={conversationMode ? "bottom" : "top"}
					sideOffset={10}
					collisionPadding={12}
					aria-label={t("workspace.title")}
					className="inno-workspace-switcher-menu flex max-h-[min(375px,var(--radix-popover-content-available-height,85vh))] w-[min(322px,calc(100vw-24px))] flex-col overflow-hidden rounded-[15px] p-0 shadow-[0_12px_34px_-9px_rgba(32,52,97,0.14),0_2px_6px_rgba(38,56,87,0.03)]"
					onOpenAutoFocus={(event) => {
						event.preventDefault();
						searchInputRef.current?.focus({ preventScroll: true });
					}}
				>
					{/* Search bar */}
					<div className="inno-workspace-finder mx-2.5 mt-2.5 mb-[5px] flex h-[34px] shrink-0 items-center gap-2 rounded-[10px] bg-inno-surface-muted px-2.5 text-[13px] text-inno-text-subtle">
						<Search size={15} className="shrink-0" aria-hidden="true" />
						<Input
							ref={searchInputRef}
							variant="bare"
							type="text"
							role="combobox"
							aria-controls={`${uid}-options`}
							aria-expanded="true"
							aria-activedescendant={activeIndex >= 0 ? `${uid}-row-${activeIndex}` : undefined}
							aria-label={t("workspace.searchPlaceholder")}
							value={query}
							onChange={(event) => {
								setQuery(event.target.value);
								setActiveIndex(-1);
								if (listRef.current) listRef.current.scrollTop = 0;
							}}
							onKeyDown={handleSearchKeyDown}
							placeholder={t("workspace.searchPlaceholder")}
							className="min-w-0 flex-1 text-[13px]"
						/>
						{query ? (
							<IconButton
								size="compact"
								aria-label={t("common.clearSearch", "清除搜索")}
								onClick={() => {
									setQuery("");
									setActiveIndex(-1);
									if (listRef.current) listRef.current.scrollTop = 0;
									searchInputRef.current?.focus();
								}}
								className="rounded-md text-inno-text-subtle enabled:hover:bg-inno-surface"
							>
								<X size={14} />
							</IconButton>
						) : (
							<kbd className="shrink-0 rounded-[5px] border border-inno-border bg-inno-surface px-[5px] font-sans text-[11px] leading-[18px] text-inno-text-subtle">
								Esc
							</kbd>
						)}
					</div>

					{/* Options container */}
					<div
						id={`${uid}-options`}
						role="listbox"
						aria-label={t("workspace.title")}
						onPointerMove={() => {
							if (activeIndex !== -1) setActiveIndex(-1);
						}}
						className="flex min-h-0 flex-1 flex-col overflow-hidden px-2"
					>
						{/* Pinned temporary workspace row */}
						{showTempRow ? (
							<div
								data-idx={0}
								className={`relative flex shrink-0 items-center rounded-[9px] pr-1.5 transition-colors hover:bg-inno-surface-muted ${activeIndex === 0 ? "shadow-[inset_0_0_0_1.5px_var(--inno-accent)]" : ""}`}
							>
								<button
									id={`${uid}-row-0`}
									type="button"
									role="option"
									aria-selected={tempSelected}
									onClick={() => choose({ kind: "temp" })}
									className="flex h-[34px] min-w-0 flex-1 cursor-pointer items-center gap-[9px] rounded-[9px] border-0 bg-transparent px-2 text-left outline-none"
								>
									<span className="inline-flex h-[26px] w-[29px] shrink-0 items-center justify-center" aria-hidden="true">
										<WorkspaceFolderIcon variant="layered" size={20} isTemp />
									</span>
									<span className="min-w-0 flex-1 truncate text-[13px] font-medium text-inno-text">
										{tempOptionLabel}
									</span>
								</button>
								<span
									aria-hidden="true"
									className="inline-flex h-[27px] w-[27px] shrink-0 items-center justify-center text-inno-text"
								>
									{tempSelected ? <Check size={16} strokeWidth={2.3} /> : null}
								</span>
							</div>
						) : null}

						{/* Group header + sort toggle */}
						<div className="mx-[3px] mt-[3px] mb-1 flex shrink-0 items-center gap-1.5 border-t border-inno-border pt-1.5 pr-1 pl-[7px] text-xs text-inno-text-subtle">
							<strong className="font-medium">
								{trimmedQuery ? t("workspace.searchResults", "搜索结果") : t("workspace.myWorkspaces", "我的工作区")}
							</strong>
							<small className="rounded-lg bg-inno-surface-muted px-[5px] text-[11px] font-normal tabular-nums">
								{filteredWorkspaces.length}
							</small>
							<button
								type="button"
								title={t("workspace.toggleSort", "切换排序方式")}
								onClick={toggleSortMode}
								className="ml-auto inline-flex cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-1.5 py-0.5 text-xs text-inno-text-subtle transition-colors hover:bg-inno-surface-muted hover:text-inno-text"
							>
								<ArrowUpDown size={12} aria-hidden="true" />
								<span>{sortMode === "name" ? t("workspace.sortName", "名称排序") : t("workspace.sortRecent", "最近使用")}</span>
							</button>
						</div>

						{/* Scrollable workspace rows */}
						{/* Disable scroll anchoring and snap so in-place re-sorts do not drag scrollTop toward the moved row. */}
						<div
							ref={listRef}
							className="inno-stable-scroll -mr-[5px] mb-2 max-h-[190px] min-h-0 overflow-y-auto pr-[3px] pl-px [overflow-anchor:none] [scroll-padding-block:3px]"
						>
							{filteredWorkspaces.length > 0 ? (
								filteredWorkspaces.map((workspace, idx) => {
									const navIdx = showTempRow ? idx + 1 : idx;
									const isSelected = resolvedKind === "workspace" && selectedWorkspace?.id === workspace.id;
									const canEditRow = !conversationMode && Boolean(onEdit);
									return (
										<div
											key={workspace.id}
											data-idx={navIdx}
											className={`inno-workspace-option group relative flex items-center rounded-[9px] pr-1.5 transition-colors hover:bg-inno-surface-muted ${
												idx > 0 ? "mt-[3px]" : ""
											} ${activeIndex === navIdx ? "shadow-[inset_0_0_0_1.5px_var(--inno-accent)]" : ""}`}
										>
											<button
												id={`${uid}-row-${navIdx}`}
												type="button"
												role="option"
												aria-selected={isSelected}
												onClick={() => choose({ kind: "workspace", workspaceId: workspace.id })}
												className="flex h-[45px] min-w-0 flex-1 cursor-pointer items-center gap-[9px] rounded-[9px] border-0 bg-transparent px-2 py-[3px] text-left outline-none"
											>
												<WorkspaceFolderIcon
													variant="layered"
													size={24}
													icon={workspace.icon}
													toneKey={workspace.id}
													label={workspace.name}
													skills={[...(workspace.skillNames ?? []), ...(workspace.privateSkillNames ?? [])]}
													className="shrink-0"
												/>
												<span className="flex min-w-0 flex-1 flex-col">
													<b className="truncate text-[13px] leading-[18px] font-medium text-inno-text">
														{workspace.name}
													</b>
													<small className="truncate text-[11px] leading-4 font-normal text-inno-text-subtle">
														{workspaceSubtitle(workspace)}
													</small>
												</span>
											</button>
											<div className="relative flex h-[27px] w-[27px] shrink-0 items-center justify-center">
												{isSelected ? (
													<Check
														size={16}
														strokeWidth={2.3}
														aria-hidden="true"
														className={`pointer-events-none text-inno-text transition-opacity ${
															canEditRow ? "group-hover:opacity-0 group-focus-within:opacity-0 [@media(pointer:coarse)]:opacity-0" : ""
														}`}
													/>
												) : null}
												{canEditRow && onEdit ? (
													<button
														type="button"
														title={`${t("home.editWorkspace")} · ${workspace.name}`}
														aria-label={`${t("home.editWorkspace")} · ${workspace.name}`}
														onClick={() => {
															close();
															onEdit(workspace);
														}}
														className="pointer-events-none absolute inset-0 inline-flex cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-inno-text-subtle opacity-0 transition-opacity hover:bg-inno-surface hover:text-inno-text group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 [@media(pointer:coarse)]:pointer-events-auto [@media(pointer:coarse)]:opacity-100"
													>
														<Settings2 size={15} />
													</button>
												) : null}
											</div>
										</div>
									);
								})
							) : (
								<div className="flex flex-col items-center justify-center gap-1.5 py-5 text-center text-[13px] text-inno-text-subtle">
									<FolderSearch size={22} aria-hidden="true" />
									<span>{t("workspace.noResults")}</span>
									{!conversationMode && trimmedQuery ? (
										<button
											type="button"
											onClick={() => handleCreate(trimmedQuery)}
											className="mt-0.5 inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border-0 bg-transparent px-2.5 text-[13px] font-medium text-inno-accent transition-colors hover:bg-inno-surface-muted"
										>
											{t("workspace.createFromSearch", {
												name: trimmedQuery.slice(0, 16),
												defaultValue: `新建「${trimmedQuery.slice(0, 16)}」`,
											})}
										</button>
									) : null}
								</div>
							)}
						</div>
					</div>

					{/* Fixed footer actions */}
					{showFooter ? (
						<div className="flex shrink-0 items-center justify-between border-t border-inno-border px-[9px] py-1.5">
							{onCreate ? (
								<button
									type="button"
									onClick={() => handleCreate()}
									className="inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-lg border-0 bg-transparent px-2 text-xs font-medium text-inno-accent transition-colors hover:bg-inno-surface-muted"
								>
									<FolderPlus size={15} aria-hidden="true" />
									<span>{t("workspace.newWorkspace")}</span>
								</button>
							) : <span />}
							{onImport ? (
								<button
									type="button"
									aria-label={t("workspace.importWorkspace")}
									onClick={pickImportArchive}
									className="inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-lg border-0 bg-transparent px-2 text-xs text-inno-text-muted transition-colors hover:bg-inno-surface-muted hover:text-inno-text"
								>
									<FolderInput size={15} aria-hidden="true" />
									<span>{t("workspace.importZipShort", "导入 ZIP")}</span>
								</button>
							) : null}
						</div>
					) : null}
				</PopoverContent>
			</Popover>

			{onImport ? (
				<input
					ref={importInputRef}
					type="file"
					accept=".zip,application/zip,application/x-zip-compressed"
					hidden
					onChange={handleImportFile}
				/>
			) : null}
		</div>
	);
}
