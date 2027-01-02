import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
	ArrowRight,
	Check,
	ChevronDown,
	ChevronRight,
	CircleAlert,
	CircleCheck,
	Copy,
	FileX2,
	Folder,
	FolderInput,
	FolderOpen,
	Info,
	X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type {
	WorkspaceFileAccess,
	WorkspaceMeta,
	WorkspaceSwitchFile,
	WorkspaceSwitchFileAction,
	WorkspaceSwitchFileResult,
	WorkspaceSwitchPreview,
	WorkspaceSwitchResult,
} from "../../api/workspaces.js";
import { FileTypeIcon } from "../FileTypeIcon.js";
import { WorkspaceFolderIcon } from "../home/WorkspaceFolderIcon.js";
import {
	Button,
	Collapsible,
	Dialog,
	DropdownMenu,
	DropdownMenuChoiceItem,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuTrigger,
	IconButton,
	Spinner,
	Tooltip,
	WorkingLogo,
	cn,
} from "../ui/index.js";
import { extensionOf, kindFromName } from "./smart-input/kinds.js";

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

const ACTION_ORDER: readonly WorkspaceSwitchFileAction[] = ["none", "copy", "move"];

const ACTION_ICONS = {
	none: Folder,
	copy: Copy,
	move: FolderInput,
} as const;

const TRIGGER_TONES: Record<WorkspaceSwitchFileAction, string> = {
	none: "text-inno-text-subtle",
	copy: "text-inno-accent",
	move: "text-inno-warning",
};

function splitRelativePath(path: string): { name: string; dir: string } {
	const normalized = path.replaceAll("\\", "/");
	const slashIndex = normalized.lastIndexOf("/");
	if (slashIndex === -1) return { name: normalized, dir: "" };
	return {
		name: normalized.slice(slashIndex + 1),
		dir: normalized.slice(0, slashIndex),
	};
}

function accessLabel(access: WorkspaceFileAccess, t: TFunction): string {
	return t(`chat.workspaceSwitch.access.${access}`, {
		defaultValue: access === "read_write" ? "已读写" : access === "read" ? "已读取" : "已写入",
	});
}

function actionLabel(action: WorkspaceSwitchFileAction, t: TFunction): string {
	return t(`chat.workspaceSwitch.action.${action}`, {
		defaultValue: action === "copy" ? "复制" : action === "move" ? "移动" : "不处理",
	});
}

function actionDesc(action: WorkspaceSwitchFileAction, t: TFunction): string {
	return t(`chat.workspaceSwitch.actionDesc.${action}`, {
		defaultValue: action === "copy" ? "两边各保留一份" : action === "move" ? "移至新工作区" : "留在原工作区",
	});
}

function resultFileLabel(file: WorkspaceSwitchFileResult, t: TFunction): string {
	// Distinguish partial move failures where the target copy succeeded but unlink failed.
	if (file.status === "failed" && file.copied) {
		return t("chat.workspaceSwitch.result.copiedSourceDeleteFailed", "已复制，原文件未删除");
	}
	return t(`chat.workspaceSwitch.result.${file.status}`, {
		defaultValue:
			file.status === "moved"
				? "已移动"
				: file.status === "copied"
					? "已复制"
					: file.status === "conflict"
						? "同名冲突，已跳过"
						: file.status === "missing"
							? "源文件已缺失"
							: "处理失败",
	});
}

function resultStatusTone(status: WorkspaceSwitchFileResult["status"]): string {
	if (status === "copied" || status === "moved") return "text-inno-success";
	if (status === "conflict" || status === "missing") return "text-inno-warning";
	return "text-inno-danger";
}

function WorkspaceEndpoint({ workspace, label }: { workspace: WorkspaceMeta; label: string }) {
	return (
		<div className="flex min-w-0 items-center gap-3 @max-[460px]/ws-switch:flex-col @max-[460px]/ws-switch:gap-1.5 @max-[460px]/ws-switch:text-center">
			<WorkspaceFolderIcon
				variant="layered"
				size={40}
				icon={workspace.icon}
				isTemp={workspace.isTemp}
				toneKey={workspace.id}
				label={workspace.name}
				skills={[...(workspace.skillNames ?? []), ...(workspace.privateSkillNames ?? [])]}
			/>
			<div className="min-w-0">
				<span className="block text-xs text-inno-text-subtle">{label}</span>
				<Tooltip label={workspace.name} tier="passive" onlyWhenTruncated>
					<strong className="mt-0.5 block truncate text-sm font-semibold leading-snug text-inno-text">
						{workspace.name}
					</strong>
				</Tooltip>
			</div>
		</div>
	);
}

function FileRowIdentity({ file, t }: { file: WorkspaceSwitchFile; t: TFunction }) {
	const { name, dir } = splitRelativePath(file.path);
	const meta = dir ? `${accessLabel(file.access, t)} · ${dir}` : accessLabel(file.access, t);
	return (
		<>
			<FileTypeIcon variant="badge" size={26} kind={kindFromName(file.path)} ext={extensionOf(file.path)} />
			<div className="min-w-0 flex-1">
				<div className="flex min-w-0 items-baseline gap-2 @max-[460px]/ws-switch:flex-col @max-[460px]/ws-switch:gap-0.5">
					<Tooltip label={file.path} tier="passive" onlyWhenTruncated>
						<strong className="min-w-0 truncate text-inno-caption font-medium text-inno-text">
							{name}
						</strong>
					</Tooltip>
					<Tooltip label={meta} tier="passive" onlyWhenTruncated>
						<span className="max-w-[44%] shrink-0 truncate text-xs text-inno-text-subtle @max-[460px]/ws-switch:max-w-full">
							{meta}
						</span>
					</Tooltip>
				</div>
			</div>
		</>
	);
}

function ActionCardGroup({
	ariaLabel,
	value,
	disabled,
	onChange,
	t,
}: {
	ariaLabel: string;
	value: WorkspaceSwitchFileAction | "";
	disabled: boolean;
	onChange: (next: WorkspaceSwitchFileAction) => void;
	t: TFunction;
}) {
	const groupId = useId();
	return (
		<div
			role="radiogroup"
			aria-label={ariaLabel}
			className="grid grid-cols-3 gap-2.5 @max-[460px]/ws-switch:grid-cols-1"
		>
			{ACTION_ORDER.map((action) => {
				const Icon = ACTION_ICONS[action];
				const selected = value === action;
				const labelId = `${groupId}-${action}-label`;
				const descId = `${groupId}-${action}-desc`;
				return (
					<Button
						key={action}
						variant="ghost"
						size="sm"
						role="radio"
						aria-checked={selected}
						aria-labelledby={labelId}
						aria-describedby={descId}
						disabled={disabled}
						onClick={() => onChange(action)}
						className={cn(
							"relative h-auto min-h-0 w-full items-start justify-start gap-2.5 rounded-xl border px-3 py-2.5 pr-8 text-left whitespace-normal",
							selected
								? "border-inno-accent bg-inno-accent-soft text-inno-accent enabled:hover:border-inno-accent enabled:hover:bg-inno-accent-soft enabled:hover:text-inno-accent"
								: "border-inno-border bg-inno-surface text-inno-text enabled:hover:border-inno-border-strong enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text",
						)}
					>
						<Icon
							size={16}
							aria-hidden="true"
							className={cn("mt-0.5 shrink-0", selected ? "text-inno-accent" : "text-inno-text-subtle")}
						/>
						<span className="min-w-0 flex-1">
							<span id={labelId} className="block text-inno-caption font-medium leading-snug">
								{actionLabel(action, t)}
							</span>
							<span id={descId} className="mt-0.5 block text-xs font-normal leading-snug text-inno-text-subtle">
								{actionDesc(action, t)}
							</span>
						</span>
						<span
							aria-hidden="true"
							className={cn(
								"absolute top-2.5 right-2.5 inline-flex h-4 w-4 items-center justify-center rounded-full border",
								selected
									? "border-inno-accent bg-inno-accent text-inno-surface"
									: "border-inno-border-strong bg-transparent text-transparent",
							)}
						>
							<Check size={10} strokeWidth={2.5} />
						</span>
					</Button>
				);
			})}
		</div>
	);
}

function FileActionDropdown({
	filePath,
	value,
	disabled,
	onChange,
	t,
}: {
	filePath: string;
	value: WorkspaceSwitchFileAction;
	disabled: boolean;
	onChange: (next: WorkspaceSwitchFileAction) => void;
	t: TFunction;
}) {
	const currentLabel = actionLabel(value, t);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant="ghost"
					size="xs"
					disabled={disabled}
					aria-label={`${filePath} · ${currentLabel}`}
					className={cn(
						"group/trigger min-w-[76px] shrink-0 justify-end gap-1 rounded-lg px-2 text-xs font-medium",
						TRIGGER_TONES[value],
						"enabled:hover:bg-inno-surface-muted data-[state=open]:bg-inno-surface-muted",
					)}
				>
					<span>{currentLabel}</span>
					<ChevronDown
						size={13}
						aria-hidden="true"
						className="shrink-0 text-inno-text-subtle transition-transform duration-[var(--inno-dur-ui)] ease-inno-out group-data-[state=open]/trigger:rotate-180 motion-reduce:transition-none"
					/>
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" sideOffset={6} className="w-[196px]">
				<DropdownMenuRadioGroup
					value={value}
					onValueChange={(next) => {
						if (next === "none" || next === "copy" || next === "move") {
							onChange(next);
						}
					}}
				>
					{ACTION_ORDER.map((action) => {
						const Icon = ACTION_ICONS[action];
						return (
							<DropdownMenuChoiceItem
								key={action}
								value={action}
								icon={<Icon size={15} />}
								label={actionLabel(action, t)}
								description={actionDesc(action, t)}
							/>
						);
					})}
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/**
 * Pure presentation modal for previewing, configuring per-file transfer
 * actions, and reviewing outcomes when rebinding a conversation workspace.
 */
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
	const missingListId = useId();
	const missingListRef = useRef<HTMLDivElement | null>(null);
	const [unavailableExpanded, setUnavailableExpanded] = useState(false);

	const finished = Boolean(result);
	const dialogTitle = finished
		? t("chat.workspaceSwitch.resultTitle", "切换结果")
		: t("chat.workspaceSwitch.title", "切换会话工作区");

	const selectableFiles = useMemo(
		() => (preview ? preview.files.filter((file) => file.selectable) : []),
		[preview],
	);
	const unavailableFiles = useMemo(
		() => (preview ? preview.files.filter((file) => !file.selectable) : []),
		[preview],
	);

	const selectionCounts = useMemo(() => {
		let copy = 0;
		let move = 0;
		for (const file of selectableFiles) {
			const action = fileActions[file.path] ?? "none";
			if (action === "copy") copy += 1;
			else if (action === "move") move += 1;
		}
		return { copy, move };
	}, [fileActions, selectableFiles]);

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

	const summaryText = useMemo(() => {
		const parts: string[] = [];
		if (selectionCounts.copy > 0) {
			parts.push(t("chat.workspaceSwitch.summary.copyCount", "复制 {{count}} 个", { count: selectionCounts.copy }));
		}
		if (selectionCounts.move > 0) {
			parts.push(t("chat.workspaceSwitch.summary.moveCount", "移动 {{count}} 个", { count: selectionCounts.move }));
		}
		return parts.length > 0
			? parts.join(t("chat.workspaceSwitch.summary.separator", "，"))
			: t("chat.workspaceSwitch.summary.switchOnly", "仅切换工作区");
	}, [selectionCounts.copy, selectionCounts.move, t]);

	const contextualTip = selectionCounts.move > 0
		? t("chat.workspaceSwitch.tip.move", "移动成功后会移除原文件。同名文件会跳过，不覆盖。")
		: selectionCounts.copy > 0
			? t("chat.workspaceSwitch.tip.copy", "原文件仍保留在当前工作区。同名文件会跳过，不覆盖。")
			: t("chat.workspaceSwitch.tip.none", "未选择复制或移动的文件会留在原工作区。");

	useEffect(() => {
		if (unavailableExpanded) {
			missingListRef.current?.scrollIntoView?.({ block: "nearest" });
		}
	}, [unavailableExpanded]);

	if (typeof document === "undefined") return null;

	const renderResultBody = (switchResult: WorkspaceSwitchResult) => {
		const counts = switchResult.statistics;
		const total = switchResult.files.length;
		const hasFailures = !switchResult.switched || counts.failures > 0;
		const hasWarnings = counts.conflicts > 0 || counts.missing > 0;
		const hasIssues = total > counts.success;

		const heroIcon = hasFailures
			? <CircleAlert size={36} className="mx-auto text-inno-danger" aria-hidden="true" />
			: hasWarnings
				? <CircleAlert size={36} className="mx-auto text-inno-warning" aria-hidden="true" />
				: <CircleCheck size={36} className="mx-auto text-inno-success" aria-hidden="true" />;

		const heading = switchResult.switched
			? t("chat.workspaceSwitch.resultSwitchedTo", "已切换至「{{name}}」", { name: switchResult.targetWorkspace.name })
			: t("chat.workspaceSwitch.resultNotSwitched", "未能切换工作区");

		const subtitle = total === 0
			? t("chat.workspaceSwitch.resultNoFiles", "原工作区中的文件保持不变。")
			: hasIssues
				? t("chat.workspaceSwitch.resultProcessedWithIssues", "已处理 {{success}} / {{total}} 个文件，请查看未完成项。", {
					success: counts.success,
					total,
				})
				: t("chat.workspaceSwitch.resultProcessed", "已处理 {{success}} / {{total}} 个文件。", {
					success: counts.success,
					total,
				});

		return (
			<div className="inno-ws-switch-dialog__result flex flex-col gap-4 pt-3 pb-4">
				{error ? (
					<div role="alert" className="inno-ws-switch-dialog__error rounded-xl border border-inno-danger-border bg-inno-danger-bg px-3.5 py-2.5 text-xs leading-relaxed text-inno-danger">
						{error}
					</div>
				) : null}

				<div className="px-2 py-3 text-center">
					{heroIcon}
					<h3 className="mt-2.5 text-base font-semibold leading-snug text-inno-text">{heading}</h3>
					<p className="mt-1 text-inno-caption text-inno-text-muted">{subtitle}</p>
				</div>

				{total > 0 ? (
					<ul className="divide-y divide-inno-border rounded-xl border border-inno-border bg-inno-surface px-3.5">
						{switchResult.files.map((file) => {
							const { name, dir } = splitRelativePath(file.path);
							const statusLabel = resultFileLabel(file, t);
							return (
								<li
									key={`${file.path}-${file.action}-${file.status}`}
									className="flex items-start gap-3 py-2.5"
								>
									<span className="mt-0.5 shrink-0">
										<FileTypeIcon variant="badge" size={22} kind={kindFromName(file.path)} ext={extensionOf(file.path)} />
									</span>
									<div className="min-w-0 flex-1">
										<Tooltip label={file.path} tier="passive" onlyWhenTruncated>
											<span className="block truncate text-inno-caption font-medium text-inno-text">{name}</span>
										</Tooltip>
										{dir ? (
											<Tooltip label={dir} tier="passive" onlyWhenTruncated>
												<span className="block truncate text-xs text-inno-text-subtle">{dir}</span>
											</Tooltip>
										) : null}
										{file.error ? (
											<Tooltip label={file.error} tier="passive" onlyWhenTruncated>
												<span
													className={cn(
														"mt-0.5 block truncate text-xs",
														file.status === "failed" ? "text-inno-danger" : "text-inno-text-subtle",
													)}
												>
													{file.error}
												</span>
											</Tooltip>
										) : null}
									</div>
									<span className={cn("mt-0.5 shrink-0 text-xs font-medium", resultStatusTone(file.status))}>
										{statusLabel}
									</span>
								</li>
							);
						})}
					</ul>
				) : null}

				{switchResult.trackingIncomplete ? (
					<div className="flex items-start gap-2 px-1 text-xs leading-relaxed text-inno-text-subtle">
						<Info size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
						<span>{t("chat.workspaceSwitch.trackingIncomplete", "部分历史文件访问无法可靠还原，文件统计可能不完整。")}</span>
					</div>
				) : null}
			</div>
		);
	};

	const renderConfigureBody = (activePreview: WorkspaceSwitchPreview) => {
		const isBatch = selectableFiles.length >= 2;
		const isSingle = selectableFiles.length === 1;
		const showDisclosureRow = unavailableFiles.length > 0 || activePreview.trackingIncomplete;

		return (
			<div className="flex flex-col pb-3">
				{error ? (
					<div role="alert" className="inno-ws-switch-dialog__error mb-3 rounded-xl border border-inno-danger-border bg-inno-danger-bg px-3.5 py-2.5 text-xs leading-relaxed text-inno-danger">
						{error}
					</div>
				) : null}

				{/* Source → target workspace route summary */}
				<div className="inno-ws-switch-dialog__route group/route grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 rounded-xl border border-inno-border bg-inno-surface-muted px-4 py-3.5 @max-[460px]/ws-switch:gap-2 @max-[460px]/ws-switch:px-3">
					<WorkspaceEndpoint
						workspace={activePreview.sourceWorkspace}
						label={t("chat.workspaceSwitch.sourceLabel", "当前工作区")}
					/>
					<div className="relative flex w-14 items-center justify-center @max-[460px]/ws-switch:w-8" aria-hidden="true">
						<span className="absolute inset-x-0 border-t border-dashed border-inno-border-strong" />
						<span className="relative inline-flex h-8 w-8 items-center justify-center rounded-full border border-inno-border bg-inno-surface text-inno-text-muted">
							<ArrowRight
								size={15}
								className="transition-transform duration-[var(--inno-dur-ui)] ease-inno-out group-hover/route:translate-x-0.5 motion-reduce:transition-none"
							/>
						</span>
					</div>
					<WorkspaceEndpoint
						workspace={activePreview.targetWorkspace}
						label={t("chat.workspaceSwitch.targetLabel", "切换至")}
					/>
				</div>

				{/* Context risk reminder */}
				<div className="inno-ws-switch-dialog__notice mt-3.5 mb-5 flex items-start gap-2.5 px-0.5 text-xs leading-relaxed text-inno-text-muted">
					<CircleAlert size={15} className="mt-0.5 shrink-0 text-inno-warning" aria-hidden="true" />
					<div>
						<p>{t("chat.workspaceSwitch.warning", "会话历史会保留，但历史和记忆不会迁移到新工作区。")}</p>
						<p>{t("chat.workspaceSwitch.warningDetail", "相同路径可能指向不同文件，影响 AI 对上下文的判断。")}</p>
					</div>
				</div>

				{/* Section head */}
				<div className="flex flex-wrap items-center gap-2 pb-2.5">
					<h3 className="text-sm font-semibold text-inno-text">
						{t("chat.workspaceSwitch.filesTitle", "会话文件")}
					</h3>
					<span className="rounded-md bg-inno-surface-muted px-1.5 py-0.5 text-xs text-inno-text-muted">
						{activePreview.files.length}
					</span>
					{isBatch ? (
						<span className="ml-auto text-xs text-inno-text-subtle">
							{t("chat.workspaceSwitch.batchSummary", "批量设置 · {{count}} 个可用文件", {
								count: selectableFiles.length,
							})}
						</span>
					) : null}
				</div>

				{/* Selectable files */}
				{isBatch ? (
					<div className="flex flex-col gap-2">
						<ActionCardGroup
							ariaLabel={t("chat.workspaceSwitch.batch.label", "批量设置")}
							value={uniformBatchAction}
							disabled={executing}
							onChange={applyBatchAction}
							t={t}
						/>
						<ul className="divide-y divide-inno-border rounded-xl border border-inno-border bg-inno-surface px-3">
							{selectableFiles.map((file) => (
								<li key={file.path} className="flex min-h-[44px] items-center gap-2.5 py-1.5">
									<FileRowIdentity file={file} t={t} />
									<FileActionDropdown
										filePath={file.path}
										value={fileActions[file.path] ?? "none"}
										disabled={executing}
										onChange={(next) => onFileActionChange(file.path, next)}
										t={t}
									/>
								</li>
							))}
						</ul>
					</div>
				) : isSingle ? (
					<div className="flex flex-col gap-2.5">
						<div className="flex min-h-[52px] items-center gap-3 rounded-xl border border-inno-border bg-inno-surface px-3 py-2">
							<FileRowIdentity file={selectableFiles[0]} t={t} />
						</div>
						<ActionCardGroup
							ariaLabel={selectableFiles[0].path}
							value={fileActions[selectableFiles[0].path] ?? "none"}
							disabled={executing}
							onChange={(next) => onFileActionChange(selectableFiles[0].path, next)}
							t={t}
						/>
					</div>
				) : (
					<div className="flex flex-col items-center gap-2 rounded-xl border border-inno-border bg-inno-surface-muted px-4 py-6 text-center text-xs text-inno-text-subtle">
						<FolderOpen size={20} aria-hidden="true" />
						<span>
							{activePreview.files.length === 0
								? t("chat.workspaceSwitch.noFiles", "本次会话没有可追踪的文件")
								: t("chat.workspaceSwitch.noSelectableFiles", "当前没有可迁移的可用文件")}
						</span>
					</div>
				)}

				{/* Collapsed unavailable files & independent trackingIncomplete notice */}
				{showDisclosureRow ? (
					<div className="mt-3 border-t border-inno-border pt-2.5">
						<div className="flex flex-wrap items-center gap-2">
							{unavailableFiles.length > 0 ? (
								<Button
									variant="ghost"
									size="compact"
									aria-expanded={unavailableExpanded}
									aria-controls={missingListId}
									onClick={() => setUnavailableExpanded((prev) => !prev)}
									className="gap-1 px-1.5 text-xs font-normal text-inno-text-subtle"
								>
									<ChevronRight
										size={14}
										aria-hidden="true"
										className={cn(
											"shrink-0 transition-transform duration-[var(--inno-dur-fast)] ease-inno-out motion-reduce:transition-none",
											unavailableExpanded && "rotate-90",
										)}
									/>
									<span>
										{t("chat.workspaceSwitch.missingSummary", "{{count}} 个文件已缺失或不可处理", {
											count: unavailableFiles.length,
										})}
									</span>
								</Button>
							) : null}

							{activePreview.trackingIncomplete ? (
								<Tooltip
									label={t("chat.workspaceSwitch.trackingIncomplete", "部分历史文件访问无法可靠还原，文件统计可能不完整。")}
									tier="info"
								>
									<span
										tabIndex={0}
										className={cn(
											"inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-xs text-inno-text-subtle focus-visible:outline-none focus-visible:shadow-inno-ring",
											unavailableFiles.length > 0 && "ml-auto",
										)}
									>
										<Info size={13} aria-hidden="true" />
										<span>{t("chat.workspaceSwitch.trackingIncompleteLabel", "记录可能不完整")}</span>
									</span>
								</Tooltip>
							) : null}
						</div>

						{unavailableFiles.length > 0 ? (
							<Collapsible open={unavailableExpanded} id={missingListId} duration="ui">
								<div ref={missingListRef} className="mt-2 rounded-xl bg-inno-surface-muted px-3 py-2">
									<ul className="space-y-1.5">
										{unavailableFiles.map((file) => (
											<li key={file.path} className="flex items-start gap-2 text-xs text-inno-text-muted">
												<FileX2 size={14} className="mt-0.5 shrink-0 text-inno-text-subtle" aria-hidden="true" />
												<span className="min-w-0 flex-1 break-all">{file.path}</span>
												<span className="shrink-0 text-inno-text-subtle">{accessLabel(file.access, t)}</span>
											</li>
										))}
									</ul>
								</div>
							</Collapsible>
						) : null}
					</div>
				) : null}
			</div>
		);
	};

	return (
		<Dialog
			label={dialogTitle}
			className="inno-confirm-dialog inno-ws-switch-dialog @container/ws-switch flex w-[min(600px,calc(100vw-24px))] max-h-[min(720px,88dvh,100%)] flex-col overflow-hidden rounded-2xl border border-inno-border bg-inno-surface p-0 text-inno-text shadow-inno-panel"
			onClose={() => {
				if (!executing) onCancel();
			}}
		>
			<header className="inno-ws-switch-dialog__header flex flex-none items-center justify-between gap-4 px-6 pt-5 pb-3.5">
				<h2 className="text-lg font-semibold leading-snug text-inno-text">{dialogTitle}</h2>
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

			{loading || (!preview && !result) ? (
				<div className="flex min-h-44 flex-col items-center justify-center gap-3 px-6 py-10 text-inno-caption text-inno-text-muted" role="status">
					{error ? (
						<div role="alert" className="w-full rounded-xl border border-inno-danger-border bg-inno-danger-bg px-3.5 py-2.5 text-xs leading-relaxed text-inno-danger">
							{error}
						</div>
					) : (
						<div className="flex items-center gap-2.5">
							<WorkingLogo />
							<span>{t("chat.workspaceSwitch.loading", "正在检查可迁移文件…")}</span>
						</div>
					)}
				</div>
			) : (
				<>
					<div className="inno-ws-switch-dialog__body inno-stable-scroll flex-auto min-h-0 overflow-y-auto px-6">
						{result ? renderResultBody(result) : preview ? renderConfigureBody(preview) : null}
					</div>

					{!finished && selectableFiles.length > 0 ? (
						<div
							aria-live="polite"
							className="flex flex-none items-center gap-2 border-t border-inno-border bg-inno-surface px-6 py-2 text-xs text-inno-text-subtle"
						>
							<Info size={14} className="shrink-0" aria-hidden="true" />
							<span>{contextualTip}</span>
						</div>
					) : null}

					<footer className="inno-ws-switch-dialog__footer flex flex-none items-center justify-end gap-2.5 border-t border-inno-border px-6 py-3.5">
						{finished ? (
							<Button variant="primary" size="sm" shape="pill" onClick={onCancel}>
								{t("chat.workspaceSwitch.done", "完成")}
							</Button>
						) : (
							<>
								<small aria-live="polite" className="mr-auto text-xs text-inno-text-subtle">
									{summaryText}
								</small>
								<Button variant="secondary" size="sm" shape="pill" disabled={executing} onClick={onCancel}>
									{t("common.cancel", "取消")}
								</Button>
								<Button variant="primary" size="sm" shape="pill" disabled={executing} onClick={onConfirm}>
									{executing ? (
										<>
											<Spinner size={13} />
											<span>{t("chat.workspaceSwitch.executing", "正在切换…")}</span>
										</>
									) : (
										t("chat.workspaceSwitch.confirm", "确认切换")
									)}
								</Button>
							</>
						)}
					</footer>
				</>
			)}
		</Dialog>
	);
}
