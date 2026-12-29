import { Check, LayoutGrid, Plus, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ShortcutKey } from "../../stores/home-shortcuts-store.js";
import { Button, Dialog, IconButton } from "../ui/index.js";
import type { ShortcutCatalogItem, ShortcutCatalogKind } from "./ShortcutShelf.js";

type LibraryFilter = "all" | ShortcutCatalogKind;

export interface ShortcutLibraryDialogProps {
	open: boolean;
	catalog: ShortcutCatalogItem[];
	pinnedKeys: ReadonlySet<ShortcutKey>;
	onClose: () => void;
	onAddKeys: (keys: ShortcutKey[]) => void;
}

/** Multi-select shortcut catalog dialog for adding workspace, skill, chat, and reminder cards. */
export function ShortcutLibraryDialog({
	open,
	catalog,
	pinnedKeys,
	onClose,
	onAddKeys,
}: ShortcutLibraryDialogProps) {
	if (!open) return null;
	return (
		<ShortcutLibraryDialogInner
			catalog={catalog}
			pinnedKeys={pinnedKeys}
			onClose={onClose}
			onAddKeys={onAddKeys}
		/>
	);
}

function ShortcutLibraryDialogInner({
	catalog,
	pinnedKeys,
	onClose,
	onAddKeys,
}: Omit<ShortcutLibraryDialogProps, "open">) {
	const { t } = useTranslation();
	const [filter, setFilter] = useState<LibraryFilter>("all");
	const [query, setQuery] = useState("");
	const [selectedKeys, setSelectedKeys] = useState<ShortcutKey[]>([]);

	const filterTabs: ReadonlyArray<{ id: LibraryFilter; label: string }> = [
		{ id: "all", label: t("home.filterAll", "全部") },
		{ id: "workspace", label: t("home.filterWorkspace", "工作区") },
		{ id: "skill", label: t("home.filterSkill", "技能") },
		{ id: "chat", label: t("home.filterChat", "对话") },
		{ id: "reminder", label: t("home.filterReminder", "提醒") },
	];

	const itemByKey = useMemo(() => new Map(catalog.map((item) => [item.key, item])), [catalog]);

	const visibleItems = useMemo(() => {
		const needle = query.trim().toLowerCase();
		return catalog
			.filter((item) => {
				if (filter !== "all" && item.kind !== filter) return false;
				if (!needle) return true;
				return `${item.label} ${item.kindLabel} ${item.meta}`.toLowerCase().includes(needle);
			})
			.sort((a, b) => Number(pinnedKeys.has(a.key)) - Number(pinnedKeys.has(b.key)));
	}, [catalog, filter, pinnedKeys, query]);

	const toggleKey = (key: ShortcutKey) => {
		setSelectedKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
	};

	const submitSelected = () => {
		if (selectedKeys.length === 0) return;
		onAddKeys(selectedKeys);
		onClose();
	};

	return (
		<Dialog
			label={t("home.addCardDialogTitle", "添加卡片")}
			onClose={onClose}
			className="flex max-h-[min(90dvh,100%)] w-[min(792px,94vw)] flex-col overflow-hidden rounded-[22px] border border-inno-border bg-inno-bg p-0 text-inno-text shadow-inno-panel"
		>
			<div className="flex min-h-0 flex-1 flex-col">
				<header className="flex items-center justify-between px-[26px] pt-6 max-[740px]:px-[17px]">
					<h2 className="flex items-center gap-2.5 text-xl font-semibold">
						<span className="inline-flex h-9 w-9 items-center justify-center rounded-[11px] bg-[color-mix(in_srgb,var(--inno-accent)_9%,var(--inno-surface))] text-inno-accent" aria-hidden="true">
							<LayoutGrid size={20} />
						</span>
						<span>{t("home.addCardDialogTitle", "添加卡片")}</span>
					</h2>
					<IconButton size="sm" shape="pill" aria-label={t("common.close")} onClick={onClose}>
						<X size={18} />
					</IconButton>
				</header>

				<div className="flex flex-wrap items-center justify-between gap-3 px-[26px] pt-[22px] pb-[19px] max-[740px]:px-[17px]">
					<div className="flex flex-wrap items-center gap-1">
						{filterTabs.map((tab) => {
							const active = filter === tab.id;
							return (
								<button
									key={tab.id}
									type="button"
									aria-pressed={active}
									onClick={() => setFilter(tab.id)}
									className={`h-8 cursor-pointer rounded-full border-0 px-3.5 text-inno-caption font-medium transition-colors max-[740px]:px-2.5 max-[540px]:px-2 ${
										active
											? "bg-[color-mix(in_srgb,var(--inno-accent)_10%,var(--inno-surface))] text-inno-accent"
											: "bg-transparent text-inno-text-muted hover:bg-inno-surface-muted hover:text-inno-text"
									}`}
								>
									{tab.label}
								</button>
							);
						})}
					</div>

					<label className="flex h-[35px] items-center gap-2 rounded-full border border-inno-border bg-inno-surface px-3 text-inno-caption text-inno-text-subtle focus-within:border-inno-text-subtle max-[740px]:flex-1">
						<Search size={15} aria-hidden="true" />
						<input
							type="text"
							value={query}
							onChange={(event) => setQuery(event.target.value)}
							placeholder={t("home.searchCardsPlaceholder", "搜索卡片…")}
							aria-label={t("home.searchCardsAria", "搜索卡片")}
							className="w-[150px] flex-auto bg-transparent text-inno-caption text-inno-text outline-none placeholder:text-inno-text-subtle"
						/>
						{query ? (
							<button
								type="button"
								aria-label={t("home.clearSearch")}
								onClick={() => setQuery("")}
								className="grid cursor-pointer place-items-center text-inno-text-subtle hover:text-inno-text"
							>
								<X size={14} aria-hidden="true" />
							</button>
						) : null}
					</label>
				</div>

				<div className="inno-stable-scroll mr-[5px] h-[clamp(276px,50vh,430px)] min-h-0 overflow-y-auto px-[26px] pb-5 max-[740px]:px-[17px]">
					{visibleItems.length > 0 ? (
						<div className="grid grid-cols-4 gap-3 max-[740px]:grid-cols-3 max-[540px]:grid-cols-2 max-[540px]:gap-[9px]">
							{visibleItems.map((item) => {
								const alreadyPinned = pinnedKeys.has(item.key);
								const selected = selectedKeys.includes(item.key);
								return (
									<button
										key={item.key}
										type="button"
										disabled={alreadyPinned}
										aria-pressed={selected}
										title={item.meta ? `${item.label} · ${item.meta}` : item.label}
										onClick={() => toggleKey(item.key)}
										className={`group/choice flex min-w-0 cursor-pointer flex-col items-stretch gap-[3px] rounded-[15px] border px-3.5 py-[13px] text-start transition-[border-color,background-color,box-shadow] max-[540px]:p-3 disabled:cursor-default disabled:bg-inno-surface-muted ${
											selected
												? "border-inno-accent bg-[color-mix(in_srgb,var(--inno-accent)_6%,var(--inno-surface))] shadow-[0_0_0_0.5px_var(--inno-accent)_inset]"
												: "border-inno-border bg-inno-surface enabled:hover:border-[color-mix(in_srgb,var(--inno-accent)_49%,var(--inno-border))] enabled:hover:shadow-[0_4px_14px_rgba(40,91,179,0.06)]"
										}`}
									>
										<div className="mb-2 flex h-11 items-start justify-between">
											<span className={alreadyPinned ? "opacity-65" : undefined}>
												{item.renderIcon("library")}
											</span>
											{alreadyPinned ? (
												<small className="inline-flex items-center gap-0.5 text-inno-micro text-inno-text-subtle">
													<Check size={12} aria-hidden="true" />
													<span>{t("home.alreadyAdded", "已添加")}</span>
												</small>
											) : (
												<span
													className={`inline-flex h-[21px] w-[21px] items-center justify-center rounded-full border transition-colors ${
														selected
															? "border-transparent bg-inno-accent text-white"
															: "border-inno-border text-inno-text-subtle group-hover/choice:border-inno-accent group-hover/choice:text-inno-accent"
													}`}
													aria-hidden="true"
												>
													{selected ? <Check size={13} strokeWidth={2.6} /> : <Plus size={13} />}
												</span>
											)}
										</div>
										<strong className="truncate text-sm font-medium text-inno-text">
											{item.label}
										</strong>
										<small className="truncate text-xs font-normal text-inno-text-subtle">
											{item.kindLabel}
										</small>
									</button>
								);
							})}
						</div>
					) : (
						<div className="flex h-[90%] flex-col items-center justify-center gap-2.5 text-sm text-inno-text-subtle">
							<Search size={24} aria-hidden="true" />
							<span>{t("home.noMatchingCards", "没有找到匹配的卡片")}</span>
							<button
								type="button"
								onClick={() => {
									setFilter("all");
									setQuery("");
								}}
								className="cursor-pointer border-0 bg-transparent text-inno-caption font-medium text-inno-accent hover:underline"
							>
								{t("home.showAllCards", "显示所有卡片")}
							</button>
						</div>
					)}
				</div>

				<footer className="flex min-h-[70px] items-center gap-2.5 border-t border-inno-border px-[26px] py-4 max-[740px]:px-3 max-[740px]:py-3 max-[740px]:gap-[7px]">
					<div className="flex min-w-0 flex-1 items-center gap-2.5 text-inno-caption text-inno-text-subtle max-[540px]:text-inno-micro max-[540px]:gap-1">
						{selectedKeys.length > 0 ? (
							<>
								<div className="flex items-center max-[740px]:hidden">
									{selectedKeys.slice(0, 3).map((key, index) => {
										const item = itemByKey.get(key);
										if (!item) return null;
										return (
											<button
												key={key}
												type="button"
												aria-label={t("home.deselectCard", { label: item.label, defaultValue: `取消选择 ${item.label}` })}
												onClick={() => toggleKey(key)}
												className={`grid h-[31px] w-[31px] cursor-pointer place-items-center rounded-[10px] border-2 border-inno-surface bg-inno-surface shadow-[0_1px_5px_rgba(50,74,121,0.12)] ${index > 0 ? "-ml-1.5" : ""}`}
											>
												{item.renderIcon("chip")}
											</button>
										);
									})}
								</div>
								<span>{t("home.selectedCardsCount", { count: selectedKeys.length, defaultValue: `已选 ${selectedKeys.length} 张` })}</span>
								<button
									type="button"
									onClick={() => setSelectedKeys([])}
									className="cursor-pointer border-0 bg-transparent text-xs text-inno-accent hover:underline"
								>
									{t("home.clearSelected", "清空")}
								</button>
							</>
						) : (
							<span>{t("home.multiSelectCardsHint", "可一次选择多张卡片")}</span>
						)}
					</div>

					<Button
						type="button"
						variant="secondary"
						size="md"
						shape="pill"
						onClick={onClose}
						className="max-[540px]:hidden"
					>
						{t("common.cancel")}
					</Button>
					<Button
						type="button"
						variant="primary"
						size="md"
						shape="pill"
						disabled={selectedKeys.length === 0}
						onClick={submitSelected}
					>
						{selectedKeys.length > 0
							? t("home.addSelectedCountToShelf", {
								count: selectedKeys.length,
								defaultValue: `添加到快捷区（${selectedKeys.length}）`,
							})
							: t("home.addToShelf", "添加到快捷区")}
					</Button>
				</footer>
			</div>
		</Dialog>
	);
}
