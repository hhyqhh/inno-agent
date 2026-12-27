import { useId } from "react";

/** Crafted layered folder glyph styled via theme tokens in home.css (replaces boxed outline folder). */
export function WorkspaceFolderIcon({ size = 20 }: { size?: number }) {
	const gradientId = useId();
	return (
		<svg className="inno-home-folder-svg block flex-none" width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
			<defs>
				<linearGradient id={gradientId} x1="12" y1="7" x2="12" y2="20" gradientUnits="userSpaceOnUse">
					<stop offset="0%" stopColor="var(--inno-home-folder-top)" />
					<stop offset="100%" stopColor="var(--inno-home-folder-bot)" />
				</linearGradient>
			</defs>
			<path
				d="M3 6.6C3 5.44 3.94 4.5 5.1 4.5h3.95c.62 0 1.21.28 1.6.76l1.05 1.29H18.9c1.16 0 2.1.94 2.1 2.1v1.85H3V6.6Z"
				fill="var(--inno-home-folder-back)"
			/>
			<rect
				x="2.5"
				y="7.8"
				width="19"
				height="12.2"
				rx="2.6"
				fill={`url(#${gradientId})`}
				stroke="var(--inno-home-folder-stroke)"
				strokeWidth="0.75"
			/>
			<path
				d="M4.8 8.65h14.4"
				stroke="var(--inno-home-folder-edge)"
				strokeWidth="0.9"
				strokeLinecap="round"
			/>
		</svg>
	);
}
