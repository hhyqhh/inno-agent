import { useId } from "react";
import { Folder, Globe, SquareTerminal } from "lucide-react";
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
	tight = false,
	className = "",
}: {
	mode: PermissionPolicyMode;
	width?: number;
	height?: number;
	/** Crop left/right viewBox margin so the shield edge sits flush with left-aligned text. */
	tight?: boolean;
	className?: string;
}) {
	const gradientId = useId();
	const [c0, c1, c2] = SHIELD_GRADIENTS[mode];
	return (
		<svg
			className={`inno-permission-shield shrink-0 ${className}`}
			viewBox={tight ? "3 2 34 38" : "0 0 40 42"}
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
	const capabilities = [
		{
			key: "files",
			icon: Folder,
			iconClassName: "text-inno-accent",
			title: t("settings.permissions.risk.items.filesTitle", "文件和文件夹"),
			desc: t("settings.permissions.risk.items.filesDesc", "读取、创建、修改和删除工作区及可访问的文件。"),
		},
		{
			key: "terminal",
			icon: SquareTerminal,
			iconClassName: "text-inno-text-muted",
			title: t("settings.permissions.risk.items.terminalTitle", "终端命令"),
			desc: t("settings.permissions.risk.items.terminalDesc", "运行命令、安装依赖或执行脚本。"),
		},
		{
			key: "network",
			icon: Globe,
			iconClassName: "text-inno-accent",
			title: t("settings.permissions.risk.items.networkTitle", "网络与外部工具"),
			desc: t("settings.permissions.risk.items.networkDesc", "访问网络、发送数据，以及调用已连接的插件与技能。"),
		},
	];
	return (
		<Dialog
			role="alertdialog"
			label={t("settings.permissions.risk.title")}
			className="inno-prompt-dialog"
			onClose={onCancel}
		>
			<ConfirmCard
				className="w-[min(460px,90vw)] px-6 pt-6 pb-5 [html[data-ui-scale=compact]_&]:px-5 [html[data-ui-scale=compact]_&]:pt-5 [html[data-ui-scale=compact]_&]:pb-4"
				title={
					<span className="inline-flex items-center gap-2.5 text-lg font-semibold leading-snug tracking-[-0.015em] text-inno-text">
						<PermissionShieldIcon mode="yolo" width={19} height={21} tight />
						<span>{t("settings.permissions.risk.title")}</span>
					</span>
				}
				description={<p className="mt-1">{t("settings.permissions.risk.body")}</p>}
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
				<div className="divide-y divide-inno-border/75 inno-corner-md bg-inno-surface-muted/85 px-4 py-1">
					{capabilities.map(({ key, icon: Icon, iconClassName, title, desc }) => (
						<div key={key} className="flex items-center gap-3.5 py-3">
							<Icon
								size={19}
								strokeWidth={1.75}
								className={`shrink-0 ${iconClassName}`}
								aria-hidden="true"
							/>
							<div className="min-w-0 flex-1">
								<div className="text-sm font-semibold leading-snug text-inno-text">{title}</div>
								<div className="mt-0.5 text-xs leading-relaxed text-inno-text-muted">{desc}</div>
							</div>
						</div>
					))}
				</div>
				<p className="mt-3.5 text-xs leading-relaxed text-inno-text-subtle">
					{t("settings.permissions.risk.footnote")}
				</p>
				<label className="mt-4 flex cursor-pointer select-none items-center gap-2.5 text-inno-caption text-inno-text">
					<Checkbox
						checked={accepted}
						onChange={(event) => onAcceptedChange(event.target.checked)}
					/>
					<span>{t("settings.permissions.risk.checkbox")}</span>
				</label>
			</ConfirmCard>
		</Dialog>
	);
}
