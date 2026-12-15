import { Check, Circle, CircleAlert, SkipForward } from "lucide-react";
import type { CheckInHistoryDay, CheckInOccurrence, CheckInStatus } from "../../../../src/shared/checkin-contract.js";
import { Button } from "../ui/index.js";
import { Spinner } from "../ui/Spinner.js";
import { CheckInProgressRing } from "./CheckInProgressRing.js";

interface CheckInDayDetailProps {
	selectedDate: string;
	today: string;
	timezone: string;
	todayStatus: CheckInStatus | null;
	historyDay?: CheckInHistoryDay;
	runningOccurrenceId: string | null;
	skippingOccurrenceId?: string | null;
	onRunOccurrence: (occurrence: CheckInOccurrence) => void;
	onSkipOccurrence?: (occurrence: CheckInOccurrence) => void;
}

function formatTime(iso: string, timezone: string): string {
	try {
		return new Date(iso).toLocaleTimeString("zh-CN", {
			timeZone: timezone,
			hour: "2-digit",
			minute: "2-digit",
			hour12: false,
		});
	} catch {
		return iso;
	}
}

function StatusIcon({ status }: { status: CheckInOccurrence["status"] }) {
	if (status === "success") return <Check size={14} className="shrink-0 text-[var(--inno-success)]" />;
	if (status === "error") return <CircleAlert size={14} className="shrink-0 text-[var(--inno-danger)]" />;
	if (status === "skipped") return <SkipForward size={14} className="shrink-0 text-[var(--inno-text-subtle)]" />;
	return <Circle size={14} className="shrink-0 text-[var(--inno-text-subtle)]" />;
}

export function CheckInDayDetail({
	selectedDate,
	today,
	timezone,
	todayStatus,
	historyDay,
	runningOccurrenceId,
	skippingOccurrenceId,
	onRunOccurrence,
	onSkipOccurrence,
}: CheckInDayDetailProps) {
	const isToday = selectedDate === today;

	if (isToday && todayStatus) {
		const occurrences = todayStatus.jobs.flatMap((job) => job.occurrences);
		const completed = todayStatus.dayStatus === "completed";
		const summaryText = todayStatus.dayStatus === "no_tasks"
			? ""
			: completed
				? "已完成今日打卡"
				: "进行中";

		return (
			<div className="mt-4 border-t border-[var(--inno-border)] pt-4">
				<div className="mb-2.5 flex items-center justify-between gap-3">
					<div className="flex items-center gap-2 text-xs">
						<span className="text-sm font-semibold text-[var(--inno-text)]">{selectedDate}（今天）</span>
						{summaryText ? (
							<span className={completed ? "text-[var(--inno-success)]" : "text-[var(--inno-text-subtle)]"}>
								{summaryText}
							</span>
						) : null}
					</div>
					{todayStatus.dayStatus !== "no_tasks" ? (
						<CheckInProgressRing
							done={todayStatus.completedCount}
							total={todayStatus.requiredCount}
							completed={completed}
						/>
					) : null}
				</div>

				{occurrences.length === 0 ? (
					<div className="py-1 text-xs text-[var(--inno-text-subtle)]">今日暂无必做学习任务，可点击右上角「新建」添加学习计划。</div>
				) : (
					<div className="flex flex-col gap-1">
						{occurrences.map((occ) => {
							const isRunning = runningOccurrenceId === occ.occurrenceId;
							const isSkipping = skippingOccurrenceId === occ.occurrenceId;
							const isBusy = Boolean(runningOccurrenceId || skippingOccurrenceId);
							const canRun = occ.status === "pending" || occ.status === "error";
							return (
								<div
									key={occ.occurrenceId}
									className="flex flex-col gap-1 rounded-lg bg-[var(--inno-surface-muted)] px-2.5 py-2 text-xs"
								>
									<div className="flex items-center justify-between gap-3">
										<div className="flex min-w-0 items-center gap-2.5">
											<StatusIcon status={occ.status} />
											<span className="shrink-0 font-mono tabular-nums text-[var(--inno-text-subtle)]">
												{formatTime(occ.scheduledAt, timezone)}
											</span>
											<span className="truncate font-medium text-[var(--inno-text)]">{occ.jobName}</span>
										</div>

										<div className="flex shrink-0 items-center gap-2">
											{occ.status === "success" ? (
												<span className="text-[var(--inno-success)]">已完成</span>
											) : occ.status === "skipped" ? (
												<span className="text-[var(--inno-text-subtle)]">已跳过</span>
											) : (
												<>
													<span className={occ.status === "error" ? "text-[var(--inno-danger)]" : "text-[var(--inno-text-subtle)]"}>
														{occ.status === "error" ? "执行失败" : "待执行"}
													</span>
													{canRun ? (
														<>
															{onSkipOccurrence ? (
																<Button
																	variant="ghost"
																	size="compact"
																	shape="pill"
																	disabled={isBusy}
																	onClick={() => onSkipOccurrence(occ)}
																	className="h-6 whitespace-nowrap px-2 text-xs"
																>
																	{isSkipping ? <Spinner size={12} /> : null}
																	<span>跳过</span>
																</Button>
															) : null}
															<Button
																variant="secondary"
																size="compact"
																shape="pill"
																disabled={isBusy}
																onClick={() => onRunOccurrence(occ)}
																className="h-6 whitespace-nowrap px-2 text-xs"
															>
																{isRunning ? <Spinner size={12} /> : null}
																<span>{isRunning ? "运行中" : occ.status === "error" ? "重试" : "立即执行"}</span>
															</Button>
														</>
													) : null}
												</>
											)}
										</div>
									</div>
									{occ.status === "error" && occ.error ? (
										<div className="pl-6 text-xs text-[var(--inno-danger)]">{occ.error}</div>
									) : null}
								</div>
							);
						})}
					</div>
				)}
			</div>
		);
	}

	const count = historyDay?.completedCount ?? 0;
	const total = historyDay?.totalCount ?? 0;
	const checkedIn = Boolean(historyDay?.checkedIn);

	return (
		<div className="mt-4 border-t border-[var(--inno-border)] pt-4">
			<div className="mb-2.5 flex items-center justify-between gap-3">
				<div className="flex items-center gap-2 text-xs">
					<span className="text-sm font-semibold text-[var(--inno-text)]">{selectedDate}</span>
					<span className={checkedIn ? "text-[var(--inno-success)]" : "text-[var(--inno-text-subtle)]"}>
						{checkedIn ? "已完成打卡" : count > 0 ? "部分完成" : "未打卡"}
					</span>
				</div>
				{total > 0 ? <CheckInProgressRing done={count} total={total} completed={checkedIn} /> : null}
			</div>

			{!historyDay || historyDay.items.length === 0 ? (
				<div className="py-1 text-xs text-[var(--inno-text-subtle)]">
					{checkedIn ? "当日已完成学习打卡" : "当日无学习任务执行记录"}
				</div>
			) : (
				<div className="flex flex-col gap-1">
					{historyDay.items.map((item) => (
						<div
							key={item.occurrenceId}
							className="flex items-center justify-between gap-3 rounded-lg bg-[var(--inno-surface-muted)] px-2.5 py-2 text-xs"
						>
							<div className="flex min-w-0 items-center gap-2.5">
								<StatusIcon status={item.status} />
								<span className="shrink-0 font-mono tabular-nums text-[var(--inno-text-subtle)]">
									{formatTime(item.scheduledAt, timezone)}
								</span>
								<span className="truncate font-medium text-[var(--inno-text)]">{item.jobName}</span>
							</div>
							<span
								className={
									item.status === "success"
										? "text-[var(--inno-success)]"
										: item.status === "error"
											? "text-[var(--inno-danger)]"
											: "text-[var(--inno-text-subtle)]"
								}
							>
								{item.status === "success"
									? "已完成"
									: item.status === "error"
										? "执行失败"
										: item.status === "skipped"
											? "已跳过"
											: "待执行"}
							</span>
						</div>
					))}
				</div>
			)}
		</div>
	);
}
