import type { CSSProperties } from "react";

interface ProgressRingProps {
	ratio: number;
	active: boolean;
	valueStyle?: CSSProperties;
}

/** Decorative progress indicator. Its owner provides the readable status text. */
export function ProgressRing({ ratio, active, valueStyle }: ProgressRingProps) {
	return (
		<svg width="14" height="14" viewBox="0 0 14 14" className="shrink-0" aria-hidden="true">
			<circle cx="7" cy="7" r="6" fill="none" stroke="var(--inno-border)" strokeWidth="2" />
			<circle
				cx="7" cy="7" r="6" fill="none"
				stroke={active ? "var(--inno-accent)" : "var(--inno-text-subtle)"}
				strokeWidth="2"
				strokeLinecap="round"
				pathLength="1"
				strokeDasharray="1"
				strokeDashoffset={1 - ratio}
				transform="rotate(-90 7 7)"
				className="motion-safe:transition-[stroke-dashoffset,stroke] motion-safe:duration-300"
				style={valueStyle}
			/>
		</svg>
	);
}
