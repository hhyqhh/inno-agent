import { Cpu, Gauge, Monitor, MousePointerClick, ShieldCheck, Sparkles, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { PluginDescriptor } from "../../types/plugins.js";
import { ConfirmCard, Dialog, PromptButton, Spinner } from "../ui/index.js";

interface HighlightItem {
	key: string;
	icon: LucideIcon;
	iconClassName: string;
	title: string;
	desc: string;
}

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
	const isGenerativeUi = plugin.id === "generative-ui";
	const officeStatus = plugin.config?.officeEngine?.status;
	const needsOfficeSetup = isOfficeEngine && officeStatus !== "available";

	const title = needsOfficeSetup
		? officeStatus === "incompatible"
			? t("plugins.enableConfirm.officeIncompatibleTitle", "LibreOffice 版本不兼容")
			: t("plugins.enableConfirm.officeMissingTitle", "LibreOffice 尚未安装")
		: isOfficeEngine
			? t("plugins.enableConfirm.officeReadyTitle", "启用 LibreOffice 文档引擎？")
			: isGenerativeUi
				? t("plugins.enableConfirm.generativeUiTitle", "启用生成式界面（OpenUI）？")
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
			: isGenerativeUi
				? t(
					"plugins.enableConfirm.generativeUiLead",
					"启用后，AI 可在对话中生成可交互的界面卡片。使用前请了解：",
				)
				: t(
					"plugins.enableConfirm.computerUseLead",
					"启用后，AI 可以直接执行以下本机操作：",
				);

	const highlights: HighlightItem[] = isOfficeEngine
		? []
		: isGenerativeUi
			? [
				{
					key: "models",
					icon: Sparkles,
					iconClassName: "text-inno-accent",
					title: t("plugins.enableConfirm.generativeUiItems.modelsTitle", "模型遵循存在差异"),
					desc: t(
						"plugins.enableConfirm.generativeUiItems.modelsDesc",
						"对所有模型通用，但部分模型可能无法稳定生成可渲染的交互界面，或偶发局部错误。",
					),
				},
				{
					key: "thinking",
					icon: Cpu,
					iconClassName: "text-inno-text-muted",
					title: t("plugins.enableConfirm.generativeUiItems.thinkingTitle", "建议高思考强度"),
					desc: t(
						"plugins.enableConfirm.generativeUiItems.thinkingDesc",
						"生成复杂交互卡片时，开启高 / 最高思考强度可显著提升一次成功率。",
					),
				},
				{
					key: "overhead",
					icon: Gauge,
					iconClassName: "text-inno-accent",
					title: t("plugins.enableConfirm.generativeUiItems.overheadTitle", "按需加载与本地校验"),
					desc: t(
						"plugins.enableConfirm.generativeUiItems.overheadDesc",
						"规范仅在需要时通过本地工具加载并在输出前校验，日常纯文本对话几乎不增加 Token。",
					),
				},
			]
			: [
				{
					key: "screen",
					icon: Monitor,
					iconClassName: "text-inno-accent",
					title: t("plugins.enableConfirm.computerUseItems.screenTitle", "查看当前屏幕"),
					desc: t(
						"plugins.enableConfirm.computerUseItems.screenDesc",
						"读取屏幕截图与窗口内容以理解当前界面状态。",
					),
				},
				{
					key: "input",
					icon: MousePointerClick,
					iconClassName: "text-inno-text-muted",
					title: t("plugins.enableConfirm.computerUseItems.inputTitle", "操作鼠标与键盘"),
					desc: t(
						"plugins.enableConfirm.computerUseItems.inputDesc",
						"模拟点击、滚动、快捷键与文本输入。",
					),
				},
				{
					key: "permissions",
					icon: ShieldCheck,
					iconClassName: "text-inno-accent",
					title: t("plugins.enableConfirm.computerUseItems.permissionsTitle", "macOS 系统授权"),
					desc: t(
						"plugins.enableConfirm.computerUseItems.permissionsDesc",
						"首次使用需在系统设置中为 pi-computer-use.app 授予「辅助功能」与「屏幕录制」权限。",
					),
				},
			];

	const footnote = !isOfficeEngine && !isGenerativeUi
		? t(
			"plugins.enableConfirm.computerUseFootnote",
			"你可以随时在插件页停用该能力，或在系统设置中撤回授权。",
		)
		: null;

	return (
		<Dialog
			label={title}
			className="inno-prompt-dialog"
			onClose={onClose}
		>
			<ConfirmCard
				className="w-[min(460px,calc(100vw-32px))]"
				title={title}
				description={description}
				actions={
					<>
						<PromptButton variant="secondary" onClick={onClose}>
							{t("common.cancel", "取消")}
						</PromptButton>
						{needsOfficeSetup ? (
							<PromptButton
								variant="primary"
								onClick={() => {
									onClose();
									onOpenSetup();
								}}
							>
								{t("plugins.actions.goSetup", "前往安装配置")}
							</PromptButton>
						) : (
							<PromptButton
								variant="primary"
								disabled={isSaving}
								onClick={async () => {
									await onConfirmEnable();
									onClose();
								}}
							>
								{isSaving ? <Spinner size={12} /> : null}
								{t("plugins.enableConfirm.confirm", "确认启用")}
							</PromptButton>
						)}
					</>
				}
			>
				{highlights.length > 0 ? (
					<div className="divide-y divide-inno-border/75 inno-corner-md bg-inno-surface-muted/85 px-4 py-1">
						{highlights.map(({ key, icon: Icon, iconClassName, title: itemTitle, desc }) => (
							<div key={key} className="flex items-center gap-3.5 py-3">
								<Icon
									size={19}
									strokeWidth={1.75}
									className={`shrink-0 ${iconClassName}`}
									aria-hidden="true"
								/>
								<div className="min-w-0 flex-1">
									<div className="text-sm font-semibold leading-snug text-inno-text">{itemTitle}</div>
									<div className="mt-0.5 text-xs leading-relaxed text-inno-text-muted">{desc}</div>
								</div>
							</div>
						))}
					</div>
				) : null}
				{footnote ? (
					<p className="mt-3.5 text-xs leading-relaxed text-inno-text-subtle">{footnote}</p>
				) : null}
			</ConfirmCard>
		</Dialog>
	);
}
