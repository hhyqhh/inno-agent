import { BookOpen, Check, Code2, FileText, MessageSquarePlus, Microscope, PenTool, Plus, Puzzle, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SkillDisplayCopy, SkillInfo, SkillLibraryItem } from "../../types/skills.js";
import { getFriendlySkillDescription, getFriendlySkillName } from "../../i18n/skill-descriptions.js";
import { IconButton, Tooltip } from "../ui/index.js";

// Category tiles cycle through the semantic token pairs so both themes work.
const TILE_TONES = [
	{ bg: "var(--inno-accent-soft)", fg: "var(--inno-accent)" },
	{ bg: "var(--inno-success-bg)", fg: "var(--inno-success)" },
	{ bg: "var(--inno-warning-bg)", fg: "var(--inno-warning)" },
	{ bg: "var(--inno-danger-bg)", fg: "var(--inno-danger)" },
	{ bg: "var(--inno-chip-bg)", fg: "var(--inno-text-muted)" },
];

export function tileToneFor(category: string): { bg: string; fg: string } {
	let hash = 0;
	for (let i = 0; i < category.length; i++) hash = (hash * 31 + category.charCodeAt(i)) | 0;
	return TILE_TONES[Math.abs(hash) % TILE_TONES.length];
}

export function SkillCategoryIcon({ category, size = 18 }: { category?: string; size?: number }) {
	const key = (category ?? "").toLowerCase();
	if (key.includes("教学") || key.includes("teach") || key.includes("edu") || key.includes("curriculum")) {
		return <BookOpen size={size} strokeWidth={1.8} />;
	}
	if (key.includes("开发") || key.includes("dev") || key.includes("code") || key.includes("tool")) {
		return <Code2 size={size} strokeWidth={1.8} />;
	}
	if (key.includes("内容") || key.includes("创作") || key.includes("content") || key.includes("writ")) {
		return <PenTool size={size} strokeWidth={1.8} />;
	}
	if (key.includes("文档") || key.includes("doc") || key.includes("office") || key.includes("file")) {
		return <FileText size={size} strokeWidth={1.8} />;
	}
	if (key.includes("研究") || key.includes("检索") || key.includes("research") || key.includes("search")) {
		return <Microscope size={size} strokeWidth={1.8} />;
	}
	return <Puzzle size={size} strokeWidth={1.8} />;
}

export function InstalledSkillRow({
	skill,
	displayCopy,
	category,
	onOpen,
	onUse,
	onRemove,
}: {
	skill: SkillInfo;
	displayCopy?: SkillDisplayCopy;
	category: string;
	onOpen: () => void;
	onUse: () => void;
	onRemove: () => void;
}) {
	const { t, i18n } = useTranslation();
	const tone = tileToneFor(category);
	const friendlyName = getFriendlySkillName(skill.name, i18n.language, displayCopy);
	const friendlyDescription = getFriendlySkillDescription(skill.name, i18n.language, displayCopy) || t("skills.noDescription");

	return (
		<div
			role="button"
			tabIndex={0}
			onClick={onOpen}
			onKeyDown={(e) => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					onOpen();
				}
			}}
			className="group flex min-w-0 w-full cursor-pointer items-center justify-between gap-3 rounded-xl px-3.5 py-3 text-left transition-colors hover:bg-[var(--inno-surface-muted)]"
		>
			<div className="flex min-w-0 flex-1 items-center gap-3.5">
				<span
					className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
					style={{ background: tone.bg, color: tone.fg }}
				>
					<SkillCategoryIcon category={category} size={18} />
				</span>
				<div className="min-w-0 flex-1">
					<div className="flex items-center gap-2">
						<span className="truncate text-sm font-semibold text-[var(--inno-text)]" title={skill.name}>
							{friendlyName}
						</span>
						{!skill.enabled ? (
							<span className="shrink-0 rounded bg-[var(--inno-chip-bg)] px-1.5 py-0.5 text-xs text-[var(--inno-text-subtle)]">
								{t("common.disabled", "已禁用")}
							</span>
						) : null}
					</div>
					<div className="mt-0.5 truncate text-xs text-[var(--inno-text-subtle)]">
						{friendlyDescription}
					</div>
				</div>
			</div>

			<div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
				<IconButton
					size="xs"
					variant="ghost"
					className="text-[var(--inno-danger)] opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
					aria-label={t("common.delete", "删除")}
					title={t("common.delete", "删除")}
					onClick={onRemove}
				>
					<Trash2 size={15} />
				</IconButton>
				<Tooltip label={t("skills.useSkill", "使用")}>
					<button
						type="button"
						onClick={onUse}
						className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-[var(--inno-text)] transition-colors hover:bg-[var(--inno-surface)]"
					>
						<MessageSquarePlus size={15} className="text-[var(--inno-text-muted)]" />
						<span className="hidden opacity-0 transition-opacity group-hover:inline group-hover:opacity-100">
							{t("skills.useSkill", "使用")}
						</span>
					</button>
				</Tooltip>
			</div>
		</div>
	);
}

export function LibrarySkillRow({
	item,
	displayCopy,
	category,
	isImporting,
	onOpen,
	onImport,
}: {
	item: SkillLibraryItem;
	displayCopy?: SkillDisplayCopy;
	category: string;
	isImporting: boolean;
	onOpen: () => void;
	onImport: () => void;
}) {
	const { t, i18n } = useTranslation();
	const tone = tileToneFor(category);
	const friendlyName = getFriendlySkillName(item.name, i18n.language, displayCopy);
	const friendlyDescription = getFriendlySkillDescription(item.name, i18n.language, displayCopy) || t("skills.noDescription");

	return (
		<div
			role="button"
			tabIndex={0}
			onClick={onOpen}
			onKeyDown={(e) => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					onOpen();
				}
			}}
			className="group flex min-w-0 w-full cursor-pointer items-center justify-between gap-3 rounded-xl px-3.5 py-3 text-left transition-colors hover:bg-[var(--inno-surface-muted)]"
		>
			<div className="flex min-w-0 flex-1 items-center gap-3.5">
				<span
					className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
					style={{ background: tone.bg, color: tone.fg }}
				>
					<SkillCategoryIcon category={category} size={18} />
				</span>
				<div className="min-w-0 flex-1">
					<div className="truncate text-sm font-semibold text-[var(--inno-text)]" title={item.name}>
						{friendlyName}
					</div>
					<div className="mt-0.5 truncate text-xs text-[var(--inno-text-subtle)]">
						{friendlyDescription}
					</div>
				</div>
			</div>

			<div className="shrink-0" onClick={(e) => e.stopPropagation()}>
				{item.installed ? (
					<Tooltip label={t("skills.installed", "已安装")}>
						<span className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--inno-success)]">
							<Check size={16} />
						</span>
					</Tooltip>
				) : (
					<IconButton
						size="xs"
						variant="ghost"
						shape="pill"
						disabled={isImporting}
						aria-label={isImporting ? t("skills.importing", "导入中") : t("skills.import", "导入")}
						title={isImporting ? t("skills.importing", "导入中") : t("skills.import", "导入")}
						onClick={onImport}
					>
						<Plus size={16} />
					</IconButton>
				)}
			</div>
		</div>
	);
}
