import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDownToLine, ArrowUpCircle, RotateCw } from "lucide-react";
import { useAppStore } from "../../stores/app-store.js";
import { useUpdateStore } from "../../stores/update-store.js";
import { Button, ConfirmCard, Dialog, IconButton, pushNotice, Tooltip } from "../ui/index.js";

const RING_RADIUS = 15;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function DownloadProgressRing({
	percent,
	size = 36,
	showLabel = false,
}: {
	percent: number;
	size?: number;
	showLabel?: boolean;
}) {
	const clamped = Math.max(0, Math.min(100, Math.round(percent)));
	const dashOffset = RING_CIRCUMFERENCE * (1 - clamped / 100);
	return (
		<span className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
			<svg
				viewBox="0 0 36 36"
				aria-hidden="true"
				className="pointer-events-none absolute inset-0 size-full -rotate-90"
			>
				<circle cx="18" cy="18" r={RING_RADIUS} fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2.5" />
				<circle
					cx="18"
					cy="18"
					r={RING_RADIUS}
					fill="none"
					stroke="currentColor"
					strokeWidth="2.5"
					strokeLinecap="round"
					strokeDasharray={RING_CIRCUMFERENCE}
					strokeDashoffset={dashOffset}
					className="transition-[stroke-dashoffset] duration-150 motion-reduce:transition-none"
				/>
			</svg>
			{showLabel && clamped > 0 ? (
				<span className="text-inno-2xs font-semibold leading-none tabular-nums">{clamped}</span>
			) : (
				<ArrowDownToLine size={showLabel ? 14 : 11} strokeWidth={2} aria-hidden="true" />
			)}
		</span>
	);
}

/**
 * Contextual update button shown right above the settings trigger in both the
 * desktop icon rail and the expanded web sidebar footer when an update exists.
 */
export function SidebarUpdateButton({ compact = false }: { compact?: boolean }) {
	const { t } = useTranslation();
	const updateState = useUpdateStore((s) => s.state);
	const [confirmOpen, setConfirmOpen] = useState(false);

	const { status, latestVersion } = updateState;
	if (status !== "available" && status !== "downloading" && status !== "downloaded") {
		return null;
	}

	const version = latestVersion ?? "";
	const percent = Math.max(0, Math.min(100, Math.round(updateState.progress ?? 0)));

	const label = status === "downloaded"
		? t("settings.update.railReady", "新版本 v{{version}} 已就绪，点击重启并安装", { version })
		: status === "downloading"
			? t("settings.update.downloadingDesc", "正在下载更新… {{percent}}%", { percent })
			: t("settings.update.railAvailable", "发现新版本 v{{version}}", { version });

	const shortLabel = status === "downloaded"
		? t("settings.update.railReadyShort", "重启安装 v{{version}}", { version })
		: status === "downloading"
			? t("settings.update.downloadingDesc", "正在下载更新… {{percent}}%", { percent })
			: t("settings.update.railAvailable", "发现新版本 v{{version}}", { version });

	const toneClass = status === "downloaded"
		? "bg-inno-success-bg text-inno-success enabled:hover:bg-[color-mix(in_srgb,var(--inno-success)_18%,transparent)] enabled:hover:text-inno-success"
		: "bg-inno-accent-soft text-inno-accent enabled:hover:bg-[color-mix(in_srgb,var(--inno-accent)_18%,transparent)] enabled:hover:text-inno-accent";

	function handleClick() {
		if (status === "downloaded") {
			setConfirmOpen(true);
			return;
		}
		useAppStore.getState().openSettings("about");
	}

	async function handleConfirmInstall() {
		setConfirmOpen(false);
		const ok = await useUpdateStore.getState().installUpdate();
		if (!ok) {
			const latest = useUpdateStore.getState().state;
			pushNotice({
				scope: "window",
				tone: "danger",
				title: t("settings.update.errorDesc", "检查失败：{{error}}", {
					error: latest.error ?? t("settings.update.checkFailed", "检查更新失败"),
				}),
				duration: 4500,
			});
			useAppStore.getState().openSettings("about");
		}
	}

	const icon = status === "downloaded"
		? <RotateCw size={compact ? 16 : 15} strokeWidth={2} aria-hidden="true" />
		: status === "downloading"
			? <DownloadProgressRing percent={percent} size={compact ? 36 : 20} showLabel={compact} />
			: <ArrowUpCircle size={compact ? 17 : 15} strokeWidth={1.85} aria-hidden="true" />;

	return (
		<>
			{compact ? (
				<Tooltip label={label} side="right" sideOffset={8}>
					<IconButton
						variant="ghost"
						shape="pill"
						aria-label={label}
						onClick={handleClick}
						className={`inno-sidebar-update-button h-9 w-9 min-h-9 p-0 ${toneClass}`}
					>
						{icon}
					</IconButton>
				</Tooltip>
			) : (
				<Button
					variant="ghost"
					size="sm"
					onClick={handleClick}
					aria-label={label}
					className={`inno-sidebar-update-button w-full justify-start gap-2 rounded-xl px-2.5 text-inno-caption font-medium ${toneClass}`}
				>
					<span className="inline-flex shrink-0 items-center justify-center">{icon}</span>
					<span className="min-w-0 truncate">{shortLabel}</span>
				</Button>
			)}

			{confirmOpen ? (
				<Dialog
					role="alertdialog"
					label={t("settings.update.installConfirmTitle", "重启并安装更新")}
					className="inno-confirm-dialog"
					onClose={() => setConfirmOpen(false)}
				>
					<ConfirmCard
						icon={<RotateCw size={18} className="shrink-0 text-inno-success" aria-hidden="true" />}
						title={t("settings.update.installConfirmTitle", "重启并安装更新")}
						description={t(
							"settings.update.installConfirmDesc",
							"新版本 v{{version}} 已下载完成，重启应用后将立即完成安装。请先保存正在进行的工作。",
							{ version },
						)}
						actions={
							<>
								<Button
									variant="ghost"
									size="sm"
									shape="pill"
									className="mr-auto"
									onClick={() => {
										setConfirmOpen(false);
										useAppStore.getState().openSettings("about");
									}}
								>
									{t("settings.update.viewDetails", "查看详情")}
								</Button>
								<Button variant="secondary" size="sm" shape="pill" onClick={() => setConfirmOpen(false)}>
									{t("settings.update.later", "稍后")}
								</Button>
								<Button variant="primary" size="sm" shape="pill" onClick={() => void handleConfirmInstall()}>
									{t("settings.update.installNow", "重启并安装")}
								</Button>
							</>
						}
					/>
				</Dialog>
			) : null}
		</>
	);
}
