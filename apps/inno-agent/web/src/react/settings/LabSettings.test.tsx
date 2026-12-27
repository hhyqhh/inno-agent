import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { LabSettings } from "./LabSettings.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import type { InnoSettings } from "../../types/settings.js";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) }));

afterEach(() => {
	cleanup();
	useSettingsStore.setState(useSettingsStore.getInitialState(), true);
	vi.restoreAllMocks();
});

function setupSettings() {
	useSettingsStore.setState({
		settings: {
			defaultProvider: "openai",
			defaultModel: "gpt-4o",
			providers: {},
			availableModels: [],
			configuredModels: [],
			computerUse: { enabled: false, explicit: null, isDesktop: true },
			codemode: { enabled: false },
			smartInput: {
				enabled: true,
				allowDrag: true,
				allowRightClick: true,
				allowAgentCommands: true,
				rules: [],
			},
		} as InnoSettings,
	});
}

describe("LabSettings", () => {
	it("saves computerUse and codemode toggles and shows restart hints", async () => {
		setupSettings();
		const saveComputerUse = vi.fn(async () => undefined);
		const saveCodemode = vi.fn(async () => undefined);
		useSettingsStore.setState({ saveComputerUse, saveCodemode });

		render(<LabSettings />);

		expect(screen.getByText("settings.groups.agentCapabilities")).toBeTruthy();

		const computerUseToggle = screen.getByRole("switch", { name: "settings.computerUse.title" });
		fireEvent.click(computerUseToggle);
		expect(saveComputerUse).toHaveBeenCalledWith(true);
		expect(await screen.findByText("settings.computerUse.restartHint")).toBeTruthy();

		const codemodeToggle = screen.getByRole("switch", { name: "settings.codemode.title" });
		fireEvent.click(codemodeToggle);
		expect(saveCodemode).toHaveBeenCalledWith(true);
		expect(await screen.findByText("settings.codemode.restartHint")).toBeTruthy();
	});

	it("shows session-reload hints instead of restart hints in worker-pool mode", async () => {
		setupSettings();
		useSettingsStore.setState({
			settings: {
				...useSettingsStore.getState().settings!,
				executionMode: "worker-pool",
			},
			saveComputerUse: vi.fn(async () => undefined),
			saveCodemode: vi.fn(async () => undefined),
		});

		render(<LabSettings />);

		fireEvent.click(screen.getByRole("switch", { name: "settings.computerUse.title" }));
		expect(await screen.findByText("settings.computerUse.sessionReloadHint")).toBeTruthy();

		fireEvent.click(screen.getByRole("switch", { name: "settings.codemode.title" }));
		expect(await screen.findByText("settings.codemode.sessionReloadHint")).toBeTruthy();
	});
});
