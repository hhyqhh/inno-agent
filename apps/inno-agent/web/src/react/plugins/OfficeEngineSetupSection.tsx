import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Check, CheckCircle2, Copy, Download, ExternalLink, RefreshCw } from "lucide-react";
import type { LibreOfficeInstallProgress, OfficeEngineInspection } from "../../types/plugins.js";
import { Button, Input, pushNotice, Spinner } from "../ui/index.js";
import { formatBytesMb, getPlatformGuide, isProgressActive, StatusPill } from "./plugin-helpers.js";

export function OfficeEngineSetupSection({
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
						<Button variant="ghost" size="xs" shape="pill" onClick={() => void handleCopyCommand()}>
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
							shape="pill"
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
								shape="pill"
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
