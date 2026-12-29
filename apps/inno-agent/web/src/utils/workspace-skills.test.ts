import { describe, expect, it } from "vitest";
import type { WorkspaceMeta } from "../api/workspaces.js";
import {
	buildWorkspaceSkillToggleUpdate,
	getSkillWorkspaceUsages,
	getWorkspaceVisibleSkillNames,
	resolveEffectiveWorkspaceSkillScope,
} from "./workspace-skills.js";

function makeWorkspace(overrides: Partial<WorkspaceMeta> & { id: string; name: string }): WorkspaceMeta {
	return {
		relPath: overrides.id,
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
		isTemp: false,
		...overrides,
	};
}

describe("workspace-skills helpers", () => {
	it("resolves effective skillScope matching backend rules", () => {
		expect(resolveEffectiveWorkspaceSkillScope(null)).toBe("all");
		expect(resolveEffectiveWorkspaceSkillScope(makeWorkspace({ id: "w1", name: "Legacy" }))).toBe("all");
		expect(resolveEffectiveWorkspaceSkillScope(makeWorkspace({ id: "w2", name: "NormalWithPrivate", privateSkillNames: ["priv"] }))).toBe("all");
		expect(resolveEffectiveWorkspaceSkillScope(makeWorkspace({ id: "preset-demo", name: "Preset", privateSkillNames: ["priv"] }))).toBe("selected");
		expect(resolveEffectiveWorkspaceSkillScope(makeWorkspace({ id: "tmp", name: "Temp", isTemp: true, privateSkillNames: ["priv"] }))).toBe("all");
		expect(resolveEffectiveWorkspaceSkillScope(makeWorkspace({ id: "channel-feishu", name: "Feishu", privateSkillNames: ["priv"] }))).toBe("all");
		expect(resolveEffectiveWorkspaceSkillScope(makeWorkspace({ id: "w3", name: "Picked", skillNames: ["docx"] }))).toBe("selected");
		expect(resolveEffectiveWorkspaceSkillScope(makeWorkspace({ id: "preset-all", name: "ExplicitAll", skillScope: "all", privateSkillNames: ["priv"] }))).toBe("all");
		expect(resolveEffectiveWorkspaceSkillScope(makeWorkspace({ id: "w5", name: "StrictEmpty", skillScope: "selected", skillNames: [] }))).toBe("selected");
	});

	it("computes visible skill names for composer filtering including linked private skills", () => {
		const linked = makeWorkspace({ id: "ws-b", name: "B", privateSkillNames: ["b-priv"], skillNames: ["b-global"] });
		const activeSelected = makeWorkspace({
			id: "ws-a",
			name: "A",
			skillScope: "selected",
			skillNames: ["math-prep"],
			privateSkillNames: ["a-priv"],
			linkedWorkspaceIds: ["ws-b"],
		});
		const activeAll = makeWorkspace({ id: "ws-all", name: "All", skillScope: "all" });

		expect(getWorkspaceVisibleSkillNames(activeAll, [activeAll, linked])).toBeNull();
		const visible = getWorkspaceVisibleSkillNames(activeSelected, [activeSelected, linked]);
		expect(visible).not.toBeNull();
		expect([...visible!].sort()).toEqual(["a-priv", "b-priv", "math-prep"]);
	});

	it("lists explicit and private workspace usages while excluding temp/channel and unpicked all-mode workspaces", () => {
		const workspaces: WorkspaceMeta[] = [
			makeWorkspace({ id: "ws-all", name: "Legacy All" }),
			makeWorkspace({ id: "ws-picked", name: "Math Prep", skillScope: "selected", skillNames: ["docx"] }),
			makeWorkspace({ id: "ws-priv", name: "Preset", privateSkillNames: ["docx"] }),
			makeWorkspace({ id: "tmp", name: "Temp", isTemp: true, skillNames: ["docx"] }),
			makeWorkspace({ id: "channel-feishu", name: "Feishu", skillNames: ["docx"] }),
		];

		expect(getSkillWorkspaceUsages("docx", workspaces)).toEqual([
			{ id: "ws-picked", name: "Math Prep", kind: "selected" },
			{ id: "ws-priv", name: "Preset", kind: "private" },
		]);
	});

	it("builds workspace toggle update payload that switches to selected mode", () => {
		const ws = makeWorkspace({ id: "ws-1", name: "W1", skillScope: "all", skillNames: [] });
		expect(buildWorkspaceSkillToggleUpdate(ws, "docx", true)).toEqual({
			skillScope: "selected",
			skillNames: ["docx"],
		});
		const assigned = makeWorkspace({ id: "ws-1", name: "W1", skillScope: "selected", skillNames: ["docx", "pptx"] });
		expect(buildWorkspaceSkillToggleUpdate(assigned, "docx", false)).toEqual({
			skillScope: "selected",
			skillNames: ["pptx"],
		});
	});
});
