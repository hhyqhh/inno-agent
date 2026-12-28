import { DragDropProvider, type DragEndEvent } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import { ArrowDown, ArrowLeft, ArrowUp, FolderPlus, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ShortcutKey } from "../../stores/home-shortcuts-store.js";
import { Button, Tooltip } from "../ui/index.js";
import { PanelDragHandle, panelDragSensors } from "../ui/PanelDrag.js";
import { type ShortcutCatalogItem, ShortcutShelf, ShortcutTurners } from "./ShortcutShelf.js";

export interface HomeShortcutsOrganizerProps {
	items: ShortcutCatalogItem[];
	previewPage: number;
	disabled?: boolean;
	onPreviewPageChange: (page: number) => void;
	onTurnPreviewPage: (delta: number) => void;
	onReorder: (key: ShortcutKey, toIndex: number) => void;
	onRemove: (item: ShortcutCatalogItem, index: number) => void;
	onEditItem?: (item: ShortcutCatalogItem) => void;
	onCreateWorkspace: () => void;
	onOpenLibrary: () => void;
	onBack: () => void;
}

function SortableOrganizerRow({
	item,
	index,
	total,
	disabled,
	canEdit,
	onMove,
	onPreviewItem,
	onEdit,
	onRemove,
}: {
	item: ShortcutCatalogItem;
	index: number;
	total: number;
	disabled: boolean;
	canEdit: boolean;
	onMove: (key: ShortcutKey, toIndex: number) => void;
	onPreviewItem: (pageIndex: number) => void;
	onEdit?: (item: ShortcutCatalogItem) => void;
	onRemove: (item: ShortcutCatalogItem, index: number) => void;
}) {
	const { t } = useTranslation();
	const { ref, handleRef, isDragging } = useSortable({
		id: item.key,
		index,
		disabled,
		data: { wholeCard: !disabled },
	});

	return (
		<div
			ref={ref}
			onKeyDown={(event) => {
				if (disabled) return;
				if (event.key === "ArrowUp" && index > 0) {
					event.preventDefault();
					onMove(item.key, index - 1);
				} else if (event.key === "ArrowDown" && index < total - 1) {
					event.preventDefault();
					onMove(item.key, index + 1);
				}
			}}
			className={`flex min-h-[68px] min-w-0 items-center gap-[7px] rounded-[14px] border bg-inno-surface p-2.5 shadow-[0_1px_4px_rgba(82,103,141,0.04)] transition-[border-color,opacity,box-shadow] max-[890px]:px-[5px] ${
				isDragging
					? "z-10 border-inno-accent opacity-55 shadow-inno-panel"
					: "border-inno-border hover:border-[color-mix(in_srgb,var(--inno-accent)_22%,var(--inno-border))]"
			}`}
		>
			<div className="shrink-0">
				<PanelDragHandle
					ref={handleRef}
					label={t("home.moveCardAria", { label: item.label, defaultValue: `移动 ${item.label}` })}
					className="h-8 w-[21px] text-inno-text-subtle opacity-70 hover:opacity-100"
				/>
			</div>

			<button
				type="button"
				onClick={() => onPreviewItem(Math.floor(index / 3))}
				title={t("home.previewCardAria", { label: item.label, defaultValue: `在预览中查看 ${item.label}` })}
				className="flex min-w-0 flex-1 cursor-pointer items-center gap-[13px] border-0 bg-transparent text-start max-[890px]:gap-[7px]"
			>
				<span className="flex h-9 w-[38px] shrink-0 items-center justify-center max-[540px]:w-[31px]">
					{item.renderIcon("list")}
				</span>
				<span className="grid min-w-0 gap-0.5">
					<strong className="truncate text-sm font-medium text-inno-text">{item.label}</strong>
					<small className="truncate text-xs font-normal text-inno-text-subtle">{item.kindLabel}</small>
				</span>
			</button>

			<div className="flex shrink-0 items-center gap-0.5 max-[890px]:gap-0" data-no-panel-drag="">
				<Tooltip label={t("home.moveUp", "上移")}>
					<button
						type="button"
						disabled={disabled || index === 0}
						aria-label={t("home.moveCardUpAria", { label: item.label, defaultValue: `上移 ${item.label}` })}
						onClick={() => onMove(item.key, index - 1)}
						className="inline-flex h-[29px] w-[29px] cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-inno-text-subtle transition-colors enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text disabled:cursor-default disabled:opacity-30 max-[890px]:w-[23px]"
					>
						<ArrowUp size={15} aria-hidden="true" />
					</button>
				</Tooltip>
				<Tooltip label={t("home.moveDown", "下移")}>
					<button
						type="button"
						disabled={disabled || index === total - 1}
						aria-label={t("home.moveCardDownAria", { label: item.label, defaultValue: `下移 ${item.label}` })}
						onClick={() => onMove(item.key, index + 1)}
						className="inline-flex h-[29px] w-[29px] cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-inno-text-subtle transition-colors enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text disabled:cursor-default disabled:opacity-30 max-[890px]:w-[23px]"
					>
						<ArrowDown size={15} aria-hidden="true" />
					</button>
				</Tooltip>
				{canEdit && onEdit ? (
					<Tooltip label={t("home.editCard", "编辑")}>
						<button
							type="button"
							disabled={disabled}
							aria-label={t("home.editCardAria", { label: item.label, defaultValue: `编辑 ${item.label}` })}
							onClick={() => onEdit(item)}
							className="inline-flex h-[29px] w-[29px] cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-inno-text-subtle transition-colors enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text disabled:cursor-default disabled:opacity-30 max-[890px]:w-[23px]"
						>
							<Pencil size={14} aria-hidden="true" />
						</button>
					</Tooltip>
				) : null}
				<Tooltip label={t("home.removeFromShelf", "从快捷区移除")}>
					<button
						type="button"
						disabled={disabled}
						aria-label={t("home.removeCardAria", { label: item.label, defaultValue: `移除 ${item.label}` })}
						onClick={() => onRemove(item, index)}
						className="ml-1 inline-flex h-[29px] w-[29px] cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-inno-text-subtle transition-colors enabled:hover:bg-inno-danger-bg enabled:hover:text-inno-danger disabled:cursor-default disabled:opacity-30 max-[890px]:w-[23px]"
					>
						<Trash2 size={15} aria-hidden="true" />
					</button>
				</Tooltip>
			</div>
		</div>
	);
}

export function HomeShortcutsOrganizer({
	items,
	previewPage,
	disabled = false,
	onPreviewPageChange,
	onTurnPreviewPage,
	onReorder,
	onRemove,
	onEditItem,
	onCreateWorkspace,
	onOpenLibrary,
	onBack,
}: HomeShortcutsOrganizerProps) {
	const { t } = useTranslation();
	const [sortingActive, setSortingActive] = useState(false);

	const totalPages = Math.max(1, Math.ceil((items.length + 1) / 3));
	const safePreviewPage = Math.min(totalPages - 1, Math.max(0, previewPage));

	const handleDragEnd = ({ operation: { source }, canceled }: DragEndEvent) => {
		setSortingActive(false);
		if (canceled || !isSortable(source) || source.index === source.initialIndex) return;
		onReorder(String(source.id) as ShortcutKey, source.index);
	};

	return (
		<div className="relative mx-auto w-[min(856px,100%-32px)] pt-[clamp(26px,6vh,68px)] pb-10 max-[890px]:w-[calc(100%-16px)] max-[740px]:pt-[18px]">
			<button
				type="button"
				onClick={onBack}
				className="inline-flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-inno-caption text-inno-text-subtle transition-colors hover:text-inno-accent"
			>
				<ArrowLeft size={16} aria-hidden="true" />
				<span>{t("home.backToHome", "返回首页")}</span>
			</button>

			<div className="mt-[25px] mb-[33px] flex flex-wrap items-center justify-between gap-3 max-[740px]:mt-3.5 max-[740px]:mb-5">
				<h1 className="text-2xl font-semibold tracking-tight text-inno-text max-[740px]:text-xl">
					{t("home.organizerTitle", "快捷区管理")}
				</h1>
				<div className="flex items-center gap-2.5 max-[540px]:gap-1.5">
					<Button
						type="button"
						variant="secondary"
						size="md"
						shape="pill"
						disabled={disabled}
						onClick={onCreateWorkspace}
					>
						<FolderPlus size={16} aria-hidden="true" />
						<span>{t("home.newWorkspace")}</span>
					</Button>
					<Button
						type="button"
						variant="primary"
						size="md"
						shape="pill"
						disabled={disabled}
						onClick={onOpenLibrary}
					>
						<Plus size={16} aria-hidden="true" />
						<span>{t("home.addCard")}</span>
					</Button>
				</div>
			</div>

			<div className="grid grid-cols-[minmax(0,1.44fr)_minmax(0,1fr)] items-start gap-9 max-[890px]:grid-cols-[1.3fr_1fr] max-[890px]:gap-5 max-[740px]:flex max-[740px]:flex-col">
				<div className="min-w-0 max-[740px]:w-full">
					<div className="mb-2.5 flex h-[30px] items-center justify-between">
						<h2 className="flex items-center text-base font-semibold text-inno-text">
							<span>{t("home.myCards", "我的卡片")}</span>
							<small className="ml-1.5 rounded-lg bg-inno-surface-muted px-[7px] py-0.5 text-xs font-medium text-inno-text-subtle">
								{items.length}
							</small>
						</h2>
						<span className="text-xs text-inno-text-subtle">
							{t("home.dragToReorderHint", "拖动调整顺序")}
						</span>
					</div>

					<DragDropProvider
						sensors={panelDragSensors}
						onDragStart={() => setSortingActive(true)}
						onDragEnd={handleDragEnd}
					>
						<div className="grid gap-[9px]">
							{items.map((item, index) => (
								<SortableOrganizerRow
									key={item.key}
									item={item}
									index={index}
									total={items.length}
									disabled={disabled || items.length < 2}
									canEdit={item.kind === "workspace" || (item.kind === "reminder" && item.key !== "reminders")}
									onMove={onReorder}
									onPreviewItem={onPreviewPageChange}
									onEdit={onEditItem}
									onRemove={onRemove}
								/>
							))}
							<button
								type="button"
								disabled={disabled}
								onClick={onOpenLibrary}
								aria-label={t("home.addMoreCardsAria", "再添加卡片")}
								className="flex h-[51px] cursor-pointer items-center justify-center gap-1.5 rounded-[14px] border border-dashed border-inno-border bg-transparent text-inno-caption text-inno-text-subtle transition-colors hover:border-inno-accent hover:bg-inno-surface-muted hover:text-inno-accent disabled:cursor-not-allowed disabled:opacity-55"
							>
								<Plus size={16} aria-hidden="true" />
								<span>{t("home.addCard")}</span>
							</button>
						</div>
					</DragDropProvider>
				</div>

				<aside className="sticky top-[18px] min-w-0 max-[740px]:static max-[740px]:order-[-1] max-[740px]:w-full">
					<div className="mb-2.5 flex h-[30px] items-center justify-between">
						<h2 className="text-base font-semibold text-inno-text">{t("home.homePreview", "首页预览")}</h2>
						{totalPages > 1 ? (
							<ShortcutTurners
								page={safePreviewPage}
								totalPages={totalPages}
								onTurn={onTurnPreviewPage}
								prevLabel={t("home.prevPage", "上一页")}
								nextLabel={t("home.nextPage", "下一页")}
							/>
						) : null}
					</div>

					<div className="rounded-[17px] border border-inno-border bg-[radial-gradient(ellipse_at_right_top,var(--inno-welcome-halo-2),transparent_70%),linear-gradient(160deg,var(--inno-welcome-halo-1),var(--inno-surface)_68%)] px-3 pt-[22px] pb-[13px] max-[890px]:px-1 max-[740px]:px-3 max-[740px]:py-2">
						<ShortcutShelf
							items={items}
							page={safePreviewPage}
							totalPages={totalPages}
							showHeader={false}
							compactPreview
							disabled={disabled || sortingActive}
							onTurnPage={onTurnPreviewPage}
							onOpenLibrary={onOpenLibrary}
						/>
						{totalPages > 1 ? (
							<div className="mt-2.5 flex flex-wrap items-center justify-center gap-0.5 max-[740px]:mt-0.5">
								{Array.from({ length: totalPages }, (_, index) => {
									const active = safePreviewPage === index;
									return (
										<button
											key={index}
											type="button"
											aria-label={t("home.previewPageAria", { page: index + 1, defaultValue: `预览第 ${index + 1} 页` })}
											aria-pressed={active}
											onClick={() => onPreviewPageChange(index)}
											className="flex h-4 cursor-pointer items-center border-0 bg-transparent px-0.5"
										>
											<span
												className={`block h-1.5 rounded-[3px] transition-all ${
													active ? "w-4 bg-inno-accent" : "w-1.5 bg-inno-text-subtle opacity-25 hover:opacity-50"
												}`}
											/>
										</button>
									);
								})}
							</div>
						) : null}
					</div>

					<p className="mx-1 mt-3 text-xs leading-[1.8] text-inno-text-subtle max-[740px]:hidden">
						{t("home.organizerUsageHint", "每页显示 3 张卡片。调整左侧顺序后，首页同步更新。")}
					</p>
				</aside>
			</div>
		</div>
	);
}
