import type { ReactNode } from "react";
import type { PluginId } from "../../types/plugins.js";

type PluginGlyphAccent = "accent" | "success" | "warning" | "violet" | "neutral";

const ACCENT_COLOR: Record<PluginGlyphAccent, string> = {
	accent: "var(--inno-accent)",
	success: "var(--inno-success)",
	warning: "var(--inno-warning)",
	violet: "var(--inno-brand-2)",
	neutral: "var(--inno-text-muted)",
};

const PLUGIN_ACCENT: Record<PluginId, PluginGlyphAccent> = {
	"office-engine": "accent",
	"word-editor": "accent",
	"xlsx-editor": "success",
	"pptx-editor": "warning",
	"computer-use": "violet",
	codemode: "neutral",
};

/**
 * Hand-crafted duotone geometric glyphs matching SkillGlyph's calm, editorial
 * language: soft tinted fill + crisp 1.7px stroke on a neutral paper badge.
 */
function renderPluginGlyphPaths(id: PluginId): ReactNode {
	switch (id) {
		case "office-engine":
			return (
				<>
					<path d="M12 4.2L19.5 8.2L12 12.2L4.5 8.2L12 4.2Z" fill="currentColor" fillOpacity="0.22" />
					<path d="M12 4.2L19.5 8.2L12 12.2L4.5 8.2L12 4.2Z" />
					<path d="M4.5 12.2L12 16.2L19.5 12.2" />
					<path d="M4.5 16.1L12 20.1L19.5 16.1" />
				</>
			);
		case "word-editor":
			return (
				<>
					<path d="M6 3.5H13.5L18 8V18.5C18 19.6 17.1 20.5 16 20.5H8C6.9 20.5 6 19.6 6 18.5V3.5Z" fill="currentColor" fillOpacity="0.12" />
					<path d="M13.5 3.5V8H18" fill="currentColor" fillOpacity="0.2" />
					<path d="M6 5.5C6 4.4 6.9 3.5 8 3.5H13.5L18 8V18.5C18 19.6 17.1 20.5 16 20.5H8C6.9 20.5 6 19.6 6 18.5V5.5Z" />
					<path d="M13.5 3.5V8H18" />
					<path d="M9 12.2H15" />
					<path d="M9 15.8H13.2" />
				</>
			);
		case "xlsx-editor":
			return (
				<>
					<path d="M4.5 6.8C4.5 5.5 5.5 4.5 6.8 4.5H17.2C18.5 4.5 19.5 5.5 19.5 6.8V9.2H4.5V6.8Z" fill="currentColor" fillOpacity="0.2" />
					<rect x="4.5" y="4.5" width="15" height="15" rx="2.3" fill="currentColor" fillOpacity="0.08" />
					<rect x="4.5" y="4.5" width="15" height="15" rx="2.3" />
					<path d="M4.5 9.2H19.5" />
					<path d="M4.5 14.3H19.5" />
					<path d="M9.8 9.2V19.5" />
				</>
			);
		case "pptx-editor":
			return (
				<>
					<rect x="3.8" y="4.8" width="16.4" height="11.2" rx="2" fill="currentColor" fillOpacity="0.14" />
					<rect x="3.8" y="4.8" width="16.4" height="11.2" rx="2" />
					<rect x="6.5" y="7.6" width="5.2" height="5.4" rx="1" fill="currentColor" fillOpacity="0.24" stroke="none" />
					<path d="M13.8 8.8H17.2" />
					<path d="M13.8 11.8H16.5" />
					<path d="M12 16V19.5" />
					<path d="M8.8 19.5H15.2" />
				</>
			);
		case "computer-use":
			return (
				<>
					<rect x="3.8" y="4.5" width="16.4" height="11.4" rx="2.2" fill="currentColor" fillOpacity="0.13" />
					<rect x="3.8" y="4.5" width="16.4" height="11.4" rx="2.2" />
					<path d="M9.5 19.5H14.5" />
					<path d="M12 15.9V19.5" />
					<path d="M10.4 8.2L14.4 10.6L12.4 11.2L11.8 13.2L10.4 8.2Z" fill="currentColor" fillOpacity="0.28" />
				</>
			);
		case "codemode":
			return (
				<>
					<path d="M4 7C4 5.6 5.1 4.5 6.5 4.5H17.5C18.9 4.5 20 5.6 20 7V8.8H4V7Z" fill="currentColor" fillOpacity="0.2" />
					<rect x="4" y="4.5" width="16" height="15" rx="2.5" />
					<path d="M4 8.8H20" />
					<path d="M8 12.2L10.5 14.3L8 16.4" />
					<path d="M12.5 16.4H16" />
				</>
			);
	}
}

const BADGE_SIZE_CLASS = {
	sm: "h-8 w-8 rounded-lg",
	md: "h-9 w-9 rounded-lg",
	lg: "h-11 w-11 rounded-lg",
} as const;

const GLYPH_SIZE = {
	sm: 16,
	md: 18,
	lg: 22,
} as const;

export function PluginBadge({
	id,
	size = "md",
	className = "",
}: {
	id: PluginId;
	size?: "sm" | "md" | "lg";
	className?: string;
}) {
	return (
		<span
			aria-hidden="true"
			className={`flex shrink-0 items-center justify-center border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] ${BADGE_SIZE_CLASS[size]}${className ? ` ${className}` : ""}`}
		>
			<svg
				width={GLYPH_SIZE[size]}
				height={GLYPH_SIZE[size]}
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				strokeWidth={1.7}
				strokeLinecap="round"
				strokeLinejoin="round"
				style={{ color: ACCENT_COLOR[PLUGIN_ACCENT[id]] }}
			>
				{renderPluginGlyphPaths(id)}
			</svg>
		</span>
	);
}
