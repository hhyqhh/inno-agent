import { useState } from "react";
import { DayPicker, type DayButtonProps } from "react-day-picker";
import { enUS, zhCN } from "react-day-picker/locale";
import { useTranslation } from "react-i18next";
import { Calendar, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "./Button.js";
import { cn } from "./cn.js";
import { Popover, PopoverContent, PopoverTrigger } from "./Popover.js";

function pad2(n: number): string {
	return String(n).padStart(2, "0");
}

function parseIsoDate(value: string): Date | undefined {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
	if (!match) return undefined;
	const year = Number(match[1]);
	const month = Number(match[2]) - 1;
	const day = Number(match[3]);
	if (!Number.isFinite(year) || month < 0 || month > 11 || day < 1 || day > 31) return undefined;
	const date = new Date(year, month, day);
	if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) return undefined;
	return date;
}

function toIsoDate(date: Date): string {
	return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function CalendarDayButton({ day, modifiers, className, ...props }: DayButtonProps) {
	return (
		<button
			{...props}
			className={cn(
				"relative flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-xs tabular-nums transition-colors duration-[var(--inno-dur-fast)] ease-inno-out",
				"focus-visible:outline-2 focus-visible:outline-inno-border-strong focus-visible:outline-offset-1",
				"disabled:cursor-not-allowed disabled:opacity-40",
				modifiers.selected
					? "bg-inno-primary font-medium text-inno-primary-fg shadow-inno-soft hover:bg-inno-primary-hover"
					: modifiers.today
						? "bg-inno-surface-muted font-semibold text-inno-text hover:bg-inno-border after:content-[''] after:absolute after:bottom-1 after:h-1 after:w-1 after:rounded-full after:bg-inno-accent"
						: modifiers.outside
							? "text-inno-text-subtle/50 hover:bg-inno-surface-muted/60 hover:text-inno-text-muted"
							: "text-inno-text-muted hover:bg-inno-surface-muted hover:text-inno-text",
				className,
			)}
		/>
	);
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
 * Theme-aware calendar date picker backed by `react-day-picker` v10 inside a
 * Radix Popover, keeping `yyyy-MM-dd` tabular trigger formatting and dialog
 * portal compatibility while providing month/year dropdowns, Today/Clear quick
 * actions, and full keyboard grid navigation.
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
	const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
	const selectedDate = parseIsoDate(value);

	const [open, setOpen] = useState(false);
	const [displayMonth, setDisplayMonth] = useState<Date>(() => selectedDate ?? today);

	function handleOpenChange(nextOpen: boolean) {
		if (nextOpen) {
			const current = parseIsoDate(value);
			setDisplayMonth(current ?? new Date(now.getFullYear(), now.getMonth(), now.getDate()));
		}
		setOpen(nextOpen);
	}

	const isZh = i18n.language.toLowerCase().startsWith("zh");
	const startMonth = new Date(now.getFullYear() - 5, 0);
	const endMonth = new Date(now.getFullYear() + 10, 11);

	return (
		<Popover open={open} onOpenChange={handleOpenChange}>
			<PopoverTrigger asChild>
				<button
					type="button"
					disabled={disabled}
					aria-label={ariaLabel ?? t("common.selectDate", "选择日期")}
					className={cn(
						"inline-flex h-10 w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-inno-border bg-inno-surface px-3.5 text-sm tabular-nums transition-colors",
						"hover:border-inno-border-strong focus-visible:border-inno-border-strong focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-55",
						value ? "text-inno-text" : "text-inno-text-subtle",
						className,
					)}
				>
					<span>{value || placeholder || t("common.selectDate", "选择日期")}</span>
					<Calendar size={15} className="shrink-0 text-inno-text-subtle" aria-hidden="true" />
				</button>
			</PopoverTrigger>
			<PopoverContent
				align="start"
				sideOffset={6}
				container={container}
				className="w-[288px] rounded-2xl p-3 shadow-inno-panel"
			>
				<DayPicker
					mode="single"
					selected={selectedDate}
					onSelect={(date) => {
						if (!date) return;
						onChange(toIsoDate(date));
						setOpen(false);
					}}
					month={displayMonth}
					onMonthChange={setDisplayMonth}
					locale={isZh ? zhCN : enUS}
					captionLayout="dropdown"
					navLayout="around"
					showOutsideDays
					fixedWeeks
					startMonth={startMonth}
					endMonth={endMonth}
					formatters={{
						formatMonthDropdown: (date) => (
							isZh ? `${date.getMonth() + 1}月` : date.toLocaleDateString("en-US", { month: "short" })
						),
						formatYearDropdown: (date) => (
							isZh ? `${date.getFullYear()}年` : String(date.getFullYear())
						),
					}}
					classNames={{
						root: "w-full select-none",
						months: "w-full",
						month: "relative flex w-full flex-col gap-2",
						month_caption: "flex h-8 items-center justify-center px-8",
						dropdowns: "flex items-center gap-1.5",
						dropdown_root: "relative inline-flex items-center rounded-lg border border-transparent bg-inno-surface-muted/75 px-2 py-1 transition-colors hover:border-inno-border hover:bg-inno-surface-muted focus-within:border-inno-border-strong",
						dropdown: "absolute inset-0 z-[1] h-full w-full cursor-pointer opacity-0",
						caption_label: "inline-flex items-center gap-1 text-xs font-medium text-inno-text pointer-events-none tabular-nums",
						button_previous: "absolute left-0 top-0.5 inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-inno-text-muted transition-colors hover:bg-inno-surface-muted hover:text-inno-text focus-visible:outline-2 focus-visible:outline-inno-border-strong aria-disabled:pointer-events-none aria-disabled:opacity-35",
						button_next: "absolute right-0 top-0.5 inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-inno-text-muted transition-colors hover:bg-inno-surface-muted hover:text-inno-text focus-visible:outline-2 focus-visible:outline-inno-border-strong aria-disabled:pointer-events-none aria-disabled:opacity-35",
						chevron: "shrink-0 text-inno-text-subtle",
						month_grid: "w-full border-collapse",
						weekdays: "flex w-full",
						weekday: "flex h-7 flex-1 items-center justify-center text-xs font-medium text-inno-text-subtle",
						weeks: "flex w-full flex-col gap-0.5",
						week: "flex w-full",
						day: "flex flex-1 items-center justify-center p-0",
					}}
					components={{
						Chevron: ({ orientation, className: chevronClassName }) => {
							if (orientation === "left") return <ChevronLeft size={14} className={chevronClassName} aria-hidden="true" />;
							if (orientation === "right") return <ChevronRight size={14} className={chevronClassName} aria-hidden="true" />;
							return <ChevronDown size={12} className={chevronClassName} aria-hidden="true" />;
						},
						DayButton: CalendarDayButton,
					}}
				/>
				<div className="mt-2.5 flex items-center justify-between border-t border-inno-border pt-2">
					<Button
						type="button"
						variant="ghost"
						size="xs"
						shape="pill"
						onClick={() => {
							const currentToday = new Date();
							setDisplayMonth(currentToday);
							onChange(toIsoDate(currentToday));
							setOpen(false);
						}}
					>
						{t("common.today", "今天")}
					</Button>
					{value ? (
						<Button
							type="button"
							variant="ghost"
							size="xs"
							shape="pill"
							className="text-inno-text-subtle hover:text-inno-text"
							onClick={() => {
								onChange("");
								setOpen(false);
							}}
						>
							{t("common.clear", "清除")}
						</Button>
					) : null}
				</div>
			</PopoverContent>
		</Popover>
	);
}
