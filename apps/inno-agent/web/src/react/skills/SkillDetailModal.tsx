import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpCircle, Folder, FolderCode, MessageSquarePlus, Plus, X } from "lucide-react";
import type { SkillDisplayCopy, SkillInfo, SkillLibraryItem } from "../../types/skills.js";
import { getSkillContent, getSkillLibraryContent } from "../../api/skills.js";
import { getFriendlySkillDescription, getFriendlySkillName } from "../../i18n/skill-descriptions.js";
import { extractSkillVersion, stripSkillFrontmatter } from "../../utils/skill-markdown.js";
import type { SkillWorkspaceUsage } from "../../utils/workspace-skills.js";
import { Button, Dialog, IconButton, Switch } from "../ui/index.js";
import { WorkingLogo } from "../ui/index.js";
import { MarkdownArtifact } from "../MarkdownArtifact.js";
import { SkillBadge } from "./SkillGlyph.js";

export function SkillDetailModal({
	skill,
	libraryItem,
	displayCopy,
	isImporting,
	hasUpdate,
	remoteVersion,
	isUpdating,
	workspaceUsages = [],
	onManageWorkspaces,
	onUpdate,
	onClose,
	onToggleEnabled,
	onUse,
	onImport,
	onOpenFiles,
}: {
	skill?: SkillInfo | null;
	libraryItem?: SkillLibraryItem | null;
	displayCopy?: SkillDisplayCopy;
	isImporting?: boolean;
	hasUpdate?: boolean;
	remoteVersion?: string;
	isUpdating?: boolean;
	workspaceUsages?: SkillWorkspaceUsage[];
	onManageWorkspaces?: () => void;
	onUpdate?: () => void;
	onClose: () => void;
	onToggleEnabled?: (enabled: boolean) => void;
	onUse?: () => void;
	onImport?: () => void;
	onOpenFiles?: () => void;
}) {
	const { t, i18n } = useTranslation();
	const target = skill ?? libraryItem;
	const [rawMarkdown, setRawMarkdown] = useState<string | null>(null);
	const [isLoadingContent, setIsLoadingContent] = useState(false);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [retryToken, setRetryToken] = useState(0);

	useEffect(() => {
		if (!target) {
			setRawMarkdown(null);
			setIsLoadingContent(false);
			setLoadError(null);
			return;
		}
		let cancelled = false;
		setIsLoadingContent(true);
		setLoadError(null);
		setRawMarkdown(null);
		const loader = skill ? getSkillContent(skill.name) : getSkillLibraryContent(target.name);
		void loader
			.then((res) => {
				if (!cancelled) setRawMarkdown(res.content ?? "");
			})
			.catch((err) => {
				if (!cancelled) {
					setRawMarkdown(null);
					setLoadError(err instanceof Error ? err.message : t("skills.loadContentFailed", "加载失败，请重试"));
				}
			})
			.finally(() => {
				if (!cancelled) setIsLoadingContent(false);
			});
		return () => {
			cancelled = true;
		};
	}, [skill?.name, skill?.updatedAt, libraryItem?.name, retryToken]);

	if (!target) return null;

	const friendlyName = getFriendlySkillName(target.name, i18n.language, displayCopy);
	const friendlyDescription = getFriendlySkillDescription(target.name, i18n.language, displayCopy) || t("skills.noDescription");
	const category = target.category ?? "";
	const cleanedMarkdown = rawMarkdown ? stripSkillFrontmatter(rawMarkdown) : "";
	const version = rawMarkdown ? extractSkillVersion(rawMarkdown) : null;
	const updatedLabel = skill?.updatedAt
		? (() => {
				const d = new Date(skill.updatedAt);
				return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString(i18n.language, { year: "numeric", month: "2-digit", day: "2-digit" });
			})()
		: null;
	const metaItems: string[] = [];
	if (category) metaItems.push(t(`categories.${category}`, category));
	metaItems.push(skill ? t("skills.sourceLocal", "本地已安装") : t("skills.sourceLibrary", "技能库"));
	if (updatedLabel) metaItems.push(t("skills.updatedAtLabel", { date: updatedLabel, defaultValue: `更新于 ${updatedLabel}` }));
	if (version) metaItems.push(version.startsWith("v") ? version : `v${version}`);

	return (
		<Dialog
			label={friendlyName}
			onClose={onClose}
			className="m-auto w-[min(600px,calc(100vw-32px))] max-h-[82vh] overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-0 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
		>
			<div className="flex max-h-[82vh] flex-col">
				{/* Header */}
				<div className="flex items-start justify-between gap-3 px-6 pb-3 pt-5">
					<div className="flex min-w-0 items-center gap-3">
						<SkillBadge name={target.name} category={category} size="md" />
						<div className="min-w-0">
							<h3 className="truncate text-base font-semibold leading-snug text-[var(--inno-text)]" title={target.name}>
								{friendlyName}
							</h3>
							<div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-[var(--inno-text-subtle)]">
								{metaItems.map((item, idx) => (
									<span key={item} className="inline-flex items-center gap-1.5">
										{idx > 0 ? <span aria-hidden="true">·</span> : null}
										<span>{item}</span>
									</span>
								))}
								{skill && onManageWorkspaces ? (
									<span className="inline-flex items-center gap-1.5">
										<span aria-hidden="true">·</span>
										<button
											type="button"
											onClick={onManageWorkspaces}
											className="inline-flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-xs text-[var(--inno-text-muted)] transition-colors duration-[var(--inno-dur-fast)] hover:bg-[var(--inno-surface-muted)] hover:text-[var(--inno-text)]"
										>
											<Folder size={11} className="shrink-0" aria-hidden="true" />
											<span>
												{workspaceUsages.length > 0
													? (() => {
															const sep = i18n.language.toLowerCase().startsWith("zh") ? "、" : ", ";
															return workspaceUsages.length <= 2
																? t("skills.usedInWorkspaceNames", {
																		names: workspaceUsages.map((u) => u.name).join(sep),
																		defaultValue: `已用于 ${workspaceUsages.map((u) => u.name).join(sep)}`,
																	})
																: t("skills.usedInWorkspaceNamesMore", {
																		names: workspaceUsages.slice(0, 2).map((u) => u.name).join(sep),
																		count: workspaceUsages.length,
																		defaultValue: `已用于 ${workspaceUsages.slice(0, 2).map((u) => u.name).join(sep)} 等 ${workspaceUsages.length} 个工作区`,
																	});
														})()
													: t("skills.assignWorkspaces", "分配到工作区")}
											</span>
										</button>
									</span>
								) : null}
							</div>
						</div>
					</div>

					<div className="flex shrink-0 items-center gap-3 pt-0.5">
						{skill && onToggleEnabled ? (
							<label className="flex items-center gap-2 text-xs text-[var(--inno-text-muted)]">
								<span>{skill.enabled ? t("common.enabled", "已启用") : t("common.disabled", "已停用")}</span>
								<Switch
									checked={skill.enabled}
									onChange={onToggleEnabled}
									aria-label={t("skills.toggleEnable", "启用或停用技能")}
								/>
							</label>
						) : null}
						<IconButton
							size="xs"
							variant="ghost"
							shape="pill"
							aria-label={t("common.close", "关闭")}
							title={t("common.close", "关闭")}
							onClick={onClose}
						>
							<X size={16} />
						</IconButton>
					</div>
				</div>

				{/* Body */}
				<div className="inno-stable-scroll flex-1 space-y-4 overflow-y-auto px-6 pb-2">
					<p className="text-sm leading-relaxed text-[var(--inno-text-muted)]">
						{friendlyDescription}
					</p>

					{skill && skill.diagnostics.length > 0 ? (
						<div className="rounded-lg bg-[var(--inno-warning-bg)] px-3 py-2 text-xs text-[var(--inno-warning)]">
							{skill.diagnostics.join("；")}
						</div>
					) : null}

					<div className="inno-stable-scroll max-h-[380px] overflow-y-auto rounded-xl bg-[var(--inno-surface-muted)] px-5 py-4">
						<div className="mb-2 flex items-center justify-between gap-2 text-xs text-[var(--inno-text-subtle)]">
							<span>{t("skills.fromSkillMd", "以下内容来自技能 SKILL.md 原文")}</span>
							{skill && onOpenFiles ? (
								<Button variant="ghost" size="compact" shape="pill" onClick={onOpenFiles}>
									<FolderCode size={13} />
									{t("skills.openFiles", "文件与源码")}
								</Button>
							) : null}
						</div>

						{isLoadingContent ? (
							<div className="flex flex-col items-center justify-center gap-2.5 py-12 text-xs text-[var(--inno-text-subtle)]">
								<WorkingLogo />
								<span>{skill ? t("common.loading", "加载中...") : t("skills.loadingRemote", "正在联网加载 SKILL.md...")}</span>
							</div>
						) : loadError ? (
							<div className="flex items-center justify-between gap-3 py-4 text-xs text-[var(--inno-danger)]">
								<span className="truncate">{loadError}</span>
								<Button variant="secondary" size="compact" shape="pill" onClick={() => setRetryToken((n) => n + 1)}>
									{t("common.retry", "重试")}
								</Button>
							</div>
						) : cleanedMarkdown ? (
							<div className="text-sm [&>*:first-child]:mt-0">
								<MarkdownArtifact content={cleanedMarkdown} compact />
							</div>
						) : (
							<div className="py-4 text-xs text-[var(--inno-text-subtle)]">
								{t("skills.noContent", "暂无更多说明内容")}
							</div>
						)}
					</div>
				</div>

				{/* Footer */}
				<div className="flex items-center justify-end gap-2 px-6 pb-5 pt-3">
					{skill && hasUpdate && onUpdate ? (
						<Button variant="secondary" size="sm" shape="pill" disabled={isUpdating} onClick={onUpdate}>
							<ArrowUpCircle size={14} />
							{isUpdating
								? t("skills.updating", "更新中…")
								: remoteVersion
									? t("skills.updateToVersion", {
											version: remoteVersion.startsWith("v") ? remoteVersion : `v${remoteVersion}`,
											defaultValue: `更新到 ${remoteVersion.startsWith("v") ? remoteVersion : `v${remoteVersion}`}`,
										})
									: t("skills.updateSkill", "更新")}
						</Button>
					) : null}
					{skill && onUse ? (
						<Button variant="primary" size="sm" shape="pill" onClick={onUse}>
							<MessageSquarePlus size={14} />
							{t("skills.useSkill", "使用")}
						</Button>
					) : libraryItem && !libraryItem.installed && onImport ? (
						<Button variant="primary" size="sm" shape="pill" disabled={isImporting} onClick={onImport}>
							<Plus size={14} />
							{isImporting ? t("skills.importing", "导入中...") : t("skills.import", "导入")}
						</Button>
					) : null}
				</div>
			</div>
		</Dialog>
	);
}
