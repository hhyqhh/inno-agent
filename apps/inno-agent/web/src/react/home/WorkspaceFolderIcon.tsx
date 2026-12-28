import { useId } from "react";
import { BookOpen, Calculator, FlaskConical, Folder, NotebookPen, PencilLine, Sparkles } from "lucide-react";

const FOLDER_PALETTES = [
	{ mid: "#43a4ff", top: "#a2d9ff", deep: "#3580f3" },
	{ mid: "#9a75ff", top: "#d5c0ff", deep: "#8155ed" },
	{ mid: "#ffb34a", top: "#ffd891", deep: "#eb8c27" },
	{ mid: "#23c3a7", top: "#94ead6", deep: "#11a892" },
	{ mid: "#51b4dd", top: "#b5f4ff", deep: "#257aba" },
	{ mid: "#fc8892", top: "#ffc5b8", deep: "#eb6478" },
] as const;

function hashKey(input: string): number {
	let hash = 0;
	for (let i = 0; i < input.length; i++) {
		hash = ((hash << 5) - hash + input.charCodeAt(i)) | 0;
	}
	return Math.abs(hash);
}

function resolveFolderGlyph(label = "", skills: readonly string[] = []) {
	const text = `${label} ${skills.join(" ")}`.toLowerCase();
	if (text.includes("math") || text.includes("数学") || text.includes("几何") || text.includes("统计")) return Calculator;
	if (text.includes("lean") || text.includes("proof") || text.includes("ai4")) return Sparkles;
	if (text.includes("research") || text.includes("paper") || text.includes("研究") || text.includes("文献")) return FlaskConical;
	if (text.includes("plan") || text.includes("教案") || text.includes("备课")) return PencilLine;
	if (text.includes("note") || text.includes("笔记")) return NotebookPen;
	if (text.includes("read") || text.includes("课") || text.includes("阅读")) return BookOpen;
	return Folder;
}

export interface WorkspaceFolderIconProps {
	size?: number;
	variant?: "flat" | "layered";
	/** Deterministic tint key (typically workspace ID). */
	toneKey?: string;
	/** Optional workspace name + skills to pick a subtle inner glyph on layered folders. */
	label?: string;
	skills?: readonly string[];
	className?: string;
}

/** Crafted layered folder glyph; `flat` keeps neutral theme tokens while `layered` renders the colorful 3D folder artwork. */
export function WorkspaceFolderIcon({
	size = 20,
	variant = "flat",
	toneKey,
	label,
	skills,
	className = "",
}: WorkspaceFolderIconProps) {
	const gradientId = useId();
	const paperGradId = useId();

	if (variant === "layered") {
		const palette = FOLDER_PALETTES[hashKey(toneKey || label || "default") % FOLDER_PALETTES.length];
		const Glyph = resolveFolderGlyph(label, skills);
		const width = Math.round(size * (56 / 46));
		return (
			<svg
				className={`inno-home-folder-art block flex-none drop-shadow-[0_3px_3px_rgba(41,69,134,0.09)] transition-transform duration-150 ${className}`}
				width={width}
				height={size}
				viewBox="0 0 56 46"
				fill="none"
				aria-hidden="true"
			>
				<defs>
					<linearGradient id={paperGradId} x1="0" y1="0" x2=".16" y2="1">
						<stop stopColor={palette.top} />
						<stop offset="1" stopColor={palette.mid} />
					</linearGradient>
					<linearGradient id={gradientId} x1="0" y1="0" x2=".25" y2="1">
						<stop stopColor={palette.top} />
						<stop offset=".63" stopColor={palette.mid} />
						<stop offset="1" stopColor={palette.deep} />
					</linearGradient>
				</defs>
				<path fill={palette.deep} d="M4 9Q4 4 9 4H21C25 4 25 9 29 9H46Q51 9 51 14V36Q51 41 46 41H10Q5 41 5 36Z" />
				<rect x="9" y="10" width="38" height="25" rx="3.2" fill={`url(#${paperGradId})`} transform="rotate(-6 28 22)" />
				<rect x="9" y="13" width="39" height="22" rx="3" fill="var(--inno-surface)" transform="rotate(-2 28 22)" />
				<path
					d="M3.8 21.5Q3.4 17 8 17H49Q53.7 17 53 21.5L51 37Q50.5 42 45.5 42H11Q6.4 42 5.8 37Z"
					fill={`url(#${gradientId})`}
					stroke="rgba(255,255,255,0.5)"
					strokeWidth="0.7"
				/>
				<Glyph x="20.5" y="21.6" width="15.5" height="15.5" strokeWidth={2.1} stroke="white" opacity={0.98} />
			</svg>
		);
	}

	return (
		<svg className={`inno-home-folder-svg block flex-none ${className}`} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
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
