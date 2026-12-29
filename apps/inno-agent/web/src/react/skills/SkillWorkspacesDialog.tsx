import { Folder, Lock, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import type { SkillDisplayCopy } from "../../types/skills.js";
import { getFriendlySkillName } from "../../i18n/skill-descriptions.js";
import { resolveEffectiveWorkspaceSkillScope } from "../../utils/workspace-skills.js";
import { Button, Checkbox, Dialog, IconButton } from "../ui/index.js";

export function SkillWorkspacesDialog({
	skillName,
	displayCopy,
	workspaces,
	savingKeys,
	onToggleWorkspace,
	onClose,
}: {
	skillName: string | null;
	displayCopy?: SkillDisplayCopy;
	workspaces: WorkspaceMeta[];
	savingKeys?: ReadonlySet<string>;
	onToggleWorkspace: (workspace: WorkspaceMeta, assign: boolean) => void;
	onClose: () => void;
}) {
	const { t, i18n } = useTranslation();
	if (!skillName) return null;

	const friendlyName = getFriendlySkillName(skillName, i18n.language, displayCopy);

	return (
		<Dialog
			label={t("skills.manageWorkspacesTitle", { name: friendlyName, defaultValue: `管理「${friendlyName}」所属工作区` })}
			onClose={onClose}
			className="m-auto flex max-h-[min(80vh,100%)] w-[min(460px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-0 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
		>
			<div className="flex min-h-0 flex-1 flex-col">
				<div className="flex shrink-0 items-start justify-between gap-3 px-6 pb-2 pt-5">
					<div className="min-w-0">
						<h3 className="truncate text-base font-semibold tracking-tight text-[var(--inno-text)]">
							{t("skills.manageWorkspacesTitle", { name: friendlyName, defaultValue: `管理「${friendlyName}」所属工作区` })}
						</h3>
						<p className="mt-1 text-xs leading-relaxed text-[var(--inno-text-subtle)]">
							{t("skills.assignWorkspacesHint")}
						</p>
					</div>
					<IconButton
						size="xs"
						shape="pill"
						aria-label={t("common.close")}
						title={t("common.close")}
						onClick={onClose}
					>
						<X size={15} />
					</IconButton>
				</div>

				<div className="inno-stable-scroll min-h-0 flex-1 overflow-y-auto px-6 py-3">
					{workspaces.length === 0 ? (
						<div className="py-8 text-center text-xs text-[var(--inno-text-subtle)]">
							{t("skills.assignWorkspacesEmpty")}
						</div>
					) : (
						<div className="flex flex-col gap-1.5">
							{workspaces.map((ws) => {
								const isPrivate = Boolean(ws.privateSkillNames?.includes(skillName));
								const isSelected = Boolean(ws.skillNames?.includes(skillName));
								const isAllScope = !isPrivate && !isSelected && resolveEffectiveWorkspaceSkillScope(ws) === "all";
								const checked = isPrivate || isSelected;
								const busy = Boolean(savingKeys?.has(`${skillName}:${ws.id}`));

								return (
									<label
										key={ws.id}
										className={`flex cursor-pointer items-center gap-3 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] px-3.5 py-2.5 transition-colors duration-[var(--inno-dur-fast)] hover:border-[var(--inno-border-strong)]${isPrivate || busy ? " opacity-75" : ""}`}
									>
										<Checkbox
											checked={checked}
											disabled={isPrivate || busy}
											onChange={() => onToggleWorkspace(ws, !isSelected)}
										/>
										{isPrivate ? (
											<Lock size={14} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
										) : (
											<Folder size={14} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
										)}
										<span className="min-w-0 flex-1 truncate text-sm text-[var(--inno-text)]">
											{ws.name}
										</span>
										{isPrivate ? (
											<span className="shrink-0 rounded-full bg-[var(--inno-surface-muted)] px-2 py-0.5 text-xs text-[var(--inno-text-subtle)]">
												{t("skills.privateInWorkspace")}
											</span>
										) : isAllScope ? (
											<span className="shrink-0 rounded-full bg-[var(--inno-surface-muted)] px-2 py-0.5 text-xs text-[var(--inno-text-subtle)]">
												{t("home.skillScopeAll")}
											</span>
										) : null}
									</label>
								);
							})}
						</div>
					)}
				</div>

				<div className="flex shrink-0 items-center justify-end px-6 pb-5 pt-2">
					<Button variant="primary" size="sm" shape="pill" className="px-5" onClick={onClose}>
						{t("common.done", "完成")}
					</Button>
				</div>
			</div>
		</Dialog>
	);
}
