import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { AddProviderWizard, EditProviderDialog } from "./AddProviderWizard.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, defaultValue?: string | { defaultValue?: string }) =>
			typeof defaultValue === "string" ? defaultValue : (defaultValue?.defaultValue ?? key),
		i18n: { language: "zh-CN" },
	}),
}));

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("AddProviderWizard", () => {
	it("uses a flex column layout on the Radix dialog so the provider list can scroll", () => {
		render(<AddProviderWizard providers={{}} />);

		fireEvent.click(screen.getByRole("button", { name: "添加模型" }));

		const dialog = screen.getByRole("dialog", { name: "添加模型" });
		expect(dialog.classList.contains("flex")).toBe(true);
		expect(dialog.classList.contains("flex-col")).toBe(true);
		expect(dialog.classList.contains("open:flex")).toBe(false);

		const scrollPane = dialog.querySelector(".inno-stable-scroll.overflow-y-auto");
		expect(scrollPane).toBeTruthy();
	});

	it("opens ConnectionSettingsPanel with 3D facet icons, avoids native select, and warns when unchecking the default model", () => {
		render(
			<EditProviderDialog
				providerId="deepseek"
				defaultProvider="deepseek"
				defaultModel="deepseek-flash"
				providers={{
					deepseek: {
						baseUrl: "https://api.deepseek.com/v1",
						apiKey: "****1234",
						api: "openai-completions",
						models: [
							{
								id: "deepseek-flash",
								name: "DeepSeek Flash",
								reasoning: true,
								input: ["text", "image"],
								contextWindow: 1048576,
								maxTokens: 131072,
							},
						],
					},
				}}
				onClose={() => undefined}
			/>,
		);

		const dialog = screen.getByRole("dialog", { name: "添加模型" });
		expect(dialog.querySelector("select")).toBeNull();

		// Uncheck the active default model -> warns instead of silently switching.
		fireEvent.click(screen.getByRole("checkbox", { name: "DeepSeek Flash" }));
		expect(screen.getByRole("status").textContent).toContain("已取消勾选当前默认模型");

		// Open connection settings sub-panel and check cleaned facet SVGs.
		fireEvent.click(screen.getByRole("button", { name: /连接设置/ }));
		expect(dialog.querySelector('img[src$="model-facets/shield-check.svg"]')).toBeTruthy();
		expect(dialog.querySelector('img[src$="model-facets/network.svg"]')).toBeTruthy();

		// Escape pops the sub-panel without closing the dialog.
		fireEvent.keyDown(window, { key: "Escape" });
		expect(screen.getByRole("dialog", { name: "添加模型" })).toBeTruthy();
		expect(screen.getByRole("button", { name: /连接设置/ })).toBeTruthy();
	});
});
