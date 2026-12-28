import type { ReactNode } from "react";
import { ASSET_ICON_SIZE, AssetIcon, FALLBACK_GLYPH_SIZE, IconBadgeFrame, type IconBadgeSize } from "../ui/index.js";
import { resolveSkillIconSrc } from "./skill-icons.js";

type SkillGlyphKind =
	| "cube"
	| "axis"
	| "exam"
	| "commentDoc"
	| "doc"
	| "layers"
	| "plan"
	| "chart"
	| "checklist"
	| "research"
	| "network"
	| "database"
	| "slides"
	| "canvas"
	| "code"
	| "search"
	| "media"
	| "mail"
	| "book";

type SkillGlyphAccent = "accent" | "success" | "warning" | "violet" | "neutral";

interface GlyphSpec {
	kind: SkillGlyphKind;
	accent: SkillGlyphAccent;
}

const ACCENT_COLOR: Record<SkillGlyphAccent, string> = {
	accent: "var(--inno-accent)",
	success: "var(--inno-success)",
	warning: "var(--inno-warning)",
	violet: "var(--inno-brand-2)",
	neutral: "var(--inno-text-muted)",
};

function resolveSkillGlyph(name?: string, category?: string): GlyphSpec {
	const id = (name ?? "").toLowerCase();

	if (id) {
		if (id.includes("solid-geometry") || id.includes("3d")) return { kind: "cube", accent: "violet" };
		if (id.includes("analytic-geometry") || id.includes("geometry")) return { kind: "axis", accent: "accent" };
		if (id.includes("comment-on-docx") || id.includes("comment")) return { kind: "commentDoc", accent: "accent" };
		if (id.includes("exam") || id.includes("grader") || id.includes("formative-assessment")) return { kind: "exam", accent: "warning" };
		if (id.includes("differentiation")) return { kind: "layers", accent: "success" };
		if (id.includes("unit-planner") || id.includes("scope-and-sequence") || id.includes("lesson-planning") || id.includes("instruction")) {
			return { kind: "plan", accent: "accent" };
		}
		if (id.includes("survey") || id.includes("questionnaire") || id.includes("scale") || id.includes("validity") || id.includes("reliability") || id.includes("evaluation")) {
			return { kind: "checklist", accent: "success" };
		}
		if (id.includes("sampling") || id.includes("data-cleaning") || id.includes("data-management")) {
			return { kind: "database", accent: "neutral" };
		}
		if (id.includes("statistics") || id.includes("quantitative") || id.includes("analytics") || id.includes("xlsx") || id.includes("meta-analysis")) {
			return { kind: "chart", accent: "accent" };
		}
		if (id.includes("mixed-methods") || id.includes("literature-map") || id.includes("framework") || id.includes("decomposition") || id.includes("router") || id.includes("understand") || id.includes("variable-identification")) {
			return { kind: "network", accent: "violet" };
		}
		if (id.includes("action-research") || id.includes("design-based") || id.includes("qualitative") || id.includes("research-question") || id.includes("storm-research") || id.includes("systematic-review") || id.includes("evidence-check") || id.includes("policy")) {
			return { kind: "research", accent: "warning" };
		}
		if (id.includes("slide") || id.includes("pptx")) return { kind: "slides", accent: "warning" };
		if (id.includes("comic") || id.includes("illustrat") || id.includes("infographic") || id.includes("canvas") || id.includes("theme-factory") || id.includes("algorithmic-art")) {
			return { kind: "canvas", accent: "violet" };
		}
		if (id.includes("video") || id.includes("youtube") || id.includes("dialogue")) return { kind: "media", accent: "warning" };
		if (id.includes("paper-lookup") || id.includes("citation") || id.includes("scholar") || id.includes("tavily") || id.includes("search")) {
			return { kind: "search", accent: "accent" };
		}
		if (id.includes("email") || id.includes("mail")) return { kind: "mail", accent: "accent" };
		if (id.includes("docx") || id.includes("pdf") || id.includes("coauthoring") || id.includes("markitdown") || id.includes("xhs")) {
			return { kind: "doc", accent: "accent" };
		}
		if (id.includes("mcp") || id.includes("webapp-testing") || id.includes("frontend") || id.includes("web-artifacts") || id.includes("claude-api") || id.includes("prompt") || id.includes("skill-creator") || id.includes("url-to-markdown")) {
			return { kind: "code", accent: "neutral" };
		}
		if (id.includes("tutor") || id.includes("ketang") || id.includes("learning-opportunities")) {
			return { kind: "book", accent: "success" };
		}
	}

	const key = (category ?? "").toLowerCase();
	if (key.includes("开发") || key.includes("dev") || key.includes("code") || key.includes("tool")) {
		return { kind: "code", accent: "neutral" };
	}
	if (key.includes("内容") || key.includes("创作") || key.includes("content") || key.includes("writ")) {
		return { kind: "canvas", accent: "violet" };
	}
	if (key.includes("文档") || key.includes("doc") || key.includes("office") || key.includes("file")) {
		return { kind: "doc", accent: "accent" };
	}
	if (key.includes("研究") || key.includes("检索") || key.includes("research") || key.includes("search")) {
		return { kind: "research", accent: "warning" };
	}
	return { kind: "book", accent: "success" };
}

/**
 * Hand-crafted duotone geometric glyphs (soft tinted fill + crisp stroke).
 * Avoids generic single-stroke icons and flat monotone category tiles.
 */
function renderGlyphPaths(kind: SkillGlyphKind): ReactNode {
	switch (kind) {
		case "cube":
			return (
				<>
					<path d="M12 3.2L19.5 7.4L12 11.6L4.5 7.4L12 3.2Z" fill="currentColor" fillOpacity="0.2" />
					<path d="M12 11.6V20.5L19.5 16.3V7.4L12 11.6Z" fill="currentColor" fillOpacity="0.09" />
					<path d="M12 3.2L19.5 7.4V16.3L12 20.5L4.5 16.3V7.4L12 3.2Z" />
					<path d="M4.5 7.4L12 11.6L19.5 7.4" />
					<path d="M12 11.6V20.5" />
				</>
			);
		case "axis":
			return (
				<>
					<path d="M5 17.5C7.5 17.5 8.5 8.5 12 8.5C15.5 8.5 16.5 14 19.5 14V19H5V17.5Z" fill="currentColor" fillOpacity="0.16" />
					<path d="M5 4.5V19H19.5" />
					<path d="M5.5 16.5C8 16.5 8.8 8.5 12 8.5C15.2 8.5 16.2 14 19 14" />
					<circle cx="12" cy="8.5" r="1.7" fill="currentColor" stroke="none" />
				</>
			);
		case "exam":
			return (
				<>
					<rect x="5" y="3.5" width="14" height="17" rx="2.5" fill="currentColor" fillOpacity="0.12" />
					<rect x="5" y="3.5" width="14" height="17" rx="2.5" />
					<path d="M8.5 9H15.5" />
					<path d="M8.5 13H12" />
					<path d="M12.5 16.2L14.2 17.8L17.2 14.5" />
				</>
			);
		case "commentDoc":
			return (
				<>
					<path d="M5 5.5C5 4.4 5.9 3.5 7 3.5H13.5V9H17.5V18.5C17.5 19.6 16.6 20.5 15.5 20.5H7C5.9 20.5 5 19.6 5 18.5V5.5Z" fill="currentColor" fillOpacity="0.1" />
					<path d="M13 3.5H7C5.9 3.5 5 4.4 5 5.5V18.5C5 19.6 5.9 20.5 7 20.5H15.5C16.6 20.5 17.5 19.6 17.5 18.5V13" />
					<path d="M8.5 13.5H13" />
					<path d="M8.5 16.8H11.8" />
					<path d="M13.2 4.2H19.2C20 4.2 20.6 4.8 20.6 5.6V9.2C20.6 10 20 10.6 19.2 10.6H16.2L14 12.2V10.6H13.2C12.4 10.6 11.8 10 11.8 9.2V5.6C11.8 4.8 12.4 4.2 13.2 4.2Z" fill="currentColor" fillOpacity="0.22" />
				</>
			);
		case "doc":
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
		case "layers":
			return (
				<>
					<path d="M12 4.2L19.5 8.2L12 12.2L4.5 8.2L12 4.2Z" fill="currentColor" fillOpacity="0.22" />
					<path d="M12 4.2L19.5 8.2L12 12.2L4.5 8.2L12 4.2Z" />
					<path d="M4.5 12.2L12 16.2L19.5 12.2" />
					<path d="M4.5 16.1L12 20.1L19.5 16.1" />
				</>
			);
		case "plan":
			return (
				<>
					<path d="M4.5 7C4.5 5.6 5.6 4.5 7 4.5H17C18.4 4.5 19.5 5.6 19.5 7V9.5H4.5V7Z" fill="currentColor" fillOpacity="0.2" />
					<rect x="4.5" y="4.5" width="15" height="15" rx="2.5" />
					<path d="M4.5 9.5H19.5" />
					<path d="M8.5 3V6" />
					<path d="M15.5 3V6" />
					<rect x="7.8" y="12.2" width="3.2" height="3.2" rx="0.8" fill="currentColor" fillOpacity="0.26" stroke="none" />
					<path d="M13.2 13.8H16.2" />
				</>
			);
		case "chart":
			return (
				<>
					<rect x="5" y="13" width="3.5" height="6.5" rx="1" fill="currentColor" fillOpacity="0.2" />
					<rect x="10.25" y="9.5" width="3.5" height="10" rx="1" fill="currentColor" fillOpacity="0.2" />
					<rect x="15.5" y="5.5" width="3.5" height="14" rx="1" fill="currentColor" fillOpacity="0.2" />
					<rect x="5" y="13" width="3.5" height="6.5" rx="1" />
					<rect x="10.25" y="9.5" width="3.5" height="10" rx="1" />
					<rect x="15.5" y="5.5" width="3.5" height="14" rx="1" />
				</>
			);
		case "checklist":
			return (
				<>
					<rect x="4.5" y="4" width="15" height="16" rx="2.5" fill="currentColor" fillOpacity="0.11" />
					<rect x="4.5" y="4" width="15" height="16" rx="2.5" />
					<path d="M7.8 9.2L9.2 10.6L11.6 8" />
					<path d="M13.5 9.3H16.5" />
					<path d="M7.8 14.7L9.2 16.1L11.6 13.5" />
					<path d="M13.5 14.8H16.5" />
				</>
			);
		case "research":
			return (
				<>
					<path d="M8 14.2H16L18.2 18C18.8 19 18.1 20.2 16.9 20.2H7.1C5.9 20.2 5.2 19 5.8 18L8 14.2Z" fill="currentColor" fillOpacity="0.22" />
					<path d="M9.5 4.2H14.5" />
					<path d="M10.2 4.2V9.8L5.8 18C5.2 19 5.9 20.2 7.1 20.2H16.9C18.1 20.2 18.8 19 18.2 18L13.8 9.8V4.2" />
					<path d="M8.2 14.2H15.8" />
				</>
			);
		case "network":
			return (
				<>
					<circle cx="12" cy="6.2" r="2.5" fill="currentColor" fillOpacity="0.22" />
					<circle cx="6.2" cy="17.2" r="2.3" fill="currentColor" fillOpacity="0.16" />
					<circle cx="17.8" cy="17.2" r="2.3" fill="currentColor" fillOpacity="0.16" />
					<path d="M10.8 8.4L7.4 15.1" />
					<path d="M13.2 8.4L16.6 15.1" />
					<path d="M8.5 17.2H15.5" />
					<circle cx="12" cy="6.2" r="2.5" />
					<circle cx="6.2" cy="17.2" r="2.3" />
					<circle cx="17.8" cy="17.2" r="2.3" />
				</>
			);
		case "database":
			return (
				<>
					<ellipse cx="12" cy="6.5" rx="6.8" ry="2.6" fill="currentColor" fillOpacity="0.22" />
					<ellipse cx="12" cy="6.5" rx="6.8" ry="2.6" />
					<path d="M5.2 6.5V17.5C5.2 18.9 8.2 20.1 12 20.1C15.8 20.1 18.8 18.9 18.8 17.5V6.5" />
					<path d="M5.2 12C5.2 13.4 8.2 14.6 12 14.6C15.8 14.6 18.8 13.4 18.8 12" />
				</>
			);
		case "slides":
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
		case "canvas":
			return (
				<>
					<rect x="4" y="4.5" width="16" height="15" rx="2.5" fill="currentColor" fillOpacity="0.1" />
					<path d="M4.5 16.8L9.2 12.2L12.6 15.2L15.4 12.6L19.5 16.8V17.5C19.5 18.6 18.6 19.5 17.5 19.5H6.5C5.4 19.5 4.5 18.6 4.5 17.5V16.8Z" fill="currentColor" fillOpacity="0.22" stroke="none" />
					<rect x="4" y="4.5" width="16" height="15" rx="2.5" />
					<circle cx="9" cy="8.8" r="1.4" fill="currentColor" stroke="none" />
					<path d="M4.6 16.5L9.2 12.2L12.6 15.2L15.4 12.6L19.4 16.5" />
				</>
			);
		case "code":
			return (
				<>
					<path d="M4 7C4 5.6 5.1 4.5 6.5 4.5H17.5C18.9 4.5 20 5.6 20 7V8.8H4V7Z" fill="currentColor" fillOpacity="0.2" />
					<rect x="4" y="4.5" width="16" height="15" rx="2.5" />
					<path d="M4 8.8H20" />
					<path d="M8 12.2L10.5 14.3L8 16.4" />
					<path d="M12.5 16.4H16" />
				</>
			);
		case "search":
			return (
				<>
					<circle cx="10.8" cy="10.8" r="6" fill="currentColor" fillOpacity="0.16" />
					<circle cx="10.8" cy="10.8" r="6" />
					<path d="M15.4 15.4L19.6 19.6" />
					<path d="M8.6 10.8H13" />
				</>
			);
		case "media":
			return (
				<>
					<rect x="3.8" y="5" width="16.4" height="14" rx="2.5" fill="currentColor" fillOpacity="0.12" />
					<rect x="3.8" y="5" width="16.4" height="14" rx="2.5" />
					<path d="M10.2 9.2L15.2 12L10.2 14.8V9.2Z" fill="currentColor" fillOpacity="0.3" />
					<path d="M10.2 9.2L15.2 12L10.2 14.8V9.2Z" />
				</>
			);
		case "mail":
			return (
				<>
					<rect x="3.8" y="5.5" width="16.4" height="13" rx="2.2" fill="currentColor" fillOpacity="0.12" />
					<path d="M4.4 6.5L12 12.4L19.6 6.5" fill="currentColor" fillOpacity="0.14" />
					<rect x="3.8" y="5.5" width="16.4" height="13" rx="2.2" />
					<path d="M4.6 6.8L12 12.4L19.4 6.8" />
				</>
			);
		case "book":
		default:
			return (
				<>
					<path d="M4.5 6C4.5 5.2 5.2 4.5 6 4.5H9.8C11 4.5 12 5.5 12 6.7V19C12 18 11.1 17.2 10 17.2H6C5.2 17.2 4.5 16.5 4.5 15.7V6Z" fill="currentColor" fillOpacity="0.16" />
					<path d="M19.5 6C19.5 5.2 18.8 4.5 18 4.5H14.2C13 4.5 12 5.5 12 6.7V19C12 18 12.9 17.2 14 17.2H18C18.8 17.2 19.5 16.5 19.5 15.7V6Z" fill="currentColor" fillOpacity="0.08" />
					<path d="M12 6.7C12 5.5 11 4.5 9.8 4.5H6C5.2 4.5 4.5 5.2 4.5 6V15.7C4.5 16.5 5.2 17.2 6 17.2H10C11.1 17.2 12 18 12 19V6.7Z" />
					<path d="M12 6.7C12 5.5 13 4.5 14.2 4.5H18C18.8 4.5 19.5 5.2 19.5 6V15.7C19.5 16.5 18.8 17.2 18 17.2H14C12.9 17.2 12 18 12 19" />
				</>
			);
	}
}

function FallbackSkillGlyph({
	name,
	category,
	size = 18,
}: {
	name?: string;
	category?: string;
	size?: number;
}) {
	const spec = resolveSkillGlyph(name, category);
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={1.7}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			style={{ color: ACCENT_COLOR[spec.accent] }}
		>
			{renderGlyphPaths(spec.kind)}
		</svg>
	);
}

/** Returns whether a curated color SVG icon exists for the given skill name. */
export function hasSkillIcon(name?: string): boolean {
	return Boolean(resolveSkillIconSrc(name));
}

export function SkillGlyph({
	name,
	category,
	size = 18,
	fallbackSize,
}: {
	name?: string;
	category?: string;
	size?: number;
	fallbackSize?: number;
}) {
	return (
		<AssetIcon
			src={resolveSkillIconSrc(name)}
			size={size}
			fallback={<FallbackSkillGlyph name={name} category={category} size={fallbackSize ?? size} />}
		/>
	);
}

/**
 * Borderless icon slot displaying the skill's bundled SVG icon,
 * falling back to a duotone geometric glyph for custom or unrecognized skills.
 */
export function SkillBadge({
	name,
	category,
	size = "md",
	className = "",
}: {
	name?: string;
	category?: string;
	size?: IconBadgeSize;
	className?: string;
}) {
	const src = resolveSkillIconSrc(name);
	return (
		<IconBadgeFrame size={size} className={className}>
			<AssetIcon
				src={src}
				size={ASSET_ICON_SIZE[size]}
				fallback={<FallbackSkillGlyph name={name} category={category} size={FALLBACK_GLYPH_SIZE[size]} />}
			/>
		</IconBadgeFrame>
	);
}
