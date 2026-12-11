interface CheckInProgressRingProps {
	done: number;
	total: number;
	completed: boolean;
}

/**
 * Compact 16px progress ring + fraction readout for daily check-in completion.
 * Switches to a filled success check state once all required tasks are settled.
 */
export function CheckInProgressRing({ done, total, completed }: CheckInProgressRingProps) {
	if (total <= 0) return null;

	const radius = 6.5;
	const circumference = 2 * Math.PI * radius;
	const ratio = Math.min(1, Math.max(0, done / total));
	const offset = circumference * (1 - ratio);

	return (
		<div className="flex items-center gap-1.5 text-xs tabular-nums">
			{completed ? (
				<svg className="h-4 w-4 shrink-0" viewBox="0 0 18 18" fill="none" aria-hidden="true">
					<circle
						cx="9"
						cy="9"
						r="7.5"
						fill="var(--inno-success)"
						fillOpacity="0.14"
						stroke="var(--inno-success)"
						strokeWidth="1.5"
					/>
					<path
						d="M5.8 9.2l2.1 2.1 4.3-4.5"
						stroke="var(--inno-success)"
						strokeWidth="1.6"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
				</svg>
			) : (
				<svg className="h-4 w-4 shrink-0 -rotate-90" viewBox="0 0 18 18" fill="none" aria-hidden="true">
					<circle
						cx="9"
						cy="9"
						r={radius}
						stroke="var(--inno-border-strong)"
						strokeWidth="2"
						opacity="0.55"
					/>
					<circle
						cx="9"
						cy="9"
						r={radius}
						stroke="var(--inno-accent)"
						strokeWidth="2"
						strokeLinecap="round"
						strokeDasharray={circumference.toFixed(2)}
						strokeDashoffset={offset.toFixed(2)}
					/>
				</svg>
			)}
			<span className={`font-medium ${completed ? "text-[var(--inno-success)]" : "text-[var(--inno-text-muted)]"}`}>
				{done}/{total}
			</span>
		</div>
	);
}
