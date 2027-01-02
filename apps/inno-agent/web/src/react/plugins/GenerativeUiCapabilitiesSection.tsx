import { AlertTriangle } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { GenerativeUiCapabilities } from "../../types/plugins.js";
import { Switch } from "../ui/index.js";

const CAPABILITY_ITEMS: Array<{
	key: keyof GenerativeUiCapabilities;
	labelKey: string;
	fallbackLabel: string;
	descKey: string;
	fallbackDesc: string;
}> = [
	{
		key: "htmlView",
		labelKey: "plugins.generativeUi.htmlView.name",
		fallbackLabel: "沙盒 HTML 视图（HtmlView）",
		descKey: "plugins.generativeUi.htmlView.desc",
		fallbackDesc: "允许在 allow-scripts 沙盒 iframe 中运行内联交互页面或 Canvas 动画；无同源权限，但可加载外部脚本 CDN。",
	},
	{
		key: "externalMedia",
		labelKey: "plugins.generativeUi.externalMedia.name",
		fallbackLabel: "外部媒体（Image / YouTube）",
		descKey: "plugins.generativeUi.externalMedia.desc",
		fallbackDesc: "允许渲染模型引用的外部 HTTPS 图片与 YouTube 嵌入视频，会产生出站网络请求。",
	},
	{
		key: "forms",
		labelKey: "plugins.generativeUi.forms.name",
		fallbackLabel: "交互表单（Form / @ToAssistant）",
		descKey: "plugins.generativeUi.forms.desc",
		fallbackDesc: "启用带校验的 Form 组件；提交动作不会静默触发新回合，而是复制内容供你确认发送。",
	},
];

export function GenerativeUiCapabilitiesSection({
	capabilities,
	disabled,
	onChange,
}: {
	capabilities: GenerativeUiCapabilities;
	disabled: boolean;
	onChange: (next: Partial<GenerativeUiCapabilities>) => Promise<void>;
}) {
	const { t } = useTranslation();

	return (
		<section className="space-y-4">
			<div className="flex items-start gap-2.5 rounded-xl border border-inno-warning-border bg-inno-warning-bg px-3.5 py-2.5 text-xs leading-relaxed text-inno-warning">
				<AlertTriangle size={14} className="mt-0.5 shrink-0" />
				<span>
					{t(
						"plugins.generativeUi.compatibilityNotice",
						"对所有模型通用，但不同模型对 OpenUI 语法与组件规范的遵循程度差异较大；部分模型可能无法稳定生成可渲染的交互界面，或出现局部错误。建议开启高思考强度（如高 / 最高）以提升复杂卡片的成功率；规范按需通过本地工具加载并在输出前本地校验，日常纯文本对话几乎不增加额外输入 Token。",
					)}
				</span>
			</div>
			<div className="space-y-2.5">
				<div className="space-y-0.5">
					<h3 className="text-sm font-semibold text-[var(--inno-text)]">
						{t("plugins.generativeUi.capabilitiesTitle", "按需开放的高权限组件")}
					</h3>
					<p className="text-xs leading-relaxed text-[var(--inno-text-muted)]">
						{t("plugins.generativeUi.capabilitiesDesc", "基础 48 个本地组件（布局、图表、表格、滑块、闪卡、数学公式、SVG 绘图等）默认随插件启用；以下组件默认关闭，按需开启，下一轮对话生效。")}
					</p>
				</div>
				<div className="divide-y divide-[var(--inno-border)] overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)]">
					{CAPABILITY_ITEMS.map((item) => {
						const label = t(item.labelKey, item.fallbackLabel);
						const checked = capabilities[item.key] === true;
						return (
							<div key={item.key} className="flex items-start justify-between gap-4 px-4 py-3">
								<div className="min-w-0 space-y-0.5">
									<div className="text-sm font-medium text-[var(--inno-text)]">{label}</div>
									<p className="m-0 text-xs leading-relaxed text-[var(--inno-text-muted)]">
										{t(item.descKey, item.fallbackDesc)}
									</p>
								</div>
								<Switch
									checked={checked}
									disabled={disabled}
									aria-label={label}
									onChange={(next) => void onChange({ [item.key]: next })}
								/>
							</div>
						);
					})}
				</div>
			</div>
		</section>
	);
}
