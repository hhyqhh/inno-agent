import type { WorkspaceIconId } from "../../api/workspaces.js";

export type ClassicWorkspaceGlyph = "calc" | "spark" | "plan" | "lab" | "read" | "note" | "folder";

export interface ClassicFolderPalette {
	mid: string;
	top: string;
	deep: string;
}

export const NEW_WORKSPACE_ICON_ORDER = [
	"spark",
	"orbit",
	"book",
	"leaf",
	"bloom",
	"bolt",
	"wave",
	"cube",
] as const satisfies readonly WorkspaceIconId[];

export const CLASSIC_WORKSPACE_ICON_ORDER = [
	"classic-calc",
	"classic-spark",
	"classic-plan",
	"classic-lab",
	"classic-read",
	"classic-note",
	"classic-folder",
] as const satisfies readonly WorkspaceIconId[];

export const WORKSPACE_ICON_ORDER: readonly WorkspaceIconId[] = [
	...NEW_WORKSPACE_ICON_ORDER,
	...CLASSIC_WORKSPACE_ICON_ORDER,
];

const base = import.meta.env?.BASE_URL || "/";
const prefix = base.endsWith("/") ? base : `${base}/`;
const WORKSPACE_ICON_DIR = `${prefix}workspace-icons`;

export const TEMP_WORKSPACE_ICON_SRC = `${WORKSPACE_ICON_DIR}/temp.svg`;

export type WorkspaceIconPreset =
	| {
		kind: "svg";
		id: (typeof NEW_WORKSPACE_ICON_ORDER)[number];
		labelKey: string;
		zhLabel: string;
		src: string;
	}
	| {
		kind: "classic";
		id: (typeof CLASSIC_WORKSPACE_ICON_ORDER)[number];
		labelKey: string;
		zhLabel: string;
		palette: ClassicFolderPalette;
		glyph: ClassicWorkspaceGlyph;
	};

export const WORKSPACE_ICON_PRESETS: Record<WorkspaceIconId, WorkspaceIconPreset> = {
	spark: { kind: "svg", id: "spark", labelKey: "workspace.icons.spark", zhLabel: "星光", src: `${WORKSPACE_ICON_DIR}/spark.svg` },
	orbit: { kind: "svg", id: "orbit", labelKey: "workspace.icons.orbit", zhLabel: "星球", src: `${WORKSPACE_ICON_DIR}/orbit.svg` },
	book: { kind: "svg", id: "book", labelKey: "workspace.icons.book", zhLabel: "书本", src: `${WORKSPACE_ICON_DIR}/book.svg` },
	leaf: { kind: "svg", id: "leaf", labelKey: "workspace.icons.leaf", zhLabel: "新叶", src: `${WORKSPACE_ICON_DIR}/leaf.svg` },
	bloom: { kind: "svg", id: "bloom", labelKey: "workspace.icons.bloom", zhLabel: "花朵", src: `${WORKSPACE_ICON_DIR}/bloom.svg` },
	bolt: { kind: "svg", id: "bolt", labelKey: "workspace.icons.bolt", zhLabel: "闪电", src: `${WORKSPACE_ICON_DIR}/bolt.svg` },
	wave: { kind: "svg", id: "wave", labelKey: "workspace.icons.wave", zhLabel: "波浪", src: `${WORKSPACE_ICON_DIR}/wave.svg` },
	cube: { kind: "svg", id: "cube", labelKey: "workspace.icons.cube", zhLabel: "方块", src: `${WORKSPACE_ICON_DIR}/cube.svg` },
	"classic-calc": {
		kind: "classic",
		id: "classic-calc",
		labelKey: "workspace.icons.classic-calc",
		zhLabel: "数学",
		palette: { mid: "#43a4ff", top: "#a2d9ff", deep: "#3580f3" },
		glyph: "calc",
	},
	"classic-spark": {
		kind: "classic",
		id: "classic-spark",
		labelKey: "workspace.icons.classic-spark",
		zhLabel: "灵感",
		palette: { mid: "#9a75ff", top: "#d5c0ff", deep: "#8155ed" },
		glyph: "spark",
	},
	"classic-plan": {
		kind: "classic",
		id: "classic-plan",
		labelKey: "workspace.icons.classic-plan",
		zhLabel: "教案",
		palette: { mid: "#ffb34a", top: "#ffd891", deep: "#eb8c27" },
		glyph: "plan",
	},
	"classic-lab": {
		kind: "classic",
		id: "classic-lab",
		labelKey: "workspace.icons.classic-lab",
		zhLabel: "实验",
		palette: { mid: "#23c3a7", top: "#94ead6", deep: "#11a892" },
		glyph: "lab",
	},
	"classic-read": {
		kind: "classic",
		id: "classic-read",
		labelKey: "workspace.icons.classic-read",
		zhLabel: "阅读",
		palette: { mid: "#51b4dd", top: "#b5f4ff", deep: "#257aba" },
		glyph: "read",
	},
	"classic-note": {
		kind: "classic",
		id: "classic-note",
		labelKey: "workspace.icons.classic-note",
		zhLabel: "笔记",
		palette: { mid: "#fc8892", top: "#ffc5b8", deep: "#eb6478" },
		glyph: "note",
	},
	"classic-folder": {
		kind: "classic",
		id: "classic-folder",
		labelKey: "workspace.icons.classic-folder",
		zhLabel: "文件夹",
		palette: { mid: "#43a4ff", top: "#a2d9ff", deep: "#3580f3" },
		glyph: "folder",
	},
};

function hashKey(input: string): number {
	let hash = 0;
	for (let i = 0; i < input.length; i++) {
		hash = ((hash << 5) - hash + input.charCodeAt(i)) | 0;
	}
	return Math.abs(hash);
}

/** Original layered folder palettes restored verbatim for legacy workspaces without an explicit `icon`. */
export const LEGACY_FOLDER_PALETTES: readonly ClassicFolderPalette[] = [
	{ mid: "#43a4ff", top: "#a2d9ff", deep: "#3580f3" },
	{ mid: "#9a75ff", top: "#d5c0ff", deep: "#8155ed" },
	{ mid: "#ffb34a", top: "#ffd891", deep: "#eb8c27" },
	{ mid: "#23c3a7", top: "#94ead6", deep: "#11a892" },
	{ mid: "#51b4dd", top: "#b5f4ff", deep: "#257aba" },
	{ mid: "#fc8892", top: "#ffc5b8", deep: "#eb6478" },
];

export function resolveLegacyFolderPalette(fallbackKey = "default"): ClassicFolderPalette {
	return LEGACY_FOLDER_PALETTES[hashKey(fallbackKey || "default") % LEGACY_FOLDER_PALETTES.length]!;
}

export function resolveLegacyFolderGlyph(label = "", skills: readonly string[] = []): ClassicWorkspaceGlyph {
	const text = `${label} ${skills.join(" ")}`.toLowerCase();
	if (text.includes("math") || text.includes("数学") || text.includes("几何") || text.includes("统计")) return "calc";
	if (text.includes("lean") || text.includes("proof") || text.includes("ai4")) return "spark";
	if (text.includes("research") || text.includes("paper") || text.includes("研究") || text.includes("文献")) return "lab";
	if (text.includes("plan") || text.includes("教案") || text.includes("备课")) return "plan";
	if (text.includes("note") || text.includes("笔记")) return "note";
	if (text.includes("read") || text.includes("课") || text.includes("阅读")) return "read";
	return "folder";
}

/** Resolve an explicit workspace icon preset; returns `null` when unset so callers render the legacy artwork. */
export function getWorkspaceIconPreset(iconId: WorkspaceIconId | undefined): WorkspaceIconPreset | null {
	if (iconId && iconId in WORKSPACE_ICON_PRESETS) {
		return WORKSPACE_ICON_PRESETS[iconId];
	}
	return null;
}

/**
 * Resolve an explicit workspace icon (new SVG or classic layered folder),
 * falling back to a stable hash across the 8 new SVGs only when a concrete preset is needed.
 */
export function resolveWorkspaceIcon(
	iconId: WorkspaceIconId | undefined,
	fallbackKey = "default",
): WorkspaceIconPreset {
	return getWorkspaceIconPreset(iconId)
		?? WORKSPACE_ICON_PRESETS[NEW_WORKSPACE_ICON_ORDER[hashKey(fallbackKey || "default") % NEW_WORKSPACE_ICON_ORDER.length]!];
}

/**
 * Pick the least-used icon from the 8 new SVGs so newly created workspaces
 * stay visually distinct by default.
 */
export function suggestWorkspaceIcon(
	usedIcons: ReadonlyArray<WorkspaceIconId | undefined>,
): WorkspaceIconId {
	const counts = new Map<WorkspaceIconId, number>(NEW_WORKSPACE_ICON_ORDER.map((id) => [id, 0]));
	for (const icon of usedIcons) {
		if (icon && counts.has(icon)) {
			counts.set(icon, (counts.get(icon) ?? 0) + 1);
		}
	}
	let best: WorkspaceIconId = NEW_WORKSPACE_ICON_ORDER[0]!;
	let bestCount = Number.POSITIVE_INFINITY;
	for (const id of NEW_WORKSPACE_ICON_ORDER) {
		const count = counts.get(id) ?? 0;
		if (count < bestCount) {
			best = id;
			bestCount = count;
		}
	}
	return best;
}
