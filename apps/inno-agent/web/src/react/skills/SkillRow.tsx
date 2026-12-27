import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "motion/react";
import { ArrowUpCircle, Check, Folder, MessageSquarePlus, Plus, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SkillDisplayCopy, SkillInfo, SkillLibraryItem } from "../../types/skills.js";
import { getFriendlySkillDescription, getFriendlySkillName } from "../../i18n/skill-descriptions.js";
import type { SkillWorkspaceUsage } from "../../utils/workspace-skills.js";
import { Button, IconButton, Spinner, Tooltip } from "../ui/index.js";
import { SkillBadge } from "./SkillGlyph.js";

export type InstallPhase = "idle" | "installing" | "success";

/**
 * Tracks a library skill's install progress and post-install confirmation window.
 * Keeps the success confirmation visible briefly before settling into the steady
 * installed state so hovering right after click never causes an abrupt swap.
 */
export function useInstallTransition(installed: boolean, isImporting: boolean) {
	const reduced = useReducedMotion();
	const [phase, setPhase] = useState<InstallPhase>(() => (isImporting ? "installing" : "idle"));
	const [progress, setProgress] = useState(() => (isImporting ? 16 : 0));
	const [barFading, setBarFading] = useState(false);
	const [wasUpdate, setWasUpdate] = useState(() => installed && isImporting);
	const wasImportingRef = useRef(isImporting);

	useEffect(() => {
		if (isImporting) {
			if (!wasImportingRef.current) {
				setWasUpdate(installed);
			}
			wasImportingRef.current = true;
			setPhase("installing");
			setBarFading(false);
			setProgress((prev) => (prev > 14 ? prev : 18));

			if (reduced) {
				setProgress(68);
				return;
			}
			const interval = window.setInterval(() => {
				setProgress((prev) => {
					const remaining = 88 - prev;
					if (remaining <= 0.5) return 88;
					return Math.min(88, prev + Math.max(2, remaining * 0.24));
				});
			}, 220);
			return () => window.clearInterval(interval);
		}

		if (wasImportingRef.current) {
			wasImportingRef.current = false;
			if (installed) {
				setPhase("success");
				setProgress(100);
				setBarFading(false);
				const fadeTimer = window.setTimeout(() => setBarFading(true), reduced ? 900 : 1000);
				const doneTimer = window.setTimeout(() => {
					setPhase("idle");
					setProgress(0);
					setBarFading(false);
				}, reduced ? 1100 : 1600);
				return () => {
					window.clearTimeout(fadeTimer);
					window.clearTimeout(doneTimer);
				};
			}
		}

		setPhase("idle");
		setProgress(0);
		setBarFading(false);
	}, [isImporting, installed, reduced]);

	return { phase, progress, barFading, reduced, wasUpdate };
}

export function InstallProgressBar({
	phase,
	progress,
	barFading,
	reduced,
}: {
	phase: InstallPhase;
	progress: number;
	barFading: boolean;
	reduced: boolean | null;
}) {
	if (phase === "idle") return null;
	const isSuccess = phase === "success";
	return (
		<div
			role="progressbar"
			aria-valuemin={0}
			aria-valuemax={100}
			aria-valuenow={Math.round(progress)}
			className={`pointer-events-none absolute inset-x-0 bottom-0 h-[3px] overflow-hidden bg-[var(--inno-surface-muted)] ${
				reduced ? "" : "transition-opacity duration-[var(--inno-dur-modal)] ease-[var(--inno-ease-out)]"
			} ${barFading ? "opacity-0" : "opacity-100"}`}
		>
			<div
				className={`h-full rounded-r-full ${
					reduced ? "" : "transition-[width,background-color] duration-[var(--inno-dur-modal)] ease-[var(--inno-ease-out)]"
				}`}
				style={{
					width: `${progress}%`,
					background: isSuccess ? "var(--inno-success)" : "var(--inno-accent)",
				}}
			/>
		</div>
	);
}

/** Soft brand-accent pill style so "Use" reads distinct from neutral "+ Import". */
export const SKILL_USE_BUTTON_CLASS =
	"!border-[color-mix(in_srgb,var(--inno-accent)_22%,transparent)] !bg-[var(--inno-accent-soft)] !text-[var(--inno-accent)] hover:!border-[color-mix(in_srgb,var(--inno-accent)_36%,transparent)] hover:!bg-[color-mix(in_srgb,var(--inno-accent)_16%,var(--inno-surface))]";

const SKILL_CARD_BASE =
	"group relative overflow-hidden flex h-full min-w-0 w-full cursor-pointer items-center gap-3.5 rounded-lg border bg-[var(--inno-surface)] px-3.5 py-3 text-left transition-[background-color,border-color] duration-[var(--inno-dur-ui)] ease-[var(--inno-ease-out)] focus-visible:outline-none focus-visible:border-[var(--inno-border-strong)]";

function SkillWorkspaceCountPill({
	usages,
	onManageWorkspaces,
}: {
	usages?: SkillWorkspaceUsage[];
	onManageWorkspaces?: () => void;
}) {
	const { t, i18n } = useTranslation();
	if (!usages || usages.length === 0) return null;
	const sep = i18n.language.toLowerCase().startsWith("zh") ? "、" : ", ";
	const names = usages.map((u) => u.name).join(sep);
	const content = (
		<>
			<Folder size={11} className="shrink-0" aria-hidden="true" />
			<span>{usages.length}</span>
		</>
	);
	const pill = onManageWorkspaces ? (
		<button
			type="button"
			onClick={(e) => {
				e.stopPropagation();
				onManageWorkspaces();
			}}
			className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full bg-[var(--inno-surface-muted)] px-1.5 py-0.5 text-xs text-[var(--inno-text-subtle)] transition-colors duration-[var(--inno-dur-fast)] hover:text-[var(--inno-text)]"
			aria-label={`${t("skills.usedInWorkspaces")}: ${names}`}
		>
			{content}
		</button>
	) : (
		<span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--inno-surface-muted)] px-1.5 py-0.5 text-xs text-[var(--inno-text-subtle)]">
			{content}
		</span>
	);

	return (
		<Tooltip label={t("skills.usedInWorkspaces")} description={names} side="top" tier="info">
			{pill}
		</Tooltip>
	);
}

export function InstalledSkillRow({
	skill,
	displayCopy,
	category,
	hasUpdate,
	isUpdating,
	workspaceUsages,
	onManageWorkspaces,
	onOpen,
	onUpdate,
	onUse,
	onRemove,
}: {
	skill: SkillInfo;
	displayCopy?: SkillDisplayCopy;
	category: string;
	hasUpdate?: boolean;
	isUpdating?: boolean;
	workspaceUsages?: SkillWorkspaceUsage[];
	onManageWorkspaces?: () => void;
	onOpen: () => void;
	onUpdate?: () => void;
	onUse: () => void;
	onRemove: () => void;
}) {
	const { t, i18n } = useTranslation();
	const friendlyName = getFriendlySkillName(skill.name, i18n.language, displayCopy);
	const friendlyDescription = getFriendlySkillDescription(skill.name, i18n.language, displayCopy) || t("skills.noDescription");
	const { phase, progress, barFading, reduced } = useInstallTransition(true, Boolean(isUpdating));
	const isJustUpdated = phase === "success";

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
			className={`${SKILL_CARD_BASE} ${
				isJustUpdated
					? "border-[var(--inno-success-border)] bg-[color-mix(in_srgb,var(--inno-success)_4%,var(--inno-surface))]"
					: "border-[var(--inno-border)] hover:border-[var(--inno-border-strong)] hover:bg-[var(--inno-surface-raised)]"
			}${!skill.enabled ? " opacity-75" : ""}`}
		>
			<SkillBadge name={skill.name} category={category} size="md" />

			<div className="min-w-0 flex-1">
				<div className="flex min-w-0 items-center gap-1.5">
					<span className="truncate text-sm font-semibold text-[var(--inno-text)]" title={skill.name}>
						{friendlyName}
					</span>
					{hasUpdate && !isJustUpdated ? (
						<span className="shrink-0 rounded-full bg-[var(--inno-accent-soft)] px-2 py-0.5 text-xs font-medium text-[var(--inno-accent)]">
							{t("skills.updateAvailable", "可更新")}
						</span>
					) : null}
					<SkillWorkspaceCountPill usages={workspaceUsages} onManageWorkspaces={onManageWorkspaces} />
					{!skill.enabled ? (
						<span className="shrink-0 rounded-full bg-[var(--inno-chip-bg)] px-2 py-0.5 text-xs text-[var(--inno-text-subtle)]">
							{t("common.disabled", "已禁用")}
						</span>
					) : null}
				</div>

				<p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[var(--inno-text-subtle)]">
					{friendlyDescription}
				</p>
			</div>

			<div className="flex shrink-0 items-center gap-1.5 self-center" onClick={(e) => e.stopPropagation()}>
				<IconButton
					size="xs"
					variant="ghost"
					shape="pill"
					className="text-[var(--inno-danger)] opacity-0 transition-opacity duration-[var(--inno-dur-ui)] group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
					aria-label={t("common.delete", "删除")}
					title={t("common.delete", "删除")}
					onClick={onRemove}
				>
					<Trash2 size={14} />
				</IconButton>
				{isJustUpdated ? (
					<span className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-full bg-[var(--inno-success-bg)] px-2.5 text-xs font-medium text-[var(--inno-success)]">
						<Check size={13} strokeWidth={2.2} />
						<span>{t("skills.justUpdated", "已更新")}</span>
					</span>
				) : (hasUpdate || isUpdating) && onUpdate ? (
					<Button
						size="xs"
						variant="secondary"
						shape="pill"
						className="shrink-0 whitespace-nowrap"
						disabled={Boolean(isUpdating)}
						onClick={onUpdate}
					>
						{isUpdating ? <Spinner size={12} /> : <ArrowUpCircle size={13} />}
						<span>{isUpdating ? t("skills.updating", "更新中…") : t("skills.updateSkill", "更新")}</span>
					</Button>
				) : null}
				<Button
					size="xs"
					variant="secondary"
					shape="pill"
					className={`shrink-0 ${SKILL_USE_BUTTON_CLASS}`}
					onClick={onUse}
				>
					<MessageSquarePlus size={13} />
					<span>{t("skills.useSkill", "使用")}</span>
				</Button>
			</div>

			<InstallProgressBar phase={phase} progress={progress} barFading={barFading} reduced={reduced} />
		</div>
	);
}

export function LibrarySkillRow({
	item,
	displayCopy,
	category,
	isImporting,
	workspaceUsages,
	onManageWorkspaces,
	onOpen,
	onImport,
	onUpdate,
	onUse,
}: {
	item: SkillLibraryItem;
	displayCopy?: SkillDisplayCopy;
	category: string;
	isImporting: boolean;
	workspaceUsages?: SkillWorkspaceUsage[];
	onManageWorkspaces?: () => void;
	onOpen: () => void;
	onImport: () => void;
	onUpdate?: () => void;
	onUse?: () => void;
}) {
	const { t, i18n } = useTranslation();
	const friendlyName = getFriendlySkillName(item.name, i18n.language, displayCopy);
	const friendlyDescription = getFriendlySkillDescription(item.name, i18n.language, displayCopy) || t("skills.noDescription");
	const { phase, progress, barFading, reduced, wasUpdate } = useInstallTransition(item.installed, isImporting);
	const isJustInstalled = phase === "success";
	const showSteadyInstalled = item.installed && !isJustInstalled;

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
			className={`${SKILL_CARD_BASE} ${
				isJustInstalled
					? "border-[var(--inno-success-border)] bg-[color-mix(in_srgb,var(--inno-success)_4%,var(--inno-surface))]"
					: "border-[var(--inno-border)] hover:border-[var(--inno-border-strong)] hover:bg-[var(--inno-surface-raised)]"
			}`}
		>
			<SkillBadge name={item.name} category={category} size="md" />

			<div className="min-w-0 flex-1">
				<div className="flex min-w-0 items-center gap-1.5">
					<span className="truncate text-sm font-semibold text-[var(--inno-text)]" title={item.name}>
						{friendlyName}
					</span>
					{showSteadyInstalled ? (
						item.hasUpdate ? (
							<span className="inline-flex shrink-0 items-center rounded-full bg-[var(--inno-accent-soft)] px-2 py-0.5 text-xs font-medium text-[var(--inno-accent)]">
								{t("skills.updateAvailable", "可更新")}
							</span>
						) : (
							<span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[var(--inno-success-bg)] px-2 py-0.5 text-xs font-medium text-[var(--inno-success)]">
								<Check size={11} strokeWidth={2.4} />
								<span>{t("skills.installed", "已安装")}</span>
							</span>
						)
					) : null}
					<SkillWorkspaceCountPill usages={workspaceUsages} onManageWorkspaces={item.installed ? onManageWorkspaces : undefined} />
				</div>

				<p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[var(--inno-text-subtle)]">
					{friendlyDescription}
				</p>
			</div>

			{/* Fixed-width action slot prevents button label transitions from reflowing card text. */}
			<div className="flex min-w-[88px] shrink-0 items-center justify-end gap-1.5 self-center" onClick={(e) => e.stopPropagation()}>
				{isJustInstalled ? (
					<span className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-full bg-[var(--inno-success-bg)] px-2.5 text-xs font-medium text-[var(--inno-success)]">
						<Check size={13} strokeWidth={2.2} />
						<span>{wasUpdate ? t("skills.justUpdated", "已更新") : t("skills.justInstalled", "安装成功")}</span>
					</span>
				) : item.installed ? (
					<>
						{(item.hasUpdate && onUpdate) || isImporting ? (
							<Button
								size="xs"
								variant="secondary"
								shape="pill"
								className="whitespace-nowrap"
								disabled={isImporting || !onUpdate}
								onClick={onUpdate}
							>
								{isImporting ? <Spinner size={12} /> : <ArrowUpCircle size={13} />}
								<span>{isImporting ? t("skills.updating", "更新中…") : t("skills.updateSkill", "更新")}</span>
							</Button>
						) : null}
						{onUse ? (
							<Button
								size="xs"
								variant="secondary"
								shape="pill"
								className={`whitespace-nowrap ${SKILL_USE_BUTTON_CLASS}`}
								onClick={onUse}
							>
								<MessageSquarePlus size={13} />
								<span>{t("skills.useSkill", "使用")}</span>
							</Button>
						) : null}
					</>
				) : (
					<Button
						size="xs"
						variant="secondary"
						shape="pill"
						className="whitespace-nowrap"
						disabled={isImporting}
						aria-label={isImporting ? t("skills.importing", "导入中…") : t("skills.import", "导入")}
						onClick={onImport}
					>
						{isImporting ? <Spinner size={12} /> : <Plus size={13} />}
						<span>{isImporting ? t("skills.importing", "导入中…") : t("skills.import", "导入")}</span>
					</Button>
				)}
			</div>

			<InstallProgressBar phase={phase} progress={progress} barFading={barFading} reduced={reduced} />
		</div>
	);
}
