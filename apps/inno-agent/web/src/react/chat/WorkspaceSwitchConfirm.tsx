import { useMemo } from "react";
import { Check, MoveRight, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type {
	WorkspaceFileAccess,
	WorkspaceSwitchFileAction,
	WorkspaceSwitchPreview,
	WorkspaceSwitchResult,
} from "../../api/workspaces.js";
import { Button, Dialog, IconButton, SegmentedControl, Spinner, Tooltip, WorkingLogo } from "../ui/index.js";

export interface WorkspaceSwitchConfirmProps {
	preview?: WorkspaceSwitchPreview | null;
	loading?: boolean;
	fileActions: Record<string, WorkspaceSwitchFileAction>;
	result?: WorkspaceSwitchResult | null;
	executing?: boolean;
	error?: string;
	onFileActionChange: (path: string, action: WorkspaceSwitchFileAction) => void;
	onConfirm: () => void;
	onCancel: () => void;
}

function accessLabel(access: WorkspaceFileAccess, t: TFunction): string {
	return t(`chat.workspaceSwitch.access.${access}`, {
		defaultValue: access === "read_write" ? "读取+写入" : access === "read" ? "读取" : "写入",
	});
}

function resultLabel(status: string, t: TFunction): string {
	return t(`chat.workspaceSwitch.result.${status}`, { defaultValue: status });
}

export function WorkspaceSwitchConfirm({
	preview,
	loading = false,
	fileActions,
	result,
	executing = false,
	error,
	onFileActionChange,
	onConfirm,
	onCancel,
}: WorkspaceSwitchConfirmProps) {
	const { t } = useTranslation();
	const title = t("chat.workspaceSwitch.title", "切换会话工作区");
	const finished = Boolean(result);
	const counts = result?.statistics ?? null;

	const actionItems = useMemo(
		() => [
			{ value: "copy" as const, label: t("chat.workspaceSwitch.action.copy", "复制") },
			{ value: "move" as const, label: t("chat.workspaceSwitch.action.move", "移动") },
			{ value: "none" as const, label: t("chat.workspaceSwitch.action.none", "不处理") },
		],
		[t],
	);

	const selectableFiles = useMemo(
		() => (preview ? preview.files.filter((file) => file.selectable) : []),
		[preview],
	);

	const uniformBatchAction: WorkspaceSwitchFileAction | "" = useMemo(() => {
		if (selectableFiles.length < 2) return "";
		const first = fileActions[selectableFiles[0].path] ?? "none";
		return selectableFiles.every((file) => (fileActions[file.path] ?? "none") === first) ? first : "";
	}, [fileActions, selectableFiles]);

	const applyBatchAction = (action: WorkspaceSwitchFileAction) => {
		if (executing || finished) return;
		for (const file of selectableFiles) {
			onFileActionChange(file.path, action);
		}
	};

	if (typeof document === "undefined") return null;

	return (
		<Dialog
			label={title}
			className="inno-confirm-dialog inno-ws-switch-dialog flex flex-col w-[min(560px,calc(100vw-24px))] max-h-[min(680px,85dvh,100%)] p-0 overflow-hidden border border-inno-border rounded-2xl bg-inno-surface text-inno-text shadow-inno-panel"
			onClose={() => {
				if (!executing) onCancel();
			}}
		>
			<header className="inno-ws-switch-dialog__header flex flex-none items-start justify-between gap-4 px-6 pt-5">
				<div className="min-w-0 flex-1">
					<h2 className="text-base font-semibold leading-snug text-[var(--inno-text)]">{title}</h2>
					{preview ? (
						<div className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-[var(--inno-text-subtle)]">
							<Tooltip label={preview.sourceWorkspace.name}>
								<span className="max-w-[200px] truncate">{preview.sourceWorkspace.name}</span>
							</Tooltip>
							<MoveRight size={13} className="shrink-0 opacity-70" aria-hidden="true" />
							<Tooltip label={preview.targetWorkspace.name}>
								<span className="max-w-[200px] truncate font-medium text-[var(--inno-text)]">{preview.targetWorkspace.name}</span>
							</Tooltip>
						</div>
					) : null}
				</div>
				<IconButton
					size="sm"
					shape="pill"
					aria-label={t("common.close", "关闭")}
					title={t("common.close", "关闭")}
					disabled={executing}
					onClick={onCancel}
				>
					<X size={16} />
				</IconButton>
			</header>

			{loading || !preview ? (
				<div className="flex min-h-40 items-center justify-center gap-2.5 px-6 py-10 text-sm text-[var(--inno-text-muted)]" role="status">
					<WorkingLogo />
					<span>{t("chat.workspaceSwitch.loading", "正在检查可迁移文件…")}</span>
				</div>
			) : (
				<>
					<div className="inno-ws-switch-dialog__body inno-stable-scroll flex flex-auto flex-col gap-3.5 min-h-0 px-6 pt-3 pb-1 overflow-y-auto">
						{error ? (
							<div role="alert" className="inno-ws-switch-dialog__error rounded-[10px] bg-[color-mix(in_srgb,var(--inno-danger)_8%,transparent)] px-3 py-2.5 text-xs leading-relaxed text-inno-danger">
								{error}
							</div>
						) : null}

						<p className="inno-ws-switch-dialog__notice text-xs leading-[1.6] text-inno-text-subtle">
							{t("chat.workspaceSwitch.warning", "会话历史会保留，但相同的相对路径可能指向新工作区中的不同文件，可能导致 AI 的上下文或记忆判断错误。此次不会迁移会话历史或记忆。")}
						</p>

						<section className="inno-ws-switch-dialog__table overflow-hidden border border-inno-border rounded-xl bg-inno-surface">
							<div className="inno-ws-switch-dialog__table-head flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3.5 py-2 border-b border-inno-border bg-[color-mix(in_srgb,var(--inno-surface-muted)_65%,transparent)]">
								<h3 className="text-xs font-medium text-[var(--inno-text-muted)]">
									{t("chat.workspaceSwitch.filesTitle", "本会话访问过的文件")}
								</h3>
								{selectableFiles.length >= 2 && !finished ? (
									<SegmentedControl<WorkspaceSwitchFileAction>
										shape="pill"
										size="compact"
										disabled={executing}
										ariaLabel={t("chat.workspaceSwitch.batch.label", "批量操作")}
										value={uniformBatchAction as WorkspaceSwitchFileAction}
										onValueChange={applyBatchAction}
										items={actionItems}
									/>
								) : null}
							</div>

							<div>
								{preview.files.length > 0 ? (
									preview.files.map((file) => (
										<div
											key={file.path}
											className={`inno-ws-switch-dialog__row flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3.5 py-2.5 border-b border-inno-border last:border-b-0${file.selectable ? "" : " inno-ws-switch-dialog__row--disabled opacity-55"}`}
										>
											<div className="inno-ws-switch-dialog__file-meta flex items-center gap-2 min-w-0 flex-[1_1_200px]">
												<Tooltip label={file.path}>
													<span className="min-w-0 truncate text-xs text-[var(--inno-text)]">
														{file.path}
													</span>
												</Tooltip>
												<span className="shrink-0 text-xs text-[var(--inno-text-subtle)]">
													{accessLabel(file.access, t)}
												</span>
												{file.exists && file.selectable ? null : (
													<span className="shrink-0 text-xs text-[var(--inno-danger)]">
														{t("chat.workspaceSwitch.missing", "已不存在或不可处理")}
													</span>
												)}
											</div>
											{file.selectable ? (
												<SegmentedControl<WorkspaceSwitchFileAction>
													shape="pill"
													size="compact"
													disabled={executing || finished}
													ariaLabel={file.path}
													value={fileActions[file.path] ?? "none"}
													onValueChange={(next) => onFileActionChange(file.path, next)}
													items={actionItems}
												/>
											) : null}
										</div>
									))
								) : (
									<div className="px-4 py-6 text-center text-xs text-[var(--inno-text-subtle)]">
										{t("chat.workspaceSwitch.noFiles", "没有可追踪的文件")}
									</div>
								)}
							</div>

							{preview.trackingIncomplete ? (
								<div className="inno-ws-switch-dialog__table-foot px-3.5 py-2 border-t border-inno-border bg-[color-mix(in_srgb,var(--inno-surface-muted)_40%,transparent)] text-xs leading-normal text-inno-text-subtle">
									{t("chat.workspaceSwitch.trackingIncomplete", "部分历史文件访问无法可靠还原，文件统计可能不完整。")}
								</div>
							) : null}
						</section>

						{result ? (
							<div className="inno-ws-switch-dialog__result border border-inno-border rounded-xl bg-[color-mix(in_srgb,var(--inno-surface-muted)_55%,transparent)] px-3.5 py-3 text-xs">
								<div className="flex items-center gap-2 text-sm font-medium text-[var(--inno-text)]">
									<Check size={15} className="shrink-0 text-[var(--inno-success)]" aria-hidden="true" />
									<span>{t("chat.workspaceSwitch.resultTitle", "工作区已切换")}</span>
								</div>
								{counts ? (
									<div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[var(--inno-text-muted)]">
										<span>{t("chat.workspaceSwitch.resultSuccess", "成功 {{count}}", { count: counts.success })}</span>
										<span>{t("chat.workspaceSwitch.resultConflict", "冲突跳过 {{count}}", { count: counts.conflicts })}</span>
										<span>{t("chat.workspaceSwitch.resultFailure", "失败 {{count}}", { count: counts.failures })}</span>
										<span>{t("chat.workspaceSwitch.resultMissing", "缺失 {{count}}", { count: counts.missing })}</span>
									</div>
								) : null}
								{result.files.length > 0 ? (
									<details className="mt-2">
										<summary className="cursor-pointer text-[var(--inno-text-muted)] hover:text-[var(--inno-text)]">
											{t("chat.workspaceSwitch.resultDetails", "查看具体路径")}
										</summary>
										<ul className="inno-stable-scroll mt-2 max-h-44 space-y-1.5 overflow-y-auto">
											{result.files.map((file) => (
												<li key={`${file.path}-${file.status}`} className="flex items-center gap-2">
													<span className="shrink-0 text-[var(--inno-text-muted)]">{resultLabel(file.status, t)}</span>
													<Tooltip label={file.path}>
														<span className="min-w-0 truncate text-xs text-[var(--inno-text)]">{file.path}</span>
													</Tooltip>
													{file.error ? (
														<Tooltip label={file.error}>
															<span className="min-w-0 truncate text-[var(--inno-danger)]">— {file.error}</span>
														</Tooltip>
													) : null}
												</li>
											))}
										</ul>
									</details>
								) : null}
								{result.trackingIncomplete ? (
									<p className="mt-2 text-xs text-[var(--inno-text-subtle)]">
										{t("chat.workspaceSwitch.trackingIncomplete", "部分历史文件访问无法可靠还原，文件统计可能不完整。")}
									</p>
								) : null}
							</div>
						) : null}
					</div>

					<footer className="inno-ws-switch-dialog__footer flex flex-none items-center justify-end gap-2 px-6 pt-4 pb-5">
						<Button variant="secondary" size="sm" shape="pill" disabled={executing} onClick={onCancel}>
							{finished ? t("common.close", "关闭") : t("common.cancel", "取消")}
						</Button>
						<Button variant="primary" size="sm" shape="pill" disabled={executing || finished} onClick={onConfirm}>
							{executing ? (
								<>
									<Spinner size={13} />
									<span>{t("chat.workspaceSwitch.executing", "正在切换…")}</span>
								</>
							) : (
								t("chat.workspaceSwitch.confirm", "确认切换")
							)}
						</Button>
					</footer>
				</>
			)}
		</Dialog>
	);
}
