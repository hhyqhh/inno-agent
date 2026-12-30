import { describe, expect, it } from "vitest";
import { PROVIDER_PRESETS, findPreset } from "./provider-presets.js";

describe("provider presets", () => {
	it("keeps preset ids unique", () => {
		const ids = PROVIDER_PRESETS.map((p) => p.id);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it("offers Atlas Cloud as an OpenAI-compatible preset ahead of custom", () => {
		const preset = findPreset("atlascloud");
		expect(preset).toMatchObject({ id: "atlascloud", api: "openai-completions", baseUrl: "https://api.atlascloud.ai/v1" });
		expect(preset?.consoleUrl).toContain("console.atlascloud.ai");
		expect(preset?.docsUrl).toContain("atlascloud.ai/docs");
		expect(PROVIDER_PRESETS.findIndex((p) => p.id === "atlascloud")).toBeLessThan(PROVIDER_PRESETS.findIndex((p) => p.id === "custom"));
	});

	it("brands an existing provider whose id contains the preset id", () => {
		expect(findPreset("my-atlascloud")?.id).toBe("atlascloud");
		expect(findPreset("custom")).toBeUndefined();
	});
});
