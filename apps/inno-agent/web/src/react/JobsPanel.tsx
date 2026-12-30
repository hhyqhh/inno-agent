import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpDown, CalendarClock, Plus, RefreshCw, Search, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useChatStore } from "../stores/chat-store.js";
import { useJobsStore } from "../stores/jobs-store.js";
import { useWorkspacesStore } from "../stores/workspaces-store.js";
import { skipOccurrence } from "../api/checkins.js";
import { listJobRuns, runJob } from "../api/jobs.js";
import { requiresCheckIn, type JobRunRecord, type ScheduledJob } from "../types/jobs.js";
import type { CheckInOccurrence, CheckInStatus } from "../../../src/shared/checkin-contract.js";
import {
	Button,
	filterPillClass,
	hasOpenModalDialog,
	IconButton,
	Input,
	JobsListSkeleton,
	promptConfirm,
	pushNotice,
	TabPanel,
	useViewMotion,
	WORKBENCH_PAGE_ACTIONS_CLASS,
	WORKBENCH_PAGE_SCROLL_CLASS,
	WORKBENCH_PAGE_STICKY_CONTAINER_CLASS,
	WORKBENCH_PAGE_STICKY_TOPBAR_CLASS,
	workbenchPageTabClass,
	WorkbenchPageTabCount,
	WorkbenchPageTopBarFade,
} from "./ui/index.js";
import { CheckInCard } from "./jobs/CheckInCard.js";
import { JobDetailDialog } from "./jobs/JobDetailDialog.js";
import { JobFormDialog } from "./jobs/JobFormDialog.js";
import { JobListItem, type JobRowDisplayStatus } from "./jobs/JobListItem.js";
import { JobRunDetailDialog } from "./jobs/JobRunDetailDialog.js";
import { JobRunHistoryList } from "./jobs/JobRunHistoryList.js";
import { localJobDate, useJobFormDialog, useJobScheduleI18n } from "./jobs/useJobFormDialog.js";
import { runJobInConversation } from "./jobs/runJobInConversation.js";
import { refreshInAppReminders } from "./chat/ScheduledRunBanner.js";
import {
	cronToSchedule,
	humanizeCron,
	humanizeSchedule,
} from "../utils/schedule.js";
import {
	formatMonthDay,
	formatRelativeDayLabel,
	formatShortTime,
	isScheduledJobOneShot,
	localDateKey,
	localTodayKey,
	shiftDateKey,
	weekdayOfDateKey,
} from "./jobs/job-meta.js";

type JobsTab = "jobs" | "history";
type JobFilter = "all" | "learning" | "reminder" | "paused";
type HistoryFilter = "all" | "success" | "error" | "skipped";
type JobSort = "time" | "name";

function getJobDisplayAnchor(
	job: ScheduledJob,
	todayPlanJob: CheckInStatus["jobs"][number] | undefined,
): { sortMs: number; timeLabel: string; groupKey: string; groupDateKey?: string } {
	if (!job.enabled) {
		const isEnded = isScheduledJobOneShot(job) && job.lastStatus === "success";
		const spec = cronToSchedule(job.cron);
		return {
			sortMs: Number.POSITIVE_INFINITY,
			timeLabel: spec.frequency === "custom" ? "--:--" : `${String(spec.hour).padStart(2, "0")}:${String(spec.minute).padStart(2, "0")}`,
			groupKey: isEnded ? "ended" : "paused",
		};
	}

	const actionable = todayPlanJob?.occurrences.find((occ) => occ.status === "pending" || occ.status === "error");
	const lastToday = todayPlanJob?.occurrences[todayPlanJob.occurrences.length - 1];
	const anchorIso = actionable?.scheduledAt ?? lastToday?.scheduledAt ?? job.nextRunAt;

	if (anchorIso) {
		const ms = Date.parse(anchorIso);
		if (Number.isFinite(ms)) {
			const dateKey = localDateKey(new Date(ms), job.timezone);
			return {
				sortMs: ms,
				timeLabel: formatShortTime(anchorIso, job.timezone),
				groupKey: `date:${dateKey}`,
				groupDateKey: dateKey,
			};
		}
	}

	const spec = cronToSchedule(job.cron);
	return {
		sortMs: Number.MAX_SAFE_INTEGER - 1,
		timeLabel: spec.frequency === "custom" ? "--:--" : `${String(spec.hour).padStart(2, "0")}:${String(spec.minute).padStart(2, "0")}`,
		groupKey: "ended",
	};
}

interface JobFormHostHandle {
	openNew: (reminder?: boolean) => void;
	openEdit: (job: ScheduledJob) => void;
}

// Keep form draft keystrokes isolated inside the modal host so typing in the
// job editor never re-renders JobsPanel or its JobListItem rows.
const JobFormDialogHost = forwardRef<JobFormHostHandle>(function JobFormDialogHost(_props, ref) {
	const jobForm = useJobFormDialog();
	useImperativeHandle(ref, () => ({
		openNew: jobForm.openNew,
		openEdit: jobForm.openEdit,
	}), [jobForm.openEdit, jobForm.openNew]);
	return <JobFormDialog {...jobForm.dialogProps} />;
});

export function JobsPanel() {
	const { t, i18n } = useTranslation();
	const isZh = i18n.language.toLowerCase().startsWith("zh");
	const [tab, setTab] = useState<JobsTab>("jobs");
	const tabRef = useViewMotion(tab, "tab");
	const [jobFilter, setJobFilter] = useState<JobFilter>("all");
	const [historyFilter, setHistoryFilter] = useState<HistoryFilter>("all");
	const [historyJobFilter, setHistoryJobFilter] = useState<{ id: string; name: string } | null>(null);
	const [sortMode, setSortMode] = useState<JobSort>("time");
	const [query, setQuery] = useState("");

	const scrollRef = useRef<HTMLDivElement>(null);
	const searchInputRef = useRef<HTMLInputElement>(null);
	const jobFormRef = useRef<JobFormHostHandle>(null);

	const humanI18n = useJobScheduleI18n();

	const [checkInStatus, setCheckInStatus] = useState<CheckInStatus | null>(null);
	const [runs, setRuns] = useState<JobRunRecord[]>([]);
	const [isLoadingRuns, setIsLoadingRuns] = useState(false);
	const [runsError, setRunsError] = useState<string | null>(null);
	const [refreshSignal, setRefreshSignal] = useState(0);
	const [detailJobId, setDetailJobId] = useState<string | null>(null);
	const [selectedRun, setSelectedRun] = useState<JobRunRecord | null>(null);
	const [skippingJobId, setSkippingJobId] = useState<string | null>(null);

	const state = useJobsStore(
		useShallow((s) => ({
			jobs: s.jobs,
			isLoading: s.isLoading,
			hasLoaded: s.hasLoaded,
			runningJobId: s.runningJobId,
		})),
	);
	const jobStreaming = useChatStore((s) => s.jobStreaming);

	const allWorkspaces = useWorkspacesStore((s) => s.workspaces);
	const workspacesHasLoaded = useWorkspacesStore((s) => s.hasLoaded);
	const workspaces = useMemo(() => allWorkspaces.filter((w) => !w.isTemp), [allWorkspaces]);
	const workspaceNameById = useMemo(
		() => new Map(workspaces.map((ws) => [ws.id, ws.name])),
		[workspaces],
	);

	const loadRuns = useCallback(async () => {
		setIsLoadingRuns(true);
		try {
			const data = await listJobRuns();
			setRuns(data);
			setRunsError(null);
		} catch (err) {
			setRunsError(err instanceof Error ? err.message : String(err));
		} finally {
			setIsLoadingRuns(false);
		}
	}, []);

	const loadJobsSafe = useCallback(async () => {
		await useJobsStore.getState().load();
	}, []);

	useEffect(() => {
		void loadJobsSafe();
		if (!useWorkspacesStore.getState().hasLoaded) void useWorkspacesStore.getState().load();
		void loadRuns();
	}, [loadJobsSafe, loadRuns]);

	// Cmd/Ctrl+K focuses search when no dialog is open.
	useEffect(() => {
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.isComposing || hasOpenModalDialog()) return;
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
				const input = searchInputRef.current;
				if (!input) return;
				event.preventDefault();
				input.focus();
				input.select();
				return;
			}
			if (event.key === "Escape" && document.activeElement === searchInputRef.current) {
				setQuery("");
				searchInputRef.current?.blur();
			}
		};
		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, []);

	function handleSwitchTab(next: JobsTab) {
		setTab(next);
		setQuery("");
		if (next === "jobs") {
			setHistoryJobFilter(null);
			setHistoryFilter("all");
		} else {
			void loadRuns();
		}
		if (scrollRef.current) scrollRef.current.scrollTop = 0;
	}

	const handleViewJobHistory = useCallback((job: ScheduledJob) => {
		setDetailJobId(null);
		setTab("history");
		setHistoryFilter("all");
		setHistoryJobFilter({ id: job.id, name: job.name });
		setQuery("");
		void loadRuns();
		if (scrollRef.current) scrollRef.current.scrollTop = 0;
	}, [loadRuns]);

	const handleRunJob = useCallback(async (job: ScheduledJob): Promise<void> => {
		setDetailJobId(null);
		if (!requiresCheckIn(job.taskType)) {
			try {
				const result = await runJob(job.id);
				void loadJobsSafe();
				void loadRuns();
				refreshInAppReminders();
				if (!result.success) {
					pushNotice({
						tone: "danger",
						title: result.error || t("jobs.inAppReminder.runFailed", "提醒发送失败"),
					});
				} else if (result.pushedToChannel) {
					pushNotice({
						tone: "success",
						title: t("jobs.inAppReminder.sentToChannel", "已推送提醒至 {{channel}}", { channel: result.pushedToChannel }),
					});
				} else if (result.output?.includes("跳过")) {
					pushNotice({
						tone: "neutral",
						title: result.output,
					});
				}
			} catch (err) {
				pushNotice({
					tone: "danger",
					title: err instanceof Error ? err.message : t("jobs.inAppReminder.runFailed", "提醒发送失败"),
				});
			}
			return;
		}
		await runJobInConversation(job, t);
		void loadRuns();
	}, [loadJobsSafe, loadRuns, t]);

	const handleSkipJobSlot = useCallback(async (job: ScheduledJob, occurrence: CheckInOccurrence): Promise<void> => {
		const confirmed = await promptConfirm({
			message: t("jobs.confirm.skipMessage", "「{{name}}」今天 {{time}} 的时段将不计入打卡要求，以后的计划保持不变。", {
				name: job.name,
				time: formatShortTime(occurrence.scheduledAt, job.timezone),
			}),
			confirmLabel: t("jobs.actions.skipToday", "跳过本次"),
		});
		if (!confirmed) return;
		setSkippingJobId(job.id);
		try {
			await skipOccurrence(occurrence.occurrenceId, { manual: true });
			pushNotice({
				id: `checkin-skipped:${occurrence.occurrenceId}`,
				tone: "neutral",
				title: t("jobs.checkIn.skippedNotice", "已跳过今日「{{name}}」", { name: job.name }),
				duration: 2400,
			});
			setRefreshSignal((n) => n + 1);
			void loadJobsSafe();
			void loadRuns();
		} catch (err) {
			pushNotice({
				tone: "danger",
				title: err instanceof Error ? err.message : t("jobs.checkIn.error", { message: String(err) }),
			});
		} finally {
			setSkippingJobId(null);
		}
	}, [loadJobsSafe, loadRuns, t]);

	const handleDeleteJob = useCallback(async (job: ScheduledJob): Promise<void> => {
		const confirmed = await promptConfirm({
			message: t("jobs.confirm.deleteMessage", "确定删除定时任务「{{name}}」吗？删除后将不再按计划触发，已产生的执行记录会保留。", { name: job.name }),
			confirmLabel: t("jobs.actions.delete"),
			danger: true,
		});
		if (!confirmed) return;
		try {
			await useJobsStore.getState().remove(job.id);
			setDetailJobId((prev) => (prev === job.id ? null : prev));
			pushNotice({
				tone: "neutral",
				title: t("jobs.notices.deleted", "已删除「{{name}}」", { name: job.name }),
				duration: 2400,
			});
		} catch (err) {
			pushNotice({
				tone: "danger",
				title: err instanceof Error ? err.message : String(err),
			});
		}
	}, [t]);

	const handleOpenDetail = useCallback((target: ScheduledJob) => setDetailJobId(target.id), []);
	const handleRunItem = useCallback((target: ScheduledJob) => { void handleRunJob(target); }, [handleRunJob]);
	const handleStopJobStream = useCallback(() => useChatStore.getState().cancelJobStream(), []);
	const handleSkipItem = useCallback((target: ScheduledJob, occ: CheckInOccurrence) => { void handleSkipJobSlot(target, occ); }, [handleSkipJobSlot]);
	const handleEditItem = useCallback((target: ScheduledJob) => jobFormRef.current?.openEdit(target), []);
	const handleToggleItem = useCallback((target: ScheduledJob, enabled: boolean) => { void useJobsStore.getState().update(target.id, { enabled }); }, []);
	const handleDeleteItem = useCallback((target: ScheduledJob) => { void handleDeleteJob(target); }, [handleDeleteJob]);

	function handleRefreshAll() {
		void loadJobsSafe();
		void loadRuns();
		setRefreshSignal((n) => n + 1);
	}

	const planByJobId = useMemo(
		() => new Map((checkInStatus?.jobs ?? []).map((entry) => [entry.jobId, entry])),
		[checkInStatus],
	);

	const jobFilterCounts = useMemo(() => ({
		all: state.jobs.length,
		learning: state.jobs.filter((job) => requiresCheckIn(job.taskType)).length,
		reminder: state.jobs.filter((job) => !requiresCheckIn(job.taskType)).length,
		paused: state.jobs.filter((job) => !job.enabled).length,
	}), [state.jobs]);

	const enrichedJobs = useMemo(() => {
		const q = query.trim().toLowerCase();
		const filtered = state.jobs.filter((job) => {
			if (jobFilter === "learning" && !requiresCheckIn(job.taskType)) return false;
			if (jobFilter === "reminder" && requiresCheckIn(job.taskType)) return false;
			if (jobFilter === "paused" && job.enabled) return false;
			if (q) {
				const wsName = job.workspaceId ? workspaceNameById.get(job.workspaceId) ?? "" : "";
				const typeLabel = t(`jobs.taskTypes.${job.taskType}`);
				const haystack = `${job.name} ${wsName} ${typeLabel} ${job.prompt}`.toLowerCase();
				if (!haystack.includes(q)) return false;
			}
			return true;
		});

		const rows = filtered.map((job) => {
			const todayPlanJob = requiresCheckIn(job.taskType) ? planByJobId.get(job.id) : undefined;
			const actionableOccurrence = todayPlanJob?.occurrences.find((occ) => occ.status === "pending" || occ.status === "error");
			const anchor = getJobDisplayAnchor(job, todayPlanJob);
			return { job, todayPlanJob, actionableOccurrence, anchor };
		});

		rows.sort((a, b) => {
			const enabledDiff = Number(b.job.enabled) - Number(a.job.enabled);
			if (enabledDiff !== 0) return enabledDiff;
			if (sortMode === "name") return a.job.name.localeCompare(b.job.name, i18n.language);
			return a.anchor.sortMs - b.anchor.sortMs || a.job.name.localeCompare(b.job.name, i18n.language);
		});

		return rows;
	}, [i18n.language, jobFilter, planByJobId, query, sortMode, state.jobs, t, workspaceNameById]);

	// Identify the single earliest upcoming/retryable slot among enabled jobs for the "下一项" badge.
	// Failed occurrences needing retry are intentionally NOT skipped.
	const nextUpJobId = useMemo(() => {
		const candidates = enrichedJobs.filter((item) => {
			if (!item.job.enabled) return false;
			if (item.todayPlanJob) {
				return Boolean(item.actionableOccurrence);
			}
			return item.anchor.sortMs < Number.POSITIVE_INFINITY && item.job.lastStatus !== "skipped";
		});
		if (candidates.length === 0) return null;
		candidates.sort((a, b) => a.anchor.sortMs - b.anchor.sortMs);
		return candidates[0].job.id;
	}, [enrichedJobs]);

	const filteredRuns = useMemo(() => {
		const q = query.trim().toLowerCase();
		return runs.filter((run) => {
			if (historyJobFilter && run.jobId !== historyJobFilter.id) return false;
			if (historyFilter !== "all" && run.status !== historyFilter) return false;
			if (q) {
				const haystack = `${run.jobName} ${run.outputPreview ?? ""} ${run.error ?? ""}`.toLowerCase();
				if (!haystack.includes(q)) return false;
			}
			return true;
		});
	}, [historyFilter, historyJobFilter, query, runs]);

	const activeError = tab === "history" ? runsError : null;
	const detailJob = useMemo(
		() => (detailJobId ? state.jobs.find((job) => job.id === detailJobId) ?? null : null),
		[detailJobId, state.jobs],
	);

	const jobById = useMemo(() => new Map(state.jobs.map((job) => [job.id, job])), [state.jobs]);
	const todayKey = localTodayKey(checkInStatus?.timezone);

	const formatGroupHeading = (groupKey: string, groupDateKey?: string): { title: string; subtitle?: string } => {
		if (sortMode === "name" && groupKey !== "paused" && groupKey !== "ended") {
			return { title: t("jobs.groups.enabled", "已启用") };
		}
		if (groupKey === "paused") return { title: t("jobs.status.paused", "已暂停") };
		if (groupKey === "ended") return { title: t("jobs.status.ended", "已结束") };
		if (groupDateKey) {
			const rel = formatRelativeDayLabel(groupDateKey, todayKey, t, isZh);
			const dow = t(`jobs.weekdays.${weekdayOfDateKey(groupDateKey)}`);
			const isTodayOrTomorrow = groupDateKey === todayKey || groupDateKey === shiftDateKey(todayKey, 1);
			return {
				title: rel,
				subtitle: isTodayOrTomorrow ? `${formatMonthDay(groupDateKey, isZh)} ${dow}` : dow,
			};
		}
		return { title: t("jobs.groups.enabled", "已启用") };
	};

	const formatHumanSchedule = useCallback((job: ScheduledJob) => (
		job.runAt
			? humanizeSchedule({ ...cronToSchedule(job.cron), date: localJobDate(job.runAt, job.timezone) }, humanI18n)
			: humanizeCron(job.cron, humanI18n)
	), [humanI18n]);

	const JOB_FILTER_OPTIONS: ReadonlyArray<{ value: JobFilter; label: string; count: number }> = [
		{ value: "all", label: t("jobs.filters.all", "全部任务"), count: jobFilterCounts.all },
		{ value: "learning", label: t("jobs.filters.learning", "学习打卡"), count: jobFilterCounts.learning },
		{ value: "reminder", label: t("jobs.filters.reminder", "提醒推送"), count: jobFilterCounts.reminder },
		{ value: "paused", label: t("jobs.filters.paused", "已暂停"), count: jobFilterCounts.paused },
	];

	const HISTORY_FILTER_OPTIONS: ReadonlyArray<{ value: HistoryFilter; label: string }> = [
		{ value: "all", label: t("jobs.runs.filterAll", "全部记录") },
		{ value: "success", label: t("jobs.runs.statusSuccess", "成功") },
		{ value: "error", label: t("jobs.runs.statusError", "失败") },
		{ value: "skipped", label: t("jobs.runs.statusSkipped", "已跳过") },
	];

	const resolveDisplayStatus = (
		job: ScheduledJob,
		todayPlanJob: CheckInStatus["jobs"][number] | undefined,
		actionableOccurrence: CheckInOccurrence | undefined,
	): JobRowDisplayStatus => {
		if (state.runningJobId === job.id) return "running";
		if (!job.enabled) {
			return isScheduledJobOneShot(job) && job.lastStatus === "success" ? "ended" : "paused";
		}
		if (todayPlanJob) {
			if (actionableOccurrence?.status === "error") return "error";
			if (actionableOccurrence) return job.id === nextUpJobId ? "next" : "pending";
			const allSkipped = todayPlanJob.occurrences.every((occ) => occ.status === "skipped");
			if (allSkipped) return "skipped";
			return "success";
		}
		if (job.lastStatus === "error") return "error";
		if (job.id === nextUpJobId) return "next";
		return "pending";
	};

	const searchPlaceholder = tab === "jobs"
		? t("jobs.searchPlaceholder", "搜索定时任务…")
		: t("jobs.runs.searchPlaceholder", "搜索执行记录…");

	return (
		<div
			ref={scrollRef}
			className={WORKBENCH_PAGE_SCROLL_CLASS}
		>
			<div className={`@container/jobs ${WORKBENCH_PAGE_STICKY_CONTAINER_CLASS}`}>
				{/* Sticky top bar unified with Skills / Plugins / Learner, with Notebook-style feathering */}
				<div className={WORKBENCH_PAGE_STICKY_TOPBAR_CLASS}>
					<div role="tablist" aria-label={t("jobs.title")} className="flex items-center gap-6">
						<button
							id="jobs-tab-jobs"
							type="button"
							role="tab"
							aria-selected={tab === "jobs"}
							aria-controls="jobs-tab-panel"
							onClick={() => handleSwitchTab("jobs")}
							className={workbenchPageTabClass(tab === "jobs")}
						>
							<span>{t("jobs.tabs.jobs", "任务安排")}</span>
							<WorkbenchPageTabCount count={state.jobs.length} />
						</button>
						<button
							id="jobs-tab-history"
							type="button"
							role="tab"
							aria-selected={tab === "history"}
							aria-controls="jobs-tab-panel"
							onClick={() => handleSwitchTab("history")}
							className={workbenchPageTabClass(tab === "history")}
						>
							<span>{t("jobs.tabs.history", "执行记录")}</span>
							<WorkbenchPageTabCount count={runs.length} />
						</button>
					</div>

					<div className={WORKBENCH_PAGE_ACTIONS_CLASS}>
						<div className="flex h-8 w-[clamp(150px,22cqw,220px)] items-center gap-1.5 rounded-full border border-[var(--inno-border)] bg-[var(--inno-surface-muted)]/70 px-3 transition-colors focus-within:border-[var(--inno-border-strong)] focus-within:bg-[var(--inno-surface)]">
							<Search size={13} aria-hidden="true" className="shrink-0 text-[var(--inno-text-subtle)]" />
							<Input
								ref={searchInputRef}
								variant="bare"
								type="text"
								value={query}
								onChange={(e) => setQuery(e.target.value)}
								placeholder={searchPlaceholder}
								aria-label={searchPlaceholder}
								className="min-w-0 flex-1 text-xs"
							/>
							{query ? (
								<IconButton
									size="compact"
									shape="pill"
									aria-label={t("common.clear", "清除")}
									title={t("common.clear", "清除")}
									onClick={() => {
										setQuery("");
										searchInputRef.current?.focus();
									}}
								>
									<X size={12} />
								</IconButton>
							) : null}
						</div>

						<IconButton
							size="sm"
							shape="pill"
							aria-label={t("preview.refresh", "刷新")}
							title={t("preview.refresh", "刷新")}
							onClick={handleRefreshAll}
						>
							<RefreshCw size={15} />
						</IconButton>

						<Button variant="primary" size="sm" shape="pill" onClick={() => jobFormRef.current?.openNew()}>
							<Plus size={14} aria-hidden="true" />
							<span>{t("jobs.newJob")}</span>
						</Button>
					</div>
					<WorkbenchPageTopBarFade />
				</div>

				{activeError ? (
					<div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--inno-danger-border)] bg-[var(--inno-danger-bg)] px-4 py-2.5 text-xs text-[var(--inno-danger)]">
						<span className="min-w-0 truncate">{activeError}</span>
						<Button variant="secondary" size="xs" shape="pill" onClick={handleRefreshAll}>
							{t("common.retry", "重试")}
						</Button>
					</div>
				) : null}

				<TabPanel ref={tabRef} id="jobs-tab-panel" labelledBy={`jobs-tab-${tab}`}>
					{tab === "jobs" ? (
						<div className="flex flex-col gap-5">
							<CheckInCard
								onStatusChange={setCheckInStatus}
								refreshSignal={refreshSignal}
								jobs={state.jobs}
								runs={runs}
								onOpenRun={setSelectedRun}
							/>

							<div className="flex flex-col gap-2">
								<div className="flex flex-wrap items-center justify-between gap-2">
									<div className="flex flex-wrap items-center gap-1">
										{JOB_FILTER_OPTIONS.map((opt) => {
											const active = jobFilter === opt.value;
											return (
												<Button
													key={opt.value}
													variant="ghost"
													size="xs"
													shape="pill"
													aria-pressed={active}
													className={`gap-1.5 px-3 ${filterPillClass(active)}`}
													onClick={() => setJobFilter(opt.value)}
												>
													<span>{opt.label}</span>
													<span className="tabular-nums opacity-80">{opt.count}</span>
												</Button>
											);
										})}
									</div>

									<Button
										variant="ghost"
										size="xs"
										shape="pill"
										onClick={() => setSortMode((prev) => (prev === "time" ? "name" : "time"))}
										className="gap-1.5 text-xs text-[var(--inno-text-subtle)] enabled:hover:text-[var(--inno-text)]"
									>
										<ArrowUpDown size={13} aria-hidden="true" />
										<span>
											{sortMode === "time"
												? t("jobs.sort.byTime", "按执行时间")
												: t("jobs.sort.byName", "按名称")}
										</span>
									</Button>
								</div>

								{state.isLoading && state.jobs.length === 0 ? (
									<div className="overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)]">
										<JobsListSkeleton />
									</div>
								) : enrichedJobs.length === 0 ? (
									<div className="flex flex-col items-center justify-center gap-3 py-16 text-center text-[var(--inno-text-muted)]">
										<CalendarClock size={34} strokeWidth={1.3} className="text-[var(--inno-text-subtle)]" aria-hidden="true" />
										<p className="text-sm">
											{state.jobs.length === 0
												? t("jobs.empty")
												: t("jobs.emptyFiltered", "没有符合条件的定时任务")}
										</p>
										{state.jobs.length === 0 ? (
											<Button variant="primary" size="sm" shape="pill" onClick={() => jobFormRef.current?.openNew()}>
												<Plus size={14} aria-hidden="true" />
												<span>{t("jobs.form.createTask", "创建任务")}</span>
											</Button>
										) : (
											<Button
												variant="link"
												size="xs"
												onClick={() => {
													setQuery("");
													setJobFilter("all");
												}}
											>
												{t("jobs.actions.clearFilters", "清空筛选")}
											</Button>
										)}
									</div>
								) : (
									<div>
										{enrichedJobs.map((item, idx) => {
											const prev = idx > 0 ? enrichedJobs[idx - 1] : null;
											const currentGroup = sortMode === "name" && item.anchor.groupKey !== "paused" && item.anchor.groupKey !== "ended"
												? "enabled"
												: item.anchor.groupKey;
											const prevGroup = prev
												? (sortMode === "name" && prev.anchor.groupKey !== "paused" && prev.anchor.groupKey !== "ended"
													? "enabled"
													: prev.anchor.groupKey)
												: null;
											const showHeading = currentGroup !== prevGroup;
											const heading = showHeading
												? formatGroupHeading(item.anchor.groupKey, item.anchor.groupDateKey)
												: null;
											const workspaceLabel = item.job.workspaceId ? workspaceNameById.get(item.job.workspaceId) : undefined;
											const workspaceMissing = Boolean(item.job.workspaceId) && workspacesHasLoaded && !workspaceLabel;
											const displayStatus = resolveDisplayStatus(item.job, item.todayPlanJob, item.actionableOccurrence);

											return (
												<div key={item.job.id}>
													{heading ? (
														<h3 className="mt-4 flex items-baseline gap-2 px-2 pb-1 text-sm font-semibold text-[var(--inno-text)] @[620px]/jobs:px-3">
															<span>{heading.title}</span>
															{heading.subtitle ? (
																<span className="text-xs font-normal text-[var(--inno-text-subtle)]">{heading.subtitle}</span>
															) : null}
														</h3>
													) : null}
													<JobListItem
														job={item.job}
														displayTime={item.anchor.timeLabel}
														humanSchedule={formatHumanSchedule(item.job)}
														workspaceLabel={workspaceLabel}
														workspaceMissing={workspaceMissing}
														todayPlanJob={item.todayPlanJob}
														actionableOccurrence={item.actionableOccurrence}
														displayStatus={displayStatus}
														isRunning={state.runningJobId === item.job.id}
														canStop={state.runningJobId === item.job.id && jobStreaming}
														isSkipping={skippingJobId === item.job.id}
														onOpenDetail={handleOpenDetail}
														onRun={handleRunItem}
														onStop={handleStopJobStream}
														onSkip={handleSkipItem}
														onEdit={handleEditItem}
														onViewHistory={handleViewJobHistory}
														onToggle={handleToggleItem}
														onDelete={handleDeleteItem}
													/>
												</div>
											);
										})}
									</div>
								)}
							</div>
						</div>
					) : (
						<div className="flex flex-col gap-3">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<div className="flex flex-wrap items-center gap-1">
									{HISTORY_FILTER_OPTIONS.map((opt) => {
										const active = historyFilter === opt.value;
										return (
											<Button
												key={opt.value}
												variant="ghost"
												size="xs"
												shape="pill"
												aria-pressed={active}
												className={`px-3 ${filterPillClass(active)}`}
												onClick={() => setHistoryFilter(opt.value)}
											>
												{opt.label}
											</Button>
										);
									})}
								</div>

								{historyJobFilter ? (
									<Button
										variant="secondary"
										size="xs"
										shape="pill"
										onClick={() => setHistoryJobFilter(null)}
										className="gap-1.5 text-xs"
									>
										<span>{t("jobs.runs.filteredByJob", "任务：{{name}}", { name: historyJobFilter.name })}</span>
										<X size={12} aria-hidden="true" />
									</Button>
								) : null}
							</div>

							<JobRunHistoryList
								runs={filteredRuns}
								jobs={state.jobs}
								isLoading={isLoadingRuns}
								onSelectRun={setSelectedRun}
								onClearFilters={query || historyFilter !== "all" || historyJobFilter
									? () => {
										setQuery("");
										setHistoryFilter("all");
										setHistoryJobFilter(null);
									}
									: undefined}
							/>
						</div>
					)}
				</TabPanel>

				<JobDetailDialog
					job={detailJob}
					humanSchedule={detailJob ? formatHumanSchedule(detailJob) : ""}
					workspaceLabel={detailJob?.workspaceId ? workspaceNameById.get(detailJob.workspaceId) : undefined}
					workspaceMissing={Boolean(detailJob?.workspaceId && workspacesHasLoaded && !workspaceNameById.get(detailJob.workspaceId))}
					actionableOccurrence={detailJob
						? planByJobId.get(detailJob.id)?.occurrences.find((occ) => occ.status === "pending" || occ.status === "error")
						: undefined}
					isRunning={Boolean(detailJob && state.runningJobId === detailJob.id)}
					isSkipping={Boolean(detailJob && skippingJobId === detailJob.id)}
					onClose={() => setDetailJobId(null)}
					onToggle={(target, enabled) => void useJobsStore.getState().update(target.id, { enabled })}
					onEdit={(target) => {
						setDetailJobId(null);
						jobFormRef.current?.openEdit(target);
					}}
					onRun={handleRunItem}
					onSkip={handleSkipItem}
					onViewHistory={handleViewJobHistory}
				/>

				<JobRunDetailDialog
					run={selectedRun}
					job={selectedRun ? jobById.get(selectedRun.jobId) : undefined}
					onRetry={handleRunItem}
					onClose={() => setSelectedRun(null)}
				/>

				<JobFormDialogHost ref={jobFormRef} />
			</div>
		</div>
	);
}
