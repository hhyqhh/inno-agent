import { memo } from "react";
import { useTranslation } from "react-i18next";
import { Puzzle } from "lucide-react";
import { usePluginsStore } from "../../stores/plugins-store.js";
import type { LibreOfficeInstallProgress, PluginDescriptor, PluginId } from "../../types/plugins.js";
import { AssetIcon, Button, Spinner, Switch } from "../ui/index.js";
import { isProgressActive, StatusPill } from "./plugin-helpers.js";
import { PLUGIN_FALLBACK_ACCENT, PLUGIN_ICONS } from "./PluginGlyph.js";

const ROW_ICON_SIZE = 49;

export const PluginRowCard = memo(function PluginRowCard({
	plugin,
	isSaving,
	needsRestart,
	installProgress,
	onOpen,
	onToggle,
}: {
	plugin: PluginDescriptor;
	isSaving: boolean;
	needsRestart: boolean;
	installProgress?: LibreOfficeInstallProgress | null;
	onOpen: (id: PluginId) => void;
	onToggle: (plugin: PluginDescriptor, enabled: boolean) => void;
}) {
	const { t } = useTranslation();
	// Subscribe to LibreOffice install progress only on the office-engine card so
	// download ticks never re-render PluginsPanel or sibling plugin cards.
	const subscribedProgress = usePluginsStore((s) =>
		installProgress === undefined && plugin.id === "office-engine" ? s.officeInstallProgress : null,
	);
	const resolvedProgress = installProgress === undefined ? subscribedProgress : installProgress;
	const name = t(`plugins.items.${plugin.id}.name`, plugin.id);
	const desc = t(`plugins.items.${plugin.id}.desc`, "");
	const officeInspection = plugin.config?.officeEngine;
	const officeAbnormalStatus =
		plugin.id === "office-engine" && officeInspection && officeInspection.status !== "available"
			? officeInspection.status
			: null;
	const installing = isProgressActive(resolvedProgress);
	const showDoneBar = resolvedProgress?.stage === "done";

	return (
		<article className="group relative isolate flex min-w-0 items-center gap-5 border-b border-[var(--inno-border)] py-[19px] before:pointer-events-none before:absolute before:inset-x-[-11px] before:inset-y-[5px] before:-z-10 before:rounded-[13px] before:bg-[color-mix(in_srgb,var(--inno-surface-muted)_68%,transparent)] before:opacity-0 before:transition-opacity before:duration-[var(--inno-dur-ui)] hover:before:opacity-100 focus-within:before:opacity-100">
			<button
				type="button"
				onClick={() => onOpen(plugin.id)}
				className="group/open flex min-w-0 flex-1 items-start gap-[13px] text-left focus-visible:outline-none"
			>
				<span
					className="inline-flex h-[49px] w-[49px] shrink-0 items-center justify-center transition-transform duration-[var(--inno-dur-ui)] ease-inno-out [html[data-effective-motion=full]_&]:group-hover/open:-translate-y-0.5 [html[data-effective-motion=full]_&]:group-active/open:scale-95"
					aria-hidden="true"
				>
					<AssetIcon
						src={PLUGIN_ICONS[plugin.id]}
						size={ROW_ICON_SIZE}
						fallback={
							<Puzzle
								size={34}
								style={{ color: PLUGIN_FALLBACK_ACCENT[plugin.id] ?? "var(--inno-text-muted)" }}
								aria-hidden="true"
							/>
						}
					/>
				</span>

				<span className="block min-w-0 flex-1 leading-[1.55]">
					<span className="flex min-w-0 flex-wrap items-center gap-2">
						<span className="truncate text-[15px] font-semibold leading-[26px] text-[var(--inno-text)]">
							{name}
						</span>
						{officeAbnormalStatus ? (
							<StatusPill tone={officeAbnormalStatus === "incompatible" ? "danger" : "warning"}>
								{officeAbnormalStatus === "incompatible"
									? t("plugins.status.incompatible", "不兼容")
									: t("plugins.status.notInstalled", "未安装")}
							</StatusPill>
						) : null}
						{needsRestart ? (
							<StatusPill tone="warning">{t("plugins.status.restartRequired", "需重启")}</StatusPill>
						) : null}
					</span>
					<span className="mt-[5px] line-clamp-2 text-[13px] leading-[1.62] text-[var(--inno-text-muted)] [overflow-wrap:anywhere]">
						{desc}
					</span>
				</span>
			</button>

			<div className="flex shrink-0 items-center gap-2">
				{installing && resolvedProgress ? (
					<Button variant="secondary" size="xs" shape="pill" onClick={() => onOpen(plugin.id)}>
						<Spinner size={12} />
						<span className="tabular-nums">{Math.round(resolvedProgress.percent)}%</span>
					</Button>
				) : null}
				<Switch
					checked={plugin.enabled}
					disabled={isSaving}
					aria-label={name}
					onChange={(enabled) => onToggle(plugin, enabled)}
				/>
			</div>

			{installing || showDoneBar ? (
				<div
					role="progressbar"
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={Math.round(resolvedProgress?.percent ?? 0)}
					className="pointer-events-none absolute inset-x-0 bottom-0 h-[3px] overflow-hidden bg-[var(--inno-surface-muted)]"
				>
					<div
						className="h-full rounded-r-full transition-[width,background-color] duration-[var(--inno-dur-modal)] ease-[var(--inno-ease-out)]"
						style={{
							width: `${Math.max(4, Math.min(100, resolvedProgress?.percent ?? 0))}%`,
							background: showDoneBar ? "var(--inno-success)" : "var(--inno-accent)",
						}}
					/>
				</div>
			) : null}
		</article>
	);
});
