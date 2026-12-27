import { useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, FolderClosed, Search, SlidersHorizontal, X } from "lucide-react";
import type { WorkspaceTreeNode } from "../../types/workspace.js";
import {
	Button,
	IconButton,
	MenuOption,
	Popover,
	PopoverContent,
	PopoverTrigger,
	SegmentedControl,
	Separator,
} from "../ui/index.js";
import { FILE_FILTERS, type FileFilter } from "./start-page-utils.js";

export interface StartPageFilterBarProps {
	query: string;
	onQueryChange: (value: string) => void;
	scope: "current" | "all";
	onScopeChange: (scope: "current" | "all") => void;
	kind: FileFilter;
	onKindChange: (kind: FileFilter) => void;
	folderFilter: string | null;
	onFolderFilterChange: (folder: string | null) => void;
	topFolders: WorkspaceTreeNode[];
}

export function StartPageFilterBar({
	query,
	onQueryChange,
	scope,
	onScopeChange,
	kind,
	onKindChange,
	folderFilter,
	onFolderFilterChange,
	topFolders,
}: StartPageFilterBarProps) {
	const { t } = useTranslation();
	const [filterOpen, setFilterOpen] = useState(false);
	const [lockedFilterSide, setLockedFilterSide] = useState<"top" | "bottom" | null>(null);
	// Track the portaled popover element via state because Radix Portal renders null on its
	// initial pass before its own useLayoutEffect sets mounted=true; a plain ref stays null
	// when the parent useLayoutEffect first runs, so the observer would never attach.
	const [filterPopoverNode, setFilterPopoverNode] = useState<HTMLDivElement | null>(null);

	useLayoutEffect(() => {
		if (!filterOpen || lockedFilterSide !== null || !filterPopoverNode) return;
		const wrapper = filterPopoverNode.parentElement;
		if (!wrapper) return;

		// Radix Popover omits Popper's onPlaced from its public TS type, so observe the
		// wrapper leaving its pre-placement offscreen transform ("translate(0, -200%)")
		// and lock the initial placed data-side for the lifetime of this open popover.
		const lockIfPlaced = (): boolean => {
			const transform = wrapper.style.transform;
			if (!transform || /translate\(\s*0(?:px)?\s*,\s*-200%\s*\)/.test(transform)) return false;
			const placedSide = filterPopoverNode.getAttribute("data-side");
			if (placedSide === "top" || placedSide === "bottom") {
				setLockedFilterSide(placedSide);
				return true;
			}
			return false;
		};

		if (lockIfPlaced()) return;
		const observer = new MutationObserver(() => {
			if (lockIfPlaced()) observer.disconnect();
		});
		observer.observe(wrapper, { attributes: true, attributeFilter: ["style"] });
		observer.observe(filterPopoverNode, { attributes: true, attributeFilter: ["data-side"] });
		return () => observer.disconnect();
	}, [filterOpen, lockedFilterSide, filterPopoverNode]);

	const activeFilterCount = (scope === "all" ? 1 : 0) + (kind !== "all" ? 1 : 0) + (folderFilter ? 1 : 0);

	return (
		<div className="flex flex-col gap-2">
			<div className="flex items-center gap-2">
				<div className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface)] px-3 transition-colors focus-within:border-[var(--inno-border-strong)]">
					<Search size={14} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
					<input
						type="text"
						value={query}
						onChange={(event) => onQueryChange(event.target.value)}
						aria-label={t("workspaceStart.search")}
						placeholder="搜索文件…"
						className="min-w-0 flex-1 bg-transparent text-sm text-[var(--inno-text)] outline-none placeholder:text-[var(--inno-text-subtle)]"
					/>
					{query ? (
						<IconButton
							size="compact"
							variant="ghost"
							aria-label="清空搜索"
							onClick={() => onQueryChange("")}
						>
							<X size={13} aria-hidden="true" />
						</IconButton>
					) : null}
				</div>

				<Popover
					open={filterOpen}
					onOpenChange={(open) => {
						// Reset only on reopen so close transitions keep the locked side;
						// keep Popover controlled so the reset batches with the open render
						// instead of firing in Radix's uncontrolled post-commit effect.
						if (open) setLockedFilterSide(null);
						setFilterOpen(open);
					}}
				>
					<PopoverTrigger asChild>
						<Button
							variant="secondary"
							size="sm"
							shape="pill"
							aria-label={t("workspaceStart.filter", "筛选")}
							className={activeFilterCount > 0 ? "bg-[var(--inno-surface-muted)] border-[var(--inno-border-strong)]" : ""}
						>
							<SlidersHorizontal size={13} className="shrink-0" aria-hidden="true" />
							<span>{t("workspaceStart.filter", "筛选")}</span>
							{activeFilterCount > 0 ? (
								<span className="tabular-nums text-[var(--inno-text-subtle)]">{activeFilterCount}</span>
							) : null}
						</Button>
					</PopoverTrigger>
					<PopoverContent
						ref={setFilterPopoverNode}
						align="end"
						side={lockedFilterSide ?? undefined}
						avoidCollisions={lockedFilterSide === null}
						sideOffset={6}
						aria-label={t("workspaceStart.filter", "筛选")}
						className="inno-stable-scroll flex w-[280px] max-h-[min(420px,var(--radix-popover-content-available-height))] flex-col gap-2.5 overflow-y-auto p-3"
					>
						<div className="flex items-center justify-between">
							<span className="text-xs font-medium text-[var(--inno-text-subtle)]">{t("workspaceStart.filter", "筛选")}</span>
							{activeFilterCount > 0 ? (
								<Button
									variant="ghost"
									size="compact"
									onClick={() => {
										onScopeChange("current");
										onKindChange("all");
										onFolderFilterChange(null);
									}}
								>
									{t("workspaceStart.resetFilter", "重置")}
								</Button>
							) : null}
						</div>

						<div className="flex flex-col gap-1.5">
							<span className="text-xs font-medium text-[var(--inno-text-subtle)]">{t("workspaceStart.filterScope", "范围")}</span>
							<SegmentedControl<"current" | "all">
								size="compact"
								shape="pill"
								fullWidth
								value={scope}
								ariaLabel={t("workspaceStart.scope")}
								items={[
									{ value: "current", label: t("workspaceStart.scopeCurrent") },
									{ value: "all", label: t("workspaceStart.scopeAll") },
								]}
								onValueChange={(nextScope) => {
									onScopeChange(nextScope);
									if (nextScope === "all") onFolderFilterChange(null);
								}}
							/>
						</div>

						<div className="flex flex-col gap-1.5">
							<span className="text-xs font-medium text-[var(--inno-text-subtle)]">{t("workspaceStart.filterType", "类型")}</span>
							<div role="group" aria-label={t("workspaceStart.fileType")} className="grid grid-cols-3 gap-1.5">
								{FILE_FILTERS.map((value) => {
									const selected = kind === value;
									return (
										<Button
											key={value}
											variant={selected ? "primary" : "secondary"}
											size="xs"
											shape="pill"
											aria-pressed={selected}
											className="w-full px-2"
											onClick={() => onKindChange(value)}
										>
											<span className="truncate">
												{t(`workspaceStart.types.${value}`, value === "code" ? "代码" : value)}
											</span>
										</Button>
									);
								})}
							</div>
						</div>

						{scope === "current" && topFolders.length > 0 ? (
							<>
								<Separator />
								<div className="flex min-h-0 flex-col gap-1.5">
									<span className="text-xs font-medium text-[var(--inno-text-subtle)]">{t("workspaceStart.folder", "目录")}</span>
									<div role="group" aria-label={t("workspaceStart.folder", "目录")} className="inno-stable-scroll flex max-h-[144px] min-h-0 flex-col gap-0.5 overflow-y-auto">
										<MenuOption
											aria-pressed={folderFilter === null}
											className={`min-h-7 rounded-lg px-2 py-1 text-xs ${folderFilter === null ? "font-medium text-[var(--inno-text)]" : "text-[var(--inno-text-muted)]"}`}
											onClick={() => onFolderFilterChange(null)}
										>
											<span className="min-w-0 flex-1 truncate">{t("workspaceStart.allFolders", "全部目录")}</span>
											{folderFilter === null ? <Check size={13} className="shrink-0" aria-hidden="true" /> : null}
										</MenuOption>
										{topFolders.map((dir) => {
											const selected = folderFilter === dir.path;
											return (
												<MenuOption
													key={dir.path}
													aria-pressed={selected}
													className={`min-h-7 rounded-lg px-2 py-1 text-xs ${selected ? "font-medium text-[var(--inno-text)]" : "text-[var(--inno-text-muted)]"}`}
													onClick={() => onFolderFilterChange(folderFilter === dir.path ? null : dir.path)}
												>
													<FolderClosed size={13} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
													<span className="min-w-0 flex-1 truncate">{dir.name}</span>
													{selected ? <Check size={13} className="shrink-0" aria-hidden="true" /> : null}
												</MenuOption>
											);
										})}
									</div>
								</div>
							</>
						) : null}
					</PopoverContent>
				</Popover>
			</div>

			{activeFilterCount > 0 ? (
				<div className="flex flex-wrap items-center gap-2 text-xs text-[var(--inno-text-muted)]">
					{scope === "all" ? (
						<Button
							variant="ghost"
							size="compact"
							shape="pill"
							onClick={() => onScopeChange("current")}
						>
							<span>{t("workspaceStart.scopeAll")}</span>
							<X size={11} aria-hidden="true" />
						</Button>
					) : null}
					{kind !== "all" ? (
						<Button
							variant="ghost"
							size="compact"
							shape="pill"
							onClick={() => onKindChange("all")}
						>
							<span>{t(`workspaceStart.types.${kind}`, kind === "code" ? "代码" : kind)}</span>
							<X size={11} aria-hidden="true" />
						</Button>
					) : null}
					{folderFilter ? (
						<Button
							variant="ghost"
							size="compact"
							shape="pill"
							onClick={() => onFolderFilterChange(null)}
						>
							<span>{folderFilter}/</span>
							<X size={11} aria-hidden="true" />
						</Button>
					) : null}
				</div>
			) : null}
		</div>
	);
}
