import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { CheckInHistoryDay } from "../../../../src/shared/checkin-contract.js";
import { Tooltip } from "../ui/index.js";

export type CheckInRange = "7d" | "30d" | "1y";
export type CheckInFilterMode = "all" | "checkin";

interface CheckInHeatmapProps {
	today: string;
	range: CheckInRange;
	mode: CheckInFilterMode;
	selectedDate: string;
	historyByDate: Map<string, CheckInHistoryDay>;
	onSelectDate: (date: string) => void;
}

interface GridCell {
	key: string;
	date: Date;
	isFuture: boolean;
	day?: CheckInHistoryDay;
	level: 0 | 1 | 2 | 3 | 4;
}

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

function parseDateKey(key: string): Date {
	const [y, m, d] = key.split("-").map(Number);
	return new Date(y, (m || 1) - 1, d || 1);
}

function formatDateKey(date: Date): string {
	const y = date.getFullYear();
	const m = String(date.getMonth() + 1).padStart(2, "0");
	const d = String(date.getDate()).padStart(2, "0");
	return `${y}-${m}-${d}`;
}

function computeLevel(day: CheckInHistoryDay | undefined, mode: CheckInFilterMode): 0 | 1 | 2 | 3 | 4 {
	if (!day) return 0;
	if (mode === "checkin" && !day.checkedIn) return 0;
	const count = day.completedCount;
	if (count <= 0) return 0;
	if (day.checkedIn && count >= 3) return 4;
	if (day.checkedIn && count >= 2) return 3;
	if (count >= 2) return 2;
	return 1;
}

function formatCellTooltip(cell: GridCell, today: string): { label: string; description: string } {
	const isToday = cell.key === today;
	const label = isToday ? `${cell.key}（今天）` : cell.key;
	const count = cell.day?.completedCount ?? 0;
	const total = cell.day?.totalCount ?? 0;
	const checkedIn = Boolean(cell.day?.checkedIn);
	if (checkedIn) {
		return {
			label,
			description: total > 0 ? `已打卡 · 完成 ${count}/${total} 项` : "已打卡",
		};
	}
	if (isToday) {
		return {
			label,
			description: total > 0 ? `进行中 · 已完成 ${count}/${total} 项` : "今日暂无必做学习任务",
		};
	}
	if (count > 0) {
		return {
			label,
			description: total > 0 ? `部分完成 · ${count}/${total} 项` : `已完成 ${count} 次执行`,
		};
	}
	return { label, description: "未打卡" };
}

function cellLevelStyle(level: 0 | 1 | 2 | 3 | 4): string {
	switch (level) {
		case 0:
			return "bg-[var(--inno-surface-muted)]";
		case 1:
			return "bg-[color-mix(in_srgb,var(--inno-accent)_22%,var(--inno-surface-muted))]";
		case 2:
			return "bg-[color-mix(in_srgb,var(--inno-accent)_45%,var(--inno-surface-muted))]";
		case 3:
			return "bg-[color-mix(in_srgb,var(--inno-accent)_72%,var(--inno-surface-muted))]";
		case 4:
			return "bg-[var(--inno-accent)]";
	}
}

export function CheckInHeatmap({
	today,
	range,
	mode,
	selectedDate,
	historyByDate,
	onSelectDate,
}: CheckInHeatmapProps) {
	const { t } = useTranslation();
	const todayDate = useMemo(() => parseDateKey(today), [today]);

	const yearWeeks = useMemo(() => {
		// Anchor the right edge to the Sunday of the current week so `today` is
		// always inside the final column instead of being clipped off when the
		// week starts mid-window.
		const todayWeekdayOffset = (todayDate.getDay() + 6) % 7; // Mon=0 .. Sun=6
		const currentWeekMonday = new Date(todayDate);
		currentWeekMonday.setDate(todayDate.getDate() - todayWeekdayOffset);
		const gridStart = new Date(currentWeekMonday);
		gridStart.setDate(currentWeekMonday.getDate() - 51 * 7);

		const weeks: GridCell[][] = [];
		for (let w = 0; w < 52; w++) {
			const col: GridCell[] = [];
			for (let d = 0; d < 7; d++) {
				const cur = new Date(gridStart);
				cur.setDate(gridStart.getDate() + w * 7 + d);
				const key = formatDateKey(cur);
				const isFuture = key > today;
				const day = historyByDate.get(key);
				col.push({
					key,
					date: cur,
					isFuture,
					day,
					level: isFuture ? 0 : computeLevel(day, mode),
				});
			}
			weeks.push(col);
		}
		return weeks;
	}, [historyByDate, mode, today, todayDate]);

	const monthCells = useMemo(() => {
		const start30 = new Date(todayDate);
		start30.setDate(todayDate.getDate() - 29);
		const padBefore = (start30.getDay() + 6) % 7;
		const cells: (GridCell | null)[] = Array.from({ length: padBefore }, () => null);
		for (let i = 0; i < 30; i++) {
			const cur = new Date(start30);
			cur.setDate(start30.getDate() + i);
			const key = formatDateKey(cur);
			const day = historyByDate.get(key);
			cells.push({
				key,
				date: cur,
				isFuture: false,
				day,
				level: computeLevel(day, mode),
			});
		}
		return cells;
	}, [historyByDate, mode, today, todayDate]);

	const weekCells = useMemo(() => {
		const cells: GridCell[] = [];
		for (let i = 6; i >= 0; i--) {
			const cur = new Date(todayDate);
			cur.setDate(todayDate.getDate() - i);
			const key = formatDateKey(cur);
			const day = historyByDate.get(key);
			cells.push({
				key,
				date: cur,
				isFuture: false,
				day,
				level: computeLevel(day, mode),
			});
		}
		return cells;
	}, [historyByDate, mode, today, todayDate]);

	if (range === "7d") {
		return (
			<div className="grid grid-cols-7 gap-2">
				{weekCells.map((cell) => {
					const isSelected = cell.key === selectedDate;
					const isToday = cell.key === today;
					const count = cell.day?.completedCount ?? 0;
					const total = cell.day?.totalCount ?? 0;
					const checkedIn = Boolean(cell.day?.checkedIn);
					const statusLabel = isToday
						? checkedIn ? "已打卡" : total === 0 ? "无任务" : "进行中"
						: checkedIn ? "已打卡" : count > 0 ? "部分完成" : "未打卡";

					return (
						<button
							key={cell.key}
							type="button"
							onClick={() => onSelectDate(cell.key)}
							className={`flex cursor-pointer flex-col justify-between gap-3 rounded-lg border p-3 text-left transition-colors ${
								isSelected
									? "border-[var(--inno-accent)] bg-[var(--inno-surface-muted)]"
									: "border-[var(--inno-border)] bg-[var(--inno-surface)] hover:bg-[var(--inno-surface-raised)]"
							}`}
						>
							<div className="flex w-full items-center justify-between">
								<span className="text-xs font-medium text-[var(--inno-text)]">
									{isToday ? "今天" : t(`jobs.weekdays.${cell.date.getDay()}`)}
								</span>
								<span className={`h-2.5 w-2.5 rounded-[3px] ${cellLevelStyle(cell.level)}`} />
							</div>
							<div>
								<div className="text-xs tabular-nums text-[var(--inno-text-subtle)]">
									{cell.date.getMonth() + 1}/{cell.date.getDate()}
								</div>
								<div className={`mt-0.5 text-xs font-medium ${checkedIn ? "text-[var(--inno-success)]" : "text-[var(--inno-text-muted)]"}`}>
									{statusLabel} · {count}次
								</div>
							</div>
						</button>
					);
				})}
			</div>
		);
	}

	if (range === "30d") {
		return (
			<div>
				<div className="mb-1.5 grid grid-cols-7 gap-1.5 text-center text-xs text-[var(--inno-text-subtle)] select-none">
					{WEEKDAY_ORDER.map((day) => (
						<span key={day}>{t(`jobs.weekdays.${day}`)}</span>
					))}
				</div>
				<div className="grid grid-cols-7 gap-1.5">
					{monthCells.map((cell, idx) => {
						if (!cell) return <div key={`pad-${idx}`} className="h-10 rounded-lg" />;
						const isSelected = cell.key === selectedDate;
						const isToday = cell.key === today;
						const count = cell.day?.completedCount ?? 0;
						const onDarkFill = cell.level >= 3;

						const tip = formatCellTooltip(cell, today);
						return (
							<Tooltip key={cell.key} label={tip.label} description={tip.description} side="top">
								<button
									type="button"
									onClick={() => onSelectDate(cell.key)}
									className={`flex h-10 cursor-pointer items-center justify-between rounded-lg px-2 text-xs transition-colors ${cellLevelStyle(cell.level)} ${
										isSelected ? "ring-1.5 ring-[var(--inno-accent)] ring-offset-1 ring-offset-[var(--inno-surface)]" : ""
									} ${onDarkFill ? "text-[var(--inno-primary-fg)]" : "text-[var(--inno-text)]"}`}
								>
									<span className="font-medium tabular-nums">
										{isToday ? "今天" : `${cell.date.getMonth() + 1}/${cell.date.getDate()}`}
									</span>
									{count > 0 ? <span className="tabular-nums opacity-85">{count}次</span> : null}
								</button>
							</Tooltip>
						);
					})}
				</div>
			</div>
		);
	}

	let lastMonth = -1;
	let lastLabelIdx = -3;
	const yearGridStyle = { gridTemplateColumns: "repeat(52, minmax(11px, 1fr))" } as const;
	return (
		<div className="overflow-x-auto pb-1">
			<div className="flex min-w-[700px] w-full flex-col gap-2">
				<div className="grid w-full gap-[3px]" style={yearGridStyle}>
					{yearWeeks.map((col, wIdx) => (
						<div key={wIdx} className="flex flex-col gap-[3px]">
							{col.map((cell) => {
								const isSelected = cell.key === selectedDate;
								if (cell.isFuture) {
									return (
										<button
											key={cell.key}
											type="button"
											disabled
											aria-label={cell.key}
											className={`aspect-square w-full rounded-[3px] transition-opacity ${cellLevelStyle(cell.level)} cursor-default opacity-35`}
										/>
									);
								}
								const tip = formatCellTooltip(cell, today);
								return (
									<Tooltip key={cell.key} label={tip.label} description={tip.description} side="top">
										<button
											type="button"
											aria-label={`${tip.label} ${tip.description}`}
											onClick={() => onSelectDate(cell.key)}
											className={`aspect-square w-full rounded-[3px] transition-opacity ${cellLevelStyle(cell.level)} cursor-pointer hover:ring-1 hover:ring-[var(--inno-text-subtle)] ${
												isSelected ? "ring-1.5 ring-[var(--inno-accent)] ring-offset-1 ring-offset-[var(--inno-surface)]" : ""
											}`}
										/>
									</Tooltip>
								);
							})}
						</div>
					))}
				</div>

				<div className="flex items-center justify-between gap-4">
					<div className="grid flex-1 gap-[3px] text-xs text-[var(--inno-text-subtle)] select-none" style={yearGridStyle}>
						{yearWeeks.map((col, wIdx) => {
							const m = col[0].date.getMonth();
							const isMonthStart = m !== lastMonth;
							if (isMonthStart) lastMonth = m;
							// Skip a leading partial month label when the next month begins within
							// 3 columns so wide labels like "12月" cannot overlap the adjacent "1月".
							const crowdedLeadingMonth = wIdx === 0 && (
								yearWeeks[1]?.[0].date.getMonth() !== m || yearWeeks[2]?.[0].date.getMonth() !== m
							);
							const show = isMonthStart && !crowdedLeadingMonth && wIdx < 50 && wIdx - lastLabelIdx >= 3;
							if (show) lastLabelIdx = wIdx;
							return (
								<div key={wIdx} className="overflow-visible whitespace-nowrap">
									{show ? `${m + 1}月` : ""}
								</div>
							);
						})}
					</div>

					<div className="hidden shrink-0 items-center gap-1 text-xs text-[var(--inno-text-subtle)] sm:flex">
						<span>少</span>
						{([0, 1, 2, 3, 4] as const).map((lv) => (
							<span key={lv} className={`inline-block h-2.5 w-2.5 rounded-[2px] ${cellLevelStyle(lv)}`} />
						))}
						<span>多</span>
					</div>
				</div>
			</div>
		</div>
	);
}
