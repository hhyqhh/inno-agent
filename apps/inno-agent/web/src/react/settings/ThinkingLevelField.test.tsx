import React, { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { InnoThinkingLevel } from "../../types/settings.js";
import { ThinkingLevelField } from "./ThinkingLevelField.js";
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
afterEach(cleanup);

// Radix Select positions and focuses its portaled list with APIs jsdom lacks.
beforeAll(() => {
	Element.prototype.scrollIntoView = vi.fn();
	Element.prototype.hasPointerCapture = () => false;
	Element.prototype.releasePointerCapture = () => undefined;
});

const deepseekLevels: InnoThinkingLevel[] = ["off", "low", "high", "xhigh"];

function Form({ enabled = true, levels, labels, initial }: { enabled?: boolean; levels?: InnoThinkingLevel[]; labels?: Record<string, string>; initial?: InnoThinkingLevel }) {
	const [value, setValue] = useState<InnoThinkingLevel | undefined>(initial);
	return <><ThinkingLevelField enabled={enabled} value={value} levels={levels} labels={labels} onChange={setValue} /><output data-testid="value">{value ?? "unset"}</output></>;
}

async function open() {
	const trigger = screen.getByRole("combobox");
	act(() => trigger.focus());
	fireEvent.keyDown(trigger, { key: "Enter" });
	return screen.findByRole("listbox");
}

async function choose(name: RegExp) {
	const option = await screen.findByRole("option", { name });
	act(() => option.focus());
	fireEvent.keyDown(option, { key: "Enter" });
}

describe("model thinking level field", () => {
	it("lists only the model's supported levels and names stops as the vendor applies them", async () => {
		render(<Form levels={deepseekLevels} labels={{ xhigh: "max" }} />);
		expect(screen.getByRole("combobox").textContent).toContain("settings.thinking.default");
		const list = await open();
		const options = Array.from(list.querySelectorAll('[role="option"]')).map((option) => option.textContent);
		expect(options).toEqual([
			"settings.thinking.default",
			"settings.thinking.levels.off (off)",
			"settings.thinking.levels.low (low)",
			"settings.thinking.levels.high (high)",
			"settings.thinking.levels.max (xhigh)",
		]);
		expect(screen.getByText("settings.thinking.hint")).toBeTruthy();
	});

	it("allows choosing and clearing a value", async () => {
		render(<Form levels={deepseekLevels} />);
		await open();
		await choose(/low \(low\)/);
		expect(screen.getByTestId("value").textContent).toBe("low");
		await open();
		await choose(/default/);
		expect(screen.getByTestId("value").textContent).toBe("unset");
	});

	it("falls back to every level when the model has none resolved", async () => {
		render(<Form />);
		const list = await open();
		expect(list.querySelectorAll('[role="option"]')).toHaveLength(8);
	});

	it("keeps a stored level the model no longer lists selectable", async () => {
		render(<Form levels={deepseekLevels} initial="medium" />);
		const list = await open();
		expect(Array.from(list.querySelectorAll('[role="option"]')).map((option) => option.textContent)).toContain("settings.thinking.levels.medium (medium)");
	});

	it("disables the optional field unless reasoning support is enabled", () => {
		render(<Form enabled={false} />);
		expect((screen.getByRole("combobox") as HTMLButtonElement).disabled).toBe(true);
	});
});
