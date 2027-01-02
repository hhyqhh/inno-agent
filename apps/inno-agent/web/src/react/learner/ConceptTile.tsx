import { useId } from "react";
import type { LucideIcon } from "lucide-react";

export interface ConceptTileProps {
	icon: LucideIcon;
	/** Discipline hue in [0, 360) from LEARNER_THEMES */
	hue: number;
	size?: "sm" | "md" | "lg";
	className?: string;
}

const SIZE_MAP = {
	sm: { box: "h-8 w-8", iconSize: 14 },
	md: { box: "h-10 w-10", iconSize: 18 },
	lg: { box: "h-[82px] w-[82px]", iconSize: 35 },
} as const;

function normHue(h: number): number {
	return ((h % 360) + 360) % 360;
}

/**
 * Dynamic 3D beveled gradient tile combining the Atlas subject hue palette with
 * crisp Lucide icons (avoiding 160 redundant static SVGs and fixing `currentColor`
 * black-dot artifacts in standalone SVG images).
 */
export function ConceptTile({ icon: Icon, hue, size = "md", className = "" }: ConceptTileProps) {
	const uid = useId().replace(/:/g, "");
	const h = normHue(hue);
	const baseId = `ct-base-${uid}`;
	const faceId = `ct-face-${uid}`;
	const sideId = `ct-side-${uid}`;
	const whiteId = `ct-white-${uid}`;
	const slabId = `ct-slab-${uid}`;
	const { box, iconSize } = SIZE_MAP[size];

	return (
		<span
			aria-hidden="true"
			className={`relative grid shrink-0 place-items-center drop-shadow-[0_3px_4px_rgba(45,80,170,0.18)] transition-transform duration-[var(--inno-dur-ui)] ${box} ${className}`}
		>
			<svg viewBox="-4 -4 116 116" className="absolute inset-0 h-full w-full overflow-visible">
				<defs>
					<linearGradient id={baseId} x1=".2" x2=".8" y2="1">
						<stop stopColor={`hsl(${normHue(h - 13)}, 94%, 74%)`} />
						<stop offset=".47" stopColor={`hsl(${normHue(h + 8)}, 86%, 59%)`} />
						<stop offset="1" stopColor={`hsl(${normHue(h + 24)}, 88%, 51%)`} />
					</linearGradient>
					<linearGradient id={faceId} x2=".48" y2="1">
						<stop stopColor={`hsl(${normHue(h - 19)}, 98%, 82%)`} />
						<stop offset=".46" stopColor={`hsl(${normHue(h - 7)}, 95%, 65%)`} />
						<stop offset="1" stopColor={`hsl(${normHue(h + 6)}, 92%, 55%)`} />
					</linearGradient>
					<linearGradient id={sideId}>
						<stop stopColor={`hsl(${normHue(h - 12)}, 98%, 87%)`} />
						<stop offset=".22" stopColor={`hsl(${normHue(h)}, 93%, 72%)`} />
						<stop offset=".5" stopColor={`hsl(${normHue(h - 12)}, 96%, 79%)`} />
						<stop offset=".95" stopColor={`hsl(${normHue(h + 14)}, 85%, 52%)`} />
					</linearGradient>
					<linearGradient id={whiteId} x2=".8" y2="1">
						<stop stopColor="#fff" />
						<stop offset="1" stopColor="#c5dcff" />
					</linearGradient>
					<path
						id={slabId}
						d="M14 18 Q14 5 28 5 H76 Q91 5 92 19 L98 64 Q100 79 84 80 L30 84 Q16 85 16 71 Z"
					/>
				</defs>
				<g transform="rotate(-9 54 54)">
					<rect
						x="12"
						y="26"
						width="84"
						height="73"
						rx="17"
						fill={`url(#${baseId})`}
						transform="rotate(19 54 61)"
					/>
					<rect
						x="11"
						y="17"
						width="85"
						height="75"
						rx="17"
						fill={`url(#${whiteId})`}
						stroke="#fff"
						strokeWidth="2"
						transform="rotate(10 54 55)"
					/>
					<use href={`#${slabId}`} y="5" fill={`url(#${sideId})`} />
					<use href={`#${slabId}`} fill={`url(#${faceId})`} stroke="#e2f9ff" strokeWidth="2" />
					<path
						d="M16 48 L15 21 Q15 6 29 6 L72 6 Q46 9 16 48"
						fill="#fff"
						opacity=".24"
					/>
					<path
						fill="none"
						d="M22 11 Q27 7 33 7 H60"
						stroke="#fff"
						strokeWidth="2"
						strokeLinecap="round"
						opacity=".7"
					/>
				</g>
			</svg>
			<Icon
				size={iconSize}
				strokeWidth={2.35}
				className="relative -translate-x-[1%] -translate-y-[14%] -rotate-[11deg] text-white drop-shadow-[0_1px_1px_rgba(30,45,120,0.28)]"
			/>
		</span>
	);
}
