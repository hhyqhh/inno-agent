import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { SidebarUserMenu } from "./SidebarChrome.js";
import { useAppStore } from "../../stores/app-store.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import { useThemeStore } from "../../stores/theme-store.js";
import { useUpdateStore } from "../../stores/update-store.js";
import { setLocale } from "../../i18n/index.js";
import { checkAppVersion } from "../../api/settings.js";
import { clearNotices, NoticeHost } from "../ui/NoticeHost.js";
import packageJson from "../../../package.json";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, defaultOrOpts?: unknown) => (typeof defaultOrOpts === "string" ? defaultOrOpts : key),
		i18n: { language: "zh-CN" },
	}),
}));
vi.mock("../../i18n/index.js", () => ({ setLocale: vi.fn() }));
vi.mock("../../api/settings.js", () => ({
	saveThemeSettings: vi.fn(async () => ({})),
	checkAppVersion: vi.fn(async () => ({
		status: "not-available",
		currentVersion: "0.0.1",
		latestVersion: null,
		releaseUrl: "https://github.com/hhyqhh/inno-agent/releases",
	})),
}));

afterEach(() => {
	clearNotices();
	cleanup();
	document.documentElement.removeAttribute("data-theme");
	Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1024 });
	useThemeStore.setState(useThemeStore.getInitialState(), true);
	useThemeStore.getState().apply("light");
	useSettingsStore.setState(useSettingsStore.getInitialState(), true);
	useUpdateStore.getState().resetForTests();
	useAppStore.setState(useAppStore.getInitialState(), true);
	vi.clearAllMocks();
	vi.unstubAllGlobals();
});

function openRootMenu(compact = false) {
	render(
		<>
			<SidebarUserMenu compact={compact} />
			<NoticeHost />
		</>,
	);
	const trigger = compact
		? screen.getByRole("button", { name: "nav.settings" })
		: screen.getByRole("button", { name: /Inno Agent/ });
	fireEvent.keyDown(trigger, { key: "Enter" });
}

describe("SidebarUserMenu", () => {
	it.each(["light", "dark"] as const)("renders the cascading menu structure with version header (%s)", (theme) => {
		document.documentElement.setAttribute("data-theme", theme);
		openRootMenu();

		expect(screen.queryByText("IA")).toBeNull();
		expect(screen.getAllByTestId("app-logo")).toHaveLength(1);
		expect(document.querySelector(".inno-sidebar-user-menu-avatar svg.inno-brand-mark")).toBeTruthy();
		expect(screen.getByText(`v${packageJson.version}`)).toBeTruthy();
		expect(screen.getByRole("menuitem", { name: "nav.preferences" })).toBeTruthy();
		expect(screen.getByRole("menuitem", { name: "nav.settings" })).toBeTruthy();
		expect(screen.getByRole("menuitem", { name: "nav.checkUpdates" })).toBeTruthy();
		expect(screen.getByRole("menuitem", { name: "nav.about" })).toBeTruthy();
	});

	it("renders a settings icon on the compact rail trigger and the welcome gradient BrandMark inside the menu header", () => {
		openRootMenu(true);

		const trigger = screen.getByRole("button", { name: "nav.settings" });
		expect(trigger.querySelector("svg.inno-brand-mark")).toBeNull();
		expect(trigger.querySelector("svg")).toBeTruthy();
		expect(document.querySelector(".inno-sidebar-user-menu-avatar svg.inno-brand-mark")).toBeTruthy();
		expect(screen.queryByText("IA")).toBeNull();
	});

	it("opens each preference level on click without waiting for the hover timer", () => {
		openRootMenu(true);
		fireEvent.click(screen.getByRole("menuitem", { name: "nav.preferences" }));
		fireEvent.click(screen.getByRole("menuitem", { name: /nav\.theme/ }));
		expect(screen.getByRole("menuitemradio", { name: "settings.themeOptions.system" })).toBeTruthy();
	});

	it("opens general settings and about settings from top-level items", () => {
		const openSettings = vi.fn();
		useAppStore.setState({ openSettings });
		openRootMenu();

		fireEvent.click(screen.getByRole("menuitem", { name: "nav.settings" }));
		expect(openSettings).toHaveBeenCalledWith("general");

		cleanup();
		openRootMenu(true);
		fireEvent.click(screen.getByRole("menuitem", { name: "nav.about" }));
		expect(openSettings).toHaveBeenCalledWith("about");
	});

	it("exposes language, theme, and scale under Preferences submenu and updates them", async () => {
		const saveTheme = vi.fn(async () => {});
		useThemeStore.setState({ save: saveTheme });
		const saveUiScale = vi.fn(async () => undefined);
		useSettingsStore.setState({
			settings: {
				ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false, uiScale: "comfortable" },
			} as ReturnType<typeof useSettingsStore.getState>["settings"],
			saveUiScale,
		});

		openRootMenu();
		const prefs = screen.getByRole("menuitem", { name: "nav.preferences" });
		fireEvent.keyDown(prefs, { key: "ArrowRight" });

		const languageItem = await screen.findByRole("menuitem", { name: /nav\.language/ });
		const themeItem = screen.getByRole("menuitem", { name: /nav\.theme/ });
		const scaleItem = screen.getByRole("menuitem", { name: /settings\.uiScale\.title/ });
		expect(languageItem.textContent).toContain("settings.languageOptions.zh-CN");
		expect(themeItem.textContent).toContain("settings.themeOptions.light");
		expect(scaleItem.textContent).toContain("settings.uiScale.options.comfortable");

		fireEvent.keyDown(languageItem, { key: "ArrowRight" });
		fireEvent.click(await screen.findByRole("menuitemradio", { name: "settings.languageOptions.en" }));
		expect(setLocale).toHaveBeenCalledWith("en");

		fireEvent.keyDown(themeItem, { key: "ArrowRight" });
		fireEvent.click(await screen.findByRole("menuitemradio", { name: "settings.themeOptions.dark" }));
		expect(saveTheme).toHaveBeenCalledWith("dark");

		fireEvent.keyDown(scaleItem, { key: "ArrowRight" });
		fireEvent.click(await screen.findByRole("menuitemradio", { name: "settings.uiScale.options.compact" }));
		expect(saveUiScale).toHaveBeenCalledWith("compact");
	});

	it("keeps three-level cascading preference submenus on narrow viewports too", async () => {
		Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 480 });
		useSettingsStore.setState({
			settings: {
				ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false, uiScale: "comfortable" },
			} as ReturnType<typeof useSettingsStore.getState>["settings"],
		});

		openRootMenu(true);
		const prefs = screen.getByRole("menuitem", { name: "nav.preferences" });
		fireEvent.keyDown(prefs, { key: "ArrowRight" });

		const languageItem = await screen.findByRole("menuitem", { name: /nav\.language/ });
		fireEvent.keyDown(languageItem, { key: "ArrowRight" });
		fireEvent.click(await screen.findByRole("menuitemradio", { name: "settings.languageOptions.en" }));
		expect(setLocale).toHaveBeenCalledWith("en");
	});

	it("checks updates in-place and opens About settings when a new version is available", async () => {
		const openSettings = vi.fn();
		useAppStore.setState({ openSettings });
		vi.mocked(checkAppVersion).mockResolvedValueOnce({
			status: "available",
			currentVersion: "0.1.0",
			latestVersion: "0.2.0",
			releaseUrl: "https://github.com/hhyqhh/inno-agent/releases",
		});

		openRootMenu();
		fireEvent.click(screen.getByRole("menuitem", { name: "nav.checkUpdates" }));

		await waitFor(() => {
			expect(checkAppVersion).toHaveBeenCalledOnce();
			expect(openSettings).toHaveBeenCalledWith("about");
		});
		expect(screen.getByText(/发现新版本/)).toBeTruthy();
	});

	it("reports up-to-date via notice without opening settings", async () => {
		const openSettings = vi.fn();
		useAppStore.setState({ openSettings });
		vi.mocked(checkAppVersion).mockResolvedValueOnce({
			status: "not-available",
			currentVersion: "0.1.0",
			latestVersion: null,
			releaseUrl: "https://github.com/hhyqhh/inno-agent/releases",
		});

		openRootMenu();
		fireEvent.click(screen.getByRole("menuitem", { name: "nav.checkUpdates" }));

		await waitFor(() => {
			expect(screen.getByText(/当前已是最新版本/)).toBeTruthy();
		});
		expect(openSettings).not.toHaveBeenCalled();
	});

	it("skips update requests when developer skipUpdateCheck is enabled", async () => {
		useSettingsStore.setState({
			settings: {
				ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false, skipUpdateCheck: true },
			} as ReturnType<typeof useSettingsStore.getState>["settings"],
		});

		openRootMenu();
		await act(async () => {
			fireEvent.click(screen.getByRole("menuitem", { name: "nav.checkUpdates" }));
		});

		expect(checkAppVersion).not.toHaveBeenCalled();
		expect(screen.getByText("已开启开发者模式，当前跳过所有更新检查")).toBeTruthy();
	});
});
