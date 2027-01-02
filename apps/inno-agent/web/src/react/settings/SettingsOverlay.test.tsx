import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { SettingsOverlay } from "./SettingsOverlay.js";
import { useAppStore } from "../../stores/app-store.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import type { InnoSettings } from "../../types/settings.js";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) }));
vi.mock("../../i18n/index.js", () => ({ setLocale: vi.fn() }));
vi.mock("../../api/settings.js", () => ({
	saveThemeSettings: vi.fn(async () => ({})),
	getWebAccessSettings: vi.fn(async () => ({ defaultProvider: "auto", providers: [] })),
	saveWebAccessSettings: vi.fn(async () => ({ defaultProvider: "auto", providers: [] })),
	feishuQrRegister: vi.fn(),
	feishuQrStatus: vi.fn(),
	wechatQrLogin: vi.fn(),
	wechatQrStatus: vi.fn(),
	wechatStatus: vi.fn(async () => ({ connected: false })),
}));
vi.mock("../../api/wiki.js", () => ({
	getWikiStats: vi.fn(async () => ({ pageCount: 2, totalSize: 1024 })),
}));

afterEach(() => {
	cleanup();
	useAppStore.getState().closeSettings();
	useAppStore.getState().setSettingsTab("general");
	useSettingsStore.setState(useSettingsStore.getInitialState(), true);
	vi.restoreAllMocks();
});

function prepareSettings() {
	useSettingsStore.setState({
		load: vi.fn(async () => undefined),
		settings: {
			defaultProvider: "openai",
			defaultModel: "gpt-4o",
			providers: {},
			availableModels: [],
			configuredModels: [],
			memory: { l1Enabled: true, l2Enabled: true, l3Enabled: true },
			smartCompact: { enabled: true, preset: "300k", runtimeSupported: true, settingsError: false },
			computerUse: { enabled: false, explicit: null, isDesktop: true },
			codemode: { enabled: false },
			smartInput: { enabled: true, allowDrag: true, allowRightClick: true, allowAgentCommands: true, allowMcpKeywords: true, rules: [] },
		} as InnoSettings,
	});
}

describe("SettingsOverlay", () => {
	it("renders four navigation groups and switches between categorized tabs", () => {
		prepareSettings();

		useAppStore.getState().openSettings("general");
		render(<SettingsOverlay />);

		expect(screen.getByText("settings.navGroups.basic")).toBeTruthy();
		expect(screen.getByText("settings.navGroups.intelligence")).toBeTruthy();
		expect(screen.getByText("settings.navGroups.extensions")).toBeTruthy();
		expect(screen.getByText("settings.navGroups.system")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "settings.tabs.memory" }));
		expect(screen.getByText("settings.groups.contextManagement")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "settings.tabs.lab" }));
		expect(screen.getByText("settings.groups.agentCapabilities")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "settings.tabs.integrations" }));
		expect(screen.getByText("settings.integrationsUi.sectionTitle")).toBeTruthy();
		expect(screen.getByText("settings.integrationsUi.deepResearchTitle")).toBeTruthy();
	});

	it("keeps model navigation and actions outside the scroll pane and removes them on return", () => {
		prepareSettings();
		useAppStore.getState().openSettings("models");
		const { container } = render(<SettingsOverlay />);
		const header = container.querySelector(".inno-settings-sticky-bar");
		const body = container.querySelector(".inno-centered-scroll") as HTMLElement;
		body.scrollTo = vi.fn(); // jsdom does not implement element scrolling.
		fireEvent.click(screen.getByRole("button", { name: "settings.wizard.title" }));
		expect(header?.contains(screen.getByRole("navigation", { name: "settings.wizard.title" }))).toBe(true);
		fireEvent.click(screen.getByRole("button", { name: "settings.modelsUi.customConnect" }));
		const back = screen.getByRole("button", { name: "settings.modelsUi.pickProvider" });
		expect(header?.contains(back)).toBe(true);
		expect(body.contains(screen.getByRole("button", { name: "settings.modelsUi.applyConnection" }))).toBe(false);
		fireEvent.click(back);
		expect(container.querySelector("footer")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "settings.tabs.general" }));
		expect(header?.querySelector("nav")).toBeNull();
	});

	it("reveals the sticky header title on scroll and resets when switching tabs", () => {
		useSettingsStore.setState({
			load: vi.fn(async () => undefined),
			settings: {
				defaultProvider: "openai",
				defaultModel: "gpt-4o",
				providers: {},
				availableModels: [],
				configuredModels: [],
				memory: { l1Enabled: true, l2Enabled: true, l3Enabled: true },
				smartCompact: { enabled: true, preset: "300k", runtimeSupported: true, settingsError: false },
				computerUse: { enabled: false, explicit: null, isDesktop: true },
				codemode: { enabled: false },
				smartInput: { enabled: true, allowDrag: true, allowRightClick: true, allowAgentCommands: true, allowMcpKeywords: true, rules: [] },
			} as InnoSettings,
		});

		useAppStore.getState().openSettings("general");
		const { container } = render(<SettingsOverlay />);
		const header = container.querySelector(".inno-settings-sticky-bar") as HTMLElement;
		const scroller = container.querySelector(".inno-centered-scroll") as HTMLElement;

		expect(header.getAttribute("data-scrolled")).toBe("false");

		Object.defineProperty(scroller, "scrollTop", { value: 64, writable: true, configurable: true });
		fireEvent.scroll(scroller);
		expect(header.getAttribute("data-scrolled")).toBe("true");
		expect(header.textContent).toContain("settings.tabs.general");

		fireEvent.click(screen.getByRole("button", { name: "settings.tabs.lab" }));
		expect(header.getAttribute("data-scrolled")).toBe("false");
		expect(header.textContent).toContain("settings.tabs.lab");
	});

	it("keeps the floating two-column modal with compact vertical sidebar on narrow desktop windows", () => {
		useSettingsStore.setState({ load: vi.fn(async () => undefined) });
		useAppStore.getState().openSettings("general");
		const { container } = render(<SettingsOverlay />);

		const dialog = screen.getByRole("dialog", { name: "settings.title" });
		const aside = container.querySelector("aside") as HTMLElement;
		const header = container.querySelector(".inno-settings-sticky-bar") as HTMLElement;

		// Narrow desktop windows (down to Electron's 480px minWidth) must stay a floating
		// rounded two-column modal, using fluid sizing instead of a breakpoint snap.
		expect(dialog.className).not.toContain("max-md:rounded-none");
		expect(dialog.className).not.toContain("max-md:flex-col");
		expect(dialog.className).toContain("max-[440px]:flex-col");
		expect(aside.className).toContain("w-[clamp(152px,30vw,220px)]");
		expect(aside.className).not.toContain("max-md:");
		expect(aside.className).not.toContain("md:max-[820px]:w-[64px]");
		expect(header.className).not.toContain("max-md:");
		expect(header.className).toContain("max-[440px]:hidden");
	});


	it("blocks background shortcuts but handles its own Escape", () => {
		prepareSettings();
		useAppStore.getState().openSettings("general");
		render(<SettingsOverlay />);
		expect(screen.getByRole("dialog", { name: "settings.title" }).getAttribute("data-inno-dialog")).toBe("true");
		fireEvent.keyDown(window, { key: "Escape" });
		expect(useAppStore.getState().settingsOpen).toBe(false);
	});

	it("ignores backdrop clicks started inside the modal and Escape when a top-layer dialog is open", () => {
		useSettingsStore.setState({ load: vi.fn(async () => undefined) });
		useAppStore.getState().openSettings("general");
		const { container } = render(<SettingsOverlay />);
		const backdrop = container.querySelector(".inno-modal-backdrop") as HTMLElement;
		const dialog = screen.getByRole("dialog", { name: "settings.title" });

		// Dragging text selection from inside the modal onto the backdrop must not close Settings.
		fireEvent.pointerDown(dialog);
		fireEvent.click(backdrop);
		expect(useAppStore.getState().settingsOpen).toBe(true);

		// Escape while a nested modal dialog (Radix or native <dialog open>) is mounted must not close Settings.
		const nested = document.createElement("div");
		nested.setAttribute("data-inno-dialog", "true");
		document.body.appendChild(nested);
		try {
			fireEvent.keyDown(window, { key: "Escape" });
			expect(useAppStore.getState().settingsOpen).toBe(true);
		} finally {
			nested.remove();
		}

		// Direct pointerdown + click on the backdrop closes Settings.
		fireEvent.pointerDown(backdrop);
		fireEvent.click(backdrop);
		expect(useAppStore.getState().settingsOpen).toBe(false);
	});
});
