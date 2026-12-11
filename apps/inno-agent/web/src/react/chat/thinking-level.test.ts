import { describe, expect, it } from "vitest";
import type { InnoModelInfo, InnoThinkingLevel } from "../../types/settings.js";
import { ALL_THINKING_LEVELS, effectiveThinkingLevel, thinkingLevelText, thinkingSliderOptions } from "./thinking-level.js";

const t = (key: string) => key;
const model: InnoModelInfo = {
	id: "deepseek-flash", name: "DeepSeek Flash", provider: "deepseek", reasoning: true,
	input: ["text"], contextWindow: 128000, maxTokens: 8192,
	thinkingLevels: ["off", "low", "high", "xhigh"], thinkingLabels: { xhigh: "max" },
};

describe("thinking level stops", () => {
	it("names a stop after the depth the vendor applies", () => {
		expect(thinkingLevelText(t, "xhigh", model.thinkingLabels)).toBe("settings.thinking.levels.max");
		expect(thinkingLevelText(t, "low", model.thinkingLabels)).toBe("settings.thinking.levels.low");
		expect(thinkingLevelText(t, "high")).toBe("settings.thinking.levels.high");
	});

	it("builds the slider stops from the levels the backend resolved", () => {
		expect(thinkingSliderOptions(t, model)).toEqual([
			{ value: "off", label: "settings.thinking.levels.off" },
			{ value: "low", label: "settings.thinking.levels.low" },
			{ value: "high", label: "settings.thinking.levels.high" },
			{ value: "xhigh", label: "settings.thinking.levels.max" },
		]);
		// An on/off model shows its enabled half as "on".
		expect(thinkingSliderOptions(t, { ...model, thinkingLevels: ["off", "high"], thinkingLabels: { high: "on" } })?.[1]).toEqual({ value: "high", label: "settings.thinking.levels.on" });
	});

	it("offers no slider for a model that does not reason", () => {
		expect(thinkingSliderOptions(t, { ...model, reasoning: false })).toBeNull();
		expect(thinkingSliderOptions(t, { ...model, thinkingLevels: undefined })).toBeNull();
	});

	it("shows the chat level, else the default level, else where the session is", () => {
		expect(effectiveThinkingLevel({ ...model, chatThinkingLevel: "low", thinkingLevel: "high" }, "xhigh")).toBe("low");
		expect(effectiveThinkingLevel({ ...model, thinkingLevel: "high" }, "xhigh")).toBe("high");
		expect(effectiveThinkingLevel(model, "xhigh")).toBe("xhigh");
		// Without any signal the slider rests on the lowest stop.
		expect(effectiveThinkingLevel(model)).toBe("off");
	});

	it("skips a stored level the model no longer supports", () => {
		const stale: InnoThinkingLevel = "medium";
		expect(effectiveThinkingLevel({ ...model, chatThinkingLevel: stale, thinkingLevel: "low" }, "high")).toBe("low");
		// A session level outside the list is ignored too.
		expect(effectiveThinkingLevel(model, stale)).toBe("off");
	});

	it("lists every level lowest first", () => {
		expect(ALL_THINKING_LEVELS).toEqual(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
	});
});
