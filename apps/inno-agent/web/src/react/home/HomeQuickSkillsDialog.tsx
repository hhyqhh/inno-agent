import {
	ArrowRightLeft,
	Check,
	Folder,
	Info,
	Plus,
	Search,
	X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { MAX_HOME_QUICK_SKILLS } from "../../stores/home-quick-skills-store.js";
import { Button, ConfirmCard, Dialog, filterPillClass, IconButton, Input, Tooltip } from "../ui/index.js";
import { QuickSkillIcon, QuickSkillSlotDock } from "./QuickSkillSlotDock.js";
import {
	QUICK_SKILL_ALL_CATEGORY,
	type QuickSkillCatalogItem,
	type QuickSkillCategoryTab,
} from "./useQuickSkillCatalog.js";

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((value, index) => value === b[index]);
}

export interface HomeQuickSkillsDialogProps {
	open: boolean;
	scopeLabel: string;
	skills: QuickSkillCatalogItem[];
	skillByName: Map<string, QuickSkillCatalogItem>;
	recommendedNames: string[];
	categories: QuickSkillCategoryTab[];
	initialShownNames: string[];
	initiallyAuto: boolean;
	onClose: () => void;
	onSave: (skills: string[] | null) => void;
}

export function HomeQuickSkillsDialog({
	open,
	scopeLabel,
	skills,
	skillByName,
	recommendedNames,
	categories,
	initialShownNames,
	initiallyAuto,
	onClose,
	onSave,
}: HomeQuickSkillsDialogProps) {
	if (!open) return null;
	return (
		<HomeQuickSkillsDialogInner
			scopeLabel={scopeLabel}
			skills={skills}
			skillByName={skillByName}
			recommendedNames={recommendedNames}
			categories={categories}
			initialShownNames={initialShownNames}
			initiallyAuto={initiallyAuto}
			onClose={onClose}
			onSave={onSave}
		/>
	);
}

function HomeQuickSkillsDialogInner({
	scopeLabel,
	skills,
	skillByName,
	recommendedNames,
	categories,
	initialShownNames,
	initiallyAuto,
	onClose,
	onSave,
}: Omit<HomeQuickSkillsDialogProps, "open">) {
	const { t } = useTranslation();
	const [draft, setDraft] = useState<string[]>(() => initialShownNames.slice(0, MAX_HOME_QUICK_SKILLS));
	const [usingAuto, setUsingAuto] = useState<boolean>(initiallyAuto);
	const [query, setQuery] = useState("");
	const [category, setCategory] = useState<string>(QUICK_SKILL_ALL_CATEGORY);
	const [targetSlot, setTargetSlot] = useState<number | null>(null);
	const [incomingName, setIncomingName] = useState<string>("");
	const [hoverIndex, setHoverIndex] = useState<number>(-1);
	const [confirmOpen, setConfirmOpen] = useState(false);

	const searchInputRef = useRef<HTMLInputElement | null>(null);
	const resultsRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		if (category !== QUICK_SKILL_ALL_CATEGORY && !categories.some((cat) => cat.id === category)) {
			setCategory(QUICK_SKILL_ALL_CATEGORY);
		}
	}, [categories, category]);

	const dirty = !arraysEqual(draft, initialShownNames) || (usingAuto && !initiallyAuto);

	const normalizedQuery = query.trim().toLowerCase();
	const matches = useMemo(() => {
		return skills.filter((item) => {
			if (category !== QUICK_SKILL_ALL_CATEGORY && item.category !== category) return false;
			if (!normalizedQuery) return true;
			return `${item.name} ${item.label} ${item.description} ${item.categoryLabel}`
				.toLowerCase()
				.includes(normalizedQuery);
		});
	}, [category, normalizedQuery, skills]);

	const clearSelection = useCallback(() => {
		setTargetSlot(null);
		setIncomingName("");
		setConfirmOpen(false);
	}, []);

	const updateDraft = useCallback((next: string[]) => {
		setDraft(next.slice(0, MAX_HOME_QUICK_SKILLS));
		setUsingAuto(false);
		setTargetSlot(null);
		setIncomingName("");
		setConfirmOpen(false);
	}, []);

	const handleRemoveSlot = useCallback((index: number) => {
		updateDraft(draft.filter((_, i) => i !== index));
	}, [draft, updateDraft]);

	const handleReplaceSlot = useCallback((index: number, skillName: string) => {
		const next = draft.slice();
		if (index >= next.length) {
			if (next.length < MAX_HOME_QUICK_SKILLS) next.push(skillName);
		} else {
			next[index] = skillName;
		}
		updateDraft(next);
	}, [draft, updateDraft]);

	const handleReorderSlot = useCallback((fromIndex: number, toIndex: number) => {
		if (toIndex < 0 || toIndex >= draft.length || fromIndex === toIndex) return;
		const next = draft.slice();
		const [moved] = next.splice(fromIndex, 1);
		next.splice(toIndex, 0, moved);
		updateDraft(next);
	}, [draft, updateDraft]);

	const handleSelectFilledSlot = useCallback((index: number) => {
		if (incomingName) {
			handleReplaceSlot(index, incomingName);
			return;
		}
		setTargetSlot((curr) => (curr === index ? null : index));
	}, [handleReplaceSlot, incomingName]);

	const handleSelectEmptySlot = useCallback((index: number) => {
		if (incomingName) {
			handleReplaceSlot(draft.length, incomingName);
			return;
		}
		setTargetSlot((curr) => (curr === index ? null : index));
		searchInputRef.current?.focus({ preventScroll: true });
	}, [draft.length, handleReplaceSlot, incomingName]);

	const handleSelectCatalogSkill = useCallback((item: QuickSkillCatalogItem) => {
		const existingIndex = draft.indexOf(item.name);
		if (existingIndex !== -1) {
			if (targetSlot !== null && targetSlot < draft.length && existingIndex !== targetSlot) {
				const next = draft.slice();
				[next[targetSlot], next[existingIndex]] = [next[existingIndex], next[targetSlot]];
				updateDraft(next);
			} else {
				handleRemoveSlot(existingIndex);
			}
			return;
		}
		if (targetSlot !== null) {
			handleReplaceSlot(Math.min(targetSlot, draft.length), item.name);
			return;
		}
		if (draft.length < MAX_HOME_QUICK_SKILLS) {
			updateDraft([...draft, item.name]);
			return;
		}
		setIncomingName((curr) => (curr === item.name ? "" : item.name));
	}, [draft, handleRemoveSlot, handleReplaceSlot, targetSlot, updateDraft]);

	const handleRestoreRecommended = useCallback(() => {
		setDraft(recommendedNames.slice(0, MAX_HOME_QUICK_SKILLS));
		setUsingAuto(true);
		clearSelection();
	}, [clearSelection, recommendedNames]);

	const handleSave = useCallback(() => {
		onSave(usingAuto ? null : draft);
		onClose();
	}, [draft, onClose, onSave, usingAuto]);

	const handleRequestClose = useCallback(() => {
		if (dirty) {
			setConfirmOpen(true);
			return;
		}
		onClose();
	}, [dirty, onClose]);

	const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
		if (event.nativeEvent.isComposing) return;
		if (event.key === "Escape") {
			if (confirmOpen) {
				event.preventDefault();
				event.stopPropagation();
				setConfirmOpen(false);
				return;
			}
			if (incomingName || targetSlot !== null) {
				event.preventDefault();
				event.stopPropagation();
				clearSelection();
				return;
			}
			if (query) {
				event.preventDefault();
				event.stopPropagation();
				setQuery("");
				setHoverIndex(-1);
				return;
			}
			return;
		}

		if (event.target !== searchInputRef.current || matches.length === 0) return;
		if (event.key === "Enter") {
			event.preventDefault();
			const picked = matches[hoverIndex >= 0 ? hoverIndex : 0];
			if (picked) handleSelectCatalogSkill(picked);
			return;
		}
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			const nextIndex = hoverIndex < 0
				? (event.key === "ArrowDown" ? 0 : matches.length - 1)
				: (hoverIndex + matches.length + (event.key === "ArrowUp" ? -1 : 1)) % matches.length;
			setHoverIndex(nextIndex);
			const node = resultsRef.current?.children[nextIndex];
			if (node instanceof HTMLElement && typeof node.scrollIntoView === "function") {
				node.scrollIntoView({ block: "nearest" });
			}
		}
	};

	const hasActiveFilters = Boolean(query) || category !== QUICK_SKILL_ALL_CATEGORY;

	return (
		<Dialog
			label={t("home.manageQuickSkills", "管理首页技能")}
			onClose={handleRequestClose}
			className="flex h-[min(660px,94dvh)] w-[min(756px,96vw)] flex-col overflow-hidden rounded-2xl border border-inno-border bg-inno-bg p-0 text-inno-text shadow-inno-panel"
		>
			<div
				className="relative flex h-full min-h-0 flex-col max-[530px]:overflow-y-auto"
				onKeyDown={handleKeyDown}
			>
				<header className="flex h-[64px] flex-none items-center gap-3.5 px-[26px] max-[660px]:h-[54px] max-[660px]:px-4">
					<h2 className="shrink-0 text-lg font-semibold text-inno-text">
						{t("home.quickSkillsTitle", "首页常用技能")}
					</h2>
					<span className="flex max-w-[44%] min-w-0 items-center gap-1.5 text-inno-caption text-inno-text-subtle">
						<Folder size={14} className="shrink-0" aria-hidden="true" />
						<span className="truncate">{scopeLabel}</span>
					</span>
					<IconButton
						size="sm"
						shape="pill"
						aria-label={t("common.close")}
						onClick={handleRequestClose}
						className="-mr-1.5 ml-auto text-inno-text-subtle"
					>
						<X size={18} aria-hidden="true" />
					</IconButton>
				</header>

				<QuickSkillSlotDock
					draft={draft}
					skillByName={skillByName}
					targetSlot={targetSlot}
					incomingName={incomingName}
					restoreDisabled={usingAuto && arraysEqual(draft, recommendedNames)}
					onSelectFilledSlot={handleSelectFilledSlot}
					onSelectEmptySlot={handleSelectEmptySlot}
					onRemoveSlot={handleRemoveSlot}
					onReorderSlot={handleReorderSlot}
					onClearSelection={clearSelection}
					onRestoreRecommended={handleRestoreRecommended}
				/>

				<div className="mx-[26px] mt-5 mb-2 flex flex-none items-center justify-between gap-2 max-[660px]:mx-4 max-[660px]:mt-3">
					<h3 className="whitespace-nowrap text-base font-semibold text-inno-text max-[660px]:text-sm">
						{t("home.availableSkills", "可用技能")}
						<span className="ml-1.5 text-inno-caption font-normal text-inno-text-subtle tabular-nums">
							{skills.length}
						</span>
					</h3>

					<div className="relative w-[min(232px,58%)] flex-none">
						<Search
							size={15}
							className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-inno-text-subtle"
							aria-hidden="true"
						/>
						<Input
							ref={searchInputRef}
							size="sm"
							hasLeadingAdornment
							hasTrailingAdornment={Boolean(query)}
							autoComplete="off"
							data-autofocus=""
							value={query}
							aria-label={t("home.searchAvailableSkills", "搜索可用技能")}
							placeholder={t("home.searchSkillsPlaceholder", "搜索技能名称、用途…")}
							onChange={(event) => {
								setQuery(event.target.value);
								setHoverIndex(-1);
								if (resultsRef.current?.parentElement) {
									resultsRef.current.parentElement.scrollTop = 0;
								}
							}}
							className="h-[34px] rounded-full border-transparent bg-inno-surface-muted pl-8 text-inno-caption focus:border-inno-border-strong focus:bg-inno-surface"
						/>
						{query ? (
							<IconButton
								size="compact"
								shape="pill"
								aria-label={t("home.clearSearch")}
								onClick={() => {
									setQuery("");
									setHoverIndex(-1);
									searchInputRef.current?.focus({ preventScroll: true });
								}}
								className="absolute inset-y-0 end-1.5 my-auto text-inno-text-subtle"
							>
								<X size={13} aria-hidden="true" />
							</IconButton>
						) : null}
					</div>
				</div>

				<div
					className="mx-[26px] mb-2 flex flex-none items-center gap-1 overflow-x-auto [scrollbar-width:none] max-[660px]:mx-4"
					role="group"
					aria-label={t("home.skillCategoriesAria", "技能分类筛选")}
				>
					{categories.map((cat) => {
						const active = category === cat.id;
						return (
							<Button
								key={cat.id}
								variant="ghost"
								size="xs"
								shape="pill"
								aria-pressed={active}
								onClick={() => {
									setCategory(cat.id);
									setHoverIndex(-1);
									if (resultsRef.current?.parentElement) {
										resultsRef.current.parentElement.scrollTop = 0;
									}
								}}
								className={`h-[29px] min-h-0 flex-none px-[11px] text-inno-caption ${filterPillClass(active)}`}
							>
								{cat.label}
							</Button>
						);
					})}
				</div>

				<div className="inno-stable-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-2.5 max-[660px]:px-2">
					<div
						ref={resultsRef}
						onPointerMove={() => {
							if (hoverIndex !== -1) setHoverIndex(-1);
						}}
						className="grid grid-cols-2 content-start gap-x-3 gap-y-0.5 max-[660px]:grid-cols-1"
					>
						{matches.length > 0 ? (
							matches.map((item, index) => {
								const inDraft = draft.includes(item.name);
								const isSwap = inDraft && targetSlot !== null && targetSlot < draft.length && draft[targetSlot] !== item.name;
								const isIncoming = incomingName === item.name;
								const isReplaceTarget = !inDraft && targetSlot !== null && targetSlot < draft.length;
								const isHovered = hoverIndex === index;

								const actionLabel = isSwap
									? t("home.swapSkillPosition", "交换位置")
									: inDraft
										? t("home.removeFromHome", "从首页移除")
										: isIncoming
											? t("home.cancelReplace", "取消替换")
											: isReplaceTarget
												? t("home.replaceSkill", "替换")
												: t("home.addToHome", "添加到首页");

								const SignIcon = isSwap || isIncoming || isReplaceTarget
									? ArrowRightLeft
									: inDraft
										? Check
										: Plus;

								return (
									<Tooltip
										key={item.name}
										label={item.label}
										description={item.description || undefined}
										tier="passive"
									>
										<Button
											variant="ghost"
											size="md"
											aria-label={`${actionLabel} ${item.label}`}
											data-picked={inDraft ? "true" : undefined}
											data-replace={isIncoming ? "true" : undefined}
											onClick={() => handleSelectCatalogSkill(item)}
											className={`group/item h-[64px] w-full justify-start gap-3 rounded-xl px-2.5 text-start font-normal ${
												isIncoming
													? "bg-inno-accent-soft enabled:hover:bg-inno-accent-soft"
													: isHovered
														? "bg-inno-surface-muted"
														: "enabled:hover:bg-inno-surface-muted"
											}`}
										>
											<QuickSkillIcon item={item} size={32} />
											<span className="min-w-0 flex-1">
												<span className="block truncate text-sm font-medium text-inno-text">
													{item.label}
												</span>
												<span className="mt-0.5 block truncate text-xs text-inno-text-subtle">
													{item.description || item.name}
												</span>
											</span>
											<span
												aria-hidden="true"
												className={`grid h-[23px] w-[23px] shrink-0 place-items-center rounded-full border transition-colors ${
													isIncoming
														? "border-transparent bg-inno-accent text-inno-primary-fg"
														: inDraft || isHovered
															? "border-transparent bg-inno-accent-soft text-inno-accent"
															: "border-inno-border text-inno-text-subtle group-hover/item:border-transparent group-hover/item:bg-inno-accent-soft group-hover/item:text-inno-accent"
												}`}
											>
												<SignIcon size={14} />
											</span>
										</Button>
									</Tooltip>
								);
							})
						) : (
							<div className="col-span-full flex flex-col items-center justify-center gap-2.5 py-9 text-sm text-inno-text-subtle">
								<Search size={24} aria-hidden="true" />
								<span>
									{hasActiveFilters
										? t("home.noMatchingSkills", "没有匹配的技能")
										: t("home.noAvailableWorkspaceSkills", "当前工作区暂无可用技能")}
								</span>
								{hasActiveFilters ? (
									<Button
										variant="link"
										size="sm"
										onClick={() => {
											setQuery("");
											setCategory(QUICK_SKILL_ALL_CATEGORY);
											setHoverIndex(-1);
										}}
									>
										{t("home.clearFilters", "清空筛选")}
									</Button>
								) : null}
							</div>
						)}
					</div>
				</div>

				<footer className="flex flex-none items-center justify-end gap-2.5 border-t border-inno-border bg-inno-bg px-[26px] py-3.5 max-[660px]:px-4 max-[530px]:sticky max-[530px]:bottom-0">
					<span className="mr-auto flex items-center gap-1.5 text-xs text-inno-text-subtle max-[660px]:hidden">
						<Info size={14} className="shrink-0" aria-hidden="true" />
						<span>{t("home.quickSkillsRemoveHint", "移出首页后，仍可在「更多」中使用")}</span>
					</span>
					<Button variant="ghost" size="sm" shape="pill" onClick={handleRequestClose} className="px-4">
						{t("common.cancel", "取消")}
					</Button>
					<Button variant="primary" size="sm" shape="pill" onClick={handleSave} className="min-w-[82px] px-4">
						{t("common.save", "保存")}
					</Button>
				</footer>

				{confirmOpen ? (
					<div className="absolute inset-0 z-20 grid place-items-center bg-black/25 p-4 backdrop-blur-[3px]">
						<ConfirmCard
							role="alertdialog"
							ariaModal
							title={t("home.unsavedQuickSkillsTitle", "保存对首页的更改？")}
							description={t("home.unsavedQuickSkillsDesc", {
								scope: scopeLabel,
								defaultValue: `更改只影响「${scopeLabel}」的常用技能。`,
							})}
							className="w-[min(420px,92%)]"
							actions={(
								<>
									<Button variant="ghost" size="sm" shape="pill" onClick={() => setConfirmOpen(false)}>
										{t("home.continueEditing", "继续编辑")}
									</Button>
									<Button variant="secondary" size="sm" shape="pill" onClick={onClose}>
										{t("home.discardChanges", "放弃更改")}
									</Button>
									<Button variant="primary" size="sm" shape="pill" onClick={handleSave}>
										{t("common.save", "保存")}
									</Button>
								</>
							)}
						/>
					</div>
				) : null}
			</div>
		</Dialog>
	);
}
