import { useId } from "react";

export function PrefCategoryBadge({
	index,
	size = "md",
}: {
	index: number;
	size?: "sm" | "md";
}) {
	const uid = useId().replace(/:/g, "");
	const gradId = `pref-art-${index}-${uid}`;
	const boxClass = size === "sm" ? "h-5 w-5" : "h-7 w-7";

	return (
		<span
			aria-hidden="true"
			className={`inline-block shrink-0 drop-shadow-[0_2px_3px_rgba(56,89,149,0.14)] transition-transform duration-[var(--inno-dur-ui)] group-hover:-translate-y-0.5 group-hover:-rotate-3 ${boxClass}`}
		>
			{index === 0 ? (
				<svg viewBox="0 0 40 40" className="block h-full w-full">
					<defs>
						<linearGradient id={gradId} x2=".45" y2="1">
							<stop stopColor="#87dcff" />
							<stop offset="1" stopColor="#3764ff" />
						</linearGradient>
					</defs>
					<path fill={`url(#${gradId})`} d="M2 7q9-2 18 4Q28 5 38 7v26q-9-1-18 4-8-5-18-4Z" />
					<path fill="#d1ebff" d="M5 4q7-1 15 5 6-5 15-5v26q-8-1-15 5-7-6-15-5Z" />
					<path
						d="M6 4q7-1 14 5v24q-5-6-14-5ZM34 4q-7-1-14 5v24q5-6 14-5Z"
						fill={`url(#${gradId})`}
						stroke="#fff"
						strokeWidth="1.2"
					/>
					<path
						d="M10 11l6 2m-6 4 6 2m8-6 6-2m-6 8 6-2"
						stroke="#fff"
						strokeWidth="1.8"
						strokeLinecap="round"
					/>
				</svg>
			) : index === 1 ? (
				<svg viewBox="0 0 40 40" className="block h-full w-full">
					<defs>
						<linearGradient id={gradId} x2=".45" y2="1">
							<stop stopColor="#ffdc70" />
							<stop offset="1" stopColor="#ff872e" />
						</linearGradient>
					</defs>
					<g transform="rotate(-9 19 20)">
						<rect x="4" y="4" width="27" height="33" rx="5" fill={`url(#${gradId})`} />
						<rect x="8" y="7" width="20" height="26" rx="3" fill="#fff9ee" />
						<path d="M12 13h12m-12 5h9m-9 5h6" stroke="#ffc15b" strokeWidth="2" strokeLinecap="round" />
					</g>
					<g transform="rotate(35 28 24)">
						<rect x="24" y="9" width="7" height="23" rx="2" fill={`url(#${gradId})`} stroke="#fff" />
						<path fill="#f58b43" d="M24 32h7l-3.5 6Z" />
						<rect x="24" y="10" width="7" height="5" rx="1" fill="#fd7a65" />
					</g>
				</svg>
			) : index === 2 ? (
				<svg viewBox="0 0 40 40" className="block h-full w-full">
					<defs>
						<linearGradient id={gradId} x2=".45" y2="1">
							<stop stopColor="#66efd9" />
							<stop offset="1" stopColor="#06af90" />
						</linearGradient>
					</defs>
					<rect x="12" y="4" width="26" height="23" rx="8" fill="#98f1d9" />
					<path
						fill={`url(#${gradId})`}
						stroke="#fff"
						strokeWidth="1"
						d="M11 8h13q10 0 10 9v6q0 9-10 9h-7l-9 6v-6q-6-2-6-9v-6q0-9 9-9Z"
					/>
					<path
						fill="none"
						d="M11 20l5 5 10-11"
						stroke="#fff"
						strokeWidth="3.1"
						strokeLinejoin="round"
						strokeLinecap="round"
					/>
				</svg>
			) : (
				<svg viewBox="0 0 40 40" className="block h-full w-full">
					<defs>
						<linearGradient id={gradId} x2=".45" y2="1">
							<stop stopColor="#ffb39e" />
							<stop offset="1" stopColor="#fa5e73" />
						</linearGradient>
					</defs>
					<path d="M20 2L37 8Q38 31 20 39Q2 31 3 8Z" fill={`url(#${gradId})`} />
					<path
						d="M20 5L34 10Q34 28 20 35Q6 28 6 10Z"
						fill={`url(#${gradId})`}
						stroke="#fff"
						strokeWidth="1"
						strokeOpacity=".78"
					/>
					<path d="M13 19H27" stroke="#fff" strokeWidth="3.8" strokeLinecap="round" />
				</svg>
			)}
		</span>
	);
}
