import { useTranslation } from "react-i18next";
import type { ScheduleSpec, Frequency } from "../../utils/schedule.js";
import { Button, DatePicker, filterPillClass, Input, Select, SelectContent, SelectOption, SelectTrigger, SelectValue, TimePicker } from "../ui/index.js";

interface ScheduleEditorProps {
	value: ScheduleSpec;
	onChange(next: ScheduleSpec): void;
	error?: string | null;
	/** Portal mount target when rendered inside a native top-layer `<dialog>`. */
	selectContainer?: HTMLElement | null;
}

const FREQUENCIES: Frequency[] = ["daily", "weekday", "weekly", "monthly", "once", "custom"];
const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];

export function ScheduleEditor({ value, onChange, error, selectContainer }: ScheduleEditorProps) {
	const { t } = useTranslation();

	function patch(p: Partial<ScheduleSpec>) {
		onChange({ ...value, ...p });
	}

	return (
		<div className="flex flex-col gap-2.5">
			<div className={value.frequency !== "custom" ? "grid grid-cols-[136px_1fr] gap-2.5" : "block"}>
				<Select
					value={value.frequency}
					onValueChange={(frequency) => patch({ frequency: frequency as Frequency })}
				>
					<SelectTrigger aria-label={t("jobs.form.frequency")} className="min-h-10 w-full rounded-xl px-3.5 text-sm"><SelectValue /></SelectTrigger>
					<SelectContent container={selectContainer}>
					{FREQUENCIES.map((f) => (
						<SelectOption key={f} value={f} label={t(`jobs.frequency.${f}`)} />
					))}
					</SelectContent>
				</Select>
				{value.frequency !== "custom" ? (
					<TimePicker
						hour={value.hour}
						minute={value.minute}
						ariaLabel={t("jobs.form.time")}
						container={selectContainer}
						onChange={({ hour, minute }) => patch({ hour, minute })}
					/>
				) : null}
			</div>

			{value.frequency === "weekly" ? (
				<div className="pt-0.5 text-sm">
					<div className="flex flex-wrap gap-1.5">
						{WEEKDAYS.map((d) => {
							const active = value.weekdays.includes(d);
							return (
							<Button
								key={d}
								variant="ghost"
								size="xs"
								shape="pill"
								aria-pressed={active}
								className={filterPillClass(active)}
								onClick={() => {
										const next = active
											? value.weekdays.filter((x) => x !== d)
											: [...value.weekdays, d];
										patch({ weekdays: next.sort((a, b) => a - b) });
								}}
							>
								{t(`jobs.weekdays.${d}`)}
							</Button>
							);
						})}
					</div>
				</div>
			) : null}

			{value.frequency === "monthly" ? (
				<Select
					value={String(value.day)}
					onValueChange={(day) => patch({ day: Number(day) })}
				>
					<SelectTrigger aria-label={t("jobs.form.dayOfMonth")} className="min-h-10 w-full rounded-xl px-3.5 text-sm"><SelectValue /></SelectTrigger>
					<SelectContent container={selectContainer}>
					{Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
						<SelectOption key={d} value={String(d)} label={d} />
					))}
					<SelectOption value="-1" label={t("jobs.form.lastDay")} />
					</SelectContent>
				</Select>
			) : null}

			{value.frequency === "once" ? (
				<DatePicker
					ariaLabel={t("jobs.form.onceDate")}
					value={value.date}
					container={selectContainer}
					onChange={(date) => patch({ date })}
				/>
			) : null}

			{value.frequency === "custom" ? (
				<div>
					<Input
						aria-label={t("jobs.form.customCron")}
						className="h-10 rounded-xl px-3.5 font-mono text-sm"
						placeholder={t("jobs.form.cronPlaceholder") ?? ""}
						value={value.cron}
						onChange={(e) => patch({ cron: e.target.value })}
					/>
					<span className="mt-1.5 block text-xs text-[var(--inno-text-subtle)]">{t("jobs.form.cronHint")}</span>
				</div>
			) : null}

			{error ? <div className="text-xs text-[var(--inno-danger)]">{error}</div> : null}
		</div>
	);
}
