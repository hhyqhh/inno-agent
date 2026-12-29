import { useId } from "react";
import { useTranslation } from "react-i18next";
import type { PermissionPolicyMode } from "../../types/settings.js";
import { Checkbox, ConfirmCard, Dialog, PromptButton } from "../ui/index.js";

const SHIELD_GRADIENTS: Record<PermissionPolicyMode, readonly [string, string, string]> = {
	default: ["#84e7c8", "#16ba8f", "#069677"],
	auto: ["#9edaff", "#5689ff", "#4264eb"],
	yolo: ["#ffbd9c", "#ff7565", "#e84552"],
};

export function PermissionShieldIcon({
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

/** Shared confirmation dialog required before enabling `yolo` (full access). */
export function PermissionRiskDialog({
	accepted,
	saving,
	onAcceptedChange,
	onCancel,
	onConfirm,
}: {
	accepted: boolean;
	saving: boolean;
	onAcceptedChange: (accepted: boolean) => void;
	onCancel: () => void;
	onConfirm: () => void;
}) {
	const { t } = useTranslation();
	if (typeof document === "undefined") return null;
	return (
		<Dialog
			role="alertdialog"
			label={t("settings.permissions.risk.title")}
			className="inno-prompt-dialog"
			onClose={onCancel}
		>
			<ConfirmCard
				icon={<PermissionShieldIcon mode="yolo" width={30} height={32} />}
				title={t("settings.permissions.risk.title")}
				description={t("settings.permissions.risk.body")}
				actions={
					<>
						<PromptButton variant="secondary" onClick={onCancel}>
							{t("common.cancel")}
						</PromptButton>
						<PromptButton
							variant="danger"
							disabled={!accepted || saving}
							onClick={onConfirm}
						>
							{t("settings.permissions.risk.confirm")}
						</PromptButton>
					</>
				}
			>
				<label className="flex cursor-pointer select-none items-center gap-2 text-sm text-[var(--inno-text)]">
					<Checkbox
						checked={accepted}
						onChange={(event) => onAcceptedChange(event.target.checked)}
					/>
					{t("settings.permissions.risk.checkbox")}
				</label>
			</ConfirmCard>
		</Dialog>
	);
}
