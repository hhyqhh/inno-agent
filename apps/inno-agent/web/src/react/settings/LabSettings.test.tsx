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
			subagents: { enabled: false },
			codemode: { enabled: false, readOnly: true },
			smartInput: {
				enabled: true,
				allowDrag: true,
				allowRightClick: true,
				allowAgentCommands: true,
				allowMcpKeywords: true,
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

	it("saves subagents and codemode readOnly toggles and disables readOnly while codemode is off", async () => {
		setupSettings();
		const saveSubagents = vi.fn(async () => undefined);
		const saveCodemodeReadOnly = vi.fn(async () => undefined);
		useSettingsStore.setState({ saveSubagents, saveCodemodeReadOnly });

		const { rerender } = render(<LabSettings />);
		const readOnlyOff = screen.getByRole("switch", { name: "settings.codemode.readOnlyTitle" }) as HTMLButtonElement;
		expect(readOnlyOff.disabled).toBe(true);

		fireEvent.click(screen.getByRole("switch", { name: "settings.subagents.title" }));
		expect(saveSubagents).toHaveBeenCalledWith(true);
		expect(await screen.findByText("settings.subagents.restartHint")).toBeTruthy();

		useSettingsStore.setState({
			settings: {
				...useSettingsStore.getState().settings!,
				executionMode: "worker-pool",
				codemode: { enabled: true, readOnly: true },
			},
			saveSubagents,
			saveCodemodeReadOnly,
		});
		rerender(<LabSettings />);
		const readOnlyOn = screen.getByRole("switch", { name: "settings.codemode.readOnlyTitle" }) as HTMLButtonElement;
		expect(readOnlyOn.disabled).toBe(false);
		fireEvent.click(readOnlyOn);
		expect(saveCodemodeReadOnly).toHaveBeenCalledWith(false);
	});
});
