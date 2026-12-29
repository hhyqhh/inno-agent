import { useTranslation } from "react-i18next";
import type { PluginDescriptor } from "../../types/plugins.js";
import { Button, Dialog, Spinner } from "../ui/index.js";

export function EnablePluginDialog({
	plugin,
	isSaving,
	onClose,
	onConfirmEnable,
	onOpenSetup,
}: {
	plugin: PluginDescriptor;
	isSaving: boolean;
	onClose: () => void;
	onConfirmEnable: () => Promise<void>;
	onOpenSetup: () => void;
}) {
	const { t } = useTranslation();
	const isOfficeEngine = plugin.id === "office-engine";
	const officeStatus = plugin.config?.officeEngine?.status;
	const needsOfficeSetup = isOfficeEngine && officeStatus !== "available";

	const title = needsOfficeSetup
		? officeStatus === "incompatible"
			? t("plugins.enableConfirm.officeIncompatibleTitle", "LibreOffice 版本不兼容")
			: t("plugins.enableConfirm.officeMissingTitle", "LibreOffice 尚未安装")
		: isOfficeEngine
			? t("plugins.enableConfirm.officeReadyTitle", "启用 LibreOffice 文档引擎？")
			: t("plugins.enableConfirm.computerUseTitle", "允许控制电脑？");

	const description = needsOfficeSetup
		? officeStatus === "incompatible"
			? t(
				"plugins.enableConfirm.officeIncompatibleDesc",
				"检测到不兼容版本（26.8.0），系统已自动拦截。请前往安装配置升级至 26.8.1 或更高版本后再启用。",
			)
			: t(
				"plugins.enableConfirm.officeMissingDesc",
				"当前未检测到可用的 LibreOffice 引擎。请前往详情页一键安装或指定本机 soffice 路径。",
			)
		: isOfficeEngine
			? t(
				"plugins.enableConfirm.officeReadyDesc",
				"启用后将提供高保真 Word/Office 预览，并为 Agent 注册文档创建、原子编辑与排版渲染检查工具。",
			)
			: t(
				"plugins.enableConfirm.computerUseDesc",
				"此能力允许 Agent 查看并操作本机屏幕、鼠标和键盘。macOS 首次使用需在系统设置中为 pi-computer-use.app 授予「辅助功能」与「屏幕录制」权限。",
			);

	return (
		<Dialog
			label={title}
			onClose={onClose}
			className="m-auto w-[min(460px,calc(100vw-32px))] overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-6 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
		>
			<h3 className="text-base font-semibold text-[var(--inno-text)]">{title}</h3>
			<p className="mt-2.5 text-sm leading-relaxed text-[var(--inno-text-muted)]">{description}</p>

			<div className="mt-5 flex flex-wrap items-center justify-end gap-2">
				<Button variant="secondary" size="sm" shape="pill" onClick={onClose}>
					{t("common.cancel", "取消")}
				</Button>
				{needsOfficeSetup ? (
					<Button
						variant="primary"
						size="sm"
						shape="pill"
						onClick={() => {
							onClose();
							onOpenSetup();
						}}
					>
						{t("plugins.actions.goSetup", "前往安装配置")}
					</Button>
				) : (
					<Button
						variant="primary"
						size="sm"
						shape="pill"
						disabled={isSaving}
						onClick={async () => {
							await onConfirmEnable();
							onClose();
						}}
					>
						{isSaving ? <Spinner size={12} /> : null}
						{t("plugins.enableConfirm.confirm", "确认启用")}
					</Button>
				)}
			</div>
		</Dialog>
	);
}
