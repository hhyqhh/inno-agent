// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

const mockSaveHomeQuickSkills = vi.fn(async (..._args: unknown[]) => ({}));
const mockSyncHomeQuickSkillsMap = vi.fn(async (..._args: unknown[]) => ({}));

vi.mock("../api/settings.js", () => ({
	saveHomeQuickSkills: (...args: unknown[]) => mockSaveHomeQuickSkills(...args),
	syncHomeQuickSkillsMap: (...args: unknown[]) => mockSyncHomeQuickSkillsMap(...args),
}));

import {
	resolveHomeQuickSkillsKey,
	TEMP_WORKSPACE_QUICK_SKILLS_KEY,
	useHomeQuickSkillsStore,
} from "./home-quick-skills-store.js";

afterEach(() => {
	vi.clearAllMocks();
	window.localStorage.clear();
	useHomeQuickSkillsStore.setState({ byWorkspace: {} });
});

describe("useHomeQuickSkillsStore", () => {
	it("resolves workspace keys with a dedicated bucket for temporary workspaces", () => {
		expect(resolveHomeQuickSkillsKey(undefined)).toBe(TEMP_WORKSPACE_QUICK_SKILLS_KEY);
		expect(resolveHomeQuickSkillsKey({ id: "temp-1", isTemp: true })).toBe(TEMP_WORKSPACE_QUICK_SKILLS_KEY);
		expect(resolveHomeQuickSkillsKey({ id: "ws-math", isTemp: false })).toBe("ws-math");
	});

	it("persists per-workspace ordered lists (up to 4, preserving empty) and resets back to auto", () => {
		useHomeQuickSkillsStore.getState().setForWorkspace("ws-1", ["a", "b", "a", "c", "d", "e"]);
		expect(useHomeQuickSkillsStore.getState().byWorkspace["ws-1"]).toEqual(["a", "b", "c", "d"]);
		expect(mockSaveHomeQuickSkills).toHaveBeenCalledWith("ws-1", ["a", "b", "c", "d"]);

		useHomeQuickSkillsStore.getState().setForWorkspace("ws-1", []);
		expect(useHomeQuickSkillsStore.getState().byWorkspace["ws-1"]).toEqual([]);
		expect(mockSaveHomeQuickSkills).toHaveBeenLastCalledWith("ws-1", []);

		useHomeQuickSkillsStore.getState().resetForWorkspace("ws-1");
		expect(useHomeQuickSkillsStore.getState().byWorkspace["ws-1"]).toBeUndefined();
		expect(mockSaveHomeQuickSkills).toHaveBeenLastCalledWith("ws-1", null);
	});

	it("hydrates from backend settings and migrates local cache when server has no saved map", () => {
		useHomeQuickSkillsStore.setState({ byWorkspace: { "ws-local": ["pptx"] } });
		useHomeQuickSkillsStore.getState().hydrate(undefined);
		expect(mockSyncHomeQuickSkillsMap).toHaveBeenCalledWith({ "ws-local": ["pptx"] });

		useHomeQuickSkillsStore.getState().hydrate({ "ws-server": ["docx", "pdf"] });
		expect(useHomeQuickSkillsStore.getState().byWorkspace).toEqual({ "ws-server": ["docx", "pdf"] });
	});
});
