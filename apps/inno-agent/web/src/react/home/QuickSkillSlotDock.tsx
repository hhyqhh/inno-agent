import { KeyboardSensor, PointerActivationConstraints, PointerSensor } from "@dnd-kit/dom";
import { DragDropProvider, type DragEndEvent } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import { Plus, RotateCcw, X } from "lucide-react";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { MAX_HOME_QUICK_SKILLS } from "../../stores/home-quick-skills-store.js";
import { SkillGlyph } from "../skills/SkillGlyph.js";
import { Button, IconButton, Tooltip } from "../ui/index.js";
import { resolvePrivateSkillIcon } from "../workspace/private-skill-icons.js";
import type { QuickSkillCatalogItem } from "./useQuickSkillCatalog.js";

const quickSkillDragSensors = [
	PointerSensor.configure({
		activationConstraints: () => [new PointerActivationConstraints.Distance({ value: 6 })],
		activatorElements: (source) => [source.element],
		preventActivation(event) {
			const target = event.target;
			if (!(target instanceof Element)) return true;
			return Boolean(target.closest("[data-no-slot-drag]"));
		},
	}),
	KeyboardSensor,
];

/** Unified icon renderer supporting both global bundled SVGs and workspace private skill art. */
export function QuickSkillIcon({
	item,
	size,
	className = "",
}: {
	item: QuickSkillCatalogItem;
	size: number;
	className?: string;
}) {
	if (item.source === "private") {
		const preset = resolvePrivateSkillIcon(item.privateIcon, item.name);
		return (
			<img
				src={preset.src}
				alt=""
				width={size}
				height={size}
				draggable={false}
				aria-hidden="true"
				className={`shrink-0 object-contain ${className}`}
			/>
		);
	}
	return (
		<span
			className={`inline-flex shrink-0 items-center justify-center ${className}`}
			style={{ width: size, height: size }}
			aria-hidden="true"
		>
			<SkillGlyph name={item.name} category={item.globalCategory} size={size} />
		</span>
	);
}

function SortableQuickSkillTile({
	item,
	index,
	total,
	selected,
	waitingIncoming,
	onSelect,
	onRemove,
	onReorder,
}: {
	item: QuickSkillCatalogItem;
	index: number;
	total: number;
	selected: boolean;
	waitingIncoming: boolean;
	onSelect: (index: number) => void;
	onRemove: (index: number) => void;
	onReorder: (fromIndex: number, toIndex: number) => void;
}) {
	const { t } = useTranslation();
	const { ref, isDragging } = useSortable({
		id: item.name,
		index,
		disabled: total < 2,
	});

	const tileStateClass = isDragging
		? "z-10 cursor-grabbing border-inno-accent/70 shadow-inno-panel ring-1 ring-inno-accent/60"
		: selected
			? "border-inno-accent shadow-[0_0_0_2px_var(--inno-accent),0_5px_12px_color-mix(in_srgb,var(--inno-accent)_16%,transparent)]"
			: waitingIncoming
				? "cursor-pointer border-inno-accent/65 shadow-[0_0_0_1px_color-mix(in_srgb,var(--inno-accent)_55%,transparent),0_4px_10px_color-mix(in_srgb,var(--inno-accent)_12%,transparent)] hover:border-inno-accent hover:shadow-[0_0_0_2px_var(--inno-accent),0_5px_12px_color-mix(in_srgb,var(--inno-accent)_16%,transparent)]"
				: "cursor-grab border-inno-border/75 shadow-[0_2px_4px_color-mix(in_srgb,var(--inno-text)_6%,transparent),0_6px_16px_color-mix(in_srgb,var(--inno-text)_3%,transparent)] hover:border-inno-accent/65 hover:shadow-[0_0_0_1px_color-mix(in_srgb,var(--inno-accent)_48%,transparent),0_4px_10px_color-mix(in_srgb,var(--inno-accent)_10%,transparent)]";

	return (
		<div
			ref={ref}
			className={`group/tile relative h-[96px] min-w-0 select-none rounded-xl border bg-inno-surface transition-[border-color,box-shadow,color] duration-[var(--inno-dur-ui)] ease-inno-out touch-none max-[660px]:h-[84px] ${tileStateClass}`}
		>
			<Tooltip label={item.label} description={item.description || undefined} tier="passive">
				<Button
					variant="ghost"
					size="sm"
					aria-label={t("home.quickSkillSlotAria", {
						index: index + 1,
						name: item.label,
						defaultValue: `第 ${index + 1} 位 ${item.label}，点击替换或使用左右键移动`,
					})}
					aria-pressed={selected}
					onClick={() => onSelect(index)}
					onKeyDown={(event) => {
						if (event.key === "Backspace" || event.key === "Delete") {
							event.preventDefault();
							onRemove(index);
						} else if (event.key === "ArrowLeft" && index > 0) {
							event.preventDefault();
							onReorder(index, index - 1);
						} else if (event.key === "ArrowRight" && index < total - 1) {
							event.preventDefault();
							onReorder(index, index + 1);
						}
					}}
					className={`h-full w-full flex-col gap-[7px] rounded-xl px-2 pt-1.5 pb-1 enabled:hover:bg-transparent max-[660px]:gap-1 max-[660px]:px-1.5 ${
						selected ? "text-inno-accent enabled:hover:text-inno-accent" : "text-inno-text"
					}`}
				>
					<span className="inline-flex transition-transform duration-200 ease-inno-out motion-reduce:transition-none group-hover/tile:-translate-y-0.5">
						<QuickSkillIcon
							item={item}
							size={40}
							className="drop-shadow-[0_3px_4px_color-mix(in_srgb,var(--inno-text)_10%,transparent)] max-[660px]:h-8 max-[660px]:w-8"
						/>
					</span>
					<span className="block max-w-full truncate text-inno-caption font-medium max-[660px]:text-xs">
						{item.shortLabel}
					</span>
				</Button>
			</Tooltip>

			<div data-no-slot-drag="" className="absolute top-[5px] right-[5px] max-[660px]:top-0.5 max-[660px]:right-0.5">
				<IconButton
					variant="danger"
					size="compact"
					shape="pill"
					aria-label={t("home.removeQuickSkillAria", {
						name: item.label,
						defaultValue: `移除 ${item.label}`,
					})}
					title={t("home.removeFromHome", "移出首页")}
					onClick={(event) => {
						event.stopPropagation();
						onRemove(index);
					}}
					className="h-[21px] w-[21px] min-h-0 text-inno-text-subtle"
				>
					<X size={13} aria-hidden="true" />
				</IconButton>
			</div>
		</div>
	);
}

export interface QuickSkillSlotDockProps {
	draft: string[];
	skillByName: Map<string, QuickSkillCatalogItem>;
	targetSlot: number | null;
	incomingName: string;
	restoreDisabled: boolean;
	onSelectFilledSlot: (index: number) => void;
	onSelectEmptySlot: (index: number) => void;
	onRemoveSlot: (index: number) => void;
	onReorderSlot: (fromIndex: number, toIndex: number) => void;
	onClearSelection: () => void;
	onRestoreRecommended: () => void;
}

/** 4-slot sortable dock displayed at the top of the home quick-skills manager dialog. */
export function QuickSkillSlotDock({
	draft,
	skillByName,
	targetSlot,
	incomingName,
	restoreDisabled,
	onSelectFilledSlot,
	onSelectEmptySlot,
	onRemoveSlot,
	onReorderSlot,
	onClearSelection,
	onRestoreRecommended,
}: QuickSkillSlotDockProps) {
	const { t } = useTranslation();

	const handleDragEnd = useCallback(({ operation: { source }, canceled }: DragEndEvent) => {
		if (canceled || !isSortable(source) || source.index === source.initialIndex) return;
		onReorderSlot(source.initialIndex, source.index);
	}, [onReorderSlot]);

	const focusedSlotSkill = targetSlot !== null && targetSlot < draft.length
		? skillByName.get(draft[targetSlot])
		: undefined;
	const incomingSkill = incomingName ? skillByName.get(incomingName) : undefined;

	return (
		<section className="mx-[26px] flex-none rounded-2xl bg-[image:var(--inno-quick-skills-dock-bg)] px-4 pt-3.5 pb-4 max-[660px]:mx-4 max-[660px]:p-3">
			<div className="mb-3 flex h-6 items-center justify-between gap-3">
				<div className="flex min-w-0 items-center gap-3.5 whitespace-nowrap" aria-live="polite">
					{incomingSkill ? (
						<>
							<strong className="truncate text-sm font-semibold text-inno-text">
								{t("home.quickSkillsPickReplaceSlot", "选择要替换的位置")}
							</strong>
							<span className="truncate text-xs text-inno-text-subtle max-[660px]:hidden">
								{t("home.quickSkillsSwapInHint", {
									name: incomingSkill.shortLabel,
									defaultValue: `换入「${incomingSkill.shortLabel}」`,
								})}
							</span>
						</>
					) : focusedSlotSkill ? (
						<>
							<strong className="truncate text-sm font-semibold text-inno-text">
								{t("home.quickSkillsReplacingSlot", {
									name: focusedSlotSkill.shortLabel,
									defaultValue: `替换「${focusedSlotSkill.shortLabel}」`,
								})}
							</strong>
							<span className="truncate text-xs text-inno-text-subtle max-[660px]:hidden">
								{t("home.quickSkillsPickBelowHint", "从下方选择技能")}
							</span>
						</>
					) : (
						<>
							<strong className="truncate text-sm font-semibold text-inno-text">
								{t("home.quickSkillsShownCountLabel", "首页展示")}
								<span className="ml-1.5 text-xs font-medium text-inno-accent tabular-nums">
									{draft.length} / {MAX_HOME_QUICK_SKILLS}
								</span>
							</strong>
							<span className="truncate text-xs text-inno-text-subtle max-[660px]:hidden">
								{t("home.quickSkillsDockHint", "拖动排序，点击替换")}
							</span>
						</>
					)}
				</div>

				{incomingName || targetSlot !== null ? (
					<Button
						variant="ghost"
						size="compact"
						shape="pill"
						onClick={onClearSelection}
						className="shrink-0 px-2.5 text-inno-text-subtle enabled:hover:bg-inno-surface/70 enabled:hover:text-inno-accent"
					>
						{t("home.cancelSelection", "取消选择")}
					</Button>
				) : (
					<Button
						variant="ghost"
						size="compact"
						shape="pill"
						disabled={restoreDisabled}
						onClick={onRestoreRecommended}
						className="shrink-0 px-2.5 text-inno-text-subtle enabled:hover:bg-inno-surface/70 enabled:hover:text-inno-accent"
					>
						<RotateCcw size={13} aria-hidden="true" />
						<span>{t("home.restoreRecommended", "恢复推荐")}</span>
					</Button>
				)}
			</div>

			<DragDropProvider sensors={quickSkillDragSensors} onDragEnd={handleDragEnd}>
				<div className="grid grid-cols-4 gap-[11px] max-[660px]:gap-[7px]">
					{Array.from({ length: MAX_HOME_QUICK_SKILLS }, (_, index) => {
						const skillName = draft[index];
						const item = skillName ? skillByName.get(skillName) : undefined;
						if (item) {
							return (
								<SortableQuickSkillTile
									key={item.name}
									item={item}
									index={index}
									total={draft.length}
									selected={targetSlot === index}
									waitingIncoming={Boolean(incomingName)}
									onSelect={onSelectFilledSlot}
									onRemove={onRemoveSlot}
									onReorder={onReorderSlot}
								/>
							);
						}
						const isSelectedEmpty = targetSlot === index;
						return (
							<Button
								key={`empty-${index}`}
								variant="ghost"
								size="sm"
								aria-pressed={isSelectedEmpty}
								onClick={() => onSelectEmptySlot(index)}
								className={`h-[96px] w-full flex-col gap-1.5 rounded-xl border border-dashed px-2 font-normal max-[660px]:h-[84px] max-[660px]:text-xs ${
									isSelectedEmpty
										? "border-inno-accent bg-inno-surface text-inno-accent shadow-[0_0_0_1px_var(--inno-accent)] enabled:hover:bg-inno-surface enabled:hover:text-inno-accent"
										: "border-inno-border-strong bg-transparent text-inno-text-subtle enabled:hover:border-inno-accent enabled:hover:bg-inno-surface enabled:hover:text-inno-accent"
								}`}
							>
								<Plus size={22} aria-hidden="true" />
								<span className="truncate text-inno-caption max-[660px]:text-xs">
									{t("home.addSkill", "添加技能")}
								</span>
							</Button>
						);
					})}
				</div>
			</DragDropProvider>
		</section>
	);
}
