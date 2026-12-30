import {
	useUITransition,
	IconButton,
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "../ui/index.js";
import { Check, ChevronDown, Lock } from "lucide-react";
import { motion } from "motion/react";
import { useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { useSettingsStore } from "../../stores/settings-store.js";
import type { PermissionPolicyMode } from "../../types/settings.js";
import { PermissionRiskDialog, PermissionShieldIcon } from "./PermissionModeShared.js";

const MODES: PermissionPolicyMode[] = ["default", "auto", "yolo"];

/**
 * Permission policy mode switcher for the composer. The same three modes as
 * Settings → General → Tool permissions (default / auto / yolo), exposed next
 * to the input box so the learner can loosen or tighten approval right where
 * the approval cards appear. Global setting, takes effect immediately (the
 * plugin re-reads its config on resources reload).
 *
 * Three trigger variants: the legacy compact `icon` button, the InnoSpark
 * `pill` for the welcome composer row, and the frameless `inline` control used
 * inside an active conversation. Switching to yolo first passes through a risk
 * confirmation modal; the active yolo label renders red ("full access").
 */
export function PermissionModeControl({ variant = "icon" }: { variant?: "icon" | "pill" | "inline" }) {
	const uiTransition = useUITransition();
	const { t } = useTranslation();
	const state = useSettingsStore(
		useShallow((s) => ({
			enabled: s.settings?.plugins?.permissionSystem?.enabled !== false,
			mode: s.settings?.plugins?.permissionSystem?.mode ?? "default",
			isSaving: s.isSavingPermissionMode,
		})),
	);
	const triggerRef = useRef<HTMLButtonElement | null>(null);
	const radioGroupRef = useRef<HTMLDivElement | null>(null);
	const [open, setOpen] = useState(false);
	const [riskOpen, setRiskOpen] = useState(false);
	const [riskAccepted, setRiskAccepted] = useState(false);

	const selectMode = (mode: PermissionPolicyMode) => {
		setOpen(false);
		if (mode === state.mode) return;
		// Yolo (完全权限) removes the approval step entirely — require an
		// explicit risk confirmation before persisting the switch.
		if (mode === "yolo") {
			setRiskAccepted(false);
			setRiskOpen(true);
			return;
		}
		void useSettingsStore.getState().savePermissionMode(mode).catch(() => undefined);
	};

	const closeRisk = () => {
		setRiskOpen(false);
		setRiskAccepted(false);
		requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
	};

	const confirmRisk = () => {
		if (!riskAccepted) return;
		closeRisk();
		void useSettingsStore.getState().savePermissionMode("yolo").catch(() => undefined);
	};

	const handleRadioKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
		event.preventDefault();
		const rows = Array.from(
			event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)'),
		);
		if (rows.length === 0) return;
		const currentIndex = rows.indexOf(document.activeElement as HTMLButtonElement);
		let nextIndex = 0;
		if (event.key === "Home") nextIndex = 0;
		else if (event.key === "End") nextIndex = rows.length - 1;
		else nextIndex = (currentIndex + (event.key === "ArrowUp" ? rows.length - 1 : 1)) % rows.length;
		rows[nextIndex]?.focus();
	};

	if (!state.enabled) return null;

	const currentLabel = t(`settings.permissions.modes.${state.mode}`);

	return (
		<>
			<Popover open={open} onOpenChange={setOpen}>
				<PopoverTrigger asChild>
					{variant === "icon" ? (
						<IconButton
							ref={triggerRef}
							variant="ghost"
							size="md"
							shape="pill"
							className={`inno-composer-action ${state.mode !== "default" ? "text-[var(--inno-accent)]" : ""}`}
							aria-label={`${t("settings.permissions.title")} · ${currentLabel}`}
							disabled={state.isSaving}
						>
							<PermissionShieldIcon mode={state.mode} width={16} height={17} />
						</IconButton>
					) : (
						<button
							ref={triggerRef}
							type="button"
							className={variant === "pill"
								? `inno-composer-subpill inno-composer-subrow-control inline-flex h-8 shrink-0 cursor-pointer select-none items-center justify-center gap-1.5 rounded-lg border-0 bg-transparent px-2 text-left text-inno-caption font-normal leading-[18px] shadow-none transition-[background-color,color] duration-[var(--inno-dur-ui)] ease-inno-out disabled:cursor-not-allowed disabled:opacity-50 ${state.mode === "yolo" ? "is-perm-full text-inno-danger enabled:hover:bg-inno-danger-bg enabled:hover:text-inno-danger aria-[expanded=true]:bg-inno-danger-bg aria-[expanded=true]:text-inno-danger" : "text-inno-text-muted enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text aria-[expanded=true]:bg-inno-surface-muted aria-[expanded=true]:text-inno-text"}`
								: `inno-composer-permission-inline ml-0 inline-flex min-h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border-0 bg-transparent px-2.5 py-1 text-inno-caption font-normal leading-[18px] transition-[background-color,color] duration-[var(--inno-dur-ui)] ease-inno-out disabled:opacity-50 ${state.mode === "yolo" ? "is-perm-full text-inno-danger enabled:hover:bg-inno-danger-bg enabled:hover:text-inno-danger aria-[expanded=true]:bg-inno-danger-bg aria-[expanded=true]:text-inno-danger" : "text-inno-text-muted enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text aria-[expanded=true]:bg-inno-surface-muted aria-[expanded=true]:text-inno-text"}`}
							aria-label={`${t("settings.permissions.title")} · ${currentLabel}`}
							disabled={state.isSaving}
						>
							<PermissionShieldIcon mode={state.mode} width={16} height={17} />
							<span className="inno-composer-permission-label whitespace-nowrap">{currentLabel}</span>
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
				</PopoverTrigger>
				<PopoverContent
					align="start"
					side="top"
					sideOffset={10}
					collisionPadding={12}
					aria-label={t("settings.permissions.title")}
					className="inno-permission-menu flex w-[min(316px,calc(100vw-24px))] flex-col overflow-y-auto rounded-[15px] px-[7px] py-0 shadow-[0_12px_34px_-9px_rgba(32,52,97,0.14),0_2px_6px_rgba(38,56,87,0.03)]"
					onOpenAutoFocus={(event) => {
						event.preventDefault();
						radioGroupRef.current
							?.querySelector<HTMLButtonElement>('[role="radio"][aria-checked="true"]')
							?.focus({ preventScroll: true });
					}}
					onCloseAutoFocus={(event) => {
						if (riskOpen) event.preventDefault();
					}}
				>
					<div className="inno-permission-head flex h-10 shrink-0 items-center justify-between px-[9px]">
						<strong className="text-inno-caption font-semibold text-inno-text">
							{t("settings.permissions.title")}
						</strong>
						<small className="text-[11px] font-normal text-inno-text-subtle">
							{t("settings.permissions.globalScope", "全局生效")}
						</small>
					</div>

					<div
						ref={radioGroupRef}
						role="radiogroup"
						aria-label={t("settings.permissions.title")}
						onKeyDown={handleRadioKeyDown}
						className="flex flex-col gap-0.5"
					>
						{MODES.map((mode) => {
							const checked = state.mode === mode;
							return (
								<button
									key={mode}
									type="button"
									role="radio"
									aria-checked={checked}
									disabled={state.isSaving}
									onClick={() => selectMode(mode)}
									className="inno-permission-row group flex w-full cursor-pointer items-center gap-[9px] rounded-[9px] border-0 bg-transparent px-2 py-[7px] text-left transition-colors duration-[var(--inno-dur-fast)] hover:bg-inno-surface-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-inno-accent disabled:cursor-default disabled:opacity-50"
								>
									<PermissionShieldIcon mode={mode} width={24} height={26} />
									<span className="flex min-w-0 flex-1 flex-col">
										<b className={`text-[13px] leading-5 font-medium ${mode === "yolo" ? "text-inno-danger" : "text-inno-text"}`}>
											{t(`settings.permissions.modes.${mode}`)}
										</b>
										<small className={`text-xs leading-[18px] font-normal ${mode === "yolo" ? "text-inno-danger" : "text-inno-text-subtle"}`}>
											{t(`settings.permissions.modeDesc.${mode}`)}
										</small>
									</span>
									<span
										aria-hidden="true"
										className={`inline-flex h-4 w-4 shrink-0 items-center justify-center ${mode === "yolo" ? "text-inno-danger" : "text-inno-text"}`}
									>
										{checked ? <Check size={16} strokeWidth={2.3} /> : null}
									</span>
								</button>
							);
						})}
					</div>

					<div className="inno-permission-menu-note mx-[5px] mt-1 flex items-center gap-1.5 border-t border-inno-border px-[3px] pt-[9px] pb-[10px] text-[11px] leading-[1.45] text-inno-text-subtle">
						<Lock size={12} className="shrink-0" aria-hidden="true" />
						<span>{t("settings.permissions.denyFloorNote")}</span>
					</div>
				</PopoverContent>
			</Popover>

			{riskOpen ? (
				<PermissionRiskDialog
					accepted={riskAccepted}
					saving={state.isSaving}
					onAcceptedChange={setRiskAccepted}
					onCancel={closeRisk}
					onConfirm={confirmRisk}
				/>
			) : null}
		</>
	);
}
