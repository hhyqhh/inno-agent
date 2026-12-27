import { useTranslation } from "react-i18next";
import { getFriendlySkillName } from "../../i18n/skill-descriptions.js";
import type { SkillDisplayCopies, SkillDisplayCopy, SkillInfo, SkillLibraryItem } from "../../types/skills.js";
import { Button, Dialog } from "../ui/index.js";

export function SkillOverwriteUpdateDialog({
	skill,
	displayCopy,
	onClose,
	onConfirm,
}: {
	skill: SkillInfo | null;
	displayCopy?: SkillDisplayCopy;
	onClose: () => void;
	onConfirm: (skillName: string) => void;
}) {
	const { t, i18n } = useTranslation();
	if (!skill) return null;
	const friendlyName = getFriendlySkillName(skill.name, i18n.language, displayCopy);

	return (
		<Dialog
			label={t("skills.updateConfirmTitle", "覆盖更新技能")}
			onClose={onClose}
			className="m-auto w-[min(420px,calc(100vw-32px))] overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-6 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
		>
			<h3 className="text-base font-semibold text-[var(--inno-text)]">
				{t("skills.updateConfirmTitle", "覆盖更新技能")}
			</h3>
			<p className="mt-2 text-sm leading-relaxed text-[var(--inno-text-muted)]">
				{t("skills.updateConfirmDesc", {
					name: friendlyName,
					defaultValue: `检测到「${friendlyName}」的本地文件可能已被修改，更新为上游版本将会覆盖本地改动，确定继续吗？`,
				})}
			</p>
			<div className="mt-5 flex items-center justify-end gap-2">
				<Button variant="secondary" size="sm" shape="pill" onClick={onClose}>
					{t("common.cancel", "取消")}
				</Button>
				<Button
					variant="primary"
					size="sm"
					shape="pill"
					onClick={() => onConfirm(skill.name)}
				>
					{t("skills.confirmUpdate", "覆盖更新")}
				</Button>
			</div>
		</Dialog>
	);
}

export function SkillBatchUpdateDialog({
	open,
	allItems,
	safeItems,
	modifiedItems,
	displayCopies,
	onClose,
	onConfirmSafeOnly,
	onConfirmAll,
}: {
	open: boolean;
	allItems: SkillLibraryItem[];
	safeItems: SkillLibraryItem[];
	modifiedItems: SkillLibraryItem[];
	displayCopies: SkillDisplayCopies;
	onClose: () => void;
	onConfirmSafeOnly: () => void;
	onConfirmAll: () => void;
}) {
	const { t, i18n } = useTranslation();
	if (!open || allItems.length === 0) return null;

	return (
		<Dialog
			label={t("skills.batchUpdateConfirmTitle", "一键更新技能")}
			onClose={onClose}
			className="m-auto w-[min(460px,calc(100vw-32px))] overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-6 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
		>
			<h3 className="text-base font-semibold text-[var(--inno-text)]">
				{t("skills.batchUpdateConfirmTitle", "一键更新技能")}
			</h3>
			<p className="mt-2 text-sm leading-relaxed text-[var(--inno-text-muted)]">
				{t("skills.batchUpdateConfirmDesc", {
					total: allItems.length,
					modified: modifiedItems.length,
					defaultValue: `共有 ${allItems.length} 个可更新技能，其中 ${modifiedItems.length} 个存在本地改动或缺少来源记录，更新为上游版本将会覆盖本地文件。`,
				})}
			</p>
			<ul className="inno-stable-scroll mt-3 max-h-40 space-y-1.5 overflow-y-auto rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-3 py-2 text-xs text-[var(--inno-text-muted)]">
				{modifiedItems.map((item) => {
					const friendlyName = getFriendlySkillName(item.name, i18n.language, displayCopies[item.name]);
					const ver = item.remoteVersion
						? (item.remoteVersion.startsWith("v") ? item.remoteVersion : `v${item.remoteVersion}`)
						: null;
					return (
						<li key={item.name} className="flex items-center justify-between gap-2">
							<span className="truncate text-[var(--inno-text)]" title={item.name}>
								{friendlyName}
							</span>
							{ver ? <span className="shrink-0 text-[var(--inno-text-subtle)]">{ver}</span> : null}
						</li>
					);
				})}
			</ul>
			<div className="mt-5 flex flex-wrap items-center justify-end gap-2">
				<Button variant="ghost" size="sm" shape="pill" onClick={onClose}>
					{t("common.cancel", "取消")}
				</Button>
				{safeItems.length > 0 ? (
					<Button variant="secondary" size="sm" shape="pill" onClick={onConfirmSafeOnly}>
						{t("skills.batchUpdateSafeOnly", {
							count: safeItems.length,
							defaultValue: `仅更新未修改 (${safeItems.length})`,
						})}
					</Button>
				) : null}
				<Button variant="primary" size="sm" shape="pill" onClick={onConfirmAll}>
					{t("skills.batchUpdateAllOverwrite", {
						count: allItems.length,
						defaultValue: `全部覆盖更新 (${allItems.length})`,
					})}
				</Button>
			</div>
		</Dialog>
	);
}

export function SkillDeleteConfirmDialog({
	skill,
	displayCopy,
	onClose,
	onConfirm,
}: {
	skill: SkillInfo | null;
	displayCopy?: SkillDisplayCopy;
	onClose: () => void;
	onConfirm: (skillName: string) => void;
}) {
	const { t, i18n } = useTranslation();
	if (!skill) return null;
	const friendlyName = getFriendlySkillName(skill.name, i18n.language, displayCopy);

	return (
		<Dialog
			label={t("skills.deleteConfirmTitle", "删除技能")}
			onClose={onClose}
			className="m-auto w-[min(420px,calc(100vw-32px))] overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-6 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
		>
			<h3 className="text-base font-semibold text-[var(--inno-text)]">
				{t("skills.deleteConfirmTitle", "删除技能")}
			</h3>
			<p className="mt-2 text-sm leading-relaxed text-[var(--inno-text-muted)]">
				{t("skills.deleteConfirmDesc", {
					name: friendlyName,
					defaultValue: `确定要删除「${friendlyName}」吗？删除后将移除本地技能文件且无法撤销。`,
				})}
			</p>
			<div className="mt-5 flex items-center justify-end gap-2">
				<Button variant="secondary" size="sm" shape="pill" onClick={onClose}>
					{t("common.cancel", "取消")}
				</Button>
				<Button
					variant="danger"
					size="sm"
					shape="pill"
					onClick={() => onConfirm(skill.name)}
				>
					{t("common.delete", "删除")}
				</Button>
			</div>
		</Dialog>
	);
}
