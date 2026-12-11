import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
	AlertTriangle,
	ArrowLeft,
	Check,
	CheckCircle2,
	Copy,
	Download,
	ExternalLink,
	Puzzle,
	RefreshCw,
	Search,
	Trash2,
	Wrench,
	X,
} from "lucide-react";
import { pluginsStore } from "../stores/plugins-store.js";
import type {
	LibreOfficeInstallProgress,
	OfficeEngineInspection,
	PluginCategory,
	PluginDescriptor,
	PluginId,
} from "../types/plugins.js";
import { useStoreSnapshot } from "./hooks.js";
import { PluginBadge } from "./plugins/PluginGlyph.js";
import {
	Button,
	Dialog,
	IconButton,
	Input,
	PluginsBodySkeleton,
	pushNotice,
	Spinner,
	WORKBENCH_PAGE_ACTIONS_CLASS,
	WORKBENCH_PAGE_CONTAINER_CLASS,
	WORKBENCH_PAGE_SCROLL_CLASS,
	WORKBENCH_PAGE_SEARCH_CLASS,
	WORKBENCH_PAGE_TOPBAR_CLASS,
	workbenchPageTabClass,
	WorkbenchPageTabCount,
} from "./ui/index.js";

type PluginsTab = "all" | "enabled";

const CATEGORY_ORDER: PluginCategory[] = ["office", "agent"];

const CARD_BASE =
	"group relative overflow-hidden flex h-full min-w-0 w-full cursor-pointer items-center gap-3.5 rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface)] px-3.5 py-3 text-left transition-[background-color,border-color] duration-[var(--inno-dur-ui)] ease-[var(--inno-ease-out)] hover:border-[var(--inno-border-strong)] hover:bg-[var(--inno-surface-raised)] focus-visible:outline-none focus-visible:border-[var(--inno-border-strong)]";

const ENABLE_BUTTON_CLASS =
	"!border-[color-mix(in_srgb,var(--inno-accent)_22%,transparent)] !bg-[var(--inno-accent-soft)] !text-[var(--inno-accent)] hover:!border-[color-mix(in_srgb,var(--inno-accent)_36%,transparent)] hover:!bg-[color-mix(in_srgb,var(--inno-accent)_16%,var(--inno-surface))]";

function StatusPill({
	tone,
	children,
}: {
	tone: "success" | "warning" | "danger" | "neutral";
	children: ReactNode;
}) {
	const colorMap = {
		success: "var(--inno-success)",
		warning: "var(--inno-warning)",
		danger: "var(--inno-danger)",
		neutral: "var(--inno-text-muted)",
	};
	const color = colorMap[tone];
	return (
		<span
			className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium"
			style={{
				color,
				background: `color-mix(in srgb, ${color} 12%, transparent)`,
			}}
		>
			{children}
		</span>
	);
}

function formatBytesMb(bytes: number): string {
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isProgressActive(progress: LibreOfficeInstallProgress | null | undefined): boolean {
	if (!progress) return false;
	return progress.stage === "downloading"
		|| progress.stage === "extracting"
		|| progress.stage === "configuring"
		|| progress.stage === "verifying";
}

function getPlatformGuide(platform: string) {
	if (platform === "darwin") {
		return {
			platformLabel: "macOS",
			installCommand: "brew install --cask libreoffice",
			uninstallCommand: "brew uninstall --cask libreoffice",
			pathPlaceholder: "/Applications/LibreOffice.app/Contents/MacOS/soffice",
			downloadUrl: "https://www.libreoffice.org/download/download-libreoffice/",
		};
	}
	if (platform === "win32") {
		return {
			platformLabel: "Windows",
			installCommand: "winget install TheDocumentFoundation.LibreOffice",
			uninstallCommand: "winget uninstall TheDocumentFoundation.LibreOffice",
			pathPlaceholder: "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
			downloadUrl: "https://www.libreoffice.org/download/download-libreoffice/",
		};
	}
	return {
		platformLabel: "Linux",
		installCommand: "sudo apt-get update && sudo apt-get install -y libreoffice",
		uninstallCommand: "sudo apt-get remove -y libreoffice",
		pathPlaceholder: "/usr/bin/soffice",
		downloadUrl: "https://www.libreoffice.org/download/download-libreoffice/",
	};
}

function UninstallPluginDialog({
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

function OfficeEngineSetupSection({
	inspection,
	installSupported,
	installProgress,
	platform,
	isChecking,
	isSaving,
	onCheck,
	onStartInstall,
	onCancelInstall,
	onSavePath,
}: {
	inspection: OfficeEngineInspection | undefined;
	installSupported: boolean;
	installProgress: LibreOfficeInstallProgress | null;
	platform: string;
	isChecking: boolean;
	isSaving: boolean;
	onCheck: () => Promise<void>;
	onStartInstall: () => Promise<void>;
	onCancelInstall: () => Promise<void>;
	onSavePath: (path: string | null) => Promise<void>;
}) {
	const { t } = useTranslation();
	const guide = getPlatformGuide(inspection?.platform || platform);
	const [customPath, setCustomPath] = useState(inspection?.configuredPath ?? "");
	const [copied, setCopied] = useState(false);
	const [pathError, setPathError] = useState("");
	const installing = isProgressActive(installProgress);

	useEffect(() => {
		setCustomPath(inspection?.configuredPath ?? "");
	}, [inspection?.configuredPath]);

	const status = inspection?.status ?? "missing";
	const sourceLabel = inspection?.source
		? t(`plugins.officeEngine.source.${inspection.source}`, inspection.source)
		: t("plugins.officeEngine.source.none", "未检测到");

	async function handleCopyCommand() {
		try {
			await navigator.clipboard.writeText(guide.installCommand);
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1800);
		} catch {
			pushNotice({ tone: "warning", title: t("common.copyFailed", "复制失败") });
		}
	}

	async function handleApplyPath() {
		const trimmed = customPath.trim();
		if (!trimmed) {
			setPathError(t("plugins.officeEngine.pathEmpty", "请输入 soffice 可执行文件的完整路径"));
			return;
		}
		setPathError("");
		try {
			await onSavePath(trimmed);
			pushNotice({ tone: "success", title: t("plugins.officeEngine.pathSaved", "LibreOffice 路径已验证并保存") });
		} catch (err) {
			setPathError(err instanceof Error ? err.message : t("plugins.officeEngine.pathInvalid", "未在该路径找到可用的 LibreOffice"));
		}
	}

	async function handleResetPath() {
		setPathError("");
		try {
			await onSavePath(null);
			setCustomPath("");
			pushNotice({ tone: "neutral", title: t("plugins.officeEngine.pathReset", "已恢复自动检测") });
		} catch (err) {
			setPathError(err instanceof Error ? err.message : t("common.error", "操作失败"));
		}
	}

	return (
		<section className="space-y-4">
			<div className="flex items-center justify-between gap-2">
				<h3 className="text-sm font-semibold text-[var(--inno-text)]">
					{t("plugins.officeEngine.envTitle", "运行环境与安装检测")}
				</h3>
				<Button
					variant="secondary"
					size="xs"
					shape="pill"
					disabled={isChecking || isSaving}
					onClick={() => void onCheck()}
				>
					{isChecking ? <Spinner size={12} /> : <RefreshCw size={12} />}
					{t("plugins.officeEngine.recheck", "重新检测")}
				</Button>
			</div>

			{/* Detection status card */}
			<div className="rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-4">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex items-center gap-2">
						{status === "available" ? (
							<CheckCircle2 size={16} className="shrink-0 text-[var(--inno-success)]" />
						) : (
							<AlertTriangle
								size={16}
								className={`shrink-0 ${status === "incompatible" ? "text-[var(--inno-danger)]" : "text-[var(--inno-warning)]"}`}
							/>
						)}
						<span className="text-sm font-medium text-[var(--inno-text)]">
							{status === "available"
								? t("plugins.officeEngine.statusAvailable", "LibreOffice 引擎已就绪")
								: status === "incompatible"
									? t("plugins.officeEngine.statusIncompatible", "检测到不兼容版本（26.8.0）")
									: t("plugins.officeEngine.statusMissing", "未检测到 LibreOffice")}
						</span>
					</div>
					{inspection?.version ? (
						<StatusPill tone={status === "available" ? "success" : "danger"}>
							{inspection.version}
						</StatusPill>
					) : null}
				</div>

				<dl className="mt-3 grid grid-cols-1 gap-2 border-t border-[var(--inno-border)] pt-3 text-xs sm:grid-cols-2">
					<div className="space-y-0.5">
						<dt className="text-[var(--inno-text-subtle)]">{t("plugins.officeEngine.sourceLabel", "来源")}</dt>
						<dd className="text-[var(--inno-text)]">{sourceLabel}</dd>
					</div>
					<div className="space-y-0.5">
						<dt className="text-[var(--inno-text-subtle)]">{t("plugins.officeEngine.pythonLabel", "Python UNO 桥接")}</dt>
						<dd className="text-[var(--inno-text)]">
							{inspection?.pythonAvailable
								? t("plugins.officeEngine.pythonReady", "可用（支持文档原子编辑）")
								: t("plugins.officeEngine.pythonUnavailable", "不可用（仅支持 PDF 预览转换）")}
						</dd>
					</div>
					{inspection?.path ? (
						<div className="space-y-0.5 sm:col-span-2">
							<dt className="text-[var(--inno-text-subtle)]">{t("plugins.officeEngine.detectedPath", "当前生效路径")}</dt>
							<dd className="break-all font-mono text-[var(--inno-text-muted)]">{inspection.path}</dd>
						</div>
					) : null}
				</dl>

				{status === "incompatible" ? (
					<p className="mt-3 rounded-lg bg-[var(--inno-surface-muted)] px-3 py-2 text-xs text-[var(--inno-danger)]">
						{t(
							"plugins.officeEngine.incompatibleHint",
							"LibreOffice 26.8.0 存在中文行距排版回归问题（tdf#171275），系统已自动拦截。请升级至 26.8.1 或更高版本后重新检测。",
						)}
					</p>
				) : null}
			</div>

			{/* One-click download & install with real-time progress */}
			{installSupported && (status !== "available" || installing || installProgress?.stage === "error") ? (
				<div className="space-y-3 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-4">
					<div className="flex flex-wrap items-center justify-between gap-3">
						<div className="min-w-0 space-y-0.5">
							<div className="text-sm font-medium text-[var(--inno-text)]">
								{t("plugins.officeEngine.autoInstallTitle", "一键下载并安装 LibreOffice {{version}}", {
									version: installProgress?.version ?? "26.8.3",
								})}
							</div>
							<p className="text-xs text-[var(--inno-text-muted)]">
								{t(
									"plugins.officeEngine.autoInstallDesc",
									"自动从官方源下载并安装到应用独立目录，不影响系统现有软件，安装后可直接卸载。",
								)}
							</p>
						</div>
						{installing ? (
							<Button variant="secondary" size="sm" shape="pill" onClick={() => void onCancelInstall()}>
								{t("plugins.officeEngine.cancelInstall", "取消安装")}
							</Button>
						) : (
							<Button
								variant="primary"
								size="sm"
								shape="pill"
								disabled={isChecking || isSaving}
								onClick={() => void onStartInstall()}
							>
								<Download size={14} />
								{installProgress?.stage === "error"
									? t("plugins.officeEngine.retryInstall", "重新安装")
									: t("plugins.officeEngine.oneClickInstall", "一键安装")}
							</Button>
						)}
					</div>

					{installing && installProgress ? (
						<div className="space-y-2 pt-1">
							<div className="flex items-center justify-between gap-2 text-xs">
								<span className="flex items-center gap-1.5 text-[var(--inno-text)]">
									<Spinner size={12} />
									{t(`plugins.officeEngine.stages.${installProgress.stage}`, installProgress.stage)}
									{installProgress.stage === "downloading" && installProgress.receivedBytes > 0 ? (
										<span className="text-[var(--inno-text-muted)] tabular-nums">
											{installProgress.totalBytes
												? `(${formatBytesMb(installProgress.receivedBytes)} / ${formatBytesMb(installProgress.totalBytes)})`
												: `(${formatBytesMb(installProgress.receivedBytes)})`}
										</span>
									) : null}
								</span>
								<span className="font-medium text-[var(--inno-text)] tabular-nums">
									{Math.round(installProgress.percent)}%
								</span>
							</div>
							<div
								role="progressbar"
								aria-valuemin={0}
								aria-valuemax={100}
								aria-valuenow={Math.round(installProgress.percent)}
								className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--inno-surface-muted)]"
							>
								<div
									className="h-full rounded-full bg-[var(--inno-accent)] transition-[width] duration-[var(--inno-dur-modal)] ease-[var(--inno-ease-out)]"
									style={{ width: `${Math.max(2, Math.min(100, installProgress.percent))}%` }}
								/>
							</div>
						</div>
					) : null}

					{installProgress?.stage === "error" && installProgress.error ? (
						<p className="rounded-lg bg-[var(--inno-surface-muted)] px-3 py-2 text-xs text-[var(--inno-danger)]">
							{installProgress.error}
						</p>
					) : null}
				</div>
			) : null}

			{/* Install guidance when missing or incompatible */}
			{status !== "available" ? (
				<div className="space-y-3 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-4">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<span className="text-sm font-medium text-[var(--inno-text)]">
							{t("plugins.officeEngine.installGuideTitle", "安装指引（{{platform}}）", { platform: guide.platformLabel })}
						</span>
						<a
							href={guide.downloadUrl}
							target="_blank"
							rel="noreferrer"
							className="inline-flex items-center gap-1 text-xs font-medium text-[var(--inno-accent)] hover:underline"
						>
							{t("plugins.officeEngine.officialDownload", "前往官网下载")}
							<ExternalLink size={12} />
						</a>
					</div>
					<p className="text-xs leading-relaxed text-[var(--inno-text-muted)]">
						{t(
							"plugins.officeEngine.installGuideDesc",
							"在终端运行以下命令安装 LibreOffice，安装完成后点击上方「重新检测」即可自动识别。",
						)}
					</p>
					<div className="flex items-center gap-2 rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-3 py-2">
						<code className="min-w-0 flex-1 overflow-x-auto font-mono text-xs text-[var(--inno-text)]">
							{guide.installCommand}
						</code>
						<Button variant="ghost" size="xs" onClick={() => void handleCopyCommand()}>
							{copied ? <Check size={12} /> : <Copy size={12} />}
							{copied ? t("common.copied", "已复制") : t("common.copy", "复制")}
						</Button>
					</div>
				</div>
			) : null}

			{/* Manual soffice path configuration */}
			<div className="space-y-2.5 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-4">
				<div className="text-sm font-medium text-[var(--inno-text)]">
					{t("plugins.officeEngine.manualPathTitle", "手动指定 soffice 路径")}
				</div>
				<p className="text-xs text-[var(--inno-text-muted)]">
					{t(
						"plugins.officeEngine.manualPathDesc",
						"如果你将 LibreOffice 安装在自定义目录，可以直接填入 soffice 可执行文件路径，系统会先校验版本再保存。",
					)}
				</p>
				<div className="flex flex-col gap-2 sm:flex-row sm:items-center">
					<Input
						size="sm"
						value={customPath}
						onChange={(e) => {
							setCustomPath(e.target.value);
							if (pathError) setPathError("");
						}}
						placeholder={guide.pathPlaceholder}
						className="min-w-0 flex-1 font-mono text-xs"
						autoComplete="off"
					/>
					<div className="flex shrink-0 items-center gap-2">
						<Button
							variant="primary"
							size="sm"
							disabled={isSaving || isChecking}
							onClick={() => void handleApplyPath()}
						>
							{isSaving ? <Spinner size={12} /> : null}
							{t("plugins.officeEngine.verifyAndSave", "校验并保存")}
						</Button>
						{inspection?.configuredPath ? (
							<Button
								variant="secondary"
								size="sm"
								disabled={isSaving || isChecking}
								onClick={() => void handleResetPath()}
							>
								{t("plugins.officeEngine.resetAuto", "恢复自动检测")}
							</Button>
						) : null}
					</div>
				</div>
				{pathError ? (
					<p className="text-xs text-[var(--inno-danger)]">{pathError}</p>
				) : null}
			</div>
		</section>
	);
}

function PluginDetailView({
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
	plugin: PluginDescriptor;
	platform: string;
	isSaving: boolean;
	isCheckingOffice: boolean;
	officeInstallProgress: LibreOfficeInstallProgress | null;
	needsRestart: boolean;
	onBack: () => void;
	onToggle: (enabled: boolean) => Promise<void>;
	onRequestUninstall: () => void;
	onUpdate: (payload: { path?: string | null }) => Promise<void>;
	onCheckOffice: () => Promise<void>;
	onStartOfficeInstall: () => Promise<void>;
	onCancelOfficeInstall: () => Promise<void>;
}) {
	const { t } = useTranslation();
	const title = t(`plugins.items.${plugin.id}.name`, plugin.id);
	const description = t(`plugins.items.${plugin.id}.detailDesc`, t(`plugins.items.${plugin.id}.desc`, ""));
	const officeInspection = plugin.config?.officeEngine;

	return (
		<div className={WORKBENCH_PAGE_SCROLL_CLASS}>
			<div className={`${WORKBENCH_PAGE_CONTAINER_CLASS} max-w-[820px] gap-6`}>
				{/* Back button */}
				<div>
					<Button variant="ghost" size="xs" onClick={onBack} className="-ml-2">
						<ArrowLeft size={14} />
						{t("plugins.backToMarket", "返回插件市场")}
					</Button>
				</div>

				{/* Header */}
				<div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--inno-border)] pb-5">
					<div className="flex min-w-0 items-start gap-4">
						<PluginBadge id={plugin.id} size="lg" />
						<div className="min-w-0 space-y-1.5">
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

function PluginRowCard({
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

export function PluginsPanel() {
	const { t } = useTranslation();
	const [tab, setTab] = useState<PluginsTab>("all");
	const [query, setQuery] = useState("");
	const [selectedId, setSelectedId] = useState<PluginId | null>(null);
	const [uninstallTargetId, setUninstallTargetId] = useState<PluginId | null>(null);
	const autoInstallQueuedRef = useRef(false);
	const searchInputRef = useRef<HTMLInputElement>(null);

	const state = useStoreSnapshot(pluginsStore, () => ({
		plugins: pluginsStore.plugins,
		platform: pluginsStore.platform,
		isLoading: pluginsStore.isLoading,
		hasLoaded: pluginsStore.hasLoaded,
		error: pluginsStore.error,
		isCheckingOffice: pluginsStore.isCheckingOffice,
		officeInstallProgress: pluginsStore.officeInstallProgress,
		pendingFocusPluginId: pluginsStore.pendingFocusPluginId,
		pendingAutoInstallOffice: pluginsStore.pendingAutoInstallOffice,
		savingVersion: pluginsStore.savingIds.size,
	}));

	useEffect(() => {
		void pluginsStore.load();
	}, []);

	// Consume cross-page deep links (e.g. "Install LibreOffice" from document preview):
	// focus the target plugin detail view and trigger managed installation once loaded.
	useEffect(() => {
		if (state.pendingFocusPluginId || state.pendingAutoInstallOffice) {
			const { focusPluginId, autoInstallOffice } = pluginsStore.consumePendingNavigation();
			if (focusPluginId) setSelectedId(focusPluginId);
			if (autoInstallOffice) autoInstallQueuedRef.current = true;
		}
		if (!autoInstallQueuedRef.current || !state.hasLoaded) return;
		autoInstallQueuedRef.current = false;
		const officePlugin = state.plugins.find((p) => p.id === "office-engine");
		const status = officePlugin?.config?.officeEngine?.status;
		const supported = officePlugin?.config?.officeInstallSupported !== false;
		if (officePlugin && status !== "available" && supported && !pluginsStore.isOfficeInstalling()) {
			void handleStartOfficeInstall();
		}
	}, [state.pendingFocusPluginId, state.pendingAutoInstallOffice, state.hasLoaded, state.plugins]);

	const enabledCount = useMemo(
		() => state.plugins.filter((p) => p.enabled).length,
		[state.plugins],
	);

	const filteredPlugins = useMemo(() => {
		const trimmed = query.trim().toLowerCase();
		return state.plugins.filter((plugin) => {
			if (tab === "enabled" && !plugin.enabled) return false;
			if (!trimmed) return true;
			const name = t(`plugins.items.${plugin.id}.name`, plugin.id).toLowerCase();
			const desc = t(`plugins.items.${plugin.id}.desc`, "").toLowerCase();
			const sourceMatch =
				plugin.source.author.toLowerCase().includes(trimmed)
				|| plugin.source.project.toLowerCase().includes(trimmed)
				|| plugin.source.license.toLowerCase().includes(trimmed);
			const toolsMatch = plugin.tools.some((tool) => tool.toLowerCase().includes(trimmed));
			return name.includes(trimmed) || desc.includes(trimmed) || plugin.id.includes(trimmed) || sourceMatch || toolsMatch;
		});
	}, [state.plugins, tab, query, t]);

	const grouped = useMemo(() => {
		return CATEGORY_ORDER.map((category) => ({
			category,
			items: filteredPlugins.filter((p) => p.category === category),
		})).filter((group) => group.items.length > 0);
	}, [filteredPlugins]);

	const selectedPlugin = useMemo(
		() => (selectedId ? state.plugins.find((p) => p.id === selectedId) ?? null : null),
		[selectedId, state.plugins],
	);

	const uninstallTarget = useMemo(
		() => (uninstallTargetId ? state.plugins.find((p) => p.id === uninstallTargetId) ?? null : null),
		[uninstallTargetId, state.plugins],
	);

	async function handleToggle(plugin: PluginDescriptor, enabled: boolean) {
		try {
			const updated = await pluginsStore.update(plugin.id, { enabled });
			if (updated?.restartRequired) {
				pushNotice({
					tone: "neutral",
					title: t("plugins.restartToast", "已保存，重启后生效"),
				});
			}
		} catch (err) {
			pushNotice({
				tone: "danger",
				title: err instanceof Error ? err.message : t("common.error", "保存失败"),
			});
		}
	}

	async function handleStartOfficeInstall() {
		try {
			await pluginsStore.startOfficeInstall();
		} catch (err) {
			pushNotice({
				tone: "danger",
				title: err instanceof Error ? err.message : t("common.error", "启动安装失败"),
			});
		}
	}

	async function handleCancelOfficeInstall() {
		try {
			await pluginsStore.cancelOfficeInstall();
			pushNotice({
				tone: "neutral",
				title: t("plugins.officeEngine.cancelledToast", "已取消安装"),
			});
		} catch (err) {
			pushNotice({
				tone: "danger",
				title: err instanceof Error ? err.message : t("common.error", "取消失败"),
			});
		}
	}

	const uninstallDialog = uninstallTarget ? (
		<UninstallPluginDialog
			plugin={uninstallTarget}
			platform={state.platform}
			isSaving={pluginsStore.isSaving(uninstallTarget.id)}
			onClose={() => setUninstallTargetId(null)}
			onDisable={() => handleToggle(uninstallTarget, false)}
			onRemoveOfficePathAndDisable={async () => {
				try {
					await pluginsStore.update("office-engine", { path: null, enabled: false });
					pushNotice({
						tone: "neutral",
						title: t("plugins.uninstall.officeRemovedToast", "已移除自定义路径并停用插件"),
					});
				} catch (err) {
					pushNotice({
						tone: "danger",
						title: err instanceof Error ? err.message : t("common.error", "操作失败"),
					});
				}
			}}
			onUninstallManagedOffice={async () => {
				try {
					await pluginsStore.uninstallManagedOffice();
					pushNotice({
						tone: "neutral",
						title: t("plugins.uninstall.officeManagedRemovedToast", "已卸载应用内 LibreOffice"),
					});
				} catch (err) {
					pushNotice({
						tone: "danger",
						title: err instanceof Error ? err.message : t("common.error", "卸载失败"),
					});
				}
			}}
		/>
	) : null;

	if (selectedPlugin) {
		return (
			<>
				<PluginDetailView
					plugin={selectedPlugin}
					platform={state.platform}
					isSaving={pluginsStore.isSaving(selectedPlugin.id)}
					isCheckingOffice={state.isCheckingOffice}
					officeInstallProgress={state.officeInstallProgress}
					needsRestart={selectedPlugin.restartRequired}
					onBack={() => setSelectedId(null)}
					onToggle={(enabled) => handleToggle(selectedPlugin, enabled)}
					onRequestUninstall={() => setUninstallTargetId(selectedPlugin.id)}
					onUpdate={async (payload) => {
						await pluginsStore.update(selectedPlugin.id, payload);
					}}
					onCheckOffice={async () => {
						await pluginsStore.checkOffice();
					}}
					onStartOfficeInstall={handleStartOfficeInstall}
					onCancelOfficeInstall={handleCancelOfficeInstall}
				/>
				{uninstallDialog}
			</>
		);
	}

	return (
		<div className={WORKBENCH_PAGE_SCROLL_CLASS}>
			<div className={WORKBENCH_PAGE_CONTAINER_CLASS}>
				{/* Top Bar: Tabs + Search + Refresh */}
				<div className={WORKBENCH_PAGE_TOPBAR_CLASS}>
					<div role="tablist" aria-label={t("plugins.tabs.label", "插件筛选")} className="flex items-center gap-6">
						{(["all", "enabled"] as PluginsTab[]).map((key) => {
							const active = tab === key;
							const count = key === "all" ? state.plugins.length : enabledCount;
							return (
								<button
									key={key}
									type="button"
									role="tab"
									aria-selected={active}
									onClick={() => setTab(key)}
									className={workbenchPageTabClass(active)}
								>
									<span>{t(`plugins.tabs.${key}`, key === "all" ? "全部插件" : "已启用")}</span>
									<WorkbenchPageTabCount count={count} />
								</button>
							);
						})}
					</div>

					<div className={WORKBENCH_PAGE_ACTIONS_CLASS}>
						<div className={`${WORKBENCH_PAGE_SEARCH_CLASS} mr-0 w-[220px] transition-colors duration-[var(--inno-dur-ui)] focus-within:border-[var(--inno-border-strong)]`}>
							<Search size={13} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
							<Input
								ref={searchInputRef}
								type="text"
								variant="bare"
								size="sm"
								value={query}
								onChange={(e) => setQuery(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === "Escape" && query) setQuery("");
								}}
								placeholder={t("plugins.searchPlaceholder", "搜索插件")}
								aria-label={t("plugins.searchPlaceholder", "搜索插件")}
								className="h-full min-w-0 flex-1 text-xs"
							/>
							{query ? (
								<IconButton
									size="compact"
									aria-label={t("common.clear", "清空")}
									title={t("common.clear", "清空")}
									onClick={() => setQuery("")}
								>
									<X size={12} />
								</IconButton>
							) : null}
						</div>

						<IconButton
							size="sm"
							shape="pill"
							aria-label={t("plugins.refresh", "刷新插件状态")}
							title={t("plugins.refresh", "刷新插件状态")}
							disabled={state.isLoading}
							onClick={() => void pluginsStore.load(true)}
						>
							<RefreshCw size={14} className={state.isLoading ? "animate-spin" : ""} />
						</IconButton>
					</div>
				</div>

				{/* Error banner */}
				{state.error ? (
					<div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface)] px-4 py-3 text-sm text-[var(--inno-danger)]">
						<span>{state.error}</span>
						<Button variant="secondary" size="xs" onClick={() => void pluginsStore.load(true)}>
							{t("common.retry", "重试")}
						</Button>
					</div>
				) : null}

				{/* Loading skeleton */}
				{state.isLoading && !state.hasLoaded ? (
					<PluginsBodySkeleton />
				) : grouped.length === 0 ? (
					<div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] py-14 text-center">
						<Puzzle size={24} className="text-[var(--inno-text-subtle)]" />
						<p className="text-sm font-medium text-[var(--inno-text)]">
							{query.trim()
								? t("plugins.emptySearch", "没有匹配的插件")
								: t("plugins.emptyEnabled", "当前没有已启用的插件")}
						</p>
						{query.trim() ? (
							<Button variant="secondary" size="xs" shape="pill" onClick={() => setQuery("")}>
								{t("common.clear", "清空搜索")}
							</Button>
						) : null}
					</div>
				) : (
					<div className="space-y-7">
						{grouped.map(({ category, items }) => (
							<section key={category} className="space-y-3">
								<div className="flex items-center gap-2">
									<h2 className="text-sm font-semibold text-[var(--inno-text)]">
										{t(`plugins.categories.${category}`, category === "office" ? "文档与办公" : "Agent 能力")}
									</h2>
									<span className="text-xs text-[var(--inno-text-subtle)] tabular-nums">
										{items.length}
									</span>
								</div>
								<div className="grid grid-cols-1 gap-x-6 gap-y-3 md:grid-cols-2">
									{items.map((plugin) => (
										<PluginRowCard
											key={plugin.id}
											plugin={plugin}
											isSaving={pluginsStore.isSaving(plugin.id)}
											needsRestart={plugin.restartRequired}
											installProgress={plugin.id === "office-engine" ? state.officeInstallProgress : null}
											onOpen={() => setSelectedId(plugin.id)}
											onToggle={(enabled) => void handleToggle(plugin, enabled)}
											onStartInstall={plugin.id === "office-engine" ? () => void handleStartOfficeInstall() : undefined}
											onRequestUninstall={() => setUninstallTargetId(plugin.id)}
										/>
									))}
								</div>
							</section>
						))}
					</div>
				)}
			</div>
			{uninstallDialog}
		</div>
	);
}
