import { useId } from "react";

const ART_STOPS: ReadonlyArray<readonly [string, string]> = [
	["#8cceff", "#367dfa"],
	["#e3d9ff", "#7641ed"],
	["#ffe69c", "#ff872c"],
];

export function conversationArtIndex(seed: string): number {
	let hash = 0;
	for (let i = 0; i < seed.length; i++) {
		hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
	}
	return Math.abs(hash) % 3;
}

/** Three geometric SVG miniatures used on recent conversation rows and pinned chat shortcuts. */
export function ConversationArt({ variant, size = 38, className = "" }: { variant: number; size?: number; className?: string }) {
	const gradId = useId();
	const safeVariant = ((variant % 3) + 3) % 3;
	const [stop0, stop1] = ART_STOPS[safeVariant];

	return (
		<svg
			className={`block shrink-0 overflow-visible ${className}`}
			width={size}
			height={size}
			viewBox="0 0 50 50"
			aria-hidden="true"
		>
			<defs>
				<linearGradient id={gradId} x1="0" y1="0" x2=".6" y2="1">
					<stop stopColor={stop0} />
					<stop offset="1" stopColor={stop1} />
				</linearGradient>
			</defs>
			{safeVariant === 0 ? (
				<>
					<path fill="#b0e4ff" d="M5 14 25 3l20 11-20 11z" />
					<path fill={`url(#${gradId})`} d="M5 14 25 25v22L5 36z" />
					<path fill="#2868ed" d="m25 25 20-11v22L25 47z" />
					<path
						fill="none"
						stroke="#fff"
						strokeOpacity=".8"
						strokeWidth="1.3"
						d="m5 14 20 11 20-11M25 25v22M15 9l20 11v22M15 42V20L35 9M5 25l20 11 20-11"
					/>
				</>
			) : safeVariant === 1 ? (
				<>
					<g transform="rotate(-28 25 25)">
						<circle cx="25" cy="25" r="17.5" fill={`url(#${gradId})`} />
						<path fill="none" stroke="#9666ef" strokeWidth="2.6" d="M8 21C-14 34 60 35 42 21" />
						<path fill="none" stroke="#e6deff" strokeWidth="2.2" d="M8 27Q24 34 42 27" />
					</g>
					<path fill="#9e7dff" d="m39 0 2 6 6 2-6 2-2 6-2-6-6-2 6-2Z" />
					<circle fill="#aa92fe" cx="7" cy="16" r="2.7" />
				</>
			) : (
				<g transform="rotate(10 25 25)">
					<path fill="#f88335" d="M6 11Q17 8 25 15Q34 8 45 11v29q-10-2-20 4Q16 38 6 40Z" />
					<path fill={`url(#${gradId})`} d="M3 7Q16 4 25 12Q34 4 47 7v29q-12-2-22 5Q15 34 3 36Z" />
					<path fill="#ffbd70" d="M25 12Q34 4 47 7v29q-12-2-22 5Z" />
					<path
						fill="none"
						stroke="#fff8e5"
						strokeWidth="1.7"
						strokeLinecap="round"
						d="M25 12v28M8 15q6-1 12 2m-12 4q6-1 12 2m10-6q5-3 12-2m-12 8q5-3 12-2"
					/>
					<path fill="#fa6b3e" d="M36 8v15l3-4 3 2V6Z" />
				</g>
			)}
		</svg>
	);
}
