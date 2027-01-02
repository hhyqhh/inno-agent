import type { RefObject } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ArrowLeft, ExternalLink, Trash2, Wrench } from "lucide-react";
import type { GenerativeUiCapabilities, LibreOfficeInstallProgress, PluginDescriptor } from "../../types/plugins.js";
import {
	Button,
	Spinner,
	WORKBENCH_PAGE_SCROLL_CLASS,
	WORKBENCH_PAGE_STICKY_CONTAINER_CLASS,
	WorkbenchPageTopBarFade,
} from "../ui/index.js";
import { GenerativeUiCapabilitiesSection } from "./GenerativeUiCapabilitiesSection.js";
import { OfficeEngineSetupSection } from "./OfficeEngineSetupSection.js";
import { StatusPill } from "./plugin-helpers.js";
import { PluginBadge } from "./PluginGlyph.js";

export function PluginDetailView({
	pageRef,
	plugin,
	platform,
	isSaving,
	isCheckingOffice,
	officeInstallProgress,
	needsRestart,
	onBack,
	onToggle,
	onRequestUninstall,
	onUpdate,
	onCheckOffice,
	onStartOfficeInstall,
	onCancelOfficeInstall,
}: {
	pageRef: RefObject<HTMLDivElement | null>;
	plugin: PluginDescriptor;
	platform: string;
	isSaving: boolean;
	isCheckingOffice: boolean;
	officeInstallProgress: LibreOfficeInstallProgress | null;
	needsRestart: boolean;
	onBack: () => void;
	onToggle: (enabled: boolean) => Promise<void>;
	onRequestUninstall: () => void;
	onUpdate: (payload: { path?: string | null; capabilities?: Partial<GenerativeUiCapabilities> }) => Promise<void>;
	onCheckOffice: () => Promise<void>;
	onStartOfficeInstall: () => Promise<void>;
	onCancelOfficeInstall: () => Promise<void>;
}) {
	const { t } = useTranslation();
	const title = t(`plugins.items.${plugin.id}.name`, plugin.id);
	const description = t(`plugins.items.${plugin.id}.detailDesc`, t(`plugins.items.${plugin.id}.desc`, ""));
	const officeInspection = plugin.config?.officeEngine;

	return (
		<div ref={pageRef} className={WORKBENCH_PAGE_SCROLL_CLASS}>
			<div className={`${WORKBENCH_PAGE_STICKY_CONTAINER_CLASS} max-w-[820px] gap-6`}>
				{/* Sticky back bar with feathered bottom edge */}
				<div className="sticky top-0 z-20 -mx-6 bg-[var(--inno-chat-bg)] px-6 pb-2 pt-4">
					<Button variant="ghost" size="xs" onClick={onBack} className="-ml-2">
						<ArrowLeft size={14} />
						{t("plugins.backToMarket", "返回插件市场")}
					</Button>
					<WorkbenchPageTopBarFade />
				</div>

				{/* Header */}
				<div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--inno-border)] pb-6">
					<div className="flex min-w-0 items-start gap-4">
						<span data-view-lead="" className="mt-0.5 shrink-0">
							<PluginBadge id={plugin.id} size="lg" />
						</span>
						<div data-view-body="" className="min-w-0 space-y-1.5">
							<div className="flex flex-wrap items-center gap-2">
								<h2 className="text-lg font-semibold text-[var(--inno-text)]">{title}</h2>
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
												? t("plugins.status.incompatible", "版本不兼容")
												: t("plugins.status.notInstalled", "未安装")}
									</StatusPill>
								) : null}
								{!plugin.enabled ? (
									<StatusPill tone="neutral">{t("plugins.disabled", "已停用")}</StatusPill>
								) : null}
							</div>
							<p className="text-sm leading-relaxed text-[var(--inno-text-muted)]">{description}</p>
						</div>
					</div>

					<div className="flex shrink-0 items-center gap-2 pt-0.5">
						<Button
							variant={plugin.enabled ? "secondary" : "primary"}
							size="sm"
							shape="pill"
							disabled={isSaving}
							onClick={() => void onToggle(!plugin.enabled)}
						>
							{isSaving ? <Spinner size={12} /> : null}
							{plugin.enabled
								? t("plugins.actions.disable", "停用")
								: t("plugins.actions.enable", "启用")}
						</Button>
						<Button
							variant="ghost"
							size="sm"
							shape="pill"
							className="text-[var(--inno-danger)] hover:text-[var(--inno-danger)]"
							disabled={isSaving}
							onClick={onRequestUninstall}
						>
							<Trash2 size={14} />
							{t("plugins.actions.uninstall", "卸载")}
						</Button>
					</div>
				</div>

				{/* Restart hint */}
				{needsRestart ? (
					<div className="flex items-center gap-2 rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-3.5 py-2.5 text-xs text-[var(--inno-warning)]">
						<AlertTriangle size={14} className="shrink-0" />
						<span>{t("plugins.restartHint", "启用状态已保存，重启服务或重新打开应用后生效。")}</span>
					</div>
				) : null}

				{/* LibreOffice environment & install guide */}
				{plugin.id === "office-engine" ? (
					<OfficeEngineSetupSection
						inspection={officeInspection}
						installSupported={plugin.config?.officeInstallSupported !== false}
						installProgress={officeInstallProgress}
						platform={platform}
						isChecking={isCheckingOffice}
						isSaving={isSaving}
						onCheck={onCheckOffice}
						onStartInstall={onStartOfficeInstall}
						onCancelInstall={onCancelOfficeInstall}
						onSavePath={(path) => onUpdate({ path })}
					/>
				) : null}

				{/* Generative UI optional capability switches */}
				{plugin.id === "generative-ui" ? (
					<GenerativeUiCapabilitiesSection
						capabilities={plugin.config?.generativeUiCapabilities ?? { htmlView: false, externalMedia: false, forms: false }}
						disabled={isSaving}
						onChange={(capabilities) => onUpdate({ capabilities })}
					/>
				) : null}

				{/* Capabilities: Agent Tools */}
				{plugin.tools.length > 0 ? (
					<section className="space-y-2.5">
						<div className="flex items-center gap-2 text-sm font-semibold text-[var(--inno-text)]">
							<span>{t("plugins.capabilities.tools", "Agent 工具")}</span>
							<span className="text-xs font-normal text-[var(--inno-text-subtle)] tabular-nums">
								{plugin.tools.length}
							</span>
						</div>
						<div className="divide-y divide-[var(--inno-border)] overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)]">
							{plugin.tools.map((toolName) => (
								<div key={toolName} className="flex items-center gap-2.5 px-3.5 py-2.5">
									<Wrench size={14} className="shrink-0 text-[var(--inno-text-subtle)]" />
									<code className="font-mono text-xs text-[var(--inno-text)]">{toolName}</code>
								</div>
							))}
						</div>
					</section>
				) : null}

				{/* Capabilities: Interactive Surfaces */}
				{plugin.surfaces.length > 0 ? (
					<section className="space-y-2.5">
						<div className="flex items-center gap-2 text-sm font-semibold text-[var(--inno-text)]">
							<span>{t("plugins.capabilities.surfaces", "交互界面")}</span>
							<span className="text-xs font-normal text-[var(--inno-text-subtle)] tabular-nums">
								{plugin.surfaces.length}
							</span>
						</div>
						<div className="divide-y divide-[var(--inno-border)] overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)]">
							{plugin.surfaces.map((surfaceId) => (
								<div key={surfaceId} className="flex items-center justify-between gap-2 px-3.5 py-2.5 text-sm text-[var(--inno-text)]">
									<span>{t(`plugins.surfaces.${surfaceId}`, surfaceId)}</span>
								</div>
							))}
						</div>
					</section>
				) : null}

				{/* Provenance & Metadata table */}
				<section className="space-y-2.5">
					<h3 className="text-sm font-semibold text-[var(--inno-text)]">
						{t("plugins.info.title", "来源与信息")}
					</h3>
					<dl className="divide-y divide-[var(--inno-border)] overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] text-sm">
						<div className="flex items-center justify-between gap-4 px-4 py-2.5">
							<dt className="shrink-0 text-[var(--inno-text-muted)]">{t("plugins.info.project", "来源项目")}</dt>
							<dd className="truncate font-mono text-xs text-[var(--inno-text)]">{plugin.source.project}</dd>
						</div>
						<div className="flex items-center justify-between gap-4 px-4 py-2.5">
							<dt className="shrink-0 text-[var(--inno-text-muted)]">{t("plugins.info.author", "作者 / 组织")}</dt>
							<dd className="text-[var(--inno-text)]">{plugin.source.author}</dd>
						</div>
						<div className="flex items-center justify-between gap-4 px-4 py-2.5">
							<dt className="shrink-0 text-[var(--inno-text-muted)]">{t("plugins.info.website", "项目网站")}</dt>
							<dd className="min-w-0">
								<a
									href={plugin.source.website}
									target="_blank"
									rel="noreferrer"
									className="inline-flex max-w-full items-center gap-1 truncate text-[var(--inno-accent)] hover:underline"
								>
									<span className="truncate">{plugin.source.website}</span>
									<ExternalLink size={12} className="shrink-0" />
								</a>
							</dd>
						</div>
						<div className="flex items-center justify-between gap-4 px-4 py-2.5">
							<dt className="shrink-0 text-[var(--inno-text-muted)]">{t("plugins.info.license", "开源协议")}</dt>
							<dd>
								<span className="rounded-md bg-[var(--inno-surface-muted)] px-2 py-0.5 font-mono text-xs text-[var(--inno-text)]">
									{plugin.source.license}
								</span>
							</dd>
						</div>
						<div className="flex items-center justify-between gap-4 px-4 py-2.5">
							<dt className="shrink-0 text-[var(--inno-text-muted)]">{t("plugins.info.version", "版本")}</dt>
							<dd className="font-mono text-xs text-[var(--inno-text)]">
								{plugin.source.version ?? t("plugins.status.notInstalled", "未安装")}
							</dd>
						</div>
						<div className="flex items-center justify-between gap-4 px-4 py-2.5">
							<dt className="shrink-0 text-[var(--inno-text-muted)]">{t("plugins.info.category", "类别")}</dt>
							<dd className="text-[var(--inno-text)]">{t(`plugins.categories.${plugin.category}`, plugin.category)}</dd>
						</div>
						<div className="flex items-center justify-between gap-4 px-4 py-2.5">
							<dt className="shrink-0 text-[var(--inno-text-muted)]">{t("plugins.info.runtime", "运行形态")}</dt>
							<dd className="text-[var(--inno-text)]">{t(`plugins.runtime.${plugin.runtimeKind}`, plugin.runtimeKind)}</dd>
						</div>
						<div className="flex items-center justify-between gap-4 px-4 py-2.5">
							<dt className="shrink-0 text-[var(--inno-text-muted)]">{t("plugins.info.activation", "生效方式")}</dt>
							<dd className="text-[var(--inno-text)]">{t(`plugins.activation.${plugin.activation}`, plugin.activation)}</dd>
						</div>
					</dl>
				</section>
			</div>
		</div>
	);
}
