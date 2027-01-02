import { useSortable } from "@dnd-kit/react/sortable";
import { useTranslation } from "react-i18next";
import {
	AlignLeft,
	ArrowUpDown,
	CheckCircle2,
	Cpu,
	ExternalLink,
	Image as ImageIcon,
	ListFilter,
	Pencil,
	SlidersHorizontal,
	Star,
	Trash2,
} from "lucide-react";
import type { InnoModelInfo } from "../../types/settings.js";
import {
	Button,
	type ContextMenuItem,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuOptionItem,
	DropdownMenuRadioGroup,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
	IconButton,
} from "../ui/index.js";
import { BrandIcon } from "./BrandIcon.js";
import { ProviderIcon } from "./AddProviderWizard.js";
import { findPreset } from "./provider-presets.js";
import { formatTokens } from "./shared.js";
import { vendorIconForModel } from "./vendor-icons.js";

export type ModelsTab = "models" | "providers";
export type ModelSortField = "contextWindow" | "maxTokens";
export type ModelFilterKind = "all" | "vision" | "text" | "reasoning";
export type ProviderPage = null | { type: "add" } | { type: "edit"; providerId: string };
export interface RowContextState {
	x: number;
	y: number;
	items: ContextMenuItem[];
}

export function moveArrayItem<T>(list: readonly T[], from: number, to: number): T[] {
	if (from < 0 || to < 0 || from >= list.length || to >= list.length || from === to) return [...list];
	const next = [...list];
	const [moved] = next.splice(from, 1);
	next.splice(to, 0, moved);
	return next;
}

export function ModelBrandTile({
	modelId,
	providerId,
	baseUrl,
	size = 20,
}: {
	modelId: string;
	providerId: string;
	baseUrl?: string;
	size?: number;
}) {
	const modelBrandIcon = vendorIconForModel(modelId);
	const preset = findPreset(providerId, baseUrl);
	if (modelBrandIcon) return <BrandIcon icon={modelBrandIcon} size={size} />;
	if (preset?.iconSrc) return <ProviderIcon providerId={providerId} baseUrl={baseUrl} size={size} />;
	return <Cpu size={Math.max(14, size - 4)} aria-hidden="true" />;
}

export function SortableModelRow({
	model,
	keyId,
	index,
	total,
	providerLabel,
	providerIdTag,
	baseUrl,
	isDefault,
	dragDisabled,
	isSavingModel,
	onEdit,
	registerTriggerRef,
	onDelete,
	onSelectDefault,
	onMove,
	onOpenContextMenu,
}: {
	model: InnoModelInfo;
	keyId: string;
	index: number;
	total: number;
	providerLabel: string;
	providerIdTag: string | null;
	baseUrl?: string;
	isDefault: boolean;
	dragDisabled: boolean;
	isSavingModel: boolean;
	onEdit: (kind: "row" | "gear") => void;
	registerTriggerRef: (kind: "row" | "gear", el: HTMLButtonElement | null) => void;
	onDelete: () => void;
	onSelectDefault: () => void;
	onMove: (toIndex: number) => void;
	onOpenContextMenu: (x: number, y: number) => void;
}) {
	const { t } = useTranslation();
	// Reuse shared PanelDrag invisible-handle whole-card pattern (500ms delay,
	// controls marked `data-no-panel-drag` never start a drag).
	const { ref, isDragging } = useSortable({
		id: keyId,
		index,
		disabled: dragDisabled,
		data: { wholeCard: !dragDisabled },
	});
	const supportsImages = model.input.includes("image");
	const displayName = model.name || model.id;

	return (
		<article
			ref={ref}
			tabIndex={0}
			aria-label={
				dragDisabled
					? displayName
					: t("settings.modelsUi.modelRowAria", { name: displayName, defaultValue: "{{name}}，按住拖动或右键调整顺序" })
			}
			onContextMenu={(event) => {
				event.preventDefault();
				onOpenContextMenu(event.clientX, event.clientY);
			}}
			onKeyDown={(event) => {
				if (dragDisabled || event.target !== event.currentTarget || !event.altKey) return;
				if (event.key === "ArrowUp" && index > 0) {
					event.preventDefault();
					onMove(index - 1);
				} else if (event.key === "ArrowDown" && index < total - 1) {
					event.preventDefault();
					onMove(index + 1);
				}
			}}
			className={`group grid min-w-0 items-center gap-3 rounded-2xl border px-4 py-3.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--inno-accent)] @[640px]:grid-cols-[minmax(0,1fr)_224px_162px] ${
				isDragging
					? "z-10 border-[var(--inno-accent)] bg-[var(--inno-settings-control-bg)] opacity-85 shadow-[var(--inno-shadow-panel)]"
					: isDefault
						? "border-[color-mix(in_srgb,var(--inno-accent)_32%,var(--inno-settings-divider))] bg-[color-mix(in_srgb,var(--inno-accent-soft)_55%,var(--inno-settings-card-bg))]"
						: "border-transparent bg-[var(--inno-settings-card-bg)] hover:bg-[var(--inno-settings-card-hover)]"
			} ${dragDisabled ? "" : "select-none"}`}
		>
			<button
				ref={(el) => registerTriggerRef("row", el)}
				type="button"
				onClick={() => onEdit("row")}
				className="flex min-w-0 items-center gap-3 text-left"
			>
				<span
					className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--inno-settings-control-bg)] text-[var(--inno-text-subtle)] shadow-[var(--inno-settings-control-shadow)]"
					aria-hidden="true"
				>
					<ModelBrandTile modelId={model.id} providerId={model.provider} baseUrl={baseUrl} size={20} />
				</span>
				<span className="min-w-0 flex-1">
					<span className="block truncate text-sm font-medium text-[var(--inno-text)]">{displayName}</span>
					<span className="mt-0.5 block truncate text-xs text-[var(--inno-text-subtle)]">
						{providerLabel}
						{providerIdTag ? ` · ${providerIdTag}` : ""}
					</span>
				</span>
			</button>

			<div className="grid grid-cols-3 items-center gap-2 pl-12 text-xs tabular-nums @[640px]:grid-cols-[74px_70px_80px] @[640px]:gap-0 @[640px]:pl-0">
				<div className="min-w-0">
					<div className="text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-subtle)]">
						{t("settings.modelsUi.inputType", "输入类型")}
					</div>
					<div className="mt-0.5 inline-flex items-center gap-1 font-medium text-[var(--inno-text)]">
						{supportsImages ? (
							<>
								<ImageIcon size={13} className="shrink-0 text-[var(--inno-text-muted)]" aria-hidden="true" />
								<span>{t("settings.modelsUi.visionShort", "图文")}</span>
							</>
						) : (
							<>
								<AlignLeft size={13} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
								<span>{t("settings.modelsUi.textOnly", "仅文本")}</span>
							</>
						)}
					</div>
				</div>
				<div className="min-w-0 border-l border-[var(--inno-settings-divider)] pl-2.5" title={`${model.contextWindow.toLocaleString()} tokens`}>
					<div className="text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-subtle)]">
						{t("settings.modelsUi.contextShort", "上下文")}
					</div>
					<div className="mt-0.5 font-medium text-[var(--inno-text)]">{formatTokens(model.contextWindow)}</div>
				</div>
				<div className="min-w-0 border-l border-[var(--inno-settings-divider)] pl-2.5" title={`${model.maxTokens.toLocaleString()} tokens`}>
					<div className="text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-subtle)]">
						{t("settings.modelsUi.maxShort", "最大输出")}
					</div>
					<div className="mt-0.5 font-medium text-[var(--inno-text)]">{formatTokens(model.maxTokens)}</div>
				</div>
			</div>

			<div className="flex shrink-0 items-center justify-end gap-1" data-no-panel-drag="">
				<IconButton
					ref={(el) => registerTriggerRef("gear", el)}
					size="xs"
					shape="pill"
					className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"
					title={t("settings.modelsUi.modelParams", "模型参数")}
					aria-label={t("settings.modelsUi.editModelAria", { name: displayName, defaultValue: "调整 {{name}} 的参数" })}
					onClick={() => onEdit("gear")}
				>
					<SlidersHorizontal size={13} />
				</IconButton>
				<IconButton
					variant="danger"
					size="xs"
					shape="pill"
					className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"
					title={t("common.delete", "删除")}
					aria-label={t("settings.modelsUi.deleteModelAria", { name: displayName, defaultValue: "删除模型 {{name}}" })}
					onClick={onDelete}
				>
					<Trash2 size={13} />
				</IconButton>
				{isDefault ? (
					<span className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full bg-[var(--inno-accent-soft)] px-2.5 text-xs font-medium text-[var(--inno-accent)]">
						<CheckCircle2 size={13} aria-hidden="true" />
						<span>{t("settings.modelsUi.defaultBadge", "默认")}</span>
					</span>
				) : (
					<Button variant="secondary" size="xs" shape="pill" disabled={isSavingModel} onClick={onSelectDefault}>
						<Star size={12} aria-hidden="true" />
						<span>{t("settings.modelsUi.setDefault", "设为默认")}</span>
					</Button>
				)}
			</div>
		</article>
	);
}

export type ProviderSortField = "modelCount" | "name";
export type ProviderFilterKind = "all" | "preset" | "custom";

export function ProviderToolbarMenus({
	sortField,
	sortDesc,
	filterKind,
	onSortFieldChange,
	onSortDescChange,
	onFilterKindChange,
}: {
	sortField: ProviderSortField | null;
	sortDesc: boolean;
	filterKind: ProviderFilterKind;
	onSortFieldChange: (next: ProviderSortField | null) => void;
	onSortDescChange: (next: boolean) => void;
	onFilterKindChange: (next: ProviderFilterKind) => void;
}) {
	const { t } = useTranslation();
	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<IconButton
						size="xs"
						shape="pill"
						title={t("settings.modelsUi.sortProviders", "排序提供方")}
						aria-label={t("settings.modelsUi.sortProviders", "排序提供方")}
						className={sortField ? "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]" : ""}
					>
						<ArrowUpDown size={14} />
					</IconButton>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="min-w-[168px]">
					<DropdownMenuLabel>{t("settings.modelsUi.sortBy", "排序方式")}</DropdownMenuLabel>
					<DropdownMenuRadioGroup
						value={sortField ?? "default"}
						onValueChange={(value) => {
							if (value === "default") {
								onSortFieldChange(null);
							} else {
								const next = value as ProviderSortField;
								onSortFieldChange(next);
								onSortDescChange(next === "modelCount");
							}
						}}
					>
						<DropdownMenuOptionItem value="default" label={t("settings.modelsUi.defaultOrder", "默认顺序")} />
						<DropdownMenuOptionItem value="modelCount" label={t("settings.modelsUi.sortModelCount", "模型数量")} />
						<DropdownMenuOptionItem value="name" label={t("settings.modelsUi.sortName", "名称")} />
					</DropdownMenuRadioGroup>
					{sortField ? (
						<>
							<DropdownMenuSeparator />
							<DropdownMenuRadioGroup
								value={sortDesc ? "desc" : "asc"}
								onValueChange={(value) => onSortDescChange(value === "desc")}
							>
								<DropdownMenuOptionItem value="desc" label={t("settings.modelsUi.sortDesc", "从大到小")} />
								<DropdownMenuOptionItem value="asc" label={t("settings.modelsUi.sortAsc", "从小到大")} />
							</DropdownMenuRadioGroup>
						</>
					) : null}
				</DropdownMenuContent>
			</DropdownMenu>

			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<IconButton
						size="xs"
						shape="pill"
						title={t("settings.modelsUi.filterProviders", "筛选提供方")}
						aria-label={t("settings.modelsUi.filterProviders", "筛选提供方")}
						className={filterKind !== "all" ? "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]" : ""}
					>
						<ListFilter size={14} />
					</IconButton>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="min-w-[160px]">
					<DropdownMenuLabel>{t("settings.modelsUi.filterProvidersTitle", "提供方筛选")}</DropdownMenuLabel>
					<DropdownMenuRadioGroup value={filterKind} onValueChange={(value) => onFilterKindChange(value as ProviderFilterKind)}>
						<DropdownMenuOptionItem value="all" label={t("settings.modelsUi.filterProvidersAll", "全部提供方")} />
						<DropdownMenuOptionItem value="preset" label={t("settings.modelsUi.filterProvidersPreset", "内置预设")} />
						<DropdownMenuOptionItem value="custom" label={t("settings.modelsUi.filterProvidersCustom", "自定义接入")} />
					</DropdownMenuRadioGroup>
				</DropdownMenuContent>
			</DropdownMenu>
		</>
	);
}

export function ProviderRow({
	providerId,
	label,
	showProviderIdTag,
	host,
	baseUrl,
	modelCount,
	docsUrl,
	onEdit,
	onDelete,
	onOpenContextMenu,
}: {
	providerId: string;
	label: string;
	showProviderIdTag: boolean;
	host: string | null;
	baseUrl?: string;
	modelCount: number;
	docsUrl?: string;
	onEdit: () => void;
	onDelete: () => void;
	onOpenContextMenu: (x: number, y: number) => void;
}) {
	const { t } = useTranslation();

	return (
		<article
			tabIndex={0}
			aria-label={label}
			onContextMenu={(event) => {
				event.preventDefault();
				onOpenContextMenu(event.clientX, event.clientY);
			}}
			className="group flex min-w-0 flex-wrap items-center gap-3 rounded-2xl border border-transparent bg-[var(--inno-settings-card-bg)] px-4 py-3.5 transition-colors hover:bg-[var(--inno-settings-card-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--inno-accent)]"
		>
			<button type="button" onClick={onEdit} className="flex min-w-0 flex-1 items-center gap-3 text-left">
				<span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--inno-settings-control-bg)] shadow-[var(--inno-settings-control-shadow)]">
					<ProviderIcon providerId={providerId} baseUrl={baseUrl} size={22} />
				</span>
				<span className="min-w-0 flex-1">
					<span className="flex min-w-0 items-center gap-1.5">
						<span className="truncate text-sm font-medium text-[var(--inno-text)]">{label}</span>
						{showProviderIdTag ? (
							<code className="shrink-0 rounded-full bg-[var(--inno-settings-control-bg)] px-2 py-0.5 text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-subtle)] shadow-[var(--inno-settings-control-shadow)]">
								{providerId}
							</code>
						) : null}
					</span>
					<span className="mt-0.5 block truncate font-mono text-xs text-[var(--inno-text-subtle)]">
						{baseUrl || host || providerId}
					</span>
				</span>
			</button>

			<div className="ml-auto flex shrink-0 items-center gap-1.5">
				<span className="mr-1 text-xs tabular-nums text-[var(--inno-text-subtle)]">
					{t("settings.modelsUi.modelCount", { count: modelCount, defaultValue: "{{count}} 个模型" })}
				</span>
				{docsUrl ? (
					<a
						href={docsUrl}
						target="_blank"
						rel="noreferrer"
						className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs text-[var(--inno-text-subtle)] transition-colors hover:bg-[var(--inno-settings-control-bg)] hover:text-[var(--inno-text)] max-sm:hidden"
					>
						<span>{t("settings.wizard.docs", "文档")}</span>
						<ExternalLink size={12} aria-hidden="true" />
					</a>
				) : null}
				<IconButton
					size="xs"
					shape="pill"
					title={t("settings.editProvider", "编辑提供方")}
					aria-label={t("settings.editProvider", "编辑提供方")}
					onClick={onEdit}
				>
					<Pencil size={13} />
				</IconButton>
				<IconButton
					variant="danger"
					size="xs"
					shape="pill"
					title={t("settings.deleteProvider", "删除")}
					aria-label={t("settings.deleteProvider", "删除")}
					onClick={onDelete}
				>
					<Trash2 size={13} />
				</IconButton>
			</div>
		</article>
	);
}
