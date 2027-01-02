import { describe, expect, it } from "vitest";
import { PROVIDER_PRESETS } from "./provider-presets.js";
import { MODEL_ICONS, PROVIDER_ICONS, vendorIconForModel } from "./vendor-icons.js";

describe("model icons", () => {
	it.each([
		["claude-opus-5-5", "claude"],
		["claude-haiku-4-5-20251001", "claude"],
		["gpt-6.2-astra", "openai"],
		["GPT-5.4", "openai"],
		["o3", "openai"],
		["chatgpt-4o-latest", "openai"],
		["gemini-4-hydrogen", "gemini"],
		["gemma-4-26b-a4b-it", "gemini"],
		["grok-4.7", "grok"],
		["glm-5.3", "zhipu"],
		["GLM-5.3-Flash", "zhipu"],
		["chatglm-6b", "zhipu"],
		["deepseek-flash", "deepseek"],
		["kimi-k3.1-pro", "kimi"],
		["moonshot-v1-8k", "kimi"],
		["MiniMax-M3.1-Flash", "minimax"],
		["mimo-v2.6-pro", "xiaomimimo"],
		["qwen4-max", "qwen"],
		["qwq-plus", "qwen"],
		["doubao-seed-2-1-pro-260915", "doubao"],
		["o3-mini", "openai"],
		// Domestic model lines that have no preset of their own or sit behind a platform.
		["step-5-preview", "stepfun"],
		["step-3.5-flash-2603", "stepfun"],
		["Step-3.7-Flash", "stepfun"],
		["hy4-flash", "hunyuan"],
		["hunyuan-turbos-latest", "hunyuan"],
		["ernie-4.5-turbo-128k", "ernie"],
		["ernie-x1-turbo-32k", "ernie"],
		["sensenova-6.8-flash-lite", "sensenova"],
		["Ling-3.2-flash", "ling"],
		["ling-flash-2.0", "ling"],
		["LongCat-2.5", "longcat"],
		["innospark-v1", "innospark"],
		["InnoSpark-Pro", "innospark"],
		// Aggregators prefix the vendor.
		["openrouter/anthropic/claude-opus-5-5", "claude"],
		["anthropic/claude-sonnet-4-6", "claude"],
		["google/gemini-4-neon", "gemini"],
		["stepfun-ai/Step-3.5-Flash", "stepfun"],
		["tencent/Hunyuan-A13B-Instruct", "hunyuan"],
		["inclusionAI/Ling-flash-2.0", "ling"],
		["litellm/innospark-chat", "innospark"],
	])("%s → %s", (modelId, key) => {
		expect(vendorIconForModel(modelId)).toBe(MODEL_ICONS[key]);
	});

	// A vendor prefix must be a whole name: "gptx" or "deepcoder" are not that model line,
	// and StepFun's speech models ("step-tts", "stepaudio") are not chat models.
	it.each([
		"llama-3-70b", "mistral-large", "phi-4", "deepcoder", "gptx", "claudex", "grokky", "qwenencoder", "minimaxx", "glmco",
		"step-tts-2", "stepaudio-2.5-chat", "hyena-70b", "ernies-v2", "lingua-model", "longcats", "innosparks", "oss", "",
	])(
		"returns nothing for a model nobody recognizes: %j",
		(modelId) => {
			expect(vendorIconForModel(modelId)).toBeUndefined();
		},
	);

	it("returns nothing without a model id", () => {
		expect(vendorIconForModel(undefined)).toBeUndefined();
		expect(vendorIconForModel("   ")).toBeUndefined();
	});
});

describe("icon files", () => {
	const allIcons = { ...PROVIDER_ICONS, ...MODEL_ICONS };

	it("gives a dark-theme twin only to the marks that change with the theme", () => {
		// Text-coloured marks follow --inno-text; the MiMo tile and LongCat's details change with the theme as a whole.
		// BigModel shares the Z.ai mark, so it appears here too.
		expect(Object.entries(allIcons).filter(([, icon]) => icon.darkSrc).map(([key]) => key).sort()).toEqual([
			"bigmodel", "grok", "kimi", "longcat", "openai", "stepfun", "xiaomimimo", "zhipu",
		]);
		for (const [key, icon] of Object.entries(allIcons)) {
			expect(icon.src, key).toMatch(/^\/provider-icons\/[a-z0-9-]+\.svg$/);
			// A twin always sits next to its light file.
			expect(icon.darkSrc, key).toBe(icon.darkSrc ? icon.src.replace(/\.svg$/, "-dark.svg") : undefined);
		}
	});

	it("is the single source of the preset icons", () => {
		for (const preset of PROVIDER_PRESETS) {
			if (preset.id === "custom") continue;
			expect(preset.iconSrc, preset.id).toBe(PROVIDER_ICONS[preset.id]?.src);
			expect(preset.iconDarkSrc, preset.id).toBe(PROVIDER_ICONS[preset.id]?.darkSrc);
		}
	});

	it("only references icon files that exist, with no stray files", async () => {
		const { readdir, readFile } = await import("node:fs/promises");
		const dir = new URL("../../../public/provider-icons/", import.meta.url);
		const files = (await readdir(dir)).filter((file) => file.endsWith(".svg")).sort();
		const referenced = [...new Set(Object.values(allIcons).flatMap((icon) => [icon.src, icon.darkSrc])
			.filter((src): src is string => Boolean(src))
			.map((src) => src.split("/").pop() ?? ""))].sort();
		expect(referenced).toEqual(files);
		for (const file of referenced) {
			const svg = await readFile(new URL(file, dir), "utf8");
			// Standalone marks: fixed colors and a viewBox, never the component-only title.
			expect(svg.startsWith("<svg "), file).toBe(true);
			expect(svg, file).toContain('viewBox="0 0 24 24"');
			expect(svg, file).not.toMatch(/currentColor|<title|="True"|="False"/);
			expect(svg.length, file).toBeLessThan(4096);
			// Every shape carries its own color or gradient; nothing may fall back to the default black.
			expect(svg, file).toMatch(/(fill|stop-color)="#[0-9A-Fa-f]{3,8}"|fill="url\(/);
		}
	});

	it("inverts the MiMo tile as a whole in the dark theme", async () => {
		const { readFile } = await import("node:fs/promises");
		const dir = new URL("../../../public/provider-icons/", import.meta.url);
		const light = await readFile(new URL("xiaomimimo.svg", dir), "utf8");
		const dark = await readFile(new URL("xiaomimimo-dark.svg", dir), "utf8");
		// Same drawing, tile and glyphs swap places.
		const swapped = light.replaceAll("#151c13", "__tile__").replaceAll("#fffaf5", "#151c13").replaceAll("__tile__", "#fffaf5");
		expect(dark).toBe(swapped);
	});
});
