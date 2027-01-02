import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Clock, Folder, Layers, X } from "lucide-react";
import { requiresCheckIn, type ScheduledJob, type TaskType } from "../../types/jobs.js";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import {
	Button,
	Dialog,
	IconButton,
	Input,
	promptConfirm,
	Select,
	SelectContent,
	SelectOption,
	SelectTrigger,
	SelectValue,
	Switch,
	Textarea,
	useScrollEdgeFade,
} from "../ui/index.js";
import { ScheduleEditor } from "./ScheduleEditor.js";
import { scheduleToCron, type ScheduleSpec } from "../../utils/schedule.js";
import {
	computeLocalNextRunPreview,
	formatRelativeDayLabel,
	formatShortTime,
	JOB_TASK_TYPE_ICONS,
	localDateKey,
	localTodayKey,
	QUICK_PRESETS,
	TASK_TYPE_IDS,
	type JobQuickPreset,
} from "./job-meta.js";

const DEFAULT_WORKSPACE_SENTINEL = "__default__";

export interface JobFormState {
	name: string;
	schedule: ScheduleSpec;
	taskType: TaskType;
	workspaceId: string;
	prompt: string;
	enabled: boolean;
}

export interface JobFormDialogProps {
	open: boolean;
	editingJob: ScheduledJob | null;
	form: JobFormState;
	workspaces: WorkspaceMeta[];
	previewLabel: string;
	effectiveTimezone?: string;
	formError: string | null;
	isSaving: boolean;
	onChange: (next: JobFormState) => void;
	onClose: () => void;
	onSave: () => void;
}

export function JobFormDialog({
	open,
	editingJob,
	form,
	workspaces,
	previewLabel,
	effectiveTimezone,
	formError,
	isSaving,
	onChange,
	onClose,
	onSave,
}: JobFormDialogProps) {
	const { t, i18n } = useTranslation();
	const isZh = i18n.language.toLowerCase().startsWith("zh");
	const [dialogContainer, setDialogContainer] = useState<HTMLDivElement | null>(null);
	const scrollBodyRef = useScrollEdgeFade<HTMLDivElement>();
	if (!open) return null;

	const title = editingJob ? t("jobs.form.editTitle") : t("jobs.form.newTitle");
	const previewCron = scheduleToCron(form.schedule);
	const isLearningTask = requiresCheckIn(form.taskType);
	const missingConfiguredWorkspace = Boolean(form.workspaceId) && !workspaces.some((ws) => ws.id === form.workspaceId);
	const selectWorkspaceValue = !form.workspaceId || missingConfiguredWorkspace
		? DEFAULT_WORKSPACE_SENTINEL
		: form.workspaceId;

	const nextPreview = computeLocalNextRunPreview(form.schedule);
	const tzLabel = effectiveTimezone || "";
	const nextPreviewText = (() => {
		if (!form.enabled) {
			return t("jobs.form.pausedPreview", "任务已暂停，启用后按计划执行。");
		}
		if (form.schedule.frequency === "custom") {
			return previewCron
				? t("jobs.form.customPreview", "Cron：{{cron}} · {{tz}}", { cron: previewCron, tz: tzLabel || "local" })
				: t("jobs.form.invalidPreview", "暂无有效的执行时间");
		}
		if (!nextPreview) {
			return t("jobs.form.invalidPreview", "暂无有效的执行时间");
		}
		const dayKey = localDateKey(nextPreview);
		const dayLabel = formatRelativeDayLabel(dayKey, localTodayKey(), t, isZh);
		const timeLabel = formatShortTime(nextPreview.toISOString());
		return t("jobs.form.nextPreviewWithTz", "下次执行：{{day}} {{time}} · {{tz}}", {
			day: dayLabel,
			time: timeLabel,
			tz: tzLabel || t("jobs.form.localTime", "本地时间"),
		});
	})();

	async function handleApplyPreset(preset: JobQuickPreset): Promise<void> {
		const presetNames = new Set(QUICK_PRESETS.map((p) => t(p.nameKey, p.nameFallback)));
		const presetPrompts = new Set(QUICK_PRESETS.map((p) => t(p.promptKey, p.promptFallback)));
		const hasCustomName = Boolean(form.name.trim()) && !presetNames.has(form.name.trim());
		const hasCustomPrompt = Boolean(form.prompt.trim()) && !presetPrompts.has(form.prompt.trim());
		if (hasCustomName || hasCustomPrompt) {
			const confirmed = await promptConfirm({
				message: t("jobs.form.presetOverwriteConfirm", "应用预设将覆盖当前已填写的名称与内容（保留已选工作区），是否继续？"),
				confirmLabel: t("jobs.form.applyPreset", "应用预设"),
			});
			if (!confirmed) return;
		}
		const targetIsLearning = requiresCheckIn(preset.taskType);
		onChange({
			...form,
			name: t(preset.nameKey, preset.nameFallback),
			taskType: preset.taskType,
			// Preserve the user's chosen workspace when applying a learning preset.
			workspaceId: targetIsLearning ? form.workspaceId : "",
			prompt: t(preset.promptKey, preset.promptFallback),
			schedule: {
				...form.schedule,
				frequency: preset.frequency,
				weekdays: preset.weekdays ?? form.schedule.weekdays,
				hour: preset.hour,
				minute: preset.minute,
			},
		});
	}

	return (
		<Dialog
			label={title}
			className="inno-confirm-dialog m-auto flex max-h-[min(88vh,100%)] w-[min(520px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-0 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
			onClose={onClose}
		>
			<div ref={setDialogContainer} className="flex min-h-0 w-full flex-1 flex-col overflow-hidden">
				<div className="flex shrink-0 items-center justify-between px-6 pb-2 pt-5">
					<h3 className="text-lg font-semibold tracking-tight text-[var(--inno-text)]">
						{title}
					</h3>
					<IconButton
						size="xs"
						shape="pill"
						aria-label={t("common.close", "关闭")}
						title={t("common.close", "关闭")}
						onClick={onClose}
					>
						<X size={16} />
					</IconButton>
				</div>

				<div ref={scrollBodyRef} className="inno-stable-scroll inno-scroll-edge-fade flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-3">
					{!editingJob ? (
						<div className="grid grid-cols-4 gap-2">
							{QUICK_PRESETS.map((preset) => (
								<Button
									key={preset.id}
									type="button"
									variant="ghost"
									size="sm"
									onClick={() => void handleApplyPreset(preset)}
									className="flex h-auto flex-col items-center gap-1.5 rounded-xl bg-[var(--inno-surface-muted)]/80 px-2 py-2.5 text-xs font-medium text-[var(--inno-text-muted)] enabled:hover:bg-[var(--inno-accent-soft)] enabled:hover:text-[var(--inno-accent)]"
								>
									<img
										src={JOB_TASK_TYPE_ICONS[preset.taskType]}
										alt=""
										width={28}
										height={28}
										aria-hidden="true"
										className="h-7 w-7 shrink-0 select-none object-contain"
									/>
									<span className="truncate">{t(preset.labelKey, preset.labelFallback)}</span>
								</Button>
							))}
						</div>
					) : null}

					{/* Combined name + prompt compose card with persistent accessible labels */}
					<div className="rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] px-3.5 py-3 transition-colors focus-within:border-[var(--inno-border-strong)]">
						<label className="block space-y-1">
							<span className="block text-inno-micro font-medium text-[var(--inno-text-subtle)]">
								{t("jobs.form.name")}
							</span>
							<Input
								variant="bare"
								className="w-full px-0 text-base font-medium"
								placeholder={t("jobs.form.namePlaceholder") ?? ""}
								value={form.name}
								onChange={(event) => onChange({ ...form, name: event.target.value })}
							/>
						</label>

						<div className="my-2.5 border-t border-[var(--inno-border)]" />

						<label className="block space-y-1">
							<span className="block text-inno-micro font-medium text-[var(--inno-text-subtle)]">
								{isLearningTask
									? t("jobs.form.prompt")
									: t("jobs.detail.reminderHeading", "提醒内容")}
							</span>
							<Textarea
								variant="bare"
								className="min-h-20 w-full resize-y px-0 py-0 text-sm leading-relaxed text-[var(--inno-text-muted)]"
								placeholder={isLearningTask
									? (t("jobs.form.promptPlaceholder") ?? "")
									: t("jobs.form.reminderPlaceholder", "填写要提醒自己的内容…")}
								value={form.prompt}
								onChange={(event) => onChange({ ...form, prompt: event.target.value })}
							/>
						</label>
					</div>

					{/* Task type selector with distinct SVG badges */}
					<div className="space-y-1.5">
						<div className="flex items-center justify-between gap-3">
							<span className="inline-flex shrink-0 items-center gap-2 text-sm font-medium text-[var(--inno-text)]">
								<Layers size={15} className="text-[var(--inno-text-subtle)]" aria-hidden="true" />
								<span>{t("jobs.form.taskType")}</span>
							</span>
							<Select
								value={form.taskType}
								onValueChange={(taskType) => onChange({ ...form, taskType: taskType as TaskType })}
							>
								<SelectTrigger aria-label={t("jobs.form.taskType")} className="min-h-9 w-[220px] max-w-[65%] rounded-lg px-3 text-sm">
									<SelectValue />
								</SelectTrigger>
								<SelectContent container={dialogContainer}>
									{TASK_TYPE_IDS.map((id) => (
										<SelectOption
											key={id}
											value={id}
											icon={(
												<img
													src={JOB_TASK_TYPE_ICONS[id]}
													alt=""
													width={18}
													height={18}
													aria-hidden="true"
													className="h-[18px] w-[18px] object-contain"
												/>
											)}
											label={t(`jobs.taskTypes.${id}`)}
										/>
									))}
								</SelectContent>
							</Select>
						</div>
						<p className="text-xs text-[var(--inno-text-subtle)]">
							{isLearningTask
								? t("jobs.form.checkInTaskHint", "该类型计入每日学习打卡，完成后自动记录打卡进度。")
								: t("jobs.form.reminderTaskHint", "该类型仅用于提醒推送，不计入每日学习打卡。")}
						</p>
					</div>

					{/* Workspace selector for learning tasks */}
					{isLearningTask ? (
						<div className="space-y-1.5">
							<div className="flex items-center justify-between gap-3">
								<span className="inline-flex shrink-0 items-center gap-2 text-sm font-medium text-[var(--inno-text)]">
									<Folder size={15} className="text-[var(--inno-text-subtle)]" aria-hidden="true" />
									<span>{t("jobs.form.workspace", "执行工作区")}</span>
								</span>
								<Select
									value={selectWorkspaceValue}
									onValueChange={(value) =>
										onChange({
											...form,
											workspaceId: value === DEFAULT_WORKSPACE_SENTINEL ? "" : value,
										})
									}
								>
									<SelectTrigger aria-label={t("jobs.form.workspace", "执行工作区")} className="min-h-9 w-[220px] max-w-[65%] rounded-lg px-3 text-sm">
										<SelectValue />
									</SelectTrigger>
									<SelectContent container={dialogContainer}>
										<SelectOption value={DEFAULT_WORKSPACE_SENTINEL} label={t("jobs.form.defaultWorkspace", "跟随当前 / 默认工作区")} />
										{workspaces.map((ws) => (
											<SelectOption key={ws.id} value={ws.id} label={ws.name} />
										))}
									</SelectContent>
								</Select>
							</div>
							{missingConfiguredWorkspace ? (
								<p className="text-xs text-[var(--inno-danger)]">
									{t("jobs.form.missingWorkspaceError", "原绑定工作区已不存在，请重新选择工作区后再保存。")}
								</p>
							) : (
								<p className="text-xs text-[var(--inno-text-subtle)]">
									{t("jobs.form.workspaceHint", "定时自动执行和手动运行都会在该工作区的新对话中进行。")}
								</p>
							)}
						</div>
					) : null}

					{/* Schedule editor */}
					<div className="space-y-2">
						<div className="flex items-center justify-between gap-2">
							<span className="inline-flex items-center gap-2 text-sm font-medium text-[var(--inno-text)]">
								<Clock size={15} className="text-[var(--inno-text-subtle)]" aria-hidden="true" />
								<span>{t("jobs.form.schedule")}</span>
							</span>
							<span className="truncate text-xs text-[var(--inno-text-subtle)]">
								{previewLabel || "-"}
							</span>
						</div>
						<ScheduleEditor
							value={form.schedule}
							onChange={(schedule) => onChange({ ...form, schedule })}
							selectContainer={dialogContainer}
						/>
						<p className="text-xs tabular-nums text-[var(--inno-text-subtle)]">{nextPreviewText}</p>
					</div>
				</div>

				{/* Dedicated error row keeps the enabled Switch visible at all times */}
				{formError ? (
					<div className="shrink-0 border-t border-[var(--inno-border)] bg-[var(--inno-danger-bg)] px-6 py-2 text-xs text-[var(--inno-danger)]">
						{formError}
					</div>
				) : null}

				<div className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--inno-border)] px-6 py-3.5">
					<label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--inno-text-muted)]">
						<Switch
							checked={form.enabled}
							aria-label={form.enabled ? t("jobs.actions.disable") : t("jobs.actions.enable")}
							onChange={(enabled) => onChange({ ...form, enabled })}
							className="scale-90"
						/>
						<span>{form.enabled ? t("jobs.status.enabled", "已启用") : t("jobs.status.paused", "已暂停")}</span>
					</label>

					<div className="flex items-center gap-2">
						<Button variant="secondary" size="sm" shape="pill" className="px-4" disabled={isSaving} onClick={onClose}>
							{t("common.cancel")}
						</Button>
						<Button variant="primary" size="sm" shape="pill" className="px-4" disabled={isSaving} onClick={onSave}>
							{isSaving
								? t("common.saving")
								: editingJob
									? t("jobs.form.saveChanges", "保存修改")
									: t("jobs.form.createTask", "创建任务")}
						</Button>
					</div>
				</div>
			</div>
		</Dialog>
	);
}
