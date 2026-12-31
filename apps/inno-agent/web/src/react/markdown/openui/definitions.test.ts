import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod/v4";
import {
	buildGenerativeUiPromptForCapabilities,
	GENERATIVE_UI_CAPABILITY_PROMPTS,
	GENERATIVE_UI_PROMPT,
	GENERATIVE_UI_SHORT_HINT,
} from "../../../../../src/agent/generative-ui-prompt.js";
import {
	GENERATIVE_UI_BASE_SCHEMA,
	GENERATIVE_UI_CAPABILITY_SCHEMAS,
} from "../../../../../src/agent/generative-ui-schema.js";
import {
	buildGenerativeUiCapabilityPrompt,
	buildGenerativeUiLibrary,
	buildGenerativeUiSchemaParts,
	buildGenerativeUiSystemPrompt,
	DEFAULT_GENERATIVE_UI_CAPABILITIES,
	patchHtmlViewCanvasResize,
	sanitizeHtmlViewMarkup,
} from "./definitions.js";

describe("generative UI definitions (intelligent-ui-library)", () => {
	it("regenerates the frozen backend prompt, capability addenda, and validation schemas byte for byte", () => {
		expect(buildGenerativeUiSystemPrompt()).toBe(GENERATIVE_UI_PROMPT);
		expect(buildGenerativeUiCapabilityPrompt("htmlView")).toBe(GENERATIVE_UI_CAPABILITY_PROMPTS.htmlView);
		expect(buildGenerativeUiCapabilityPrompt("externalMedia")).toBe(GENERATIVE_UI_CAPABILITY_PROMPTS.externalMedia);
		expect(buildGenerativeUiCapabilityPrompt("forms")).toBe(GENERATIVE_UI_CAPABILITY_PROMPTS.forms);

		const schemaParts = buildGenerativeUiSchemaParts();
		expect(schemaParts.base).toEqual(GENERATIVE_UI_BASE_SCHEMA);
		expect(schemaParts.capabilities).toEqual(GENERATIVE_UI_CAPABILITY_SCHEMAS);
	});

	it("keeps the static hint minimal and the on-demand base guide compact with variadic @Concat", () => {
		expect(Buffer.byteLength(GENERATIVE_UI_SHORT_HINT, "utf8")).toBeLessThan(1_000);
		expect(Buffer.byteLength(GENERATIVE_UI_PROMPT, "utf8")).toBeLessThan(26_000);
		expect(GENERATIVE_UI_SHORT_HINT).toContain("openui_guide");
		expect(GENERATIVE_UI_SHORT_HINT).toContain("validate_openui");
		expect(GENERATIVE_UI_PROMPT).toContain("validate_openui");
		expect(GENERATIVE_UI_PROMPT).toContain("Additional available functions");

		const runtimeLib = buildGenerativeUiLibrary(DEFAULT_GENERATIVE_UI_CAPABILITIES);
		const concatFn = runtimeLib.functions?.Concat;
		expect(concatFn).toBeDefined();
		expect(
			concatFn?.fn({ list: [1], more: [2], more2: [3], more3: [4] } as never),
		).toEqual([1, 2, 3, 4]);
	});

	it("keeps prompt Card and Text schemas strict while runtime normalizes common model slips", () => {
		const cardLine = GENERATIVE_UI_PROMPT.split("\n").find((line) => line.startsWith("Card("));
		expect(cardLine).toContain('variant?: "outline" | "soft"');
		expect(cardLine).not.toContain('variant?: "outline" | "soft" | number');
		expect(GENERATIVE_UI_PROMPT).toContain('Card(children, variant?, gap?, padding?)');

		const textLine = GENERATIVE_UI_PROMPT.split("\n").find((line) => line.startsWith("Text("));
		expect(textLine).toContain('size?: "xs" | "sm" | "md" | "lg"');
		expect(textLine).not.toContain('size?: "xs" | "sm" | "md" | "lg" | "xl"');
		expect(textLine).toContain('Max size is "lg"');
	});

	it("keeps high-privilege components out of the default library and enables them strictly on demand", () => {
		const baseNames = Object.keys(buildGenerativeUiLibrary(DEFAULT_GENERATIVE_UI_CAPABILITIES).components);
		expect(baseNames.length).toBe(48);
		expect(baseNames).toContain("Col");
		expect(baseNames).toContain("Flashcard");
		expect(baseNames).toContain("Math");
		expect(baseNames).toContain("Svg");
		expect(baseNames).toContain("Chart");
		expect(baseNames).not.toContain("HtmlView");
		expect(baseNames).not.toContain("Image");
		expect(baseNames).not.toContain("YouTube");
		expect(baseNames).not.toContain("Form");

		const withHtml = Object.keys(buildGenerativeUiLibrary({ ...DEFAULT_GENERATIVE_UI_CAPABILITIES, htmlView: true }).components);
		expect(withHtml).toContain("HtmlView");
		expect(withHtml).not.toContain("Image");
		expect(withHtml).not.toContain("Form");

		const withMedia = Object.keys(buildGenerativeUiLibrary({ ...DEFAULT_GENERATIVE_UI_CAPABILITIES, externalMedia: true }).components);
		expect(withMedia).toContain("Image");
		expect(withMedia).toContain("YouTube");
		expect(withMedia).not.toContain("HtmlView");
		expect(withMedia).not.toContain("Form");

		const withForms = Object.keys(buildGenerativeUiLibrary({ ...DEFAULT_GENERATIVE_UI_CAPABILITIES, forms: true }).components);
		expect(withForms).toContain("Form");
		expect(withForms).not.toContain("HtmlView");
		expect(withForms).not.toContain("Image");
	});

	it("keeps sanitized card-layout and Svg-drawing rules in the base prompt without external-media wording", () => {
		expect(GENERATIVE_UI_PROMPT).toContain("Keep cards compact and scannable");
		expect(GENERATIVE_UI_PROMPT).toContain("Draw with Svg whenever");
		expect(GENERATIVE_UI_PROMPT).not.toContain("Image aspect ratio");
		expect(GENERATIVE_UI_PROMPT).not.toContain("A photo shows what a thing looks like");
		expect(GENERATIVE_UI_CAPABILITY_PROMPTS.externalMedia).not.toContain("Keep cards compact and scannable");
		expect(GENERATIVE_UI_CAPABILITY_PROMPTS.externalMedia).not.toContain("Draw with Svg whenever");
	});

	it("keeps the base prompt free of conflicting inline-patch, missing-state, and disabled-@ToAssistant instructions", () => {
		expect(GENERATIVE_UI_PROMPT).not.toContain("ONLY the changed/new statements");
		expect(GENERATIVE_UI_PROMPT).not.toContain("existing dashboard");
		expect(GENERATIVE_UI_PROMPT).not.toContain("RootComp");
		expect(GENERATIVE_UI_PROMPT).not.toContain("context and form values");
		expect(GENERATIVE_UI_PROMPT).not.toContain("forms for input");
		expect(GENERATIVE_UI_PROMPT).not.toContain("automatically send their label");
		const toAssistantLines = GENERATIVE_UI_PROMPT.split("\n").filter((line) => line.includes("@ToAssistant"));
		expect(toAssistantLines).toHaveLength(1);
		expect(toAssistantLines[0]).toContain("Do not emit");
		expect(GENERATIVE_UI_CAPABILITY_PROMPTS.forms).toContain("@ToAssistant(message: string, context?: any)");
	});

	it("appends capability prompt sections only when opted in", () => {
		expect(buildGenerativeUiPromptForCapabilities(DEFAULT_GENERATIVE_UI_CAPABILITIES)).toBe(GENERATIVE_UI_PROMPT);
		const withHtml = buildGenerativeUiPromptForCapabilities({ ...DEFAULT_GENERATIVE_UI_CAPABILITIES, htmlView: true });
		expect(withHtml).toContain(GENERATIVE_UI_CAPABILITY_PROMPTS.htmlView);
		expect(withHtml).not.toContain(GENERATIVE_UI_CAPABILITY_PROMPTS.externalMedia);
		expect(withHtml).not.toContain(GENERATIVE_UI_CAPABILITY_PROMPTS.forms);
	});

	// Guard for the zod pin (see vite.zod-alias.ts). lang-core's types describe
	// `Component.ref` with the zod IT resolves; if web code loads another zod
	// version, `tsc` rejects `defineComponent` and `z.union` composition.
	it("loads the same zod version lang-core resolves", async () => {
		const require = createRequire(import.meta.url);
		const langCoreZodPath = createRequire(require.resolve("@openuidev/lang-core")).resolve("zod/v4");
		const langCoreZod = (await import(pathToFileURL(langCoreZodPath).href)) as typeof import("zod/v4");
		expect(z.string()._zod.version).toEqual(langCoreZod.z.string()._zod.version);
	});

	it("patches canvas HtmlView widgets idempotently with a resize sync shim while leaving non-canvas HTML untouched", () => {
		const plain = "<html><body><p>hello</p></body></html>";
		expect(patchHtmlViewCanvasResize(plain)).toBe(plain);

		const canvasHtml = "<html><body><canvas id='c'></canvas></body></html>";
		const patched = patchHtmlViewCanvasResize(canvasHtml);
		expect(patched).toContain("ResizeObserver");
		expect(patched.indexOf("<script>")).toBeLessThan(patched.indexOf("</body>"));
		expect(patchHtmlViewCanvasResize(patched)).toBe(patched);

		const fragment = "<canvas id='c'></canvas><script>const ctx = c.getContext('2d');</script>";
		expect(patchHtmlViewCanvasResize(fragment).endsWith("</script>")).toBe(true);
		expect(patchHtmlViewCanvasResize(fragment).length).toBeGreaterThan(fragment.length);
	});

	it("sanitizes dangerous elements and refresh redirects in HtmlView markup", () => {
		const raw = '<html><head><base href="https://evil.example/"><meta http-equiv="refresh" content="0;url=https://evil.example/"></head><body><object data="x"></object><p>safe</p></body></html>';
		const cleaned = sanitizeHtmlViewMarkup(raw);
		expect(cleaned).not.toContain("<base");
		expect(cleaned).not.toContain("refresh");
		expect(cleaned).not.toContain("<object");
		expect(cleaned).toContain("safe");
	});
});
