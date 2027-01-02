import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSettingsStore } from "../../stores/settings-store.js";
import type { InnoSettings } from "../../types/settings.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { PromptAssistSettingsContent } from "./PromptAssistSettings.js";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string, fallback?: string) => fallback ?? key, i18n: { language: "zh-CN" } }) }));

afterEach(() => {
	cleanup();
	useSettingsStore.setState(useSettingsStore.getInitialState(), true);
	vi.restoreAllMocks();
});

function setupSettings(overrides?: Partial<InnoSettings>) {
	useSettingsStore.setState({
		settings: {
			defaultProvider: "openai",
			defaultModel: "gpt-5",
			providers: {},
			availableModels: [
				{
					id: "gpt-5",
					name: "GPT-5",
					provider: "openai",
					reasoning: true,
					thinkingLevels: ["low", "medium", "high"],
					input: ["text"],
					contextWindow: 128000,
					maxTokens: 8192,
				},
				{
					id: "gpt-5-mini",
					name: "GPT-5 Mini",
					provider: "openai",
					reasoning: true,
					thinkingLevels: ["off", "low", "medium"],
					input: ["text"],
					contextWindow: 128000,
					maxTokens: 8192,
				},
			],
			promptAssist: {
				predictEnabled: true,
				optimizeEnabled: true,
			},
			...overrides,
		} as InnoSettings,
	});
}

describe("PromptAssistSettingsContent", () => {
	it("defaults predict ON and optimize ON, and persists toggle changes", () => {
		setupSettings();
		const savePromptAssist = vi.fn(async () => undefined);
		useSettingsStore.setState({ savePromptAssist });

		render(<PromptAssistSettingsContent />);

		const predictSwitch = screen.getByRole("switch", { name: "预测下一次输入" });
		const optimizeSwitch = screen.getByRole("switch", { name: "提示词优化按钮" });
		expect(predictSwitch.getAttribute("aria-checked")).toBe("true");
		expect(optimizeSwitch.getAttribute("aria-checked")).toBe("true");

		fireEvent.click(predictSwitch);
		expect(savePromptAssist).toHaveBeenCalledWith({
			predictEnabled: false,
			optimizeEnabled: true,
		});
	});
});
