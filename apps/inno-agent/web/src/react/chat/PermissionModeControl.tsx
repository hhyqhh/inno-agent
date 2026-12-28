import {
	useUITransition,
	Checkbox,
	ConfirmCard,
	Dialog,
	IconButton,
	Popover,
	PopoverContent,
	PopoverTrigger,
	PromptButton,
} from "../ui/index.js";
import { Check, ChevronDown, Lock } from "lucide-react";
import { motion } from "motion/react";
import { useId, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { useSettingsStore } from "../../stores/settings-store.js";
import type { PermissionPolicyMode } from "../../types/settings.js";

const MODES: PermissionPolicyMode[] = ["default", "auto", "yolo"];

const SHIELD_GRADIENTS: Record<PermissionPolicyMode, readonly [string, string, string]> = {
	default: ["#84e7c8", "#16ba8f", "#069677"],
	auto: ["#9edaff", "#5689ff", "#4264eb"],
	yolo: ["#ffbd9c", "#ff7565", "#e84552"],
};

function PermissionShieldIcon({
	mode,
	width = 24,
	height = 26,
	className = "",
}: {
	mode: PermissionPolicyMode;
	width?: number;
	height?: number;
	className?: string;
}) {
	const gradientId = useId();
	const [c0, c1, c2] = SHIELD_GRADIENTS[mode];
	return (
		<svg
			className={`inno-permission-shield shrink-0 ${className}`}
			viewBox="0 0 40 42"
			width={width}
			height={height}
			aria-hidden="true"
		>
			<defs>
				<linearGradient id={gradientId} x1="0.15" y1="0" x2="0.72" y2="1">
					<stop stopColor={c0} offset="0" />
					<stop stopColor={c1} offset="0.5" />
					<stop stopColor={c2} offset="1" />
				</linearGradient>
			</defs>
			<path
				d="M20 2C24 5 30 7 35 8Q37 8 37 11C37 26 32 34 20 40C8 34 3 26 3 11Q3 8 5 8C11 7 16 5 20 2Z"
				fill={`url(#${gradientId})`}
			/>
			<path d="M20 5Q14 9 6 10Q6 29 20 36Z" fill="white" opacity="0.13" />
			<path
				d="M6 15V10Q14 9 20 5Q26 9 33 10"
				fill="none"
				stroke="white"
				strokeWidth="1.3"
				opacity="0.63"
				strokeLinecap="round"
			/>
			{mode === "default" ? (
				<path
					d="M12.5 20.5l5.2 5.1 10-11"
					stroke="white"
					strokeWidth="3.3"
					fill="none"
					strokeLinecap="round"
					strokeLinejoin="round"
				/>
			) : mode === "auto" ? (
				<path
					d="M22.8 10.8L12 22h7l-1 9 10-13h-7Z"
					fill="white"
					stroke="white"
					strokeWidth="0.8"
					strokeLinejoin="round"
				/>
			) : (
				<path
					d="M20 13v9m0 6v.1"
					fill="none"
					strokeWidth="3.8"
					strokeLinecap="round"
					stroke="white"
				/>
			)}
		</svg>
	);
}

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
								? `inno-composer-subpill inno-composer-subrow-control shrink-0 disabled:opacity-50 ${state.mode === "yolo" ? "is-perm-full" : ""}`
								: `inno-composer-permission-inline ml-0 inline-flex min-h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border-0 bg-transparent px-2.5 py-1 text-inno-caption font-normal leading-[18px] transition-[background-color,color] duration-[var(--inno-dur-ui)] ease-inno-out disabled:opacity-50 ${state.mode === "yolo" ? "is-perm-full text-inno-danger enabled:hover:bg-inno-danger-bg enabled:hover:text-inno-danger aria-[expanded=true]:bg-inno-danger-bg aria-[expanded=true]:text-inno-danger" : "text-inno-text-muted enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text aria-[expanded=true]:bg-inno-surface-muted aria-[expanded=true]:text-inno-text"}`}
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

			{riskOpen && typeof document !== "undefined" ? (
				<Dialog
					role="alertdialog"
					label={t("settings.permissions.risk.title")}
					className="inno-prompt-dialog"
					onClose={closeRisk}
				>
					<ConfirmCard
						icon={<PermissionShieldIcon mode="yolo" width={30} height={32} />}
						title={t("settings.permissions.risk.title")}
						description={t("settings.permissions.risk.body")}
						actions={
							<>
								<PromptButton variant="secondary" onClick={closeRisk}>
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
		</>
	);
}
