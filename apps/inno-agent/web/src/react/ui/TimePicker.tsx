import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Clock } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "./Popover.js";

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const MINUTES = Array.from({ length: 60 }, (_, i) => i);

function pad2(n: number): string {
	return String(n).padStart(2, "0");
}

export interface TimePickerProps {
	hour: number;
	minute: number;
	onChange: (next: { hour: number; minute: number }) => void;
	ariaLabel?: string;
	disabled?: boolean;
	className?: string;
	/** Portal mount target when rendered inside a native top-layer `<dialog>`. */
	container?: HTMLElement | null;
}

/**
 * Custom two-column (hour / minute) Popover time picker replacing browser-native
 * `<input type="time">` popups with our theme-aware neutral surface & checkmark language.
 */
export function TimePicker({
	hour,
	minute,
	onChange,
	ariaLabel,
	disabled = false,
	className = "",
	container,
}: TimePickerProps) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const hourListRef = useRef<HTMLDivElement | null>(null);
	const minuteListRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		if (!open) return;
		const frame = requestAnimationFrame(() => {
			hourListRef.current?.querySelector<HTMLElement>("[data-selected='true']")?.scrollIntoView({ block: "center" });
			minuteListRef.current?.querySelector<HTMLElement>("[data-selected='true']")?.scrollIntoView({ block: "center" });
		});
		return () => cancelAnimationFrame(frame);
	}, [open]);

	const safeHour = Number.isFinite(hour) ? Math.min(23, Math.max(0, Math.floor(hour))) : 0;
	const safeMinute = Number.isFinite(minute) ? Math.min(59, Math.max(0, Math.floor(minute))) : 0;

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<button
					type="button"
					disabled={disabled}
					aria-label={ariaLabel ?? t("jobs.form.time", "时间")}
					className={`inline-flex h-10 w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] px-3.5 text-sm tabular-nums text-[var(--inno-text)] transition-colors hover:border-[var(--inno-border-strong)] focus-visible:border-[var(--inno-border-strong)] focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-55 ${className}`}
				>
					<span>{`${pad2(safeHour)}:${pad2(safeMinute)}`}</span>
					<Clock size={15} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
				</button>
			</PopoverTrigger>
			<PopoverContent
				align="start"
				sideOffset={6}
				container={container}
				className="w-[236px] rounded-2xl p-2.5 shadow-[var(--inno-shadow-panel)]"
			>
				<div className="grid grid-cols-2 gap-1.5">
					<div className="flex min-w-0 flex-col">
						<div className="px-2.5 pb-1.5 pt-0.5 text-xs font-medium text-[var(--inno-text-subtle)]">
							{t("common.hour", "小时")}
						</div>
						<div
							ref={hourListRef}
							role="listbox"
							aria-label={t("common.hour", "小时")}
							className="inno-stable-scroll flex h-[216px] flex-col gap-0.5 overflow-y-auto pr-0.5"
						>
							{HOURS.map((h) => {
								const selected = h === safeHour;
								return (
									<button
										key={h}
										type="button"
										role="option"
										aria-selected={selected}
										data-selected={selected ? "true" : undefined}
										onClick={() => onChange({ hour: h, minute: safeMinute })}
										className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-sm tabular-nums transition-colors ${
											selected
												? "bg-[var(--inno-surface-muted)] font-medium text-[var(--inno-text)]"
												: "text-[var(--inno-text-muted)] hover:bg-[var(--inno-surface-muted)]/60 hover:text-[var(--inno-text)]"
										}`}
									>
										<span>{pad2(h)}</span>
										{selected ? <Check size={14} className="shrink-0 text-[var(--inno-success)]" aria-hidden="true" /> : null}
									</button>
								);
							})}
						</div>
					</div>
					<div className="flex min-w-0 flex-col">
						<div className="px-2.5 pb-1.5 pt-0.5 text-xs font-medium text-[var(--inno-text-subtle)]">
							{t("common.minute", "分钟")}
						</div>
						<div
							ref={minuteListRef}
							role="listbox"
							aria-label={t("common.minute", "分钟")}
							className="inno-stable-scroll flex h-[216px] flex-col gap-0.5 overflow-y-auto pr-0.5"
						>
							{MINUTES.map((m) => {
								const selected = m === safeMinute;
								return (
									<button
										key={m}
										type="button"
										role="option"
										aria-selected={selected}
										data-selected={selected ? "true" : undefined}
										onClick={() => onChange({ hour: safeHour, minute: m })}
										className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-sm tabular-nums transition-colors ${
											selected
												? "bg-[var(--inno-surface-muted)] font-medium text-[var(--inno-text)]"
												: "text-[var(--inno-text-muted)] hover:bg-[var(--inno-surface-muted)]/60 hover:text-[var(--inno-text)]"
										}`}
									>
										<span>{pad2(m)}</span>
										{selected ? <Check size={14} className="shrink-0 text-[var(--inno-success)]" aria-hidden="true" /> : null}
									</button>
								);
							})}
						</div>
					</div>
				</div>
			</PopoverContent>
		</Popover>
	);
}
