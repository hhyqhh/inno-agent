import { useId } from "react";
import { BookOpen, Calculator, FlaskConical, Folder, NotebookPen, PencilLine, Sparkles } from "lucide-react";
import type { WorkspaceIconId } from "../../api/workspaces.js";
import {
	getWorkspaceIconPreset,
	resolveLegacyFolderGlyph,
	resolveLegacyFolderPalette,
	TEMP_WORKSPACE_ICON_SRC,
	type ClassicWorkspaceGlyph,
} from "./workspace-icons.js";

const CLASSIC_GLYPHS = {
	calc: Calculator,
	spark: Sparkles,
	plan: PencilLine,
	lab: FlaskConical,
	read: BookOpen,
	note: NotebookPen,
	folder: Folder,
} as const satisfies Record<ClassicWorkspaceGlyph, typeof Folder>;

export interface WorkspaceFolderIconProps {
	size?: number;
	variant?: "flat" | "layered";
	/** Explicit workspace icon id persisted on the workspace metadata; omit to render the original legacy artwork. */
	icon?: WorkspaceIconId;
	/** Render the dedicated clock folder artwork for the temporary workspace. */
	isTemp?: boolean;
	/** Deterministic tint key (typically workspace ID) for legacy workspaces without `icon`. */
	toneKey?: string;
	/** Optional workspace name + skills to pick the original inner glyph on legacy layered folders. */
	label?: string;
	skills?: readonly string[];
	className?: string;
}

/** Workspace folder artwork; `flat` keeps neutral theme tokens while `layered` renders bundled SVGs or original/classic 3D layered folders. */
export function WorkspaceFolderIcon({
	size = 20,
	variant = "flat",
	icon,
	isTemp = false,
	toneKey,
	label,
	skills,
	className = "",
}: WorkspaceFolderIconProps) {
	const gradientId = useId();
	const paperGradId = useId();

	if (variant === "layered") {
		if (isTemp) {
			const width = Math.round(size * (112 / 94));
			return (
				<img
					src={TEMP_WORKSPACE_ICON_SRC}
					width={width}
					height={size}
					alt=""
					aria-hidden="true"
					draggable={false}
					className={`inno-home-folder-art block flex-none object-contain drop-shadow-[0_2px_3px_rgba(41,69,134,0.09)] transition-transform duration-150 ${className}`}
				/>
			);
		}

		const preset = getWorkspaceIconPreset(icon);
		if (preset?.kind === "svg") {
			// Preserve native 112:94 SVG aspect ratio.
			const width = Math.round(size * (112 / 94));
			return (
				<img
					src={preset.src}
					width={width}
					height={size}
					alt=""
					aria-hidden="true"
					draggable={false}
					className={`inno-home-folder-art block flex-none object-contain drop-shadow-[0_2px_3px_rgba(41,69,134,0.09)] transition-transform duration-150 ${className}`}
				/>
			);
		}

		// Preserve the exact original palette + keyword glyph for legacy workspaces without an explicit `icon`.
		const palette = preset?.kind === "classic"
			? preset.palette
			: resolveLegacyFolderPalette(toneKey || label || "default");
		const glyph = preset?.kind === "classic"
			? preset.glyph
			: resolveLegacyFolderGlyph(label, skills);
		const Glyph = CLASSIC_GLYPHS[glyph];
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
