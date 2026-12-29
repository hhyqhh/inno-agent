import { useState } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { requiresCheckIn, type ScheduledJob, type TaskType } from "../../types/jobs.js";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import { Button, Checkbox, Dialog, IconButton, Input, Select, SelectContent, SelectOption, SelectTrigger, SelectValue, Textarea, useScrollEdgeFade } from "../ui/index.js";
import { ScheduleEditor } from "./ScheduleEditor.js";
import { scheduleToCron, type Frequency, type ScheduleSpec } from "../../utils/schedule.js";

const DEFAULT_WORKSPACE_SENTINEL = "__default__";

const TASK_TYPE_IDS: TaskType[] = [
	"daily_review",
	"weekly_summary",
	"graphify_update",
	"learner_profile_reflection",
	"spaced_review",
	"check_in_reminder",
	"push_reminder",
	"custom_prompt",
];

const QUICK_PRESETS: Array<{
	id: string;
	labelKey: string;
	labelFallback: string;
	nameKey: string;
	nameFallback: string;
	taskType: TaskType;
	frequency: Frequency;
	weekdays?: number[];
	hour: number;
	minute: number;
	promptKey: string;
	promptFallback: string;
}> = [
	{
		id: "daily_review",
		labelKey: "jobs.presets.dailyReview.label",
		labelFallback: "每日学习复习",
		nameKey: "jobs.presets.dailyReview.name",
		nameFallback: "每日学习复习",
		taskType: "daily_review",
		frequency: "daily",
		hour: 8,
		minute: 30,
		promptKey: "jobs.presets.dailyReview.prompt",
		promptFallback: "汇总昨日笔记中的核心概念，生成 5 道自测题。",
	},
	{
		id: "graphify_update",
		labelKey: "jobs.presets.graphifyUpdate.label",
		labelFallback: "知识图谱更新",
		nameKey: "jobs.presets.graphifyUpdate.name",
		nameFallback: "知识图谱增量更新",
		taskType: "graphify_update",
		frequency: "daily",
		hour: 21,
		minute: 0,
		promptKey: "jobs.presets.graphifyUpdate.prompt",
		promptFallback: "扫描今日新增文档与对话沉淀，增量更新知识图谱节点与关联。",
	},
	{
		id: "weekly_summary",
		labelKey: "jobs.presets.weeklySummary.label",
		labelFallback: "每周复盘周报",
		nameKey: "jobs.presets.weeklySummary.name",
		nameFallback: "每周学习复盘周报",
		taskType: "weekly_summary",
		frequency: "weekly",
		weekdays: [0],
		hour: 20,
		minute: 0,
		promptKey: "jobs.presets.weeklySummary.prompt",
		promptFallback: "总结本周学习进展、攻克难点与下周建议。",
	},
	{
		id: "check_in_reminder",
		labelKey: "jobs.presets.checkInReminder.label",
		labelFallback: "未打卡提醒",
		nameKey: "jobs.presets.checkInReminder.name",
		nameFallback: "晚间未打卡提醒",
		taskType: "check_in_reminder",
		frequency: "daily",
		hour: 21,
		minute: 30,
		promptKey: "jobs.presets.checkInReminder.prompt",
		promptFallback: "今日学习打卡尚未完成，记得抽空完成学习计划。",
	},
];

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
	formError,
	isSaving,
	onChange,
	onClose,
	onSave,
}: JobFormDialogProps) {
	const { t } = useTranslation();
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

	return (
		<Dialog
			label={title}
			className="inno-confirm-dialog flex max-h-[min(88vh,100%)] w-[min(480px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-0 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
			onClose={onClose}
		>
			<div ref={setDialogContainer} className="flex min-h-0 w-full flex-1 flex-col overflow-hidden">
				<div className="flex shrink-0 items-center justify-between px-6 pb-2 pt-5">
					<h3 className="text-lg font-semibold tracking-tight text-[var(--inno-text)]">
						{title}
					</h3>
					<IconButton size="xs" shape="pill" aria-label={t("common.close", "关闭")} title={t("common.close", "关闭")} onClick={onClose}>
						<X size={16} />
					</IconButton>
				</div>

				<div ref={scrollBodyRef} className="inno-stable-scroll inno-scroll-edge-fade flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-3">
					{!editingJob ? (
						<div className="space-y-2">
							<span className="text-xs font-medium text-[var(--inno-text-subtle)]">{t("jobs.form.quickPresets", "常用预设")}</span>
							<div className="flex flex-wrap gap-1.5">
								{QUICK_PRESETS.map((preset) => (
									<Button
										key={preset.id}
										type="button"
										variant="secondary"
										size="xs"
										shape="pill"
										onClick={() =>
											onChange({
												...form,
												name: t(preset.nameKey, preset.nameFallback),
												taskType: preset.taskType,
												prompt: t(preset.promptKey, preset.promptFallback),
												schedule: {
													...form.schedule,
													frequency: preset.frequency,
													weekdays: preset.weekdays ?? form.schedule.weekdays,
													hour: preset.hour,
													minute: preset.minute,
												},
											})
										}
									>
										{t(preset.labelKey, preset.labelFallback)}
									</Button>
								))}
							</div>
						</div>
					) : null}

					<label className="block space-y-1.5 text-sm">
						<span className="block text-sm font-medium text-[var(--inno-text)]">{t("jobs.form.name")}</span>
						<Input
							className="h-10 rounded-xl px-3.5 text-sm"
							placeholder={t("jobs.form.namePlaceholder") ?? ""}
							value={form.name}
							onChange={(event) => onChange({ ...form, name: event.target.value })}
						/>
					</label>

					<div className="space-y-1.5 text-sm">
						<div className="flex items-baseline justify-between gap-2">
							<span className="text-sm font-medium text-[var(--inno-text)]">{t("jobs.form.schedule")}</span>
							<span className="truncate text-xs text-[var(--inno-text-subtle)]">
								{previewLabel || "-"}
								{previewCron ? <code className="ml-1.5 font-mono opacity-80">{previewCron}</code> : null}
							</span>
						</div>
						<ScheduleEditor
							value={form.schedule}
							onChange={(schedule) => onChange({ ...form, schedule })}
							selectContainer={dialogContainer}
						/>
					</div>

					<label className="block space-y-1.5 text-sm">
						<span className="block text-sm font-medium text-[var(--inno-text)]">{t("jobs.form.taskType")}</span>
						<Select
							value={form.taskType}
							onValueChange={(taskType) => onChange({ ...form, taskType: taskType as TaskType })}
						>
							<SelectTrigger className="min-h-10 w-full rounded-xl px-3.5 text-sm"><SelectValue /></SelectTrigger>
							<SelectContent container={dialogContainer}>
								{TASK_TYPE_IDS.map((id) => (
									<SelectOption key={id} value={id} label={t(`jobs.taskTypes.${id}`)} />
								))}
							</SelectContent>
						</Select>
						<span className="block text-xs text-[var(--inno-text-subtle)]">
							{isLearningTask
								? t("jobs.form.checkInTaskHint", "该类型计入每日学习打卡，完成后自动记录打卡进度。")
								: t("jobs.form.reminderTaskHint", "该类型仅用于提醒推送，不计入每日学习打卡。")}
						</span>
					</label>

					{isLearningTask ? (
						<label className="block space-y-1.5 text-sm">
							<span className="block text-sm font-medium text-[var(--inno-text)]">{t("jobs.form.workspace", "执行工作区")}</span>
							<Select
								value={selectWorkspaceValue}
								onValueChange={(value) =>
									onChange({
										...form,
										workspaceId: value === DEFAULT_WORKSPACE_SENTINEL ? "" : value,
									})
								}
							>
								<SelectTrigger className="min-h-10 w-full rounded-xl px-3.5 text-sm"><SelectValue /></SelectTrigger>
								<SelectContent container={dialogContainer}>
									<SelectOption value={DEFAULT_WORKSPACE_SENTINEL} label={t("jobs.form.defaultWorkspace", "跟随当前 / 默认工作区")} />
									{workspaces.map((ws) => (
										<SelectOption key={ws.id} value={ws.id} label={ws.name} />
									))}
								</SelectContent>
							</Select>
							{missingConfiguredWorkspace ? (
								<span className="block text-xs text-[var(--inno-danger)]">
									{t("jobs.form.missingWorkspaceError", "原绑定工作区已不存在，请重新选择工作区后再保存。")}
								</span>
							) : (
								<span className="block text-xs text-[var(--inno-text-subtle)]">
									{t("jobs.form.workspaceHint", "定时自动执行和手动运行都会在该工作区的新对话中进行。")}
								</span>
							)}
						</label>
					) : null}

					<label className="block space-y-1.5 text-sm">
						<span className="block text-sm font-medium text-[var(--inno-text)]">{t("jobs.form.prompt")}</span>
						<Textarea
							className="min-h-24 resize-none rounded-xl px-3.5 py-2.5 text-sm"
							placeholder={t("jobs.form.promptPlaceholder") ?? ""}
							value={form.prompt}
							onChange={(event) => onChange({ ...form, prompt: event.target.value })}
						/>
					</label>

					<label className="flex items-center gap-2 text-xs text-[var(--inno-text-muted)]">
						<Checkbox
							checked={form.enabled}
							onChange={(event) => onChange({ ...form, enabled: event.target.checked })}
						/>
						{t("jobs.form.enabled")}
					</label>
				</div>

				<div className="flex shrink-0 items-center justify-end gap-2.5 px-6 pb-5 pt-3">
					{formError ? <div className="mr-auto text-xs text-[var(--inno-danger)]">{formError}</div> : null}
					<Button variant="secondary" size="sm" shape="pill" className="px-5" disabled={isSaving} onClick={onClose}>
						{t("common.cancel")}
					</Button>
					<Button variant="primary" size="sm" shape="pill" className="px-5" disabled={isSaving} onClick={onSave}>
						{isSaving ? t("common.saving") : t("common.save")}
					</Button>
				</div>
			</div>
		</Dialog>
	);
}
