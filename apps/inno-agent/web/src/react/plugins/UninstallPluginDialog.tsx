import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy } from "lucide-react";
import type { PluginDescriptor } from "../../types/plugins.js";
import { Button, ConfirmCard, Dialog, PromptButton, pushNotice, Spinner } from "../ui/index.js";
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

	const description = isOfficeEngine
		? isManagedInstall
			? t(
				"plugins.uninstall.officeManagedDesc",
				"确定要删除应用内安装的 LibreOffice 吗？删除后将释放约 500–800 MB 磁盘空间，之后随时可以再次一键安装。",
			)
			: hasConfiguredPath
				? t(
					"plugins.uninstall.officeConfiguredDesc",
					"你可以移除已保存的自定义 soffice 路径并停用该插件；如需从操作系统彻底卸载 LibreOffice，请在终端执行下方命令：",
				)
				: t(
					"plugins.uninstall.officeSystemDesc",
					"应用不会擅自删除系统级软件。你可以在此停用该插件；如需从 {{platform}} 彻底卸载 LibreOffice，请在终端执行：",
					{ platform: guide.platformLabel },
				)
		: t(
			"plugins.uninstall.builtinDesc",
			"「{{name}}」随应用内置打包，无法从磁盘单独删除。你可以停用它以关闭对应能力与界面入口，随时可重新启用。",
			{ name },
		);

	return (
		<Dialog
			role={isOfficeEngine && isManagedInstall ? "alertdialog" : "dialog"}
			label={dialogTitle}
			className="inno-prompt-dialog"
			onClose={onClose}
		>
			<ConfirmCard
				className="w-[min(460px,calc(100vw-32px))]"
				title={dialogTitle}
				description={description}
				actions={
					<>
						<PromptButton variant="secondary" onClick={onClose}>
							{t("common.cancel", "取消")}
						</PromptButton>
						{isOfficeEngine && isManagedInstall ? (
							<PromptButton
								variant="danger"
								disabled={isSaving}
								onClick={async () => {
									await onUninstallManagedOffice();
									onClose();
								}}
							>
								{isSaving ? <Spinner size={12} /> : null}
								{t("plugins.uninstall.deleteManaged", "卸载 LibreOffice")}
							</PromptButton>
						) : isOfficeEngine && hasConfiguredPath ? (
							<PromptButton
								variant="primary"
								disabled={isSaving}
								onClick={async () => {
									await onRemoveOfficePathAndDisable();
									onClose();
								}}
							>
								{t("plugins.uninstall.removePathAndDisable", "移除路径并停用")}
							</PromptButton>
						) : (
							<PromptButton
								variant="primary"
								disabled={isSaving || !plugin.enabled}
								onClick={async () => {
									await onDisable();
									onClose();
								}}
							>
								{plugin.enabled
									? t("plugins.actions.disable", "停用")
									: t("plugins.disabled", "已停用")}
							</PromptButton>
						)}
					</>
				}
			>
				{isOfficeEngine && !isManagedInstall ? (
					<div className="flex items-center gap-2 inno-corner-md border border-inno-border bg-inno-surface-muted px-3 py-2">
						<code className="min-w-0 flex-1 overflow-x-auto font-mono text-xs text-inno-text">
							{guide.uninstallCommand}
						</code>
						<Button variant="ghost" size="xs" onClick={() => void handleCopyUninstall()}>
							{copied ? <Check size={12} /> : <Copy size={12} />}
							{copied ? t("common.copied", "已复制") : t("common.copy", "复制")}
						</Button>
					</div>
				) : null}
			</ConfirmCard>
		</Dialog>
	);
}
