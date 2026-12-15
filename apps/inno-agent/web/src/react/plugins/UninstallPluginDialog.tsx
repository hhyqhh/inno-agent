import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy } from "lucide-react";
import type { PluginDescriptor } from "../../types/plugins.js";
import { Button, Dialog, pushNotice, Spinner } from "../ui/index.js";
import { getPlatformGuide } from "./plugin-helpers.js";

export function UninstallPluginDialog({
	plugin,
	platform,
	isSaving,
	onClose,
	onDisable,
	onRemoveOfficePathAndDisable,
	onUninstallManagedOffice,
}: {
	plugin: PluginDescriptor;
	platform: string;
	isSaving: boolean;
	onClose: () => void;
	onDisable: () => Promise<void>;
	onRemoveOfficePathAndDisable: () => Promise<void>;
	onUninstallManagedOffice: () => Promise<void>;
}) {
	const { t } = useTranslation();
	const [copied, setCopied] = useState(false);
	const name = t(`plugins.items.${plugin.id}.name`, plugin.id);
	const isOfficeEngine = plugin.id === "office-engine";
	const officeInspection = plugin.config?.officeEngine;
	const isManagedInstall = officeInspection?.source === "managed";
	const hasConfiguredPath = Boolean(officeInspection?.configuredPath);
	const guide = getPlatformGuide(officeInspection?.platform || platform);

	async function handleCopyUninstall() {
		try {
			await navigator.clipboard.writeText(guide.uninstallCommand);
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1800);
		} catch {
			pushNotice({ tone: "warning", title: t("common.copyFailed", "复制失败") });
		}
	}

	const dialogTitle = isOfficeEngine
		? t("plugins.uninstall.officeTitle", "卸载或停用 {{name}}", { name })
		: t("plugins.uninstall.builtinTitle", "停用内置插件「{{name}}」", { name });

	return (
		<Dialog
			label={dialogTitle}
			onClose={onClose}
			className="m-auto w-[min(460px,calc(100vw-32px))] overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-6 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
		>
			<h3 className="text-base font-semibold text-[var(--inno-text)]">
				{dialogTitle}
			</h3>

			{isOfficeEngine ? (
				isManagedInstall ? (
					<p className="mt-2.5 text-sm leading-relaxed text-[var(--inno-text-muted)]">
						{t(
							"plugins.uninstall.officeManagedDesc",
							"确定要删除应用内安装的 LibreOffice 吗？删除后将释放约 500–800 MB 磁盘空间，之后随时可以再次一键安装。",
						)}
					</p>
				) : (
					<div className="mt-2.5 space-y-3 text-sm leading-relaxed text-[var(--inno-text-muted)]">
						<p>
							{hasConfiguredPath
								? t(
									"plugins.uninstall.officeConfiguredDesc",
									"你可以移除已保存的自定义 soffice 路径并停用该插件；如需从操作系统彻底卸载 LibreOffice，请在终端执行下方命令：",
								)
								: t(
									"plugins.uninstall.officeSystemDesc",
									"应用不会擅自删除系统级软件。你可以在此停用该插件；如需从 {{platform}} 彻底卸载 LibreOffice，请在终端执行：",
									{ platform: guide.platformLabel },
								)}
						</p>
						<div className="flex items-center gap-2 rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-3 py-2">
							<code className="min-w-0 flex-1 overflow-x-auto font-mono text-xs text-[var(--inno-text)]">
								{guide.uninstallCommand}
							</code>
							<Button variant="ghost" size="xs" onClick={() => void handleCopyUninstall()}>
								{copied ? <Check size={12} /> : <Copy size={12} />}
								{copied ? t("common.copied", "已复制") : t("common.copy", "复制")}
							</Button>
						</div>
					</div>
				)
			) : (
				<p className="mt-2.5 text-sm leading-relaxed text-[var(--inno-text-muted)]">
					{t(
						"plugins.uninstall.builtinDesc",
						"「{{name}}」随应用内置打包，无法从磁盘单独删除。你可以停用它以关闭对应能力与界面入口，随时可重新启用。",
						{ name },
					)}
				</p>
			)}

			<div className="mt-5 flex flex-wrap items-center justify-end gap-2">
				<Button variant="secondary" size="sm" shape="pill" onClick={onClose}>
					{t("common.cancel", "取消")}
				</Button>
				{isOfficeEngine && isManagedInstall ? (
					<Button
						variant="danger"
						size="sm"
						shape="pill"
						disabled={isSaving}
						onClick={async () => {
							await onUninstallManagedOffice();
							onClose();
						}}
					>
						{isSaving ? <Spinner size={12} /> : null}
						{t("plugins.uninstall.deleteManaged", "卸载 LibreOffice")}
					</Button>
				) : isOfficeEngine && hasConfiguredPath ? (
					<Button
						variant="danger"
						size="sm"
						shape="pill"
						disabled={isSaving}
						onClick={async () => {
							await onRemoveOfficePathAndDisable();
							onClose();
						}}
					>
						{t("plugins.uninstall.removePathAndDisable", "移除路径并停用")}
					</Button>
				) : (
					<Button
						variant="danger"
						size="sm"
						shape="pill"
						disabled={isSaving || !plugin.enabled}
						onClick={async () => {
							await onDisable();
							onClose();
						}}
					>
						{plugin.enabled
							? t("plugins.actions.disable", "停用")
							: t("plugins.disabled", "已停用")}
					</Button>
				)}
			</div>
		</Dialog>
	);
}
