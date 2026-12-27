import {
	useUITransition,
	DropdownMenu,
	DropdownMenuChoiceItem,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
	Checkbox,
	ConfirmCard,
	Dialog,
	IconButton,
	PromptButton,
} from "../ui/index.js";
import { AlertTriangle, ChevronDown, Shield, ShieldAlert, ShieldCheck } from "lucide-react";
import { motion } from "motion/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { useSettingsStore } from "../../stores/settings-store.js";
import type { PermissionPolicyMode } from "../../types/settings.js";

const MODES: PermissionPolicyMode[] = ["default", "auto", "yolo"];

const MODE_ICONS: Record<PermissionPolicyMode, typeof Shield> = {
	default: Shield,
	auto: ShieldCheck,
	yolo: ShieldAlert,
};

/**
 * Permission policy mode switcher for the composer. The same three modes as
 * Settings → General → Tool permissions (default / auto / yolo), exposed next
 * to the input box so the learner can loosen or tighten approval right where
 * the approval cards appear. Global setting, takes effect immediately (the
 * plugin re-reads its config on resources reload).
 *
 * Three trigger variants: the legacy compact `icon` button, the InnoSpark
 * `pill` for the welcome composer row, and the frameless `inline` control used
 * inside an active conversation. Switching to yolo from a labeled trigger
 * first passes through a risk confirmation modal (mirrors the design mockup's
 * 允许完全访问 dialog); the active yolo label renders red ("full access").
 */
export function PermissionModeControl({ variant = "icon" }: { variant?: "icon" | "pill" | "inline" }) {
	const uiTransition = useUITransition();
	const { t } = useTranslation();
	const state = useSettingsStore(
		useShallow((s) => ({
			mode: s.settings?.plugins?.permissionSystem?.mode ?? "default",
			isSaving: s.isSavingPermissionMode,
		})),
	);
	const [open, setOpen] = useState(false);
	const [riskOpen, setRiskOpen] = useState(false);
	const [riskAccepted, setRiskAccepted] = useState(false);

	const selectMode = (mode: PermissionPolicyMode, active: boolean) => {
		setOpen(false);
		if (active) return;
		// Yolo (完全权限) removes the approval step entirely — require an
		// explicit risk confirmation before persisting the switch.
		if (mode === "yolo") {
			setRiskAccepted(false);
			setRiskOpen(true);
			return;
		}
		void useSettingsStore.getState().savePermissionMode(mode).catch(() => undefined);
	};

	const confirmRisk = () => {
		setRiskOpen(false);
		void useSettingsStore.getState().savePermissionMode("yolo").catch(() => undefined);
	};

	const TriggerIcon = MODE_ICONS[state.mode];

	return (
		<DropdownMenu open={open} onOpenChange={setOpen}>
			<DropdownMenuTrigger asChild>
				{variant === "icon" ? (
					<IconButton
						variant="ghost"
						size="md"
						shape="pill"
						className={`inno-composer-action ${state.mode !== "default" ? "text-[var(--inno-accent)]" : ""}`}
						aria-label={t("settings.permissions.title")}
						disabled={state.isSaving}
					>
						<TriggerIcon size={15} />
					</IconButton>
				) : (
					<button
						type="button"
						className={variant === "pill"
							? `inno-composer-subpill inno-composer-subrow-control shrink-0 disabled:opacity-50 ${state.mode === "yolo" ? "is-perm-full" : ""}`
							: `inno-composer-permission-inline ml-0 inline-flex min-h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border-0 bg-transparent px-2.5 py-1 text-inno-caption font-normal leading-[18px] transition-[background-color,color] duration-[var(--inno-dur-ui)] ease-inno-out disabled:opacity-50 ${state.mode === "yolo" ? "is-perm-full text-inno-danger enabled:hover:bg-inno-danger-bg enabled:hover:text-inno-danger aria-[expanded=true]:bg-inno-danger-bg aria-[expanded=true]:text-inno-danger" : "text-inno-text-muted enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text aria-[expanded=true]:bg-inno-surface-muted aria-[expanded=true]:text-inno-text"}`}
						aria-label={t("settings.permissions.title")}
						disabled={state.isSaving}
					>
						<TriggerIcon size={14} />
						<span className="inno-composer-permission-label whitespace-nowrap">{t(`settings.permissions.modes.${state.mode}`)}</span>
						{variant === "pill" ? (
							<motion.span
								className="inno-composer-permission-chevron inline-flex shrink-0"
								animate={{ rotate: open ? 180 : 0 }}
								transition={uiTransition}
							>
								<ChevronDown size={13} aria-hidden="true" />
							</motion.span>
						) : null}
					</button>
				)}
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="start"
				side="top"
				sideOffset={8}
				collisionPadding={8}
				aria-label={t("settings.permissions.title")}
				className="inno-permission-menu w-[256px] p-1.5"
			>
				<DropdownMenuRadioGroup
					value={state.mode}
					onValueChange={(value) => selectMode(value as PermissionPolicyMode, value === state.mode)}
				>
					{MODES.map((mode) => {
						const Icon = MODE_ICONS[mode];
						return (
							<DropdownMenuChoiceItem
								key={mode}
								value={mode}
								disabled={state.isSaving}
								className={
									mode === "yolo"
										? "is-perm-full text-inno-danger data-[state=checked]:text-inno-danger [&[data-highlighted]:not([data-disabled])]:text-inno-danger [&_.inno-ui-menu-choice-icon]:text-inno-danger [&_.inno-ui-menu-item-indicator]:text-inno-danger"
										: undefined
								}
								icon={<Icon size={15} />}
								label={t(`settings.permissions.modes.${mode}`)}
								description={t(`settings.permissions.modeDesc.${mode}`)}
							/>
						);
					})}
				</DropdownMenuRadioGroup>
				<DropdownMenuSeparator />
				<p className="inno-permission-menu-note mx-0.5 mt-[5px] mb-px text-inno-text-subtle text-inno-micro leading-[1.45]">{t("settings.permissions.denyFloorNote")}</p>
			</DropdownMenuContent>
			{riskOpen && typeof document !== "undefined" ? (
				<Dialog
					role="alertdialog"
					label={t("settings.permissions.risk.title")}
					className="inno-prompt-dialog"
					onClose={() => setRiskOpen(false)}
				>
					<ConfirmCard
						icon={<AlertTriangle size={20} className="shrink-0 text-[var(--inno-danger)]" />}
						title={t("settings.permissions.risk.title")}
						description={t("settings.permissions.risk.body")}
						actions={
							<>
								<PromptButton variant="secondary" onClick={() => setRiskOpen(false)}>
									{t("common.cancel")}
								</PromptButton>
								<PromptButton
									variant="danger"
									disabled={!riskAccepted || state.isSaving}
									onClick={confirmRisk}
								>
									{t("settings.permissions.risk.confirm")}
								</PromptButton>
							</>
						}
					>
						<label className="flex cursor-pointer select-none items-center gap-2 text-sm text-[var(--inno-text)]">
							<Checkbox
								checked={riskAccepted}
								onChange={(event) => setRiskAccepted(event.target.checked)}
							/>
							{t("settings.permissions.risk.checkbox")}
						</label>
					</ConfirmCard>
				</Dialog>
			) : null}
		</DropdownMenu>
	);
}
