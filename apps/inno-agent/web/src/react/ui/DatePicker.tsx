import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Calendar, ChevronLeft, ChevronRight } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "./Popover.js";
import { IconButton } from "./Button.js";

function pad2(n: number): string {
	return String(n).padStart(2, "0");
}

function parseIsoDate(value: string): { year: number; month: number; day: number } | null {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
	if (!match) return null;
	const year = Number(match[1]);
	const month = Number(match[2]) - 1;
	const day = Number(match[3]);
	if (!Number.isFinite(year) || month < 0 || month > 11 || day < 1 || day > 31) return null;
	return { year, month, day };
}

function toIsoDate(year: number, month: number, day: number): string {
	return `${year}-${pad2(month + 1)}-${pad2(day)}`;
}

export interface DatePickerProps {
	value: string;
	onChange: (nextIsoDate: string) => void;
	ariaLabel?: string;
	placeholder?: string;
	disabled?: boolean;
	className?: string;
	/** Portal mount target when rendered inside a native top-layer `<dialog>`. */
	container?: HTMLElement | null;
}

/**
 * Custom Popover calendar date picker matching TimePicker's neutral, borderless
 * surface language so `<input type="date">` browser popups never clash with themes.
 */
export function DatePicker({
	value,
	onChange,
	ariaLabel,
	placeholder,
	disabled = false,
	className = "",
	container,
}: DatePickerProps) {
	const { t, i18n } = useTranslation();
	const now = new Date();
	const todayIso = toIsoDate(now.getFullYear(), now.getMonth(), now.getDate());
	const parsed = parseIsoDate(value);

	const [open, setOpen] = useState(false);
	const [viewYear, setViewYear] = useState(parsed?.year ?? now.getFullYear());
	const [viewMonth, setViewMonth] = useState(parsed?.month ?? now.getMonth());

	function handleOpenChange(nextOpen: boolean) {
		if (nextOpen) {
			const current = parseIsoDate(value);
			setViewYear(current?.year ?? now.getFullYear());
			setViewMonth(current?.month ?? now.getMonth());
		}
		setOpen(nextOpen);
	}

	function stepMonth(delta: number) {
		const next = new Date(viewYear, viewMonth + delta, 1);
		setViewYear(next.getFullYear());
		setViewMonth(next.getMonth());
	}

	const isZh = i18n.language.toLowerCase().startsWith("zh");
	const monthLabel = isZh
		? `${viewYear} 年 ${viewMonth + 1} 月`
		: new Date(viewYear, viewMonth, 1).toLocaleDateString("en-US", { year: "numeric", month: "long" });
	const weekdayHeaders = isZh
		? ["日", "一", "二", "三", "四", "五", "六"]
		: ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

	const cells = useMemo(() => {
		const firstWeekday = new Date(viewYear, viewMonth, 1).getDay();
		const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
		const list: Array<{ iso: string; day: number } | null> = [];
		for (let i = 0; i < firstWeekday; i++) list.push(null);
		for (let d = 1; d <= daysInMonth; d++) {
			list.push({ iso: toIsoDate(viewYear, viewMonth, d), day: d });
		}
		return list;
	}, [viewYear, viewMonth]);

	return (
		<Popover open={open} onOpenChange={handleOpenChange}>
			<PopoverTrigger asChild>
				<button
					type="button"
					disabled={disabled}
					aria-label={ariaLabel ?? t("common.selectDate", "选择日期")}
					className={`inline-flex h-10 w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] px-3.5 text-sm tabular-nums transition-colors hover:border-[var(--inno-border-strong)] focus-visible:border-[var(--inno-border-strong)] focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-55 ${value ? "text-[var(--inno-text)]" : "text-[var(--inno-text-subtle)]"} ${className}`}
				>
					<span>{value || placeholder || t("common.selectDate", "选择日期")}</span>
					<Calendar size={15} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
				</button>
			</PopoverTrigger>
			<PopoverContent
				align="start"
				sideOffset={6}
				container={container}
				className="w-[272px] rounded-2xl p-3 shadow-[var(--inno-shadow-panel)]"
			>
				<div className="mb-2 flex items-center justify-between">
					<IconButton
						size="xs"
						shape="pill"
						aria-label={t("common.prevMonth", "上个月")}
						onClick={() => stepMonth(-1)}
					>
						<ChevronLeft size={14} />
					</IconButton>
					<span className="text-sm font-medium text-[var(--inno-text)]">{monthLabel}</span>
					<IconButton
						size="xs"
						shape="pill"
						aria-label={t("common.nextMonth", "下个月")}
						onClick={() => stepMonth(1)}
					>
						<ChevronRight size={14} />
					</IconButton>
				</div>

				<div className="mb-1 grid grid-cols-7 text-center text-xs font-medium text-[var(--inno-text-subtle)]">
					{weekdayHeaders.map((w) => (
						<div key={w} className="py-1">{w}</div>
					))}
				</div>

				<div className="grid grid-cols-7 gap-0.5">
					{cells.map((cell, idx) => {
						if (!cell) return <div key={`empty-${idx}`} />;
						const selected = cell.iso === value;
						const isToday = cell.iso === todayIso;
						return (
							<button
								key={cell.iso}
								type="button"
								aria-pressed={selected}
								onClick={() => {
									onChange(cell.iso);
									setOpen(false);
								}}
								className={`relative flex h-8 w-full cursor-pointer items-center justify-center rounded-lg text-xs tabular-nums transition-colors ${
									selected
										? "bg-[var(--inno-primary-bg)] font-medium text-[var(--inno-primary-fg)]"
										: isToday
											? "bg-[var(--inno-surface-muted)] font-medium text-[var(--inno-text)] hover:bg-[var(--inno-border)]"
											: "text-[var(--inno-text-muted)] hover:bg-[var(--inno-surface-muted)] hover:text-[var(--inno-text)]"
								}`}
							>
								{cell.day}
							</button>
						);
					})}
				</div>
			</PopoverContent>
		</Popover>
	);
}
