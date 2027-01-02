import {
	ArrowUpRight,
	CornerDownLeft,
	LayoutGrid,
	Search,
	SlidersHorizontal,
	WandSparkles,
	X,
} from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import {
	MAX_HOME_QUICK_SKILLS,
	resolveHomeQuickSkillsKey,
	useHomeQuickSkillsStore,
} from "../../stores/home-quick-skills-store.js";
import { rememberComposerSkillLabel } from "../../stores/workspace-store-helpers.js";
import {
	Button,
	IconButton,
	Input,
	MenuOption,
	Popover,
	PopoverContent,
	PopoverTrigger,
	Skeleton,
	Tooltip,
	pushNotice,
} from "../ui/index.js";
import { HomeQuickSkillsDialog } from "./HomeQuickSkillsDialog.js";
import { QuickSkillIcon } from "./QuickSkillSlotDock.js";
import { type QuickSkillCatalogItem, useQuickSkillCatalog } from "./useQuickSkillCatalog.js";

export interface SkillQuickBarProps {
	workspace?: WorkspaceMeta;
	disabled?: boolean;
	onPickSkill: (skillName: string, starterPrompt: string) => void;
	onOpenSkillsPage: () => void;
}

/**
 * Welcome quick-skill strip showing up to 4 workspace-scoped skills (auto-recommended
 * or user-customized per workspace, including private workspace skills) plus a split
 * "更多 | 管理" pill with searchable skill picker and a 4-slot manager dialog.
 */
export function SkillQuickBar({
	workspace,
	disabled = false,
	onPickSkill,
	onOpenSkillsPage,
}: SkillQuickBarProps) {
	const { t } = useTranslation();
	const [moreOpen, setMoreOpen] = useState(false);
	const [manageOpen, setManageOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [hoverIndex, setHoverIndex] = useState(-1);
	const moreListRef = useRef<HTMLDivElement | null>(null);
	const moreInputRef = useRef<HTMLInputElement | null>(null);

	const {
		hasLoaded,
		skills,
		skillByName,
		recommendedNames,
		categories,
		buildStarterPrompt,
	} = useQuickSkillCatalog(workspace);

	const workspaceKey = resolveHomeQuickSkillsKey(workspace);
	const savedNames = useHomeQuickSkillsStore((s) => s.byWorkspace[workspaceKey]);
	const isAutoMode = savedNames === undefined;

	const shownNames = useMemo(() => {
		if (savedNames === undefined) return recommendedNames;
		return savedNames.filter((name) => skillByName.has(name)).slice(0, MAX_HOME_QUICK_SKILLS);
	}, [recommendedNames, savedNames, skillByName]);

	const shownSkills = useMemo(
		() => shownNames.map((name) => skillByName.get(name)).filter((item): item is QuickSkillCatalogItem => Boolean(item)),
		[shownNames, skillByName],
	);

	const normalizedQuery = query.trim().toLowerCase();
	const popoverSkills = useMemo(() => {
		if (!normalizedQuery) return skills;
		return skills.filter((item) =>
			`${item.name} ${item.label} ${item.description} ${item.categoryLabel}`
				.toLowerCase()
				.includes(normalizedQuery),
		);
	}, [normalizedQuery, skills]);

	const pickSkill = useCallback((item: QuickSkillCatalogItem) => {
		setMoreOpen(false);
		setHoverIndex(-1);
		if (item.source === "private") {
			rememberComposerSkillLabel(item.name, item.label);
		}
		onPickSkill(item.name, buildStarterPrompt(item));
	}, [buildStarterPrompt, onPickSkill]);

	const handleSaveQuickSkills = useCallback((nextSkills: string[] | null) => {
		const store = useHomeQuickSkillsStore.getState();
		const savedLocally = nextSkills === null
			? store.resetForWorkspace(workspaceKey)
			: store.setForWorkspace(workspaceKey, nextSkills);
		pushNotice({
			id: "home-quick-skills-saved",
			scope: "chat",
			tone: savedLocally ? "success" : "neutral",
			title: !savedLocally
				? t("home.quickSkillsSessionOnlyNotice", "仅在本次打开期间保留")
				: nextSkills === null
					? t("home.quickSkillsRestoredNotice", "已恢复自动推荐")
					: t("home.quickSkillsUpdatedNotice", "已更新首页常用技能"),
			duration: 2400,
		});
	}, [t, workspaceKey]);

	const handleMoreKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
		if (event.nativeEvent.isComposing) return;
		if (event.key === "Escape" && query) {
			event.preventDefault();
			event.stopPropagation();
			setQuery("");
			setHoverIndex(-1);
			return;
		}
		if (event.target !== moreInputRef.current || popoverSkills.length === 0) return;
		if (event.key === "Enter") {
			event.preventDefault();
			const picked = popoverSkills[hoverIndex >= 0 ? hoverIndex : 0];
			if (picked) pickSkill(picked);
			return;
		}
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			const nextIndex = hoverIndex < 0
				? (event.key === "ArrowDown" ? 0 : popoverSkills.length - 1)
				: (hoverIndex + popoverSkills.length + (event.key === "ArrowUp" ? -1 : 1)) % popoverSkills.length;
			setHoverIndex(nextIndex);
			const node = moreListRef.current?.children[nextIndex];
			if (node instanceof HTMLElement && typeof node.scrollIntoView === "function") {
				node.scrollIntoView({ block: "nearest" });
			}
		}
	};

	// Hide the entire strip only when the workspace has zero available skills.
	// When the user explicitly cleared all 4 home slots, keep the split "更多 | 管理" pill visible.
	if (hasLoaded && skills.length === 0) return null;

	const scopeLabel = !workspace || workspace.isTemp
		? t("workspace.tempWorkspaceLabel", "临时工作区")
		: workspace.name;

	return (
		<>
			<div
				className="inno-skill-bar mt-5 flex w-full flex-none flex-nowrap items-center justify-center gap-2 @max-[640px]/welcome:gap-1.5"
				role="region"
				aria-label={t("home.quickSkills", "常用技能")}
			>
				{!hasLoaded ? (
					Array.from({ length: 4 }, (_, index) => (
						<Skeleton
							key={index}
							className="h-[35px] w-[104px] shrink-0 rounded-full @max-[640px]/welcome:h-8 @max-[500px]/welcome:w-8 [html[data-ui-scale=compact]_&]:h-8"
						/>
					))
				) : (
					<>
						{shownSkills.map((item) => (
							<Tooltip key={item.name} label={item.label} description={item.description || undefined} tier="info">
								<Button
									variant="ghost"
									size="sm"
									shape="pill"
									disabled={disabled}
									aria-label={item.label}
									onClick={() => pickSkill(item)}
									onContextMenu={(event) => {
										if (disabled) return;
										event.preventDefault();
										setMoreOpen(false);
										setManageOpen(true);
									}}
									className="inno-skill-pill group/skill h-[35px] min-h-0 min-w-0 shrink gap-[7px] border border-inno-border bg-inno-surface px-3.5 text-inno-caption font-normal text-inno-text-muted shadow-[0_2px_4px_color-mix(in_srgb,var(--inno-text)_4%,transparent)] enabled:hover:border-[color-mix(in_srgb,var(--inno-accent)_32%,var(--inno-border))] enabled:hover:bg-inno-surface enabled:hover:text-inno-text enabled:hover:shadow-[0_6px_18px_color-mix(in_srgb,var(--inno-text)_8%,transparent)] @max-[640px]/welcome:h-8 @max-[640px]/welcome:px-2.5 @max-[640px]/welcome:text-xs @max-[500px]/welcome:w-8 @max-[500px]/welcome:shrink-0 @max-[500px]/welcome:px-0 [html[data-ui-scale=compact]_&]:h-8"
								>
									<span className="inline-flex shrink-0 transition-transform duration-200 ease-inno-out motion-reduce:transition-none group-hover/skill:-translate-y-px group-hover/skill:scale-105 group-hover/skill:-rotate-6">
										<QuickSkillIcon item={item} size={22} />
									</span>
									<span className="max-w-[160px] truncate leading-[18px] @max-[500px]/welcome:hidden [html[data-ui-scale=compact]_&]:leading-[16px]">
										{item.shortLabel}
									</span>
								</Button>
							</Tooltip>
						))}

						{/* Split "More | Manage" capsule */}
						<div className="inno-skill-pill inno-skill-pill--joint inline-flex h-[35px] shrink-0 items-center rounded-full border border-inno-border bg-inno-surface px-[3px] shadow-[0_2px_4px_color-mix(in_srgb,var(--inno-text)_4%,transparent)] @max-[640px]/welcome:h-8 [html[data-ui-scale=compact]_&]:h-8">
							<Popover
								open={moreOpen}
								onOpenChange={(next) => {
									setMoreOpen(next);
									if (next) {
										setQuery("");
										setHoverIndex(-1);
									}
								}}
							>
								<PopoverTrigger asChild>
									<Button
										variant="ghost"
										size="compact"
										shape="pill"
										disabled={disabled}
										aria-label={t("home.moreSkills", "更多技能")}
										className="h-[27px] min-h-0 gap-1.5 px-2.5 text-inno-caption font-normal text-inno-text enabled:hover:bg-inno-accent-soft enabled:hover:text-inno-accent aria-[expanded=true]:bg-inno-accent-soft aria-[expanded=true]:text-inno-accent @max-[640px]/welcome:h-6 @max-[640px]/welcome:px-2 @max-[640px]/welcome:text-xs @max-[500px]/welcome:w-6 @max-[500px]/welcome:px-0 [html[data-ui-scale=compact]_&]:h-6"
									>
										<LayoutGrid size={14} className="shrink-0 text-inno-text-subtle" aria-hidden="true" />
										<span className="leading-[18px] @max-[500px]/welcome:hidden [html[data-ui-scale=compact]_&]:leading-[16px]">{t("common.more", "更多")}</span>
									</Button>
								</PopoverTrigger>

								<PopoverContent
									align="end"
									side="bottom"
									sideOffset={8}
									onKeyDown={handleMoreKeyDown}
									className="flex max-h-[min(420px,var(--radix-popover-content-available-height,420px))] w-[min(346px,calc(100vw-20px))] flex-col overflow-hidden rounded-2xl p-2 pb-0"
								>
									<div className="relative mb-1.5 flex-none">
										<Search
											size={15}
											className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-inno-text-subtle"
											aria-hidden="true"
										/>
										<Input
											ref={moreInputRef}
											size="sm"
											hasLeadingAdornment
											hasTrailingAdornment={Boolean(query)}
											value={query}
											autoFocus
											autoComplete="off"
											aria-label={t("home.searchSkills")}
											placeholder={t("home.searchSkillsPlaceholder", "搜索技能名称、用途…")}
											onChange={(event) => {
												setQuery(event.target.value);
												setHoverIndex(-1);
												if (moreListRef.current) moreListRef.current.scrollTop = 0;
											}}
											className="h-[34px] rounded-full border-transparent bg-inno-surface-muted pl-8 text-inno-caption focus:border-inno-border-strong focus:bg-inno-surface"
										/>
										{query ? (
											<IconButton
												size="compact"
												shape="pill"
												className="absolute inset-y-0 end-1.5 my-auto text-inno-text-subtle"
												aria-label={t("home.clearSearch")}
												onClick={() => {
													setQuery("");
													setHoverIndex(-1);
													moreInputRef.current?.focus({ preventScroll: true });
												}}
											>
												<X size={13} aria-hidden="true" />
											</IconButton>
										) : null}
									</div>

									<div
										ref={moreListRef}
										onPointerMove={() => {
											if (hoverIndex !== -1) setHoverIndex(-1);
										}}
										className="inno-stable-scroll flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain pb-1"
									>
										{popoverSkills.length > 0 ? (
											popoverSkills.map((item, index) => {
												const isHovered = hoverIndex === index;
												return (
													<MenuOption
														key={item.name}
														onClick={() => pickSkill(item)}
														className={`group/more-item flex min-h-[52px] items-center gap-2.5 rounded-xl px-2 py-1.5 text-start ${
															isHovered ? "bg-inno-surface-muted" : ""
														}`}
													>
														<QuickSkillIcon item={item} size={28} />
														<span className="min-w-0 flex-1">
															<span className="block truncate text-inno-caption font-medium text-inno-text">
																{item.label}
															</span>
															{item.description ? (
																<span className="mt-0.5 block truncate text-xs text-inno-text-subtle">
																	{item.description}
																</span>
															) : null}
														</span>
														<span
															aria-hidden="true"
															className={`grid h-6 w-6 shrink-0 place-items-center rounded-full bg-inno-accent-soft text-inno-accent transition-opacity ${
																isHovered ? "opacity-100" : "opacity-0 group-hover/more-item:opacity-100"
															}`}
														>
															<CornerDownLeft size={13} />
														</span>
													</MenuOption>
												);
											})
										) : (
											<div className="flex flex-col items-center justify-center gap-2 py-7 text-xs text-inno-text-subtle">
												<Search size={20} aria-hidden="true" />
												<span>{t("home.noMatchingSkills")}</span>
												{query ? (
													<Button
														variant="link"
														size="xs"
														onClick={() => {
															setQuery("");
															setHoverIndex(-1);
															moreInputRef.current?.focus({ preventScroll: true });
														}}
													>
														{t("home.clearSearch")}
													</Button>
												) : null}
											</div>
										)}
									</div>

									<div className="flex flex-none items-center justify-between border-t border-inno-border py-1.5">
										<Button
											variant="ghost"
											size="xs"
											shape="pill"
											onClick={() => {
												setMoreOpen(false);
												onOpenSkillsPage();
											}}
											className="gap-1.5 px-2.5 text-inno-text-subtle enabled:hover:text-inno-text"
										>
											<WandSparkles size={13} aria-hidden="true" />
											<span>{t("home.browseSkills")}</span>
											<ArrowUpRight size={12} className="opacity-75" aria-hidden="true" />
										</Button>
										<Button
											variant="ghost"
											size="xs"
											shape="pill"
											onClick={() => {
												setMoreOpen(false);
												setManageOpen(true);
											}}
											className="gap-1.5 px-2.5 text-inno-accent enabled:hover:bg-inno-accent-soft enabled:hover:text-inno-accent"
										>
											<SlidersHorizontal size={13} aria-hidden="true" />
											<span>{t("home.manageQuickSkills", "管理首页技能")}</span>
										</Button>
									</div>
								</PopoverContent>
							</Popover>

							<span aria-hidden="true" className="mx-0.5 h-[13px] w-px shrink-0 bg-inno-border" />

							<IconButton
								variant="ghost"
								size="compact"
								shape="pill"
								disabled={disabled}
								aria-label={t("home.manageQuickSkills", "管理首页技能")}
								title={t("home.manageQuickSkills", "管理首页技能")}
								onClick={() => {
									setMoreOpen(false);
									setManageOpen(true);
								}}
								className="h-[27px] w-[30px] min-h-0 text-inno-text-subtle enabled:hover:bg-inno-accent-soft enabled:hover:text-inno-accent @max-[640px]/welcome:h-6 @max-[640px]/welcome:w-6 [html[data-ui-scale=compact]_&]:h-6 [html[data-ui-scale=compact]_&]:w-[26px]"
							>
								<SlidersHorizontal size={14} aria-hidden="true" />
							</IconButton>
						</div>
					</>
				)}
			</div>

			<HomeQuickSkillsDialog
				open={manageOpen}
				scopeLabel={scopeLabel}
				skills={skills}
				skillByName={skillByName}
				recommendedNames={recommendedNames}
				categories={categories}
				initialShownNames={shownNames}
				initiallyAuto={isAutoMode}
				onClose={() => setManageOpen(false)}
				onSave={handleSaveQuickSkills}
			/>
		</>
	);
}
