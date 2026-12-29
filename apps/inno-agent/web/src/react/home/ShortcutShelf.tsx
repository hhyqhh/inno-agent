import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Bell, Check, ChevronLeft, ChevronRight, Clock, Plus } from "lucide-react";
import type { WorkspaceIconId } from "../../api/workspaces.js";
import type { ShortcutKey } from "../../stores/home-shortcuts-store.js";
import { SkillBadge } from "../skills/SkillGlyph.js";
import { Tooltip } from "../ui/index.js";
import { ConversationArt } from "./HomeArtwork.js";
import { WorkspaceFolderIcon } from "./WorkspaceFolderIcon.js";

export type ShortcutCatalogKind = "workspace" | "skill" | "chat" | "reminder";

export interface ShortcutCatalogItem {
	key: ShortcutKey;
	label: string;
	kind: ShortcutCatalogKind;
	kindLabel: string;
	meta: string;
	active?: boolean;
	renderIcon: (size?: "shelf" | "list" | "library" | "chip") => ReactNode;
	onActivate: () => void;
}

export function buildShortcutIcon(opts: {
	kind: ShortcutCatalogKind;
	id: string;
	label: string;
	icon?: WorkspaceIconId;
	isTemp?: boolean;
	skills?: readonly string[];
	category?: string;
	artVariant?: number;
	isOverviewReminders?: boolean;
}) {
	return (size: "shelf" | "list" | "library" | "chip" = "shelf") => {
		if (opts.kind === "workspace") {
			const folderHeight = size === "chip" ? 20 : size === "list" ? 32 : size === "library" ? 36 : 38;
			return (
				<WorkspaceFolderIcon
					variant="layered"
					size={folderHeight}
					icon={opts.icon}
					isTemp={opts.isTemp}
					toneKey={opts.id}
					label={opts.label}
					skills={opts.skills}
					className="group-hover/pin:-translate-y-0.5"
				/>
			);
		}
		if (opts.kind === "skill") {
			const badgeSize = size === "chip" || size === "list" ? "sm" : "md";
			return <SkillBadge name={opts.id} category={opts.category} size={badgeSize} />;
		}
		if (opts.kind === "chat") {
			const artSize = size === "chip" ? 20 : size === "list" ? 34 : size === "library" ? 40 : 40;
			return <ConversationArt variant={opts.artVariant ?? 0} size={artSize} />;
		}
		const boxClass = size === "chip"
			? "h-6 w-6 rounded-md"
			: size === "list"
				? "h-9 w-9 rounded-[10px]"
				: size === "library"
					? "h-10 w-10 rounded-xl"
					: "h-[42px] w-[42px] rounded-xl";
		const iconPx = size === "chip" ? 14 : size === "list" ? 18 : 22;
		return (
			<span className={`inline-flex items-center justify-center bg-[color-mix(in_srgb,var(--inno-warning)_14%,var(--inno-surface))] text-[var(--inno-warning)] ${boxClass}`} aria-hidden="true">
				{opts.isOverviewReminders ? <Bell size={iconPx} strokeWidth={1.75} /> : <Clock size={iconPx} strokeWidth={1.75} />}
			</span>
		);
	};
}

export interface ShortcutTurnersProps {
	page: number;
	totalPages: number;
	onTurn: (delta: number) => void;
	prevLabel?: string;
	nextLabel?: string;
	className?: string;
}

export function ShortcutTurners({
	page,
	totalPages,
	onTurn,
	prevLabel = "上一页",
	nextLabel = "下一页",
	className = "",
}: ShortcutTurnersProps) {
	if (totalPages <= 1) return null;
	return (
		<div className={`flex items-center gap-1 ${className}`}>
			<Tooltip label={prevLabel}>
				<button
					type="button"
					aria-label={prevLabel}
					onClick={() => onTurn(-1)}
					className="grid h-[23px] w-[23px] cursor-pointer place-items-center rounded-full border border-transparent bg-transparent p-0 text-inno-text-subtle transition-colors hover:border-inno-border hover:bg-inno-surface-muted hover:text-inno-text @max-[600px]/welcome:w-[19px]"
				>
					<ChevronLeft size={14} aria-hidden="true" />
				</button>
			</Tooltip>
			<small aria-live="polite" className="text-inno-micro tabular-nums text-inno-text-subtle">
				{page + 1} / {totalPages}
			</small>
			<Tooltip label={nextLabel}>
				<button
					type="button"
					aria-label={nextLabel}
					onClick={() => onTurn(1)}
					className="grid h-[23px] w-[23px] cursor-pointer place-items-center rounded-full border border-transparent bg-transparent p-0 text-inno-text-subtle transition-colors hover:border-inno-border hover:bg-inno-surface-muted hover:text-inno-text @max-[600px]/welcome:w-[19px]"
				>
					<ChevronRight size={14} aria-hidden="true" />
				</button>
			</Tooltip>
		</div>
	);
}

export interface ShortcutShelfProps {
	items: ShortcutCatalogItem[];
	page: number;
	totalPages: number;
	loading?: boolean;
	skeletonCount?: number;
	showHeader?: boolean;
	compactPreview?: boolean;
	disabled?: boolean;
	onTurnPage: (delta: number) => void;
	onOpenOrganizer?: () => void;
	onOpenLibrary: () => void;
	onBeforeActivate?: () => void;
}

/** 3-slot paginated shortcut shelf rendered in the overview brief and organizer live preview. */
export function ShortcutShelf({
	items,
	page,
	totalPages,
	loading = false,
	skeletonCount = 0,
	showHeader = true,
	compactPreview = false,
	disabled = false,
	onTurnPage,
	onOpenOrganizer,
	onOpenLibrary,
	onBeforeActivate,
}: ShortcutShelfProps) {
	const { t } = useTranslation();
	const currentPage = Math.min(Math.max(0, totalPages - 1), page);
	const pageItems = items.slice(currentPage * 3, currentPage * 3 + 3);

	return (
		<section className="min-w-0">
			{showHeader ? (
				<div className="mb-2.5 flex h-[30px] items-center justify-between @max-[680px]/welcome:mb-1.5">
					<h2 className="text-base font-semibold tracking-[0.01em] text-inno-text @max-[600px]/welcome:text-sm @max-[460px]/welcome:text-inno-caption">
						{t("home.shortcuts")}
					</h2>
					<div className="flex items-center gap-2.5 @max-[680px]/welcome:gap-1">
						{totalPages > 1 ? (
							<div className="border-r border-inno-border pr-2.5 @max-[680px]/welcome:pr-1">
								<ShortcutTurners
									page={currentPage}
									totalPages={totalPages}
									onTurn={onTurnPage}
									prevLabel={t("home.prevPage", "上一页")}
									nextLabel={t("home.nextPage", "下一页")}
								/>
							</div>
						) : null}
						{onOpenOrganizer ? (
							<button
								type="button"
								onClick={onOpenOrganizer}
								title={t("home.manageShortcuts", "管理快捷区")}
								className="-mr-1 inline-flex cursor-pointer items-center gap-0.5 rounded-full border-0 bg-transparent px-2 py-[5px] text-xs text-inno-text-subtle transition-colors hover:bg-inno-surface-muted hover:text-inno-text @max-[600px]/welcome:text-inno-micro"
							>
								<span>{t("home.manage", "管理")}</span>
								<ChevronRight size={14} className="@max-[520px]/welcome:hidden" aria-hidden="true" />
							</button>
						) : null}
					</div>
				</div>
			) : null}

			<div
				key={currentPage}
				className={`grid grid-cols-3 gap-1.5 @max-[540px]/welcome:gap-0.5 ${compactPreview ? "@max-[890px]/welcome:gap-0.5" : ""}`}
				onKeyDown={(event) => {
					if (totalPages <= 1) return;
					if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
						event.preventDefault();
						onTurnPage(event.key === "ArrowLeft" ? -1 : 1);
					}
				}}
			>
				{loading ? (
					Array.from({ length: Math.min(3, Math.max(1, skeletonCount)) }, (_, index) => (
						<div
							key={`skeleton-${index}`}
							data-skeleton="true"
							aria-hidden="true"
							className="flex h-[86px] flex-col items-center justify-center gap-2 rounded-[13px] border border-transparent p-2 @max-[745px]/welcome:h-[75px]"
						>
							<span className="inno-skeleton block h-9 w-11 rounded-lg" />
							<span className="inno-skeleton block h-3 w-12 rounded" />
						</div>
					))
				) : (
					<>
						{pageItems.map((item) => (
							<Tooltip key={item.key} label={item.label} description={item.meta || undefined} tier="info">
								<button
									type="button"
									disabled={disabled}
									aria-pressed={item.active}
									onClick={() => {
										onBeforeActivate?.();
										item.onActivate();
									}}
									className={`group/pin relative flex h-[86px] min-w-0 cursor-pointer flex-col items-center justify-center gap-[7px] rounded-[13px] border px-1.5 transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-55 @max-[745px]/welcome:h-[75px] @max-[560px]/welcome:h-[70px] ${
										item.active
											? "border-[color-mix(in_srgb,var(--inno-accent)_22%,var(--inno-surface))] bg-[color-mix(in_srgb,var(--inno-accent)_7%,var(--inno-surface))]"
											: "border-transparent bg-transparent hover:bg-[var(--inno-surface-muted)]"
									} ${compactPreview ? "hover:bg-[var(--inno-surface)] @max-[740px]/welcome:h-[70px]" : ""}`}
								>
									<span className="flex h-[42px] w-[46px] items-center justify-center">
										{item.renderIcon("shelf")}
									</span>
									<span className="block max-w-full truncate text-inno-caption font-normal text-inno-text-muted @max-[862px]/welcome:text-xs @max-[560px]/welcome:text-inno-micro">
										{item.label}
									</span>
									{item.active ? (
										<Check size={14} strokeWidth={2.3} className="absolute top-1.5 right-1.5 text-inno-accent" aria-hidden="true" />
									) : null}
								</button>
							</Tooltip>
						))}

						{pageItems.length < 3 ? (
							<button
								type="button"
								disabled={disabled}
								onClick={onOpenLibrary}
								aria-label={t("home.addCard")}
								className={`flex h-[86px] min-w-0 cursor-pointer flex-col items-center justify-center gap-[7px] rounded-[13px] border border-transparent bg-transparent px-1.5 text-inno-text-subtle transition-colors hover:bg-[var(--inno-surface-muted)] hover:text-inno-text disabled:cursor-not-allowed disabled:opacity-55 @max-[745px]/welcome:h-[75px] @max-[560px]/welcome:h-[70px] ${compactPreview ? "@max-[740px]/welcome:h-[70px]" : ""}`}
							>
								<span className="grid h-[41px] w-12 place-items-center rounded-[10px] border border-dashed border-inno-border-strong">
									<Plus size={18} aria-hidden="true" />
								</span>
								<span className="block max-w-full truncate text-inno-caption @max-[862px]/welcome:text-xs @max-[560px]/welcome:text-inno-micro">
									{t("home.addCard")}
								</span>
							</button>
						) : null}
					</>
				)}
			</div>
		</section>
	);
}
