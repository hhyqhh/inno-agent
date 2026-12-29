import { useState, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import {
	ChevronDown,
	ChevronUp,
	CornerDownLeft,
	Eye,
	FolderInput,
	LockKeyhole,
	PencilLine,
	Plus,
	Sparkles,
	Trash2,
	Upload,
	WandSparkles,
} from "lucide-react";
import type { WorkspacePrivateSkill } from "../../types/workspace.js";
import { resolveSkillDisplayLabel } from "../../i18n/skill-descriptions.js";
import { useSkillsStore } from "../../stores/skills-store.js";
import {
	Collapsible,
	ContextMenu,
	type ContextMenuItem,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
	IconButton,
	Tooltip,
} from "../ui/index.js";
import { resolvePrivateSkillIcon } from "./private-skill-icons.js";
import type { PrivateSkillDialogState } from "./PrivateSkillDialogs.js";

const DEFAULT_VISIBLE_SKILLS = 3;

export function PrivateSkillsSection({
	skills,
	query,
	isLoading,
	busy,
	collapsed,
	onToggleCollapsed,
	onOpenDialog,
	onTriggerImport,
	onDropSkillFile,
	onUseSkill,
}: {
	skills: WorkspacePrivateSkill[];
	query: string;
	isLoading: boolean;
	busy: boolean;
	collapsed: boolean;
	onToggleCollapsed: () => void;
	onOpenDialog: (dialog: PrivateSkillDialogState) => void;
	onTriggerImport: () => void;
	onDropSkillFile: (file: File) => void;
	onUseSkill: (skill: WorkspacePrivateSkill) => void;
}) {
	const { t, i18n } = useTranslation();
	const displayCopies = useSkillsStore((s) => s.displayCopies);
	const lang = i18n?.language ?? "zh-CN";
	const labelOf = (skill: WorkspacePrivateSkill) => resolveSkillDisplayLabel(skill.key, skill.displayName, lang, displayCopies[skill.key]);
	const [showAll, setShowAll] = useState(false);
	const [dragOver, setDragOver] = useState(false);
	const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; skill: WorkspacePrivateSkill } | null>(null);
	const [searchExpandedOverride, setSearchExpandedOverride] = useState<{ query: string; expanded: boolean } | null>(null);

	const normalizedQuery = query.trim().toLowerCase();
	const hasQuery = normalizedQuery.length > 0;
	const filtered = hasQuery
		? skills.filter((skill) => `${labelOf(skill)} ${skill.displayName} ${skill.key} ${skill.description}`.toLowerCase().includes(normalizedQuery))
		: skills;

	// During search, auto-collapse when nothing matches and auto-reveal when matches
	// exist; clicking the header always lets the user override for the current query.
	const expanded = hasQuery
		? (searchExpandedOverride?.query === normalizedQuery ? searchExpandedOverride.expanded : filtered.length > 0)
		: !collapsed;
	const visible = showAll || hasQuery ? filtered : filtered.slice(0, DEFAULT_VISIBLE_SKILLS);

	const handleToggleExpanded = () => {
		if (hasQuery) {
			setSearchExpandedOverride({ query: normalizedQuery, expanded: !expanded });
		} else {
			onToggleCollapsed();
		}
	};

	const isExternalFileDrag = (event: DragEvent) =>
		Array.from(event.dataTransfer?.types ?? []).includes("Files")
		|| Array.from(event.dataTransfer?.items ?? []).some((item) => item.kind === "file");

	const menuItems: ContextMenuItem[] = ctxMenu ? [
		{
			icon: <CornerDownLeft size={14} />,
			label: t("files.privateSkills.useInChat", "在对话中使用"),
			onSelect: () => onUseSkill(ctxMenu.skill),
		},
		{
			icon: <Eye size={14} />,
			label: t("files.privateSkills.viewDetails", "查看详情"),
			onSelect: () => onOpenDialog({ mode: "info", skill: ctxMenu.skill }),
		},
		{
			icon: <Sparkles size={14} />,
			label: t("files.privateSkills.changeIcon", "更换图标"),
			onSelect: () => onOpenDialog({ mode: "icons", skill: ctxMenu.skill }),
		},
		{
			icon: <PencilLine size={14} />,
			label: t("common.edit", "编辑"),
			onSelect: () => onOpenDialog({ mode: "edit", skill: ctxMenu.skill }),
		},
		{
			icon: <Trash2 size={14} />,
			separatorBefore: true,
			danger: true,
			label: t("common.delete", "删除"),
			onSelect: () => onOpenDialog({ mode: "delete", skill: ctxMenu.skill }),
		},
	] : [];

	return (
		<section
			aria-label={t("files.privateSkills.title", "私有技能")}
			className={`relative mx-2.5 mb-3.5 rounded-[14px] px-2 pt-2.5 pb-2.5 transition-shadow ${
				dragOver ? "ring-1 ring-dashed ring-[var(--inno-private-skill-fg)]" : ""
			}`}
			style={{
				background: "radial-gradient(ellipse at 88% 0, var(--inno-private-skill-soft), transparent 66%), linear-gradient(142deg, var(--inno-private-skill-bg-a), var(--inno-private-skill-bg-b) 85%)",
			}}
			onDragOver={(event) => {
				if (!isExternalFileDrag(event)) return;
				event.preventDefault();
				event.stopPropagation();
				event.dataTransfer.dropEffect = "copy";
				setDragOver(true);
			}}
			onDragLeave={(event) => {
				if (!isExternalFileDrag(event)) return;
				if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(false);
			}}
			onDrop={(event) => {
				if (!isExternalFileDrag(event)) return;
				event.preventDefault();
				event.stopPropagation();
				setDragOver(false);
				const file = event.dataTransfer.files?.[0];
				if (file) onDropSkillFile(file);
			}}
		>
			<div className="flex items-center gap-1 pl-1">
				<button
					type="button"
					aria-expanded={expanded}
					onClick={handleToggleExpanded}
					className="flex min-h-[26px] min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-lg border-0 bg-transparent p-0 text-left text-sm font-semibold text-inno-text transition-colors hover:text-[var(--inno-private-skill-fg)] focus-visible:outline-none focus-visible:shadow-inno-ring"
				>
					<LockKeyhole size={14} className="shrink-0 text-[var(--inno-private-skill-fg)]" aria-hidden="true" />
					<span className="truncate">{t("files.privateSkills.title", "私有技能")}</span>
					<span className="min-w-[18px] rounded-[6px] bg-[var(--inno-private-skill-soft)] px-1.5 text-center text-[length:var(--inno-font-size-micro)] font-medium leading-[17px] text-[var(--inno-private-skill-fg)] tabular-nums">
						{filtered.length}
					</span>
					<ChevronDown
						size={13}
						className={`shrink-0 text-inno-text-subtle transition-transform duration-[var(--inno-dur-fast)] ${expanded ? "" : "-rotate-90"}`}
						aria-hidden="true"
					/>
				</button>

				<DropdownMenu>
					<Tooltip label={t("files.privateSkills.addMenu", "添加私有技能")}>
						<DropdownMenuTrigger asChild>
							<IconButton
								size="xs"
								shape="pill"
								disabled={busy}
								aria-label={t("files.privateSkills.addMenu", "添加私有技能")}
								className="text-[var(--inno-private-skill-fg)] enabled:hover:bg-inno-surface enabled:hover:text-[var(--inno-private-skill-fg)]"
							>
								<Plus size={14} />
							</IconButton>
						</DropdownMenuTrigger>
					</Tooltip>
					<DropdownMenuContent align="end" sideOffset={4} className="min-w-[168px]">
						<DropdownMenuItem onSelect={onTriggerImport}>
							<FolderInput size={14} aria-hidden="true" />
							<span>{t("files.privateSkills.importAction", "导入私有技能")}</span>
						</DropdownMenuItem>
						<DropdownMenuItem onSelect={() => onOpenDialog({ mode: "create" })}>
							<WandSparkles size={14} aria-hidden="true" />
							<span>{t("files.privateSkills.createTitle", "新建私有技能")}</span>
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>

			<Collapsible open={expanded} duration="ui">
				<p className="mt-0.5 mb-2 ml-1.5 text-[length:var(--inno-font-size-micro)] text-inno-text-subtle">
					{t("files.privateSkills.scopeHint", "仅在此工作区可用")}
				</p>

				<div className="grid gap-0.5">
					{isLoading && skills.length === 0 ? (
						<div className="px-2 py-2 text-xs text-inno-text-subtle">
							{t("preview.loading", "Loading...")}
						</div>
					) : visible.map((skill) => {
						const preset = resolvePrivateSkillIcon(skill.icon, skill.key);
						const label = labelOf(skill);
						return (
							<div
								key={skill.key}
								className="group/skill flex min-h-[37px] items-center gap-1 rounded-[9px] py-0.5 pr-1 pl-0.5 transition-colors hover:bg-[color-mix(in_srgb,var(--inno-surface)_88%,transparent)] focus-within:bg-[color-mix(in_srgb,var(--inno-surface)_88%,transparent)]"
								onContextMenu={(event) => {
									event.preventDefault();
									event.stopPropagation();
									setCtxMenu({ x: event.clientX, y: event.clientY, skill });
								}}
							>
								<Tooltip label={t("files.privateSkills.changeIcon", "更换图标")} tier="action">
									<button
										type="button"
										aria-label={t("files.privateSkills.changeIconNamed", { name: label, defaultValue: `更换图标 · ${label}` })}
										onClick={() => onOpenDialog({ mode: "icons", skill })}
										className="flex h-[31px] w-[31px] shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 transition-colors hover:bg-[var(--inno-private-skill-soft)] focus-visible:outline-none focus-visible:shadow-inno-ring"
									>
										<img
											src={preset.src}
											alt=""
											className="h-[26px] w-[26px] transition-transform duration-[var(--inno-dur-ui)] motion-reduce:transition-none hover:scale-105"
										/>
									</button>
								</Tooltip>

								<Tooltip label={skill.description || `/skill:${skill.key}`} tier="passive">
									<button
										type="button"
										onClick={() => onOpenDialog({ mode: "info", skill })}
										className="flex h-[34px] min-w-0 flex-1 cursor-pointer items-center rounded-lg border-0 bg-transparent px-1 text-left text-[length:var(--inno-font-size-caption)] font-medium text-inno-text focus-visible:outline-none focus-visible:shadow-inno-ring"
									>
										<span className="min-w-0 truncate">{label}</span>
									</button>
								</Tooltip>

								<button
									type="button"
									title={t("files.privateSkills.useNamed", { name: label, defaultValue: `使用 · ${label}` })}
									aria-label={t("files.privateSkills.useNamed", { name: label, defaultValue: `使用 · ${label}` })}
									onClick={() => onUseSkill(skill)}
									className="flex shrink-0 cursor-pointer items-center justify-center gap-1 rounded-full border-0 bg-transparent px-2 py-1 text-[length:var(--inno-font-size-micro)] font-medium text-inno-text-subtle transition-colors group-hover/skill:bg-[var(--inno-private-skill-soft)] group-hover/skill:text-[var(--inno-private-skill-fg)] group-focus-within/skill:bg-[var(--inno-private-skill-soft)] group-focus-within/skill:text-[var(--inno-private-skill-fg)] hover:!bg-[var(--inno-private-skill-fg)] hover:!text-[var(--inno-private-skill-on-fg)] focus-visible:outline-none focus-visible:shadow-inno-ring"
								>
									<span className="hidden group-hover/skill:inline group-focus-within/skill:inline [@media(pointer:coarse)]:inline">
										{t("files.privateSkills.useShort", "使用")}
									</span>
									<CornerDownLeft size={13} aria-hidden="true" />
								</button>
							</div>
						);
					})}

					{!hasQuery && filtered.length > DEFAULT_VISIBLE_SKILLS ? (
						<button
							type="button"
							onClick={() => setShowAll((prev) => !prev)}
							className="mt-0.5 flex w-full cursor-pointer items-center justify-center gap-1 rounded-full border-0 bg-transparent py-1.5 text-xs font-medium text-[var(--inno-private-skill-fg)] transition-colors hover:bg-[color-mix(in_srgb,var(--inno-surface)_70%,transparent)] focus-visible:outline-none focus-visible:shadow-inno-ring"
						>
							<span>
								{showAll
									? t("common.collapse", "收起")
									: t("files.privateSkills.viewAll", { count: filtered.length, defaultValue: `查看全部 ${filtered.length} 项` })}
							</span>
							{showAll ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
						</button>
					) : null}

					{!isLoading && filtered.length === 0 ? (
						hasQuery ? (
							<div className="px-2 py-2 text-xs text-inno-text-subtle">
								{t("files.privateSkills.noMatch", "没有匹配的私有技能")}
							</div>
						) : (
							<button
								type="button"
								disabled={busy}
								onClick={onTriggerImport}
								className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-full border border-dashed border-[var(--inno-private-skill-border)] bg-transparent px-3 py-2.5 text-xs font-medium text-[var(--inno-private-skill-fg)] transition-colors hover:bg-[color-mix(in_srgb,var(--inno-surface)_65%,transparent)] focus-visible:outline-none focus-visible:shadow-inno-ring disabled:opacity-50"
							>
								<Upload size={14} aria-hidden="true" />
								<span>{t("files.privateSkills.importEmpty", "导入 .md 或 .zip 技能包")}</span>
							</button>
						)
					) : null}
				</div>
			</Collapsible>

			{dragOver ? (
				<div className="pointer-events-none absolute inset-0 grid place-items-center rounded-[14px] border border-dashed border-[var(--inno-private-skill-fg)] bg-[var(--inno-private-skill-soft)] text-xs font-medium text-[var(--inno-private-skill-fg)]">
					{t("files.privateSkills.dropToImport", "松开以导入私有技能")}
				</div>
			) : null}

			{ctxMenu ? (
				<ContextMenu
					x={ctxMenu.x}
					y={ctxMenu.y}
					items={menuItems}
					onClose={() => setCtxMenu(null)}
				/>
			) : null}
		</section>
	);
}
