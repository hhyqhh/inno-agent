import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InnoSettings } from "../types/settings.js";

const mocks = vi.hoisted(() => ({
	getSettings: vi.fn(),
	switchBackendModel: vi.fn(),
}));

vi.mock("../api/settings.js", () => ({
	getSettings: mocks.getSettings,
	switchBackendModel: mocks.switchBackendModel,
}));

vi.mock("./home-quick-skills-store.js", () => ({
	useHomeQuickSkillsStore: { getState: () => ({ hydrate: vi.fn() }) },
}));

vi.mock("./home-shortcuts-store.js", () => ({
	useHomeShortcutsStore: { getState: () => ({ hydrate: vi.fn() }) },
}));

vi.mock("./workspace-store.js", () => ({
	useWorkspaceStore: { getState: () => ({ hydratePreferences: vi.fn() }) },
}));

vi.mock("../react/sidebar/sidebar-prefs.js", () => ({
	hydrateSidebarState: vi.fn(),
}));

import { createSettingsStore } from "./settings-store.js";

function makeSettings(model: string): InnoSettings {
	return {
		defaultProvider: "openai",
		defaultModel: model,
		availableModels: [],
		providers: [],
	} as unknown as InnoSettings;
}

describe("SettingsStore concurrency & transient error safety", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("ignores stale load() responses that settle after a newer load()", async () => {
		let resolveOld!: (value: InnoSettings) => void;
		let resolveNew!: (value: InnoSettings) => void;
		mocks.getSettings
			.mockImplementationOnce(() => new Promise<InnoSettings>((resolve) => { resolveOld = resolve; }))
			.mockImplementationOnce(() => new Promise<InnoSettings>((resolve) => { resolveNew = resolve; }));

		const store = createSettingsStore();
		const oldLoad = store.getState().load();
		const newLoad = store.getState().load();

		resolveNew(makeSettings("gpt-5-new"));
		await newLoad;
		expect(store.getState().settings?.defaultModel).toBe("gpt-5-new");

		resolveOld(makeSettings("gpt-4-stale"));
		await oldLoad;
		expect(store.getState().settings?.defaultModel).toBe("gpt-5-new");
		expect(store.getState().isLoading).toBe(false);
	});

	it("preserves previously loaded settings on transient load() failures", async () => {
		mocks.getSettings
			.mockResolvedValueOnce(makeSettings("gpt-5-loaded"))
			.mockRejectedValueOnce(new Error("network offline"));

		const store = createSettingsStore();
		await store.getState().load();
		expect(store.getState().settings?.defaultModel).toBe("gpt-5-loaded");

		await store.getState().load();
		expect(store.getState().settings?.defaultModel).toBe("gpt-5-loaded");
		expect(store.getState().error).toBe("network offline");
		expect(store.getState().isLoading).toBe(false);
	});
});
