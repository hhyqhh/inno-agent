import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { AddProviderWizard } from "./AddProviderWizard.js";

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
});
