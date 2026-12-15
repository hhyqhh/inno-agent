import { useTranslation } from "react-i18next";
import { Download, Trash2 } from "lucide-react";
import type { LibreOfficeInstallProgress, PluginDescriptor } from "../../types/plugins.js";
import { Button, IconButton, Spinner } from "../ui/index.js";
import { isProgressActive, StatusPill } from "./plugin-helpers.js";
import { PluginBadge } from "./PluginGlyph.js";

const CARD_BASE =
	"group relative overflow-hidden flex h-full min-w-0 w-full cursor-pointer items-center gap-3.5 rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface)] px-3.5 py-3 text-left transition-[background-color,border-color] duration-[var(--inno-dur-ui)] ease-[var(--inno-ease-out)] hover:border-[var(--inno-border-strong)] hover:bg-[var(--inno-surface-raised)] focus-visible:outline-none focus-visible:border-[var(--inno-border-strong)]";

const ENABLE_BUTTON_CLASS =
	"!border-[color-mix(in_srgb,var(--inno-accent)_22%,transparent)] !bg-[var(--inno-accent-soft)] !text-[var(--inno-accent)] hover:!border-[color-mix(in_srgb,var(--inno-accent)_36%,transparent)] hover:!bg-[color-mix(in_srgb,var(--inno-accent)_16%,var(--inno-surface))]";

export function PluginRowCard({
	plugin,
	isSaving,
	needsRestart,
	installProgress,
	onOpen,
	onToggle,
	onStartInstall,
	onRequestUninstall,
}: {
	plugin: PluginDescriptor;
	isSaving: boolean;
	needsRestart: boolean;
	installProgress?: LibreOfficeInstallProgress | null;
	onOpen: () => void;
	onToggle: (enabled: boolean) => void;
	onStartInstall?: () => void;
	onRequestUninstall: () => void;
}) {
	const { t } = useTranslation();
	const name = t(`plugins.items.${plugin.id}.name`, plugin.id);
	const desc = t(`plugins.items.${plugin.id}.desc`, "");
	const officeInspection = plugin.config?.officeEngine;
	const isOfficeMissing = plugin.id === "office-engine" && officeInspection && officeInspection.status !== "available";
	const canOneClickInstall = plugin.id === "office-engine" && plugin.config?.officeInstallSupported !== false;
	const installing = isProgressActive(installProgress);
	const showDoneBar = installProgress?.stage === "done";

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
			className={`${CARD_BASE}${!plugin.enabled ? " opacity-75" : ""}`}
		>
			<PluginBadge id={plugin.id} size="md" />

			<div className="min-w-0 flex-1">
				<div className="flex min-w-0 items-center gap-2">
					<span className="truncate text-sm font-semibold text-[var(--inno-text)]">{name}</span>
					{plugin.id === "office-engine" && officeInspection ? (
						<StatusPill
							tone={
								officeInspection.status === "available"
									? "success"
									: officeInspection.status === "incompatible"
										? "danger"
										: "warning"
							}
						>
							{officeInspection.status === "available"
								? t("plugins.status.ready", "已就绪")
								: officeInspection.status === "incompatible"
									? t("plugins.status.incompatible", "不兼容")
									: t("plugins.status.notInstalled", "未安装")}
						</StatusPill>
					) : null}
					{!plugin.enabled ? (
						<StatusPill tone="neutral">{t("plugins.disabled", "已停用")}</StatusPill>
					) : null}
					{needsRestart ? (
						<StatusPill tone="warning">{t("plugins.status.restartRequired", "需重启")}</StatusPill>
					) : null}
				</div>
				<p className="mt-0.5 truncate text-xs text-[var(--inno-text-muted)]">{desc}</p>
				<p className="mt-1 truncate text-xs text-[var(--inno-text-subtle)]">
					{plugin.source.author} · {plugin.source.license}
				</p>
			</div>

			<div
				className="flex shrink-0 items-center gap-1"
				onClick={(e) => e.stopPropagation()}
				onKeyDown={(e) => e.stopPropagation()}
			>
				<IconButton
					size="xs"
					variant="ghost"
					shape="pill"
					className="text-[var(--inno-danger)] opacity-0 transition-opacity duration-[var(--inno-dur-ui)] group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
					aria-label={t("plugins.actions.uninstall", "卸载")}
					title={t("plugins.actions.uninstall", "卸载")}
					disabled={isSaving}
					onClick={onRequestUninstall}
				>
					<Trash2 size={14} />
				</IconButton>

				{installing && installProgress ? (
					<Button variant="secondary" size="xs" shape="pill" onClick={onOpen}>
						<Spinner size={12} />
						<span className="tabular-nums">{Math.round(installProgress.percent)}%</span>
					</Button>
				) : isOfficeMissing ? (
					canOneClickInstall && onStartInstall ? (
						<Button
							variant="secondary"
							size="xs"
							shape="pill"
							className={ENABLE_BUTTON_CLASS}
							onClick={onStartInstall}
						>
							<Download size={12} />
							{t("plugins.officeEngine.oneClickInstall", "一键安装")}
						</Button>
					) : (
						<Button variant="secondary" size="xs" shape="pill" onClick={onOpen}>
							{t("plugins.actions.setup", "安装配置")}
						</Button>
					)
				) : plugin.enabled ? (
					<Button
						variant="secondary"
						size="xs"
						shape="pill"
						disabled={isSaving}
						onClick={() => onToggle(false)}
					>
						{isSaving ? <Spinner size={12} /> : null}
						{t("plugins.actions.disable", "停用")}
					</Button>
				) : (
					<Button
						variant="secondary"
						size="xs"
						shape="pill"
						className={ENABLE_BUTTON_CLASS}
						disabled={isSaving}
						onClick={() => onToggle(true)}
					>
						{isSaving ? <Spinner size={12} /> : null}
						{t("plugins.actions.enable", "启用")}
					</Button>
				)}
			</div>

			{installing || showDoneBar ? (
				<div
					role="progressbar"
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={Math.round(installProgress?.percent ?? 0)}
					className="pointer-events-none absolute inset-x-0 bottom-0 h-[3px] overflow-hidden bg-[var(--inno-surface-muted)]"
				>
					<div
						className="h-full rounded-r-full transition-[width,background-color] duration-[var(--inno-dur-modal)] ease-[var(--inno-ease-out)]"
						style={{
							width: `${Math.max(4, Math.min(100, installProgress?.percent ?? 0))}%`,
							background: showDoneBar ? "var(--inno-success)" : "var(--inno-accent)",
						}}
					/>
				</div>
			) : null}
		</div>
	);
}
