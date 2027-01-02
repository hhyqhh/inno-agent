import { useTranslation } from "react-i18next";
import { getFriendlySkillName } from "../../i18n/skill-descriptions.js";
import type { SkillDisplayCopies, SkillDisplayCopy, SkillInfo, SkillLibraryItem } from "../../types/skills.js";
import { ConfirmCard, Dialog, PromptButton } from "../ui/index.js";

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
	const title = t("skills.updateConfirmTitle", "覆盖更新技能");

	return (
		<Dialog
			role="alertdialog"
			label={title}
			className="inno-prompt-dialog"
			onClose={onClose}
		>
			<ConfirmCard
				className="w-[min(432px,calc(100vw-32px))]"
				title={title}
				description={t("skills.updateConfirmDesc", {
					name: friendlyName,
					defaultValue: `检测到「${friendlyName}」的本地文件可能已被修改，更新为上游版本将会覆盖本地改动，确定继续吗？`,
				})}
				actions={
					<>
						<PromptButton variant="secondary" onClick={onClose}>
							{t("common.cancel", "取消")}
						</PromptButton>
						<PromptButton variant="danger" onClick={() => onConfirm(skill.name)}>
							{t("skills.confirmUpdate", "覆盖更新")}
						</PromptButton>
					</>
				}
			/>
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
	const title = t("skills.batchUpdateConfirmTitle", "一键更新技能");

	return (
		<Dialog
			label={title}
			className="inno-prompt-dialog"
			onClose={onClose}
		>
			<ConfirmCard
				className="w-[min(468px,calc(100vw-32px))]"
				title={title}
				description={t("skills.batchUpdateConfirmDesc", {
					total: allItems.length,
					modified: modifiedItems.length,
					defaultValue: `共有 ${allItems.length} 个可更新技能，其中 ${modifiedItems.length} 个存在本地改动或缺少来源记录，更新为上游版本将会覆盖本地文件。`,
				})}
				actions={
					safeItems.length > 0 ? (
						<>
							<PromptButton variant="ghost-danger" className="mr-auto" onClick={onConfirmAll}>
								{t("skills.batchUpdateAllOverwrite", {
									count: allItems.length,
									defaultValue: `全部覆盖更新 (${allItems.length})`,
								})}
							</PromptButton>
							<PromptButton variant="secondary" onClick={onClose}>
								{t("common.cancel", "取消")}
							</PromptButton>
							<PromptButton variant="primary" onClick={onConfirmSafeOnly}>
								{t("skills.batchUpdateSafeOnly", {
									count: safeItems.length,
									defaultValue: `仅更新未修改 (${safeItems.length})`,
								})}
							</PromptButton>
						</>
					) : (
						<>
							<PromptButton variant="secondary" onClick={onClose}>
								{t("common.cancel", "取消")}
							</PromptButton>
							<PromptButton variant="danger" onClick={onConfirmAll}>
								{t("skills.batchUpdateAllOverwrite", {
									count: allItems.length,
									defaultValue: `全部覆盖更新 (${allItems.length})`,
								})}
							</PromptButton>
						</>
					)
				}
			>
				<ul className="inno-stable-scroll max-h-44 divide-y divide-inno-border/75 overflow-y-auto inno-corner-md bg-inno-surface-muted/85 px-4 py-1 text-xs text-inno-text-muted">
					{modifiedItems.map((item) => {
						const friendlyName = getFriendlySkillName(item.name, i18n.language, displayCopies[item.name]);
						const ver = item.remoteVersion
							? (item.remoteVersion.startsWith("v") ? item.remoteVersion : `v${item.remoteVersion}`)
							: null;
						return (
							<li key={item.name} className="flex items-center justify-between gap-3 py-2.5">
								<span className="truncate font-medium text-inno-text" title={item.name}>
									{friendlyName}
								</span>
								{ver ? <span className="shrink-0 text-inno-text-subtle">{ver}</span> : null}
							</li>
						);
					})}
				</ul>
			</ConfirmCard>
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
	const title = t("skills.deleteConfirmTitle", "删除技能");

	return (
		<Dialog
			role="alertdialog"
			label={title}
			className="inno-prompt-dialog"
			onClose={onClose}
		>
			<ConfirmCard
				className="w-[min(432px,calc(100vw-32px))]"
				title={title}
				description={t("skills.deleteConfirmDesc", {
					name: friendlyName,
					defaultValue: `确定要删除「${friendlyName}」吗？删除后将移除本地技能文件且无法撤销。`,
				})}
				actions={
					<>
						<PromptButton variant="secondary" onClick={onClose}>
							{t("common.cancel", "取消")}
						</PromptButton>
						<PromptButton variant="danger" onClick={() => onConfirm(skill.name)}>
							{t("common.delete", "删除")}
						</PromptButton>
					</>
				}
			/>
		</Dialog>
	);
}
