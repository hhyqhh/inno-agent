import { Puzzle } from "lucide-react";
import type { PluginId } from "../../types/plugins.js";
import { ASSET_ICON_SIZE, AssetIcon, FALLBACK_GLYPH_SIZE, IconBadgeFrame, type IconBadgeSize } from "../ui/index.js";

const base = import.meta.env?.BASE_URL || "/";
const prefix = base.endsWith("/") ? base : `${base}/`;
const PLUGIN_ICON_DIR = `${prefix}plugin-icons`;

/** Bundled SVG paths under `public/plugin-icons/` keyed by built-in plugin id. */
export const PLUGIN_ICONS: Record<PluginId, string> = {
	"office-engine": `${PLUGIN_ICON_DIR}/office-engine.svg`,
	"word-editor": `${PLUGIN_ICON_DIR}/word-editor.svg`,
	"xlsx-editor": `${PLUGIN_ICON_DIR}/xlsx-editor.svg`,
	"pptx-editor": `${PLUGIN_ICON_DIR}/pptx-editor.svg`,
	"computer-use": `${PLUGIN_ICON_DIR}/computer-use.svg`,
	codemode: `${PLUGIN_ICON_DIR}/codemode.svg`,
	"generative-ui": `${PLUGIN_ICON_DIR}/generative-ui.svg`,
};

export const PLUGIN_FALLBACK_ACCENT: Record<PluginId, string> = {
	"office-engine": "var(--inno-accent)",
	"word-editor": "var(--inno-accent)",
	"xlsx-editor": "var(--inno-success)",
	"pptx-editor": "var(--inno-warning)",
	"computer-use": "var(--inno-brand-2)",
	codemode: "var(--inno-text-muted)",
	"generative-ui": "var(--inno-accent)",
};

/**
 * Borderless icon slot displaying the plugin's bundled SVG icon,
 * falling back to a puzzle glyph if loading fails.
 */
export function PluginBadge({
	id,
	size = "md",
	className = "",
}: {
	id: PluginId;
	size?: IconBadgeSize;
	className?: string;
}) {
	return (
		<IconBadgeFrame size={size} className={className}>
			<AssetIcon
				src={PLUGIN_ICONS[id]}
				size={ASSET_ICON_SIZE[size]}
				fallback={
					<Puzzle
						size={FALLBACK_GLYPH_SIZE[size]}
						style={{ color: PLUGIN_FALLBACK_ACCENT[id] ?? "var(--inno-text-muted)" }}
						aria-hidden="true"
					/>
				}
			/>
		</IconBadgeFrame>
	);
}
