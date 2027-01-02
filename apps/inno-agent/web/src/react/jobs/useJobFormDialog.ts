import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useJobsStore } from "../../stores/jobs-store.js";
import { useWorkspaceStore } from "../../stores/workspace-store.js";
import { useWorkspacesStore } from "../../stores/workspaces-store.js";
import { requiresCheckIn, type CreateJobInput, type ScheduledJob } from "../../types/jobs.js";
import {
	DEFAULT_SCHEDULE,
	cronToSchedule,
	humanizeSchedule,
	scheduleToCron,
} from "../../utils/schedule.js";
import { computeLocalNextRunPreview, getBrowserTimezone } from "./job-meta.js";
import type { JobFormDialogProps, JobFormState } from "./JobFormDialog.js";

const DEFAULT_JOB_FORM: JobFormState = {
	name: "",
	schedule: { ...DEFAULT_SCHEDULE },
	taskType: "custom_prompt",
	workspaceId: "",
	prompt: "",
	enabled: true,
};

export function localJobDate(value: string, timeZone: string): string {
	const parts = new Intl.DateTimeFormat("en", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
		.formatToParts(new Date(value));
	return ["year", "month", "day"].map((key) => parts.find((part) => part.type === key)?.value).join("-");
}

export function useJobScheduleI18n() {
	const { t } = useTranslation();
	return useMemo(
		() => ({
			daily: (time: string) => t("jobs.humanCron.daily", { time }),
			weekday: (time: string) => t("jobs.humanCron.weekday", { time }),
			weekly: (days: string, time: string) => t("jobs.humanCron.weekly", { days, time }),
			monthly: (day: string, time: string) => t("jobs.humanCron.monthly", { day, time }),
			monthlyLast: (time: string) => t("jobs.humanCron.monthlyLast", { time }),
			once: (date: string, time: string) => t("jobs.humanCron.once", { date, time }),
			weekdayName: (idx: number) => t(`jobs.weekdays.${idx}`),
		}),
		[t],
	);
}

export interface UseJobFormDialogOptions {
	onSaved?: (job: ScheduledJob, mode: "create" | "edit") => void;
}

/** Shared state + validation + persistence controller for `JobFormDialog` (used by JobsPanel and HomeShortcuts). */
export function useJobFormDialog(options: UseJobFormDialogOptions = {}) {
	const { onSaved } = options;
	const { t } = useTranslation();
	const humanI18n = useJobScheduleI18n();

	const [open, setOpen] = useState(false);
	const [newReminder, setNewReminder] = useState(false);
	const [editingJob, setEditingJob] = useState<ScheduledJob | null>(null);
	const [form, setForm] = useState<JobFormState>(DEFAULT_JOB_FORM);
	const [formError, setFormError] = useState<string | null>(null);
	const [isSaving, setIsSaving] = useState(false);

	const allWorkspaces = useWorkspacesStore((s) => s.workspaces);
	const workspaces = useMemo(() => allWorkspaces.filter((w) => !w.isTemp), [allWorkspaces]);

	const openNew = useCallback((reminder = false) => {
		if (!useWorkspacesStore.getState().hasLoaded) {
			void useWorkspacesStore.getState().load();
		}
		setEditingJob(null);
		setNewReminder(reminder);
		const activeWsId = useWorkspaceStore.getState().activeWorkspaceId ?? "";
		const defaultWorkspaceId = !reminder && useWorkspacesStore.getState().getNonTemp().some((ws) => ws.id === activeWsId)
			? activeWsId
			: "";
		setForm(
			reminder
				? { ...DEFAULT_JOB_FORM, taskType: "push_reminder", workspaceId: "" }
				: { ...DEFAULT_JOB_FORM, workspaceId: defaultWorkspaceId },
		);
		setFormError(null);
		setOpen(true);
	}, []);

	const openEdit = useCallback((job: ScheduledJob) => {
		if (!useWorkspacesStore.getState().hasLoaded) {
			void useWorkspacesStore.getState().load();
		}
		setEditingJob(job);
		setNewReminder(false);
		setForm({
			name: job.name,
			schedule: job.runAt
				? { ...cronToSchedule(job.cron), date: localJobDate(job.runAt, job.timezone) }
				: cronToSchedule(job.cron),
			taskType: job.taskType,
			workspaceId: job.workspaceId ?? "",
			prompt: job.prompt,
			enabled: job.enabled,
		});
		setFormError(null);
		setOpen(true);
	}, []);

	const close = useCallback(() => {
		setOpen(false);
	}, []);

	const handleChange = useCallback((next: JobFormState) => {
		setForm(next);
		setFormError(null);
	}, []);

	const save = useCallback(async () => {
		const trimmedName = form.name.trim();
		if (!trimmedName) {
			setFormError(t("jobs.errors.nameRequired"));
			return;
		}
		const cron = scheduleToCron(form.schedule).trim();
		if (!cron) {
			setFormError(t("jobs.errors.cronRequired"));
			return;
		}
		if (cron.split(/\s+/).length !== 5) {
			setFormError(t("jobs.errors.cronInvalid"));
			return;
		}
		if (form.schedule.frequency === "weekly" && form.schedule.weekdays.length === 0) {
			setFormError(t("jobs.errors.weekdayRequired"));
			return;
		}
		if (form.schedule.frequency === "once" && !form.schedule.date) {
			setFormError(t("jobs.errors.dateRequired"));
			return;
		}

		const isReminder = !requiresCheckIn(form.taskType);
		const isOnce = form.schedule.frequency === "once";
		const editingRunAtDate = editingJob?.runAt ? localJobDate(editingJob.runAt, editingJob.timezone) : undefined;
		const unchangedPastOnce = Boolean(
			editingJob?.runAt
			&& isOnce
			&& form.schedule.date === editingRunAtDate
			&& cron === editingJob.cron
			&& form.taskType === editingJob.taskType
			&& !(form.enabled && !editingJob.enabled),
		);

		if (isOnce && !unchangedPastOnce) {
			const preview = computeLocalNextRunPreview(form.schedule);
			if (!preview || preview.getTime() <= Date.now()) {
				setFormError(t("jobs.errors.futureTimeRequired", "请选择未来的执行时间"));
				return;
			}
		}

		// Preserve true one-time semantics for both learning tasks and reminders.
		// Omit scheduledDate when editing only name/prompt/workspace of an unchanged past once job.
		const scheduledDatePatch: { scheduledDate?: string | null } = editingJob
			? (isOnce
				? (unchangedPastOnce ? {} : { scheduledDate: form.schedule.date })
				: (editingJob.runAt ? { scheduledDate: null } : {}))
			: (isOnce ? { scheduledDate: form.schedule.date } : {});

		const workspaceId = isReminder ? "" : form.workspaceId.trim();
		if (workspaceId && !workspaces.some((ws) => ws.id === workspaceId)) {
			setFormError(t("jobs.form.missingWorkspaceError", "原绑定工作区已不存在，请重新选择工作区后再保存。"));
			return;
		}

		setFormError(null);
		setIsSaving(true);
		try {
			if (editingJob) {
				const updated = await useJobsStore.getState().update(editingJob.id, {
					name: trimmedName,
					cron,
					taskType: form.taskType,
					workspaceId: workspaceId || null,
					prompt: form.prompt || (isReminder ? trimmedName : ""),
					enabled: form.enabled,
					...scheduledDatePatch,
				});
				setOpen(false);
				onSaved?.(updated, "edit");
			} else {
				const input: CreateJobInput = {
					name: trimmedName,
					cron,
					timezone: getBrowserTimezone(),
					...(newReminder && isReminder ? { delivery: "in_app" as const } : {}),
					...(workspaceId ? { workspaceId } : {}),
					...(isOnce ? { scheduledDate: form.schedule.date } : {}),
					taskType: form.taskType,
					prompt: form.prompt || (isReminder ? trimmedName : ""),
					enabled: form.enabled,
				};
				const created = await useJobsStore.getState().create(input);
				setOpen(false);
				onSaved?.(created, "create");
			}
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			setFormError(t("jobs.errors.saveFailed", { message }));
		} finally {
			setIsSaving(false);
		}
	}, [editingJob, form, newReminder, onSaved, t, workspaces]);

	const previewLabel = humanizeSchedule(form.schedule, humanI18n);
	const effectiveTimezone = editingJob?.timezone || getBrowserTimezone();

	const dialogProps: JobFormDialogProps = {
		open,
		editingJob,
		form,
		workspaces,
		previewLabel,
		effectiveTimezone,
		formError,
		isSaving,
		onChange: handleChange,
		onClose: close,
		onSave: () => {
			void save();
		},
	};

	return {
		openNew,
		openEdit,
		close,
		dialogProps,
	};
}
