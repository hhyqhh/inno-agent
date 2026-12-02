import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { requiresCheckIn, type ScheduledJob, type TaskType } from "../../types/jobs.js";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import { Button, Checkbox, IconButton, Input, Select, SelectContent, SelectOption, SelectTrigger, SelectValue, Textarea } from "../ui/index.js";
import { ScheduleEditor } from "./ScheduleEditor.js";
import { scheduleToCron, type Frequency, type ScheduleSpec } from "../../lib/schedule.js";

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
	label: string;
	name: string;
	taskType: TaskType;
	frequency: Frequency;
	weekdays?: number[];
	hour: number;
	minute: number;
	prompt: string;
}> = [
	{
		label: "每日学习复习",
		name: "每日学习复习",
		taskType: "daily_review",
		frequency: "daily",
		hour: 8,
		minute: 30,
		prompt: "汇总昨日笔记中的核心概念，生成 5 道自测题。",
	},
	{
		label: "知识图谱更新",
		name: "知识图谱增量更新",
		taskType: "graphify_update",
		frequency: "daily",
		hour: 21,
		minute: 0,
		prompt: "扫描今日新增文档与对话沉淀，增量更新知识图谱节点与关联。",
	},
	{
		label: "每周复盘周报",
		name: "每周学习复盘周报",
		taskType: "weekly_summary",
		frequency: "weekly",
		weekdays: [0],
		hour: 20,
		minute: 0,
		prompt: "总结本周学习进展、攻克难点与下周建议。",
	},
	{
		label: "未打卡提醒",
		name: "晚间未打卡提醒",
		taskType: "check_in_reminder",
		frequency: "daily",
		hour: 21,
		minute: 30,
		prompt: "检查今日学习打卡状态，若未完成则发送温和提醒。",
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

interface JobFormDialogProps {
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
	if (!open) return null;

	const previewCron = scheduleToCron(form.schedule);
	const isLearningTask = requiresCheckIn(form.taskType);
	const missingConfiguredWorkspace = Boolean(form.workspaceId) && !workspaces.some((ws) => ws.id === form.workspaceId);
	const selectWorkspaceValue = !form.workspaceId || missingConfiguredWorkspace
		? DEFAULT_WORKSPACE_SENTINEL
		: form.workspaceId;

	return (
		<div
			className="inno-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/30 px-4"
			onClick={onClose}
		>
			<div
				className="flex max-h-[90vh] w-full max-w-[460px] flex-col overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[var(--inno-background)] shadow-xl"
				onClick={(event) => event.stopPropagation()}
			>
				<div className="flex shrink-0 items-center justify-between border-b border-[var(--inno-border)] px-5 py-3">
					<h3 className="text-sm font-semibold text-[var(--inno-text)]">
						{editingJob ? t("jobs.form.editTitle") : t("jobs.form.newTitle")}
					</h3>
					<IconButton size="xs" aria-label={t("common.close", "关闭")} onClick={onClose}>
						<X size={15} />
					</IconButton>
				</div>

				<div className="inno-stable-scroll flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4">
					{!editingJob ? (
						<div className="space-y-1.5">
							<span className="text-xs text-[var(--inno-text-subtle)]">常用预设</span>
							<div className="flex flex-wrap gap-1.5">
								{QUICK_PRESETS.map((preset) => (
									<Button
										key={preset.label}
										type="button"
										variant="secondary"
										size="xs"
										shape="pill"
										onClick={() =>
											onChange({
												...form,
												name: preset.name,
												taskType: preset.taskType,
												prompt: preset.prompt,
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
										{preset.label}
									</Button>
								))}
							</div>
						</div>
					) : null}

					<label className="block text-sm">
						<span className="mb-1 block text-xs font-medium text-[var(--inno-text-muted)]">{t("jobs.form.name")}</span>
						<Input
							className="rounded-lg px-3 py-2 text-sm"
							placeholder={t("jobs.form.namePlaceholder") ?? ""}
							value={form.name}
							onChange={(event) => onChange({ ...form, name: event.target.value })}
						/>
					</label>

					<div className="block text-sm">
						<span className="mb-1 block text-xs font-medium text-[var(--inno-text-muted)]">{t("jobs.form.schedule")}</span>
						<ScheduleEditor
							value={form.schedule}
							onChange={(schedule) => onChange({ ...form, schedule })}
						/>
						<div className="mt-1.5 flex items-center justify-between rounded-lg bg-[var(--inno-surface-muted)] px-3 py-1.5 text-xs text-[var(--inno-text-muted)]">
							<span>{previewLabel || "-"}</span>
							<code className="font-mono">{previewCron || "-"}</code>
						</div>
					</div>

					<label className="block text-sm">
						<span className="mb-1 block text-xs font-medium text-[var(--inno-text-muted)]">{t("jobs.form.taskType")}</span>
						<Select
							value={form.taskType}
							onValueChange={(taskType) => onChange({ ...form, taskType: taskType as TaskType })}
						>
							<SelectTrigger className="min-h-9 w-full text-sm"><SelectValue /></SelectTrigger>
							<SelectContent>
								{TASK_TYPE_IDS.map((id) => (
									<SelectOption key={id} value={id} label={t(`jobs.taskTypes.${id}`)} />
								))}
							</SelectContent>
						</Select>
						<span className="mt-1 block text-xs text-[var(--inno-text-subtle)]">
							{isLearningTask ? "该类型计入每日学习打卡，完成后自动记录打卡进度。" : "该类型仅用于提醒推送，不计入每日学习打卡。"}
						</span>
					</label>

					{isLearningTask ? (
						<label className="block text-sm">
							<span className="mb-1 block text-xs font-medium text-[var(--inno-text-muted)]">执行工作区</span>
							<Select
								value={selectWorkspaceValue}
								onValueChange={(value) =>
									onChange({
										...form,
										workspaceId: value === DEFAULT_WORKSPACE_SENTINEL ? "" : value,
									})
								}
							>
								<SelectTrigger className="min-h-9 w-full text-sm"><SelectValue /></SelectTrigger>
								<SelectContent>
									<SelectOption value={DEFAULT_WORKSPACE_SENTINEL} label="跟随当前 / 默认工作区" />
									{workspaces.map((ws) => (
										<SelectOption key={ws.id} value={ws.id} label={ws.name} />
									))}
								</SelectContent>
							</Select>
							{missingConfiguredWorkspace ? (
								<span className="mt-1 block text-xs text-[var(--inno-danger)]">
									原绑定工作区已不存在，请重新选择工作区后再保存。
								</span>
							) : (
								<span className="mt-1 block text-xs text-[var(--inno-text-subtle)]">
									定时自动执行和手动运行都会在该工作区的新对话中进行。
								</span>
							)}
						</label>
					) : null}

					<label className="block text-sm">
						<span className="mb-1 block text-xs font-medium text-[var(--inno-text-muted)]">{t("jobs.form.prompt")}</span>
						<Textarea
							className="h-20 resize-none px-3 py-2 text-sm"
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

				<div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--inno-border)] px-5 py-3">
					{formError ? <div className="mr-auto text-xs text-[var(--inno-danger)]">{formError}</div> : null}
					<Button variant="secondary" size="sm" shape="pill" disabled={isSaving} onClick={onClose}>
						{t("common.cancel")}
					</Button>
					<Button variant="primary" size="sm" shape="pill" disabled={isSaving} onClick={onSave}>
						{isSaving ? t("common.saving") : t("common.save")}
					</Button>
				</div>
			</div>
		</div>
	);
}
