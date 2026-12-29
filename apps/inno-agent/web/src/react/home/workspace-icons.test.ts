import { access } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { WORKSPACE_ICONS } from "../../api/workspaces.js";
import {
	CLASSIC_WORKSPACE_ICON_ORDER,
	getWorkspaceIconPreset,
	LEGACY_FOLDER_PALETTES,
	NEW_WORKSPACE_ICON_ORDER,
	resolveLegacyFolderGlyph,
	resolveLegacyFolderPalette,
	resolveWorkspaceIcon,
	suggestWorkspaceIcon,
	TEMP_WORKSPACE_ICON_SRC,
	WORKSPACE_ICON_ORDER,
	WORKSPACE_ICON_PRESETS,
} from "./workspace-icons.js";

describe("workspace-icons", () => {
	it("bundles all 8 new SVGs plus temp.svg and includes all 7 classic presets", async () => {
		expect(WORKSPACE_ICON_ORDER).toEqual(WORKSPACE_ICONS);
		expect(NEW_WORKSPACE_ICON_ORDER).toHaveLength(8);
		expect(CLASSIC_WORKSPACE_ICON_ORDER).toHaveLength(7);

		const dir = new URL("../../../public/workspace-icons/", import.meta.url);
		for (const id of NEW_WORKSPACE_ICON_ORDER) {
			const preset = WORKSPACE_ICON_PRESETS[id];
			expect(preset.kind).toBe("svg");
			if (preset.kind === "svg") {
				expect(preset.src).toBe(`/workspace-icons/${id}.svg`);
			}
			await expect(access(new URL(`${id}.svg`, dir))).resolves.toBeUndefined();
		}
		for (const id of CLASSIC_WORKSPACE_ICON_ORDER) {
			expect(WORKSPACE_ICON_PRESETS[id].kind).toBe("classic");
		}
		expect(TEMP_WORKSPACE_ICON_SRC).toBe("/workspace-icons/temp.svg");
		await expect(access(new URL("temp.svg", dir))).resolves.toBeUndefined();
	});

	it("keeps legacy workspaces unset and resolves original palettes and keyword glyphs", () => {
		expect(getWorkspaceIconPreset(undefined)).toBeNull();
		expect(getWorkspaceIconPreset("temp" as never)).toBeNull();
		expect(getWorkspaceIconPreset("classic-lab")?.id).toBe("classic-lab");
		expect(LEGACY_FOLDER_PALETTES).toHaveLength(6);
		expect(resolveLegacyFolderPalette("ws-legacy")).toEqual(resolveLegacyFolderPalette("ws-legacy"));
		expect(resolveLegacyFolderGlyph("AI4Math 数学优化")).toBe("calc");
		expect(resolveLegacyFolderGlyph("备课与教案编写")).toBe("plan");
		expect(resolveLegacyFolderGlyph("Paper review")).toBe("lab");
		expect(resolveLegacyFolderGlyph("笔记整理")).toBe("note");
		expect(resolveLegacyFolderGlyph("阅读材料")).toBe("read");
		expect(resolveLegacyFolderGlyph("Teaching Webpage")).toBe("folder");
	});

	it("returns explicit new or classic icons and deterministically hashes legacy workspaces when forced", () => {
		expect(resolveWorkspaceIcon("bolt", "ws-1").id).toBe("bolt");
		expect(resolveWorkspaceIcon("classic-lab", "ws-1").id).toBe("classic-lab");
		const first = resolveWorkspaceIcon(undefined, "legacy-workspace-a");
		const second = resolveWorkspaceIcon(undefined, "legacy-workspace-a");
		expect(first).toEqual(second);
		expect(NEW_WORKSPACE_ICON_ORDER).toContain(first.id);
		expect(resolveWorkspaceIcon("temp" as never, "legacy-workspace-a")).toEqual(first);
	});

	it("suggests the least-used icon from the 8 new SVGs", () => {
		expect(suggestWorkspaceIcon([])).toBe("spark");
		expect(suggestWorkspaceIcon(["spark", "orbit"])).toBe("book");
		expect(suggestWorkspaceIcon(["classic-lab"])).toBe("spark");
		expect(suggestWorkspaceIcon(NEW_WORKSPACE_ICON_ORDER)).toBe("spark");
		expect(suggestWorkspaceIcon([...NEW_WORKSPACE_ICON_ORDER, "spark"])).toBe("orbit");
	});
});
