import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkAppVersion } from "../api/settings.js";
import type { InnoSettings } from "../types/settings.js";
import { useSettingsStore } from "./settings-store.js";
import { AUTO_CHECK_COOLDOWN_MS, AUTO_CHECK_DELAY_MS, useUpdateStore } from "./update-store.js";

vi.mock("../api/settings.js", () => ({
	checkAppVersion: vi.fn(),
}));

function makeSettings(skipUpdateCheck = false): InnoSettings {
	return {
		defaultProvider: "deepseek",
		defaultModel: "deepseek-flash",
		providers: {},
		availableModels: [],
		configuredModels: [],
		ui: {
			theme: "light",
			closeBehavior: "ask",
			mathSingleDollar: false,
			skipUpdateCheck,
		},
	};
}

describe("update-store", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.mocked(checkAppVersion).mockReset();
		useSettingsStore.setState(useSettingsStore.getInitialState(), true);
		useUpdateStore.getState().resetForTests();
	});

	afterEach(() => {
		useUpdateStore.getState().resetForTests();
		useSettingsStore.setState(useSettingsStore.getInitialState(), true);
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("waits for settings load and runs one delayed silent check respecting cooldown", async () => {
		vi.mocked(checkAppVersion).mockResolvedValue({
			status: "available",
			currentVersion: "0.9.0",
			latestVersion: "1.0.0",
			hasUpdate: true,
			releaseUrl: "https://github.com/hhyqhh/inno-agent/releases/tag/v1.0.0",
		});

		const cleanup = useUpdateStore.getState().init();
		await vi.advanceTimersByTimeAsync(AUTO_CHECK_DELAY_MS);
		expect(checkAppVersion).not.toHaveBeenCalled();

		useSettingsStore.setState({ settings: makeSettings(false) });
		await vi.advanceTimersByTimeAsync(AUTO_CHECK_DELAY_MS - 1);
		expect(checkAppVersion).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1);
		expect(checkAppVersion).toHaveBeenCalledOnce();
		expect(useUpdateStore.getState().state.status).toBe("available");

		// Within cooldown window, a silent check must not hit the network again.
		await useUpdateStore.getState().checkForUpdates({ silent: true, respectCooldown: true });
		expect(checkAppVersion).toHaveBeenCalledOnce();

		// Past cooldown window, silent check runs again.
		await vi.advanceTimersByTimeAsync(AUTO_CHECK_COOLDOWN_MS + 1);
		await useUpdateStore.getState().checkForUpdates({ silent: true, respectCooldown: true });
		expect(checkAppVersion).toHaveBeenCalledTimes(2);
		cleanup();
	});

	it("does not trigger auto-check when developer skipUpdateCheck is enabled", async () => {
		useSettingsStore.setState({ settings: makeSettings(true) });
		const cleanup = useUpdateStore.getState().init();
		await vi.advanceTimersByTimeAsync(AUTO_CHECK_DELAY_MS + 100);
		expect(checkAppVersion).not.toHaveBeenCalled();
		expect(useUpdateStore.getState().state.status).toBe("idle");
		cleanup();
	});

	it("preserves prior state when a silent check fails", async () => {
		useSettingsStore.setState({ settings: makeSettings(false) });
		vi.mocked(checkAppVersion).mockRejectedValueOnce(new Error("offline"));
		const next = await useUpdateStore.getState().checkForUpdates({ silent: true });
		expect(next.status).toBe("idle");
		expect(useUpdateStore.getState().state.status).toBe("idle");

		vi.mocked(checkAppVersion).mockRejectedValueOnce(new Error("offline"));
		const manual = await useUpdateStore.getState().checkForUpdates({ silent: false });
		expect(manual.status).toBe("error");
		expect(manual.error).toBe("offline");
	});
});
