import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { GeneralSettings } from "./GeneralSettings.js";
import { useThemeStore } from "../../stores/theme-store.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import { HOME_BRIEF_DISPLAY_MODE_STORAGE_KEY, writeHomeBriefDisplayMode } from "../home/home-brief-prefs.js";
import { SIDEBAR_ROW_MODE_STORAGE_KEY, writeSidebarRowMode } from "../sidebar/sidebar-prefs.js";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) }));
vi.mock("../../i18n/index.js", () => ({ setLocale: vi.fn() }));
vi.mock("../../api/settings.js", () => ({ saveThemeSettings: vi.fn(async () => ({})), saveSidebarState: vi.fn(async () => ({})) }));

afterEach(() => {
	cleanup();
	useThemeStore.setState(useThemeStore.getInitialState(), true);
	useThemeStore.getState().apply("light");
	useSettingsStore.setState(useSettingsStore.getInitialState(), true);
	window.localStorage.removeItem(SIDEBAR_ROW_MODE_STORAGE_KEY);
	window.localStorage.removeItem(HOME_BRIEF_DISPLAY_MODE_STORAGE_KEY);
	vi.restoreAllMocks();
});

describe("GeneralSettings", () => {
	it.each(["light", "dark"] as const)("keeps the resolved %s appearance when turning following off, then allows manual selection", (theme) => {
		useThemeStore.getState().apply(theme);
		const save = vi.fn(async (preference: "light" | "dark" | "system") => {
			useThemeStore.getState().apply(preference);
		});
		useThemeStore.setState({ save });
		render(<GeneralSettings />);
		const toggle = screen.getByRole("switch", { name: "settings.followSystem" });
		fireEvent.click(toggle);
		expect(save).toHaveBeenLastCalledWith("system");
		expect(toggle.getAttribute("aria-checked")).toBe("true");
		expect((screen.getByRole("button", { name: "settings.themeOptions.light" }) as HTMLButtonElement).disabled).toBe(true);
		// A native system update resolves to either palette without changing
		// the preference. Turning following off preserves that resolved value.
		act(() => {
			useThemeStore.setState({ current: theme });
		});
		fireEvent.click(toggle);
		expect(save).toHaveBeenLastCalledWith(theme);
		expect(toggle.getAttribute("aria-checked")).toBe("false");
		const other = theme === "light" ? "dark" : "light";
		fireEvent.click(screen.getByRole("button", { name: `settings.themeOptions.${other}` }));
		expect(save).toHaveBeenLastCalledWith(other);
	});

	it("renders appearance, layout, conversation, and window/formatting groups without agent/memory settings", () => {
		render(<GeneralSettings />);
		expect(screen.getByText("settings.groups.appearance")).toBeTruthy();
		expect(screen.getByText("settings.groups.layout")).toBeTruthy();
		expect(screen.getByText("settings.groups.conversation")).toBeTruthy();
		expect(screen.getByText("settings.groups.windowAndFormatting")).toBeTruthy();
		expect(screen.queryByText("settings.groups.appAndFormatting")).toBeNull();
		expect(screen.queryByRole("switch", { name: "settings.smartCompact.title" })).toBeNull();
		expect(screen.queryByRole("switch", { name: "settings.computerUse.title" })).toBeNull();
		expect(screen.queryByRole("combobox", { name: "settings.narrowWindowPanelMode.title" })).toBeNull();
	});

	it("shows the narrow-window panel mode setting inside the layout group only in the Electron desktop shell", () => {
		useSettingsStore.setState({
			settings: {
				ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false },
			} as ReturnType<typeof useSettingsStore.getState>["settings"],
		});
		vi.stubGlobal("innoDesktop", {});
		try {
			render(<GeneralSettings />);
			const layoutHeading = screen.getByText("settings.groups.layout");
			const layoutGroup = layoutHeading.closest("section") ?? layoutHeading.parentElement;
			const trigger = screen.getByRole("combobox", { name: "settings.narrowWindowPanelMode.title" });
			expect(trigger.textContent).toContain("settings.narrowWindowPanelMode.options.expand");
			expect(layoutGroup?.contains(trigger)).toBe(true);
			expect(layoutGroup?.contains(screen.getByRole("combobox", { name: "settings.sidebarRowMode.title" }))).toBe(true);
			expect(layoutGroup?.contains(screen.getByRole("combobox", { name: "settings.homeBriefDisplay.title" }))).toBe(true);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("renders uiScale (default comfortable), interactionBehavior (default queue), taskProcessDisplay (default summary), and maxConcurrentSessions (default 3) selects", () => {
		useSettingsStore.setState({
			settings: {
				ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false },
			} as ReturnType<typeof useSettingsStore.getState>["settings"],
		});
		render(<GeneralSettings />);
		expect(screen.getByRole("combobox", { name: "settings.uiScale.title" }).textContent).toContain("settings.uiScale.options.comfortable");
		expect(screen.getByRole("combobox", { name: "settings.interactionBehavior.title" }).textContent).toContain("settings.interactionBehavior.options.queue");
		expect(screen.getByRole("combobox", { name: "settings.taskProcessDisplay.title" }).textContent).toContain("settings.taskProcessDisplay.options.summary");
		expect(screen.getByRole("combobox", { name: "settings.maxConcurrentSessions.title" }).textContent).toContain("settings.maxConcurrentSessions.options.3");
	});

	it("reflects configured interactionBehavior steer and maxConcurrentSessions unlimited", () => {
		useSettingsStore.setState({
			settings: {
				maxConcurrentSessions: "unlimited",
				ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false, interactionBehavior: "steer" },
			} as ReturnType<typeof useSettingsStore.getState>["settings"],
		});
		render(<GeneralSettings />);
		expect(screen.getByRole("combobox", { name: "settings.interactionBehavior.title" }).textContent).toContain("settings.interactionBehavior.options.steer");
		expect(screen.getByRole("combobox", { name: "settings.maxConcurrentSessions.title" }).textContent).toContain("settings.maxConcurrentSessions.options.unlimited");
	});

	it("persists and syncs sidebar single/double line row mode via shared sidebar prefs", async () => {
		render(<GeneralSettings />);
		const trigger = screen.getByRole("combobox", { name: "settings.sidebarRowMode.title" });
		expect(trigger.textContent).toContain("sidebar.doubleLine");
		fireEvent.click(trigger);
		fireEvent.click(await screen.findByRole("option", { name: "sidebar.singleLine" }));
		expect(window.localStorage.getItem(SIDEBAR_ROW_MODE_STORAGE_KEY)).toBe("single");
		expect(trigger.textContent).toContain("sidebar.singleLine");
		act(() => {
			writeSidebarRowMode("double");
		});
		expect(trigger.textContent).toContain("sidebar.doubleLine");
	});

	it("persists and syncs home brief display mode including remember and hidden options", async () => {
		render(<GeneralSettings />);
		const trigger = screen.getByRole("combobox", { name: "settings.homeBriefDisplay.title" });
		expect(trigger.textContent).toContain("settings.homeBriefDisplay.options.collapsed");

		fireEvent.click(trigger);
		fireEvent.click(await screen.findByRole("option", { name: "settings.homeBriefDisplay.options.remember" }));
		expect(window.localStorage.getItem(HOME_BRIEF_DISPLAY_MODE_STORAGE_KEY)).toBe("remember");
		expect(trigger.textContent).toContain("settings.homeBriefDisplay.options.remember");

		fireEvent.click(trigger);
		fireEvent.click(await screen.findByRole("option", { name: "settings.homeBriefDisplay.options.hidden" }));
		expect(window.localStorage.getItem(HOME_BRIEF_DISPLAY_MODE_STORAGE_KEY)).toBe("hidden");
		expect(trigger.textContent).toContain("settings.homeBriefDisplay.options.hidden");

		act(() => {
			writeHomeBriefDisplayMode("expanded");
		});
		expect(trigger.textContent).toContain("settings.homeBriefDisplay.options.expanded");
	});

	it("renders sendKeyBehavior select and requires risk confirmation before saving yolo permissions", async () => {
		const savePermissionSettings = vi.fn(async () => undefined);
		useSettingsStore.setState({
			settings: {
				executionMode: "worker-pool",
				plugins: { permissionSystem: { enabled: true, mode: "default" } },
				ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false, sendKeyBehavior: "mod-enter" },
			} as ReturnType<typeof useSettingsStore.getState>["settings"],
			savePermissionSettings,
		});
		render(<GeneralSettings />);

		expect(screen.getByRole("combobox", { name: "settings.sendKeyBehavior.title" }).textContent).toContain("settings.sendKeyBehavior.options.mod-enter");

		const permTrigger = screen.getByRole("combobox", { name: "settings.permissions.title" });
		fireEvent.click(permTrigger);
		fireEvent.click(await screen.findByRole("option", { name: "settings.permissions.modes.yolo" }));

		expect(savePermissionSettings).not.toHaveBeenCalled();
		expect(screen.getByRole("alertdialog")).toBeTruthy();

		const confirmButton = screen.getByRole("button", { name: "settings.permissions.risk.confirm" }) as HTMLButtonElement;
		expect(confirmButton.disabled).toBe(true);
		fireEvent.click(screen.getByRole("checkbox"));
		fireEvent.click(confirmButton);
		expect(savePermissionSettings).toHaveBeenCalledWith({ mode: "yolo" });

		fireEvent.click(screen.getByRole("switch", { name: "settings.permissions.enabledTitle" }));
		expect(savePermissionSettings).toHaveBeenCalledWith({ enabled: false });
		expect(await screen.findByText("settings.permissions.sessionReloadHint")).toBeTruthy();
	});

	it("disables the permission policy selector when permissionSystem is disabled", () => {
		useSettingsStore.setState({
			settings: {
				plugins: { permissionSystem: { enabled: false, mode: "auto" } },
				ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false },
			} as ReturnType<typeof useSettingsStore.getState>["settings"],
		});
		render(<GeneralSettings />);
		const permTrigger = screen.getByRole("combobox", { name: "settings.permissions.title" }) as HTMLButtonElement;
		expect(permTrigger.disabled).toBe(true);
	});

	it("renders three-state reduceMotion select and persists selection", async () => {
		const saveReduceMotion = vi.fn(async () => undefined);
		useSettingsStore.setState({
			settings: {
				ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false, reduceMotion: "on" },
			} as ReturnType<typeof useSettingsStore.getState>["settings"],
			saveReduceMotion,
		});
		render(<GeneralSettings />);
		const trigger = screen.getByRole("combobox", { name: "settings.reduceMotion.title" });
		expect(trigger.textContent).toContain("settings.reduceMotion.options.on");
		fireEvent.click(trigger);
		fireEvent.click(await screen.findByRole("option", { name: "settings.reduceMotion.options.off" }));
		expect(saveReduceMotion).toHaveBeenCalledWith("off");
	});
});
