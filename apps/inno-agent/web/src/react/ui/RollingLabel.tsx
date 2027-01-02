import { useEffect, useState } from "react";
import { useReducedMotionConfig } from "motion/react";
import { cn } from "./cn.js";

export type RollingLabelDirection = "up" | "down";

/**
 * Text that rolls vertically when its content changes. Defaults to rolling
 * upward (new text enters from below); callers can pass `direction="down"`
 * when a slider or stepper decreases so the motion matches the value shift.
 *
 * Uses CSS grid stacking with monotonic keys instead of AnimatePresence
 * popLayout so rapid slider scrubbing (including revisiting the same stop)
 * can never leave the active label stuck at opacity 0 or clipped out.
 * The leaving item sits in `position: absolute` inside grid cell `1/1` so a
 * wider outgoing label never props the container open until `animationend`,
 * while `overflow-y-clip` clips only the vertical roll without slicing wider
 * outgoing text horizontally.
 */
export function RollingLabel({
	label,
	direction = "up",
	className = "",
	textClassName = "",
}: {
	label: string;
	direction?: RollingLabelDirection;
	className?: string;
	textClassName?: string;
}) {
	const reduced = useReducedMotionConfig();
	const [track, setTrack] = useState<{
		current: { id: number; text: string; textClassName: string };
		previous: { id: number; text: string; textClassName: string } | null;
		direction: RollingLabelDirection;
	}>(() => ({
		current: { id: 0, text: label, textClassName },
		previous: null,
		direction,
	}));

	if (track.current.text !== label) {
		// Snapshot the outgoing label's styling so leaving gradient text does not
		// flash to plain text mid-roll when stepping down from max.
		setTrack({
			current: { id: track.current.id + 1, text: label, textClassName },
			previous: reduced ? null : track.current,
			direction,
		});
	} else if (track.current.textClassName !== textClassName) {
		setTrack((state) => ({
			...state,
			current: { ...state.current, textClassName },
		}));
	}

	const previousId = track.previous?.id ?? null;
	useEffect(() => {
		if (previousId === null) return;
		// Fallback cleanup in case animationend does not fire (e.g. background tab or tests).
		const timer = window.setTimeout(() => {
			setTrack((state) => (state.previous?.id === previousId ? { ...state, previous: null } : state));
		}, 260);
		return () => window.clearTimeout(timer);
	}, [previousId]);

	const clearPrevious = (id: number) => {
		setTrack((state) => (state.previous?.id === id ? { ...state, previous: null } : state));
	};

	return (
		<span
			className={cn(
				"inno-ui-rolling-label relative inline-grid min-w-0 h-[1.3em] items-center justify-items-end overflow-x-visible overflow-y-clip leading-[1.25]",
				className,
			)}
			data-direction={track.direction}
			title={label}
		>
			{track.previous && previousId !== null ? (
				<span
					key={`prev-${previousId}`}
					className="inno-ui-rolling-label__item is-leaving pointer-events-none absolute [grid-area:1/1] inline-block whitespace-nowrap"
					aria-hidden="true"
					onAnimationEnd={() => clearPrevious(previousId)}
				>
					<span className={cn("inno-ui-rolling-label__text inline-block whitespace-nowrap", track.previous.textClassName)}>{track.previous.text}</span>
				</span>
			) : null}
			<span
				key={`curr-${track.current.id}`}
				className={cn(
					"inno-ui-rolling-label__item [grid-area:1/1] inline-block whitespace-nowrap",
					!reduced && track.current.id > 0 && "is-entering",
				)}
			>
				<span className={cn("inno-ui-rolling-label__text inline-block whitespace-nowrap", textClassName)}>{track.current.text}</span>
			</span>
		</span>
	);
}
