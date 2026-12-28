import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, RefreshCw, Search, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useJobsStore } from "../stores/jobs-store.js";
import { useWorkspacesStore } from "../stores/workspaces-store.js";
import { listJobRuns, runJob } from "../api/jobs.js";
import { requiresCheckIn, type JobRunRecord, type ScheduledJob } from "../types/jobs.js";
import type { CheckInStatus } from "../../../src/shared/checkin-contract.js";
import {
	Button,
	IconButton,
	Input,
	JobsListSkeleton,
	promptConfirm,
	pushNotice,
	TabPanel,
	WORKBENCH_PAGE_ACTIONS_CLASS,
	WORKBENCH_PAGE_CONTAINER_CLASS,
	WORKBENCH_PAGE_SCROLL_CLASS,
	WORKBENCH_PAGE_SEARCH_CLASS,
	WORKBENCH_PAGE_TOPBAR_CLASS,
	workbenchPageTabClass,
	WorkbenchPageTabCount,
} from "./ui/index.js";
import { CheckInCard } from "./jobs/CheckInCard.js";
import { JobListItem } from "./jobs/JobListItem.js";
import { JobRunHistoryList } from "./jobs/JobRunHistoryList.js";
import { JobFormDialog } from "./jobs/JobFormDialog.js";
import { localJobDate, useJobFormDialog, useJobScheduleI18n } from "./jobs/useJobFormDialog.js";
import { runJobInConversation } from "./jobs/runJobInConversation.js";
import { refreshInAppReminders } from "./chat/ScheduledRunBanner.js";
import {
	cronToSchedule,
	humanizeCron,
	humanizeSchedule,
} from "../utils/schedule.js";

type JobsTab = "jobs" | "history";
type JobFilter = "all" | "learning" | "reminder" | "paused";

const FILTER_OPTIONS: Array<{ value: JobFilter; label: string }> = [
	{ value: "all", label: "全部" },
	{ value: "learning", label: "学习打卡" },
	{ value: "reminder", label: "提醒推送" },
	{ value: "paused", label: "已暂停" },
];

export function JobsPanel() {
	const { t } = useTranslation();
	const [tab, setTab] = useState<JobsTab>("jobs");
	const [filter, setFilter] = useState<JobFilter>("all");
	const [searchOpen, setSearchOpen] = useState(false);
	const [query, setQuery] = useState("");
	const searchInputRef = useRef<HTMLInputElement>(null);

	const jobForm = useJobFormDialog();
	const humanI18n = useJobScheduleI18n();

	const [checkInStatus, setCheckInStatus] = useState<CheckInStatus | null>(null);
	const [runs, setRuns] = useState<JobRunRecord[]>([]);
	const [isLoadingRuns, setIsLoadingRuns] = useState(false);
	const [refreshSignal, setRefreshSignal] = useState(0);

	const state = useJobsStore(
		useShallow((s) => ({
			jobs: s.jobs,
			isLoading: s.isLoading,
			runningJobId: s.runningJobId,
		})),
	);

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
		} catch {
			// Keep previous runs on transient errors.
		} finally {
			setIsLoadingRuns(false);
		}
	}, []);

	useEffect(() => {
		void useJobsStore.getState().load();
		if (!useWorkspacesStore.getState().hasLoaded) void useWorkspacesStore.getState().load();
		void loadRuns();
	}, [loadRuns]);

	useEffect(() => {
		if (searchOpen) searchInputRef.current?.focus();
	}, [searchOpen]);

	async function handleRunJob(job: ScheduledJob): Promise<void> {
		if (!requiresCheckIn(job.taskType)) {
			try {
				const result = await runJob(job.id);
				void useJobsStore.getState().load();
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
	}

	async function handleDeleteJob(job: ScheduledJob): Promise<void> {
		const confirmed = await promptConfirm({
			message: `确定删除定时任务「${job.name}」吗？删除后将不再按计划触发。`,
			confirmLabel: t("jobs.actions.delete"),
			danger: true,
		});
		if (!confirmed) return;
		await useJobsStore.getState().remove(job.id);
	}

	function handleRefreshAll() {
		void useJobsStore.getState().load();
		void loadRuns();
		setRefreshSignal((n) => n + 1);
	}

	const filteredJobs = useMemo(() => {
		const q = query.trim().toLowerCase();
		return state.jobs.filter((job) => {
			if (filter === "learning" && !requiresCheckIn(job.taskType)) return false;
			if (filter === "reminder" && requiresCheckIn(job.taskType)) return false;
			if (filter === "paused" && job.enabled) return false;
			if (q && !job.name.toLowerCase().includes(q)) return false;
			return true;
		});
	}, [filter, query, state.jobs]);

	const filteredRuns = useMemo(() => {
		const q = query.trim().toLowerCase();
		if (!q) return runs;
		return runs.filter((run) => run.jobName.toLowerCase().includes(q));
	}, [query, runs]);

	return (
		<div className={WORKBENCH_PAGE_SCROLL_CLASS}>
			<div className={WORKBENCH_PAGE_CONTAINER_CLASS}>
				{/* 顶部栏：对齐 SkillsPanel 极简 Tab + 右侧刷新/搜索/新建 */}
				<div className={WORKBENCH_PAGE_TOPBAR_CLASS}>
					<div role="tablist" aria-label={t("jobs.title")} className="flex items-center gap-6">
						<button
							id="jobs-tab-jobs"
							type="button"
							role="tab"
							aria-selected={tab === "jobs"}
							aria-controls="jobs-tab-panel"
							onClick={() => setTab("jobs")}
							className={workbenchPageTabClass(tab === "jobs")}
						>
							<span>任务安排</span>
							<WorkbenchPageTabCount count={state.jobs.length} />
						</button>
						<button
							id="jobs-tab-history"
							type="button"
							role="tab"
							aria-selected={tab === "history"}
							aria-controls="jobs-tab-panel"
							onClick={() => {
								setTab("history");
								void loadRuns();
							}}
							className={workbenchPageTabClass(tab === "history")}
						>
							<span>执行记录</span>
							<WorkbenchPageTabCount count={runs.length} />
						</button>
					</div>

					<div className={WORKBENCH_PAGE_ACTIONS_CLASS}>
						<IconButton
							size="sm"
							shape="pill"
							aria-label={t("preview.refresh", "刷新")}
							title={t("preview.refresh", "刷新")}
							onClick={handleRefreshAll}
						>
							<RefreshCw size={15} />
						</IconButton>

						<div className="flex items-center">
							{searchOpen ? (
								<div className={WORKBENCH_PAGE_SEARCH_CLASS}>
									<Search size={13} aria-hidden="true" className="shrink-0 text-[var(--inno-text-subtle)]" />
									<Input
										ref={searchInputRef}
										variant="bare"
										type="text"
										value={query}
										onChange={(e) => setQuery(e.target.value)}
										placeholder={t("jobs.searchPlaceholder", "搜索定时任务…")}
										aria-label={t("jobs.searchLabel", "搜索定时任务")}
										className="min-w-0 flex-1 text-xs"
									/>
									{query ? (
										<IconButton
											size="compact"
											shape="pill"
											aria-label={t("common.clear", "清除")}
											title={t("common.clear", "清除")}
											onClick={() => setQuery("")}
										>
											<X size={12} />
										</IconButton>
									) : null}
								</div>
							) : null}
							<IconButton
								size="sm"
								shape="pill"
								aria-label={t("jobs.searchLabel", "搜索定时任务")}
								title={t("jobs.searchLabel", "搜索定时任务")}
								onClick={() => {
									if (searchOpen && !query) setSearchOpen(false);
									else setSearchOpen(true);
								}}
							>
								<Search size={15} />
							</IconButton>
						</div>

						<Button variant="primary" size="sm" shape="pill" onClick={() => jobForm.openNew()}>
							<Plus size={14} />
							<span>{t("jobs.newJob")}</span>
						</Button>
					</div>
				</div>

				{/* 学习打卡热力图 + 当日纵向清单 */}
				<CheckInCard onStatusChange={setCheckInStatus} refreshSignal={refreshSignal} />

				{/* Tab 内容区 */}
				<TabPanel id="jobs-tab-panel" labelledBy={`jobs-tab-${tab}`}>
					{tab === "jobs" ? (
						<div className="flex flex-col gap-3">
							<div className="flex flex-wrap items-center gap-1">
								{FILTER_OPTIONS.map((opt) => {
									const active = filter === opt.value;
									return (
										<Button
											key={opt.value}
											variant={active ? "secondary" : "ghost"}
											size="xs"
											shape="pill"
											aria-pressed={active}
											className={active ? "text-[var(--inno-text)]" : "text-[var(--inno-text-subtle)] hover:text-[var(--inno-text)]"}
											onClick={() => setFilter(opt.value)}
										>
											{opt.label}
										</Button>
									);
								})}
							</div>

							<div className="divide-y divide-[var(--inno-border)] overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)]">
								{state.isLoading && state.jobs.length === 0 ? (
									<JobsListSkeleton />
								) : filteredJobs.length === 0 ? (
									<div className="py-12 text-center text-xs text-[var(--inno-text-subtle)]">
										{state.jobs.length === 0 ? t("jobs.empty") : "没有符合条件的定时任务"}
									</div>
								) : (
									filteredJobs.map((job) => {
										const humanSchedule = job.runAt
											? humanizeSchedule({ ...cronToSchedule(job.cron), date: localJobDate(job.runAt, job.timezone) }, humanI18n)
											: humanizeCron(job.cron, humanI18n);
										const todayPlanJob = requiresCheckIn(job.taskType)
											? checkInStatus?.jobs.find((entry) => entry.jobId === job.id)
											: undefined;
										const workspaceLabel = job.workspaceId ? workspaceNameById.get(job.workspaceId) : undefined;
										const workspaceMissing = Boolean(job.workspaceId) && workspacesHasLoaded && !workspaceLabel;
										return (
											<JobListItem
												key={job.id}
												job={job}
												humanSchedule={humanSchedule}
												workspaceLabel={workspaceLabel}
												workspaceMissing={workspaceMissing}
												todayPlanJob={todayPlanJob}
												isRunning={state.runningJobId === job.id}
												onRun={(target) => void handleRunJob(target)}
												onEdit={jobForm.openEdit}
												onToggle={(target, enabled) => void useJobsStore.getState().update(target.id, { enabled })}
												onDelete={(target) => void handleDeleteJob(target)}
											/>
										);
									})
								)}
							</div>
						</div>
					) : (
						<JobRunHistoryList runs={filteredRuns} isLoading={isLoadingRuns} />
					)}
				</TabPanel>

				<JobFormDialog {...jobForm.dialogProps} />
			</div>
		</div>
	);
}
