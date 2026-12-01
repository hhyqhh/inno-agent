import { useEffect, useState } from "react";
import { useReducedMotion } from "motion/react";

/**
 * Text that rolls upward when its content changes. The new label slides in
 * from below while the old one leaves upward, so a value that changes often
 * (a slider stop, a model name) reads as a replacement rather than a flash.
 *
 * Uses CSS grid stacking with monotonic keys instead of AnimatePresence
 * popLayout so rapid slider scrubbing (including revisiting the same stop)
 * can never leave the active label stuck at opacity 0 or clipped out.
 */
export function RollingLabel({ label, className = "" }: { label: string; className?: string }) {
	const reduced = useReducedMotion();
	const [track, setTrack] = useState<{
		current: { id: number; text: string };
		previous: { id: number; text: string } | null;
	}>(() => ({
		current: { id: 0, text: label },
		previous: null,
	}));

	if (track.current.text !== label) {
		setTrack({
			current: { id: track.current.id + 1, text: label },
			previous: reduced ? null : track.current,
		});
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
		<span className={`inno-ui-rolling-label${className ? ` ${className}` : ""}`} title={label}>
			{track.previous && previousId !== null ? (
				<span
					key={`prev-${previousId}`}
					className="inno-ui-rolling-label__item is-leaving"
					aria-hidden="true"
					onAnimationEnd={() => clearPrevious(previousId)}
				>
					<span className="inno-ui-rolling-label__text">{track.previous.text}</span>
				</span>
			) : null}
			<span
				key={`curr-${track.current.id}`}
				className={`inno-ui-rolling-label__item${!reduced && track.current.id > 0 ? " is-entering" : ""}`}
			>
				<span className="inno-ui-rolling-label__text">{track.current.text}</span>
			</span>
		</span>
	);
}
