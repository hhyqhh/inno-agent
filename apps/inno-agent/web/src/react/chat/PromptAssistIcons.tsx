import { useId } from "react";

/**
 * Hand-crafted multi-stop gradient icons for composer prompt assistance,
 * matching the soft specular shading of the composer's workspace folder and
 * permission shield icons without any outer frame.
 */
export function PromptOptimizeIcon({
	size = 18,
	className = "",
}: {
	size?: number;
	className?: string;
}) {
	const id = useId();
	const mainGrad = `${id}-main`;
	const rimGrad = `${id}-rim`;
	const warmGrad = `${id}-warm`;
	const skyGrad = `${id}-sky`;

	return (
		<svg
			viewBox="0 0 28 28"
			width={size}
			height={size}
			fill="none"
			aria-hidden="true"
			className={`shrink-0 ${className}`}
		>
			<defs>
				<linearGradient id={mainGrad} x1="4" y1="3" x2="21" y2="24" gradientUnits="userSpaceOnUse">
					<stop offset="0%" stopColor="#a78bfa" />
					<stop offset="48%" stopColor="#6366f1" />
					<stop offset="100%" stopColor="#4338ca" />
				</linearGradient>
				<linearGradient id={rimGrad} x1="6" y1="5" x2="18" y2="21" gradientUnits="userSpaceOnUse">
					<stop offset="0%" stopColor="#ffffff" stopOpacity="0.82" />
					<stop offset="55%" stopColor="#e0e7ff" stopOpacity="0.22" />
					<stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
				</linearGradient>
				<linearGradient id={warmGrad} x1="18" y1="2.5" x2="25.5" y2="10.5" gradientUnits="userSpaceOnUse">
					<stop offset="0%" stopColor="#fde68a" />
					<stop offset="55%" stopColor="#fb923c" />
					<stop offset="100%" stopColor="#f43f5e" />
				</linearGradient>
				<linearGradient id={skyGrad} x1="3" y1="18.5" x2="9" y2="24.5" gradientUnits="userSpaceOnUse">
					<stop offset="0%" stopColor="#93c5fd" />
					<stop offset="100%" stopColor="#3b82f6" />
				</linearGradient>
			</defs>

			{/* Primary sculpted four-point star */}
			<path
				d="M12.5 3.6C13.1 8.8 15.2 10.9 20.4 11.5C21.1 11.6 21.1 12.6 20.4 12.7C15.2 13.3 13.1 15.4 12.5 20.6C12.4 21.3 11.4 21.3 11.3 20.6C10.7 15.4 8.6 13.3 3.4 12.7C2.7 12.6 2.7 11.6 3.4 11.5C8.6 10.9 10.7 8.8 11.3 3.6C11.4 2.9 12.4 2.9 12.5 3.6Z"
				fill={`url(#${mainGrad})`}
			/>
			{/* Upper-left specular facet for jewel-like depth */}
			<path
				d="M11.9 4.7C11.3 9.1 9.4 11 5.1 11.9C9.1 11.9 11.3 10.4 11.9 4.7Z"
				fill="white"
				opacity="0.34"
			/>
			<path
				d="M12.3 5.1C12.8 9.2 14.6 11.1 18.8 11.8C14.7 12.4 12.9 14.2 12.3 18.4"
				stroke={`url(#${rimGrad})`}
				strokeWidth="0.9"
				strokeLinecap="round"
			/>
			{/* Subtle glowing core */}
			<circle cx="11.9" cy="12.1" r="1.45" fill="white" opacity="0.45" />

			{/* Companion warm amber-coral accent star (top-right) */}
			<path
				d="M21.9 2.9C22.2 5.3 23.2 6.3 25.6 6.6C25.9 6.65 25.9 7.15 25.6 7.2C23.2 7.5 22.2 8.5 21.9 10.9C21.85 11.2 21.35 11.2 21.3 10.9C21 8.5 20 7.5 17.6 7.2C17.3 7.15 17.3 6.65 17.6 6.6C20 6.3 21 5.3 21.3 2.9C21.35 2.6 21.85 2.6 21.9 2.9Z"
				fill={`url(#${warmGrad})`}
			/>
			<circle cx="21.6" cy="6.9" r="0.7" fill="white" opacity="0.55" />

			{/* Delicate sky-blue stardust spark (bottom-right) */}
			<path
				d="M20.3 18.2C20.5 19.7 21.1 20.3 22.6 20.5C22.8 20.55 22.8 20.85 22.6 20.9C21.1 21.1 20.5 21.7 20.3 23.2C20.25 23.4 19.95 23.4 19.9 23.2C19.7 21.7 19.1 21.1 17.6 20.9C17.4 20.85 17.4 20.55 17.6 20.5C19.1 20.3 19.7 19.7 19.9 18.2C19.95 18 20.25 18 20.3 18.2Z"
				fill={`url(#${skyGrad})`}
			/>
		</svg>
	);
}

/**
 * Hand-crafted rounded undo arc matching the frameless composer icon aesthetic.
 */
export function PromptUndoIcon({
	size = 16,
	className = "",
}: {
	size?: number;
	className?: string;
}) {
	return (
		<svg
			viewBox="0 0 24 24"
			width={size}
			height={size}
			fill="none"
			aria-hidden="true"
			className={`shrink-0 ${className}`}
		>
			<path
				d="M8.5 7.2L4.6 11.1L8.5 15"
				stroke="currentColor"
				strokeWidth="1.85"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
			<path
				d="M5.4 11.1H14.2C17.1 11.1 19.4 13.3 19.4 16.1C19.4 18.4 17.6 20 15.2 20H12.2"
				stroke="currentColor"
				strokeWidth="1.85"
				strokeLinecap="round"
			/>
		</svg>
	);
}

/**
 * Hand-crafted ghost-text prediction icon for the Prompt Assist settings card:
 * a soft teal-sky rounded input pill with glowing ghost suggestion lines and
 * a crisp caret spark.
 */
export function PromptPredictIcon({
	size = 18,
	className = "",
}: {
	size?: number;
	className?: string;
}) {
	const id = useId();
	const bodyGrad = `${id}-body`;
	const sparkGrad = `${id}-spark`;

	return (
		<svg
			viewBox="0 0 28 28"
			width={size}
			height={size}
			fill="none"
			aria-hidden="true"
			className={`shrink-0 ${className}`}
		>
			<defs>
				<linearGradient id={bodyGrad} x1="3" y1="6" x2="24" y2="23" gradientUnits="userSpaceOnUse">
					<stop offset="0%" stopColor="#60a5fa" />
					<stop offset="55%" stopColor="#3b82f6" />
					<stop offset="100%" stopColor="#2563eb" />
				</linearGradient>
				<linearGradient id={sparkGrad} x1="17" y1="3" x2="25" y2="12" gradientUnits="userSpaceOnUse">
					<stop offset="0%" stopColor="#5eead4" />
					<stop offset="100%" stopColor="#0ea5e9" />
				</linearGradient>
			</defs>
			<rect x="2.5" y="7" width="21" height="15" rx="4.5" fill={`url(#${bodyGrad})`} />
			<path d="M5 10.2C5 9.2 5.8 8.4 6.8 8.4H18.5" stroke="white" strokeWidth="1" strokeLinecap="round" opacity="0.45" />
			{/* Typed caret bar */}
			<rect x="6.5" y="11.5" width="2" height="6" rx="1" fill="white" />
			{/* Predicted ghost text bars */}
			<rect x="10.8" y="12.2" width="8.5" height="2" rx="1" fill="white" opacity="0.72" />
			<rect x="10.8" y="15.4" width="5.2" height="1.8" rx="0.9" fill="white" opacity="0.42" />
			{/* Prediction spark */}
			<path
				d="M22.2 3.2C22.45 5.3 23.3 6.15 25.4 6.4C25.65 6.45 25.65 6.85 25.4 6.9C23.3 7.15 22.45 8 22.2 10.1C22.15 10.35 21.75 10.35 21.7 10.1C21.45 8 20.6 7.15 18.5 6.9C18.25 6.85 18.25 6.45 18.5 6.4C20.6 6.15 21.45 5.3 21.7 3.2C21.75 2.95 22.15 2.95 22.2 3.2Z"
				fill={`url(#${sparkGrad})`}
			/>
		</svg>
	);
}
