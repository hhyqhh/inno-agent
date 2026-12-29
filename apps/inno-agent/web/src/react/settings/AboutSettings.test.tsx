import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { AboutSettings } from "./AboutSettings.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import * as settingsApi from "../../api/settings.js";
import type { InnoSettings } from "../../types/settings.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, fallback?: string | Record<string, unknown>) => (typeof fallback === "string" ? fallback : key),
		i18n: { language: "zh-CN" },
	}),
}));
vi.mock("../../api/wiki.js", () => ({
	getWikiStats: vi.fn(async () => ({ pageCount: 3, totalSize: 2048 })),
}));

afterEach(() => {
	cleanup();
	useSettingsStore.setState(useSettingsStore.getInitialState(), true);
	delete window.innoDesktop;
	vi.restoreAllMocks();
});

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

describe("AboutSettings", () => {
	it("checks updates via web API and renders download link when newer version exists", async () => {
		vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true } as Response);
		vi.spyOn(settingsApi, "checkAppVersion").mockResolvedValue({
			status: "available",
			currentVersion: "0.8.0",
			latestVersion: "99.0.0",
			hasUpdate: true,
			releaseUrl: "https://github.com/hhyqhh/inno-agent/releases/tag/v99.0.0",
		});
		useSettingsStore.setState({ settings: makeSettings(false) });

		render(<AboutSettings />);
		expect(screen.getByTestId("app-logo")).toBeTruthy();
		expect(screen.queryByText("IA")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "检查更新" }));

		await waitFor(() => {
			expect(screen.getByText("v99.0.0")).toBeTruthy();
		});
		const link = screen.getByRole("link", { name: "前往下载" }) as HTMLAnchorElement;
		expect(link.href).toBe("https://github.com/hhyqhh/inno-agent/releases/tag/v99.0.0");
	});

	it("disables update checks and persists preference when developer skip toggle is enabled", async () => {
		vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true } as Response);
		const saveSpy = vi.fn(async (val: boolean) => {
			useSettingsStore.setState({ settings: makeSettings(val) });
		});
		useSettingsStore.setState({ settings: makeSettings(false), saveSkipUpdateCheck: saveSpy });

		render(<AboutSettings />);
		const toggle = screen.getByRole("switch", { name: "开发者模式：不检查更新" });
		expect(toggle.getAttribute("aria-checked")).toBe("false");

		fireEvent.click(toggle);
		expect(saveSpy).toHaveBeenCalledWith(true);
	});

	it("exports a redacted diagnostic log bundle from AboutSettings", async () => {
		vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true } as Response);
		const exportSpy = vi.spyOn(settingsApi, "fetchDiagnosticsBundle").mockResolvedValue({
			blob: new Blob(['{"schemaVersion":1}'], { type: "application/json" }),
			fileName: "inno-agent-diagnostics-2026-06-09.json",
		});
		const createUrlSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:diag-1");
		const revokeUrlSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
		const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
		useSettingsStore.setState({ settings: makeSettings(false) });

		render(<AboutSettings />);
		fireEvent.click(screen.getByRole("button", { name: "导出日志" }));

		await waitFor(() => {
			expect(exportSpy).toHaveBeenCalledOnce();
		});
		expect(createUrlSpy).toHaveBeenCalledOnce();
		expect(clickSpy).toHaveBeenCalledOnce();
		expect(revokeUrlSpy).toHaveBeenCalledWith("blob:diag-1");
	});
});
