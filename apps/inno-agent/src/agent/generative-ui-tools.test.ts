import { afterEach, describe, expect, it, vi } from "vitest";
import type { InnoConfig, ResolvedGenerativeUiCapabilities } from "../config.js";
import { getInnoToolAnnotations } from "../shared/define-inno-tool.js";
import {
	GENERATIVE_UI_CAPABILITY_PROMPTS,
	GENERATIVE_UI_PROMPT,
} from "./generative-ui-prompt.js";
import { normalizeOpenUiProgram } from "./generative-ui-normalize.js";
import {
	classifyValidationErrors,
	createGenerativeUiTools,
	executeRenderOpenUi,
	MAX_OPENUI_PROGRAM_JSON_CHARS,
	OPENUI_GUIDE_TOOL_NAME,
	stripOpenUiFence,
	RENDER_OPENUI_TOOL_NAME,
} from "./generative-ui-tools.js";

const normalizeSpy = vi.hoisted(() => ({
	fn: null as ReturnType<typeof vi.fn> | null,
}));

vi.mock("./generative-ui-normalize.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./generative-ui-normalize.js")>();
	const wrapped = vi.fn((code: string) => actual.normalizeOpenUiProgram(code));
	normalizeSpy.fn = wrapped;
	return { ...actual, normalizeOpenUiProgram: wrapped };
});

afterEach(() => {
	normalizeSpy.fn?.mockClear();
});

const DEFAULT_CAPS: ResolvedGenerativeUiCapabilities = {
	htmlView: false,
	externalMedia: false,
	forms: false,
};

describe("generative-ui local tools (openui_guide / render_openui)", () => {
	it("strips optional markdown openui-lang fences", () => {
		expect(stripOpenUiFence("```openui-lang\nroot = Col([])\n```")).toBe("root = Col([])");
		expect(stripOpenUiFence("```\nroot = Col([])\n```")).toBe("root = Col([])");
		expect(stripOpenUiFence("  root = Col([])  ")).toBe("root = Col([])");
	});

	it("accepts a valid interactive card with variadic @Concat and strips outer fences", () => {
		const code = [
			"```openui-lang",
			"root = Col([head, plot])",
			"$lr = 0.15",
			'head = Title("Gradient Descent", "xl")',
			'a = [Line(10, 150, 240, 150, "muted", 1)]',
			'b = [Circle(60, 80, 4, "info")]',
			'c = [SvgText("w = 3", 120, 165, 10, "muted", "middle")]',
			'plot = Svg(@Concat(a, b, c), "0 0 260 175", "Parabola plot")',
			"```",
		].join("\n");

		const res = executeRenderOpenUi(code, DEFAULT_CAPS);
		expect(res.ok).toBe(true);
		expect(res.errors).toEqual([]);
		expect(res.warnings).toEqual([]);
		expect(res.statementCount).toBe(7);
		expect(res.summaryText).toContain("OK");
	});

	it("rejects empty programs, missing root, and unclosed brackets", () => {
		expect(executeRenderOpenUi("   ", DEFAULT_CAPS).ok).toBe(false);

		const noRoot = executeRenderOpenUi('title = Title("Hi", "md")', DEFAULT_CAPS);
		expect(noRoot.ok).toBe(false);
		expect(noRoot.errors.some((e) => e.includes("Missing root statement"))).toBe(true);

		const unclosed = executeRenderOpenUi('root = Col([Title("Hi", "md")', DEFAULT_CAPS);
		expect(unclosed.ok).toBe(false);
		expect(unclosed.errors.some((e) => e.includes("unclosed"))).toBe(true);
	});

	it("rejects strict schema violations (Card numeric 2nd arg, Text xl, non-SVG Svg child)", () => {
		const badCard = executeRenderOpenUi('root = Col([Card([Text("Hi")], 4)])', DEFAULT_CAPS);
		expect(badCard.ok).toBe(false);
		expect(badCard.errors.some((e) => e.includes("/variant"))).toBe(true);

		const badText = executeRenderOpenUi('root = Col([Text("Hi", "xl")])', DEFAULT_CAPS);
		expect(badText.ok).toBe(false);
		expect(badText.errors.some((e) => e.includes("/size"))).toBe(true);

		const badSvg = executeRenderOpenUi(
			'root = Col([Svg([Circle(10, 10, 5), "oops"], "0 0 100 100", "demo")])',
			DEFAULT_CAPS,
		);
		expect(badSvg.ok).toBe(false);
		expect(badSvg.errors.some((e) => e.includes("/children/1"))).toBe(true);
	});

	it("catches undefined references and $Func(...) typos without false positives inside strings", () => {
		const unresolved = executeRenderOpenUi('root = Col([Badge(status, "info")])', DEFAULT_CAPS);
		expect(unresolved.ok).toBe(false);
		expect(unresolved.errors.some((e) => e.includes('Undefined reference "status"'))).toBe(true);

		const dollarTypo = executeRenderOpenUi(
			'root = Col([Text("Price ($USD)"), Text($Abs(-2) + "")])',
			DEFAULT_CAPS,
		);
		expect(dollarTypo.ok).toBe(false);
		expect(dollarTypo.errors).toHaveLength(1);
		expect(dollarTypo.errors[0]).toContain("$Abs(...)");
		expect(dollarTypo.errors[0]).toContain("@Abs(...)");

		const validStringOnly = executeRenderOpenUi(
			'root = Col([Text("Price ($USD) and ($Abs)")])',
			DEFAULT_CAPS,
		);
		expect(validStringOnly.ok).toBe(true);
	});

	it("enforces optional capability gates for HtmlView, Image/YouTube, Form, and @ToAssistant", () => {
		const htmlCode = 'root = Col([HtmlView("<p>hi</p>", 120, "Demo")])';
		const htmlBlocked = executeRenderOpenUi(htmlCode, DEFAULT_CAPS);
		expect(htmlBlocked.ok).toBe(false);
		expect(htmlBlocked.errors[0]).toContain("HtmlView is disabled in plugin settings");
		expect(executeRenderOpenUi(htmlCode, { ...DEFAULT_CAPS, htmlView: true }).ok).toBe(true);

		const mediaCode = 'root = Col([Image("https://example.com/a.png", "A")])';
		expect(executeRenderOpenUi(mediaCode, DEFAULT_CAPS).ok).toBe(false);
		expect(executeRenderOpenUi(mediaCode, { ...DEFAULT_CAPS, externalMedia: true }).ok).toBe(true);

		const formCode = 'root = Col([Form([Button("Send", @ToAssistant("go"))])])';
		const formBlocked = executeRenderOpenUi(formCode, DEFAULT_CAPS);
		expect(formBlocked.ok).toBe(false);
		expect(formBlocked.errors.some((e) => e.includes("Form is disabled"))).toBe(true);
		expect(formBlocked.errors.some((e) => e.includes("@ToAssistant is disabled"))).toBe(true);
		expect(executeRenderOpenUi(formCode, { ...DEFAULT_CAPS, forms: true }).ok).toBe(true);

		const bareToAssistant = 'root = Col([Button("Send", @ToAssistant("go"))])';
		expect(executeRenderOpenUi(bareToAssistant, DEFAULT_CAPS).ok).toBe(false);
	});

	it("reports unreferenced statements as warnings while keeping ok=true", () => {
		const code = [
			"root = Col([head])",
			'head = Title("Hello", "md")',
			'unused = Text("Orphan", "sm")',
		].join("\n");
		const res = executeRenderOpenUi(code, DEFAULT_CAPS);
		expect(res.ok).toBe(true);
		expect(res.warnings).toHaveLength(1);
		expect(res.warnings[0]).toContain("unused");
	});

	it("catches dead sliders while allowing live derived visuals and form sliders", () => {
		const deadSlider = [
			"root = Col([ctrl, visual])",
			"$w0 = 0",
			"$w = 0",
			'ctrl = Card([Slider($w0, -4, 6, 0.5, "Start"), Button("Reset", @Set($w, $w0))])',
			'visual = Card([Text("w = " + $w)])',
		].join("\n");
		const deadRes = executeRenderOpenUi(deadSlider, DEFAULT_CAPS);
		expect(deadRes.ok).toBe(false);
		expect(deadRes.errors.some((e) => e.includes('Slider bound to "$w0"'))).toBe(true);

		const liveDerivedSlider = [
			"root = Col([ctrl, visual])",
			"$lr = 0.15",
			'ctrl = Card([Slider($lr, 0.05, 0.95, 0.05, "LR")])',
			'pts = @Each(@Range(0, 4), "k", Circle(10 + k * 20, 80 - $lr * 20, 3))',
			'visual = Card([Svg(pts, "0 0 100 100", "plot")])',
		].join("\n");
		expect(executeRenderOpenUi(liveDerivedSlider, DEFAULT_CAPS).ok).toBe(true);

		const htmlDataSlider = [
			"root = Col([ctrl, view])",
			"$speed = 2",
			'ctrl = Slider($speed, 1, 10, 1, "Speed")',
			'view = HtmlView("<canvas></canvas>", 200, "Sim", {speed: $speed})',
		].join("\n");
		expect(executeRenderOpenUi(htmlDataSlider, { ...DEFAULT_CAPS, htmlView: true }).ok).toBe(true);

		const formSlider = [
			"root = Col([form])",
			"$rating = 4",
			'form = Form([Slider($rating, 1, 5, 1, "Rating"), Button("Submit", @ToAssistant("Rate"))])',
		].join("\n");
		expect(executeRenderOpenUi(formSlider, { ...DEFAULT_CAPS, forms: true }).ok).toBe(true);
	});

	it("catches direct nested @Each inside Svg/G arrays while allowing @Concat and bare @Each", () => {
		const nestedInSvg = [
			"root = Col([plot])",
			"pts = [{x: 10, y: 20}]",
			'plot = Svg([Line(0, 0, 10, 10), @Each(pts, "p", Circle(p.x, p.y, 3))], "0 0 100 100", "demo")',
		].join("\n");
		const nestedRes = executeRenderOpenUi(nestedInSvg, DEFAULT_CAPS);
		expect(nestedRes.ok).toBe(false);
		expect(nestedRes.errors.some((e) => e.includes("@Concat"))).toBe(true);

		const flattenedSvg = [
			"root = Col([plot])",
			"pts = [{x: 10, y: 20}]",
			'base = [Line(0, 0, 10, 10)]',
			'dots = @Each(pts, "p", Circle(p.x, p.y, 3))',
			'plot = Svg(@Concat(base, dots), "0 0 100 100", "demo")',
		].join("\n");
		expect(executeRenderOpenUi(flattenedSvg, DEFAULT_CAPS).ok).toBe(true);

		const bareEachSvg = [
			"root = Col([plot])",
			"pts = [{x: 10, y: 20}]",
			'plot = Svg(@Each(pts, "p", Circle(p.x, p.y, 3)), "0 0 100 100", "demo")',
		].join("\n");
		expect(executeRenderOpenUi(bareEachSvg, DEFAULT_CAPS).ok).toBe(true);
	});

	it("catches single-backslash LaTeX escape corruption inside Math(...) strings", () => {
		const bs = String.fromCharCode(92);
		const badFrac = `root = Col([Math("${bs}frac{1}{2}")])`;
		const badNabla = `root = Col([Math("${bs}nabla f(w)")])`;
		const badTheta = `root = Col([Math("${bs}theta + ${bs}beta")])`;
		for (const bad of [badFrac, badNabla, badTheta]) {
			const res = executeRenderOpenUi(bad, DEFAULT_CAPS);
			expect(res.ok).toBe(false);
			expect(res.errors.some((e) => e.includes("Math(...)"))).toBe(true);
		}

		const goodMath = `root = Col([Math("${bs}${bs}frac{1}{2} + ${bs}${bs}nabla f(${bs}${bs}theta) + ${bs}${bs}beta")])`;
		expect(executeRenderOpenUi(goodMath, DEFAULT_CAPS).ok).toBe(true);
	});

	it("registers defaultActive=false read-only tools and reads live capabilities from configHolder", async () => {
		const configHolder = {
			current: {
				providers: {},
				plugins: { generativeUi: { enabled: true } },
			} as InnoConfig,
		};
		const tools = createGenerativeUiTools(configHolder);
		expect(tools.map((t) => t.name)).toEqual([OPENUI_GUIDE_TOOL_NAME, RENDER_OPENUI_TOOL_NAME]);

		for (const tool of tools) {
			expect(tool.defaultActive).toBe(false);
			expect(getInnoToolAnnotations(tool)).toEqual({
				readOnly: true,
				idempotent: true,
				destructive: false,
				external: false,
			});
		}

		const [guideTool, renderTool] = tools;
		const baseGuide = await guideTool.execute("call-1", { scene: "full" }, undefined, undefined, {} as never);
		const baseText = (baseGuide.content[0] as { text: string }).text;
		expect(baseText).toBe(GENERATIVE_UI_PROMPT);

		configHolder.current = {
			providers: {},
			plugins: { generativeUi: { enabled: true, capabilities: { htmlView: true } } },
		} as InnoConfig;
		const htmlGuide = await guideTool.execute("call-2", { scene: "html" }, undefined, undefined, {} as never);
		const htmlText = (htmlGuide.content[0] as { text: string }).text;
		expect(htmlText).toContain(GENERATIVE_UI_CAPABILITY_PROMPTS.htmlView);
		expect(htmlText).not.toContain(GENERATIVE_UI_CAPABILITY_PROMPTS.forms);

		const valRes = await renderTool.execute(
			"call-3",
			{ code: 'root = Col([HtmlView("<p>ok</p>")])' },
			undefined,
			undefined,
			{} as never,
		);
		expect((valRes.details as { ok: boolean }).ok).toBe(true);

		const failRes = await renderTool.execute(
			"call-4",
			{
				code: [
					"root = Col([Slider($x, 0, 10, 1, \"X\"), Text($Abs(-1) + \"\"), Card([Text(missing)], 4)])",
					"$x = 1",
				].join("\n"),
			},
			undefined,
			undefined,
			{} as never,
		);
		const failDetails = failRes.details as { ok: boolean; categories?: Record<string, number> };
		expect(failDetails.ok).toBe(false);
		expect(failDetails.categories).toMatchObject({
			dead_slider: 1,
			dollar_func_typo: 1,
			undefined_ref: 1,
			schema: 1,
		});
		expect(
			classifyValidationErrors([
				"Program is empty.",
				"Missing root statement: every program must define `root = Col(...)`.",
				'Math(...) contains a single-backslash control character.',
				"Svg children array directly nests @Each(...) or a sub-array.",
				"@OpenUrl(...) only accepts absolute http:// or https:// URLs.",
			]),
		).toEqual({
			empty: 1,
			missing_root: 1,
			math_backslash: 1,
			nested_svg_each: 1,
			unsafe_url: 1,
		});
	});

	it("validates @OpenUrl schemes and rejects non-http(s) URLs", () => {
		expect(executeRenderOpenUi('root = Col([Button("Docs", @OpenUrl("https://example.com/docs"))])', DEFAULT_CAPS).ok).toBe(true);
		expect(executeRenderOpenUi('root = Col([Button("Local", @OpenUrl("http://example.com/page"))])', DEFAULT_CAPS).ok).toBe(true);

		for (const bad of [
			'root = Col([Button("XSS", @OpenUrl("javascript:alert(1)"))])',
			'root = Col([Button("File", @OpenUrl("file:///etc/passwd"))])',
			'root = Col([Button("Data", @OpenUrl("data:text/html,<script>alert(1)</script>"))])',
			'root = Col([Button("Rel", @OpenUrl("/api/config"))])',
			'root = Col([Button("Proto", @OpenUrl("//evil.example/x"))])',
			'root = Col([Button("Act", Action([@Set($x, 1), @OpenUrl("javascript:void(0)")]))])\n$x = 0',
			'root = Col([Button("State", @OpenUrl($u))])\n$u = "javascript:alert(1)"',
		]) {
			const res = executeRenderOpenUi(bad, DEFAULT_CAPS);
			expect(res.ok, bad).toBe(false);
			expect(res.errors.some((e) => e.includes("@OpenUrl(...)")), bad).toBe(true);
		}
	});

	it("enforces size limit BEFORE calling normalizeOpenUiProgram and catches normalization errors", async () => {
		const configHolder = {
			current: { providers: {}, plugins: { generativeUi: { enabled: true } } } as InnoConfig,
		};
		const [, renderTool] = createGenerativeUiTools(configHolder);

		// 1. Raw length > 60_000 (including fenced input) must reject BEFORE normalizeOpenUiProgram runs.
		const rawOversized = `\`\`\`openui-lang\nroot = Col([Card([Text("${"a".repeat(MAX_OPENUI_PROGRAM_JSON_CHARS + 500)}")], 4)])\n\`\`\``;
		const rawRes = await renderTool.execute("big-raw", { code: rawOversized }, undefined, undefined, {} as never);
		expect(rawRes.details).toMatchObject({ ok: false });
		expect(rawRes.details).not.toHaveProperty("code");
		expect(normalizeOpenUiProgram).not.toHaveBeenCalled();

		// 2. Raw length <= 60_000 but JSON-escaped length > 60_000 (many quotes/newlines) must also reject BEFORE normalizeOpenUiProgram.
		const escapedOversized = `root = Col([Text("${'\\n'.repeat(35_000)}")])`;
		expect(escapedOversized.length).toBeGreaterThan(MAX_OPENUI_PROGRAM_JSON_CHARS);
		const escapedQuoteHeavy = `root = Col([Text("${'"'.repeat(35_000)}")])`;
		expect(escapedQuoteHeavy.length).toBeLessThan(MAX_OPENUI_PROGRAM_JSON_CHARS);
		expect(JSON.stringify(escapedQuoteHeavy).length).toBeGreaterThan(MAX_OPENUI_PROGRAM_JSON_CHARS);
		const quoteRes = await renderTool.execute("big-escaped", { code: escapedQuoteHeavy }, undefined, undefined, {} as never);
		expect(quoteRes.details).toMatchObject({ ok: false });
		expect(normalizeOpenUiProgram).not.toHaveBeenCalled();

		// 3. Input just under 60_000 that expands over 60_000 after Card(..., 4) -> Card(..., null, 4) normalization is also rejected.
		const suffix = ', Card([Text("x")], 4)])';
		const prefix = 'root = Col([Text("';
		const padLen = MAX_OPENUI_PROGRAM_JSON_CHARS - JSON.stringify(`${prefix}${suffix}`).length - 2;
		const borderline = `${prefix}${"a".repeat(padLen)}"${suffix}`;
		expect(JSON.stringify(borderline).length).toBeLessThanOrEqual(MAX_OPENUI_PROGRAM_JSON_CHARS);
		const expandRes = await renderTool.execute("big-post-norm", { code: borderline }, undefined, undefined, {} as never);
		expect(normalizeOpenUiProgram).toHaveBeenCalledTimes(1);
		expect(expandRes.details).toMatchObject({ ok: false });
		expect(expandRes.details).not.toHaveProperty("code");

		// 4. An unexpected error thrown inside normalizeOpenUiProgram returns a clean rejected receipt instead of throwing.
		normalizeSpy.fn?.mockImplementationOnce(() => {
			throw new RangeError("Maximum call stack size exceeded");
		});
		const throwRes = await renderTool.execute("norm-throw", { code: 'root = Col([Text("ok")])' }, undefined, undefined, {} as never);
		expect(throwRes.details).toMatchObject({ ok: false });
		expect((throwRes.content[0] as { text: string }).text).toContain("Could not parse the program");
	});
});
