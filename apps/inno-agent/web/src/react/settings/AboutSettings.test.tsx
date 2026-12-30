import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { AboutSettings } from "./AboutSettings.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import { useUpdateStore } from "../../stores/update-store.js";
import * as settingsApi from "../../api/settings.js";
import type { InnoSettings } from "../../types/settings.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, fallback?: string | Record<string, unknown>, vars?: Record<string, unknown>) => {
			if (typeof fallback !== "string") return key;
			return vars
				? fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(vars[name] ?? ""))
				: fallback;
		},
		i18n: { language: "zh-CN" },
	}),
}));
vi.mock("../../api/wiki.js", () => ({
	getWikiStats: vi.fn(async () => ({ pageCount: 3, totalSize: 2048 })),
}));

afterEach(() => {
	cleanup();
	useSettingsStore.setState(useSettingsStore.getInitialState(), true);
	useUpdateStore.getState().resetForTests();
	delete window.innoDesktop;
	vi.unstubAllEnvs();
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
			publishedAt: "2026-12-28T10:00:00Z",
			releaseUrl: "https://github.com/hhyqhh/inno-agent/releases/tag/v99.0.0",
		});
		useSettingsStore.setState({ settings: makeSettings(false) });

		render(<AboutSettings />);
		expect(screen.getByTestId("app-logo")).toBeTruthy();
		expect(screen.getByTestId("app-logo").querySelector("svg.inno-brand-mark")).toBeTruthy();
		expect(screen.getAllByText(/^v\d+\.\d+\.\d+$/)).toHaveLength(1);
		expect(screen.queryByText("IA")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "检查更新" }));

		await waitFor(() => {
			expect(screen.getByText("v99.0.0")).toBeTruthy();
		});
		expect(screen.getByText(/发布于 2026-12-28/)).toBeTruthy();
		const link = screen.getByRole("link", { name: "前往下载" }) as HTMLAnchorElement;
		expect(link.href).toBe("https://github.com/hhyqhh/inno-agent/releases/tag/v99.0.0");
	});

	it("renders injected build commit link, dirty indicator, and commit time", () => {
		vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true } as Response);
		vi.stubEnv("VITE_INNO_COMMIT_SHA", "bea0192634567890abcdef1234567890abcdef12");
		vi.stubEnv("VITE_INNO_COMMIT_SHORT_SHA", "bea01926");
		vi.stubEnv("VITE_INNO_COMMIT_TIME", "2026-12-30T03:20:00Z");
		vi.stubEnv("VITE_INNO_BUILD_DIRTY", "1");
		useSettingsStore.setState({ settings: makeSettings(false) });

		render(<AboutSettings />);
		const defaultModelLabel = screen.getByText("settings.stats.defaultModel");
		const buildLabel = screen.getByText("构建版本");
		expect(buildLabel.tagName).toBe(defaultModelLabel.tagName);
		expect(buildLabel.className).toBe(defaultModelLabel.className);
		const commitLink = screen.getByRole("link", { name: "bea01926" }) as HTMLAnchorElement;
		expect(commitLink.href).toBe("https://github.com/hhyqhh/inno-agent/commit/bea0192634567890abcdef1234567890abcdef12");
		expect(screen.getByText("含本地改动")).toBeTruthy();
		expect(screen.getByText(/2026-12-\d{2} \d{2}:\d{2}/)).toBeTruthy();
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
