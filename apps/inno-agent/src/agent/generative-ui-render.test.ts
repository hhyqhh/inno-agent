import { describe, expect, it } from "vitest";
import type { InnoConfig } from "../config.js";
import { createGenerativeUiTools, executeRenderOpenUi } from "./generative-ui-tools.js";
import { GENERATIVE_UI_PROMPT, GENERATIVE_UI_SHORT_HINT } from "./generative-ui-prompt.js";

const caps = { htmlView: false, externalMedia: false, forms: false };
const holder = { current: { providers: {}, plugins: { generativeUi: { enabled: true } } } as InnoConfig };
const [guide, render] = createGenerativeUiTools(holder);
const call = (code: string) => render.execute("card", { code }, undefined, undefined, {} as never);
async function lookup(args: { scene?: string; include?: string[] }, tool = guide) {
	const result = await tool.execute("guide", args, undefined, undefined, {} as never);
	return (result.content[0] as { text: string }).text;
}

describe("composable OpenUI guides", () => {
	it("covers mixed math plots in one call and keeps the interactive example valid", async () => {
		const text = await lookup({ scene: "drawing" });
		for (const name of ["Math", "Chart", "Spacer", "Grid", "Slider", "@Abs", "@Join", "@Concat", "Svg", "Polyline"]) {
			expect(text).toContain("\n" + name + "(");
		}
		expect(text).not.toContain('scene:"full"');
		expect(text.length).toBeLessThan(GENERATIVE_UI_PROMPT.length * 0.4);
		const example = text.split("## Example\n")[1];
		for (const name of ["Slider", "Grid", "Polyline", "@Each", "@Join", "Circle"]) expect(example).toContain(name + "(");
		expect(executeRenderOpenUi(example, caps).errors).toEqual([]);
		expect(GENERATIVE_UI_SHORT_HINT).toContain("先用一句正文");
		expect(text).toContain("If you have not yet");
	});

	it("combines groups and named extras without repeating sections or loading unrelated features", async () => {
		const text = await lookup({ scene: "chart", include: ["drawing", "Chart", "Math", "@Abs", "drawing", "Timer"] });
		for (const name of ["Col", "Slider", "Math", "Chart", "Svg", "@Abs", "Timer", "Table"]) {
			expect(text.split("\n").filter((line) => line.startsWith(name + "("))).toHaveLength(1);
		}
		expect(text.match(/## Example\n/g)).toHaveLength(1);
		expect(text).not.toContain("Flashcard(");
		expect(executeRenderOpenUi(text.split("## Example\n")[1], caps).ok).toBe(true);
	});

	it("returns only requested signatures on follow-up, with short diagnostics for unknown names", async () => {
		const text = await lookup({ include: ["Math", "Math", "@Round", "@Set", "Action", "NoSuchWidget"] });
		expect(text).toContain("Math(");
		expect(text).toContain("@Round(");
		expect(text).toContain("@Set(");
		expect(text).toContain("Action(");
		expect(text).toContain("NoSuchWidget");
		expect(text).not.toContain("Col(");
		expect(text).not.toContain("## Example");
		expect(text).toBe(await lookup({ include: ["Math", "@Round", "@Set", "Action", "NoSuchWidget"] }));
	});

	it("applies live capability checks to named lookups and mixed groups", async () => {
		const args = { include: ["HtmlView", "Image", "YouTube", "@ToAssistant", "Form"] };
		const off = await lookup(args);
		expect(off).not.toMatch(/(HtmlView|Image|YouTube|Form|@ToAssistant)\(/);
		expect(off).toContain("disabled");
		const [on] = createGenerativeUiTools({ current: { providers: {}, plugins: {
			generativeUi: { enabled: true, capabilities: { forms: true } },
		} } as InnoConfig });
		const mixed = await lookup({ scene: "calculator", include: ["forms", "Form", "@ToAssistant", "media"] }, on);
		expect(mixed.match(/^Form\(/gm)).toHaveLength(1);
		expect(mixed).toContain("@ToAssistant");
		expect(mixed).not.toContain("YouTube(");
		const fields = await lookup({ include: ["Form", "@ToAssistant"] }, on);
		expect(fields).toContain("Form(children:");
		expect(fields).toContain("@ToAssistant(message:");
		expect(fields).not.toContain("root =");
		expect(await lookup({ include: ["full"] })).not.toContain("## Examples");
	});
});

describe("single-pass OpenUI", () => {
	it("returns a compact receipt and the exact normalized program in display details", async () => {
		const code = 'root = Col([Card([Text("a,b", "xl")], 4)])';
		const response = await call(code);
		expect(render.name).toBe("render_openui");
		expect(response.details).toMatchObject({ ok: true, code: 'root = Col([Card([Text("a,b", "lg")], null, 4)])' });
		expect(JSON.stringify(response.content)).not.toContain("root =");
	});

	it("leaves literal code and ambiguous signatures untouched", async () => {
		const code = String.raw`root = Col([Text("Card([Text(\"test\", \"xl\")], 4)")])`;
		expect((await call(code)).details).toMatchObject({ ok: true, code });
		expect((await call('root = Col([Card([Text("a")], 4, 2)])')).details).toMatchObject({ ok: false });
	});

	it.each([
		'root = Col([])',
		'root = Col([Col([]),Text("")])',
		'root = Col([Text(1/0)])',
		'root = Col([Text([1, 2][2])])',
		'root = Col([Slider(3,0,6,1,"x")])',
		'root = Col([Slider($x,0,6,1,"x"),Text(@Round(1 / $x))])\n$x = 3',
		'root = Col([Slider($x,0,6,0,"x"),Text($x)])\n$x = 3',
		'root = Col([Chart("line", [{m:"May",v:1}],"m",["missing"])])',
		'root = Col([Button("Do nothing")])',
		'root = Col([HtmlView("<p>blocked</p>")])',
	])("never publishes rejected code %s", async (code) => {
		const result = await call(code);
		expect(result.details).toMatchObject({ ok: false });
		expect(result.details).not.toHaveProperty("code");
		expect(JSON.stringify(result.content)).toContain("render_openui");
	});

	it("respects guarded arithmetic and the current slider value", async () => {
		const code = 'root = Col([Slider($x,0,6,1,"x"),Text($x == 0 ? 0 : 1 / $x)])\n$x = 3';
		expect(executeRenderOpenUi(code, caps).ok).toBe(true);
	});

	it("accepts live chart expressions and a guarded missing array item", async () => {
		const code = 'root = Col([Slider($x,1,3,1),Chart("line",[{m:"M",y:$x*2}],"m",["y"]),Text(@Default([1,2][$x],0))])\n$x=2';
		expect((await call(code)).details).toMatchObject({ ok: true, code });
	});

	it("rejects oversized submissions and bounds repeated diagnostics", async () => {
		const large = 'root = Col([Text("' + "a".repeat(64000) + '")])';
		const result = await call(large);
		expect(result.details).toMatchObject({ ok: false });
		expect(result.details).not.toHaveProperty("code");
		const failures = await call("root = Col([" + Array.from({ length: 25 }, (_, i) => "missing" + i).join(",") + "])");
		expect(JSON.stringify(failures.content).length).toBeLessThan(1400);
	});

	it("uses current opt-ins for scoped guides and validates their examples", async () => {
		for (const scene of ["html", "media", "forms"]) {
			const off = await guide.execute("guide", { scene }, undefined, undefined, {} as never);
			expect((off.content[0] as { text: string }).text).toContain("is disabled");
			const enabled = { htmlView: scene === "html", externalMedia: scene === "media", forms: scene === "forms" };
			const [on] = createGenerativeUiTools({ current: {
				providers: {}, plugins: { generativeUi: { enabled: true, capabilities: enabled } },
			} as InnoConfig });
			const response = await on.execute("guide", { scene }, undefined, undefined, {} as never);
			const text = (response.content[0] as { text: string }).text;
			const example = text.split("## Example\n").at(-1)!;
			expect(executeRenderOpenUi(example, enabled).errors).toEqual([]);
			expect(executeRenderOpenUi(example, caps).ok).toBe(false);
		}
	});

	it("defaults to basic and keeps all full-guide examples usable", async () => {
		const implicit = await guide.execute("guide", {}, undefined, undefined, {} as never);
		const basic = await guide.execute("guide", { scene: "basic" }, undefined, undefined, {} as never);
		expect(implicit.content).toEqual(basic.content);
		const examples = GENERATIVE_UI_PROMPT.split("## Examples")[1].split("## Important Rules")[0]
			.split(/Example \d+:[^\n]*\n/).filter((code) => code.trim());
		expect(examples.length).toBeGreaterThanOrEqual(2);
		for (const example of examples) expect(executeRenderOpenUi(example, caps).errors).toEqual([]);
	});

	it("offers complete scoped examples and a full reference", async () => {
		for (const [scene, signature] of Object.entries({
			basic: "Title", study: "Flashcard", calculator: "Slider", chart: "Chart", drawing: "Svg",
		})) {
			const result = await guide.execute("guide", { scene }, undefined, undefined, {} as never);
			const text = (result.content[0] as { text: string }).text;
			expect(text).toContain(signature + "(");
			expect(text).toContain("render_openui");
			expect(text).not.toContain("validate_openui");
			expect(text.length).toBeLessThan(GENERATIVE_UI_PROMPT.length / 2);
			if (scene !== "drawing") expect(text).not.toContain("Svg(");
			const example = text.split("## Example\n")[1];
			expect(executeRenderOpenUi(example, caps).errors).toEqual([]);
		}
		const full = await guide.execute("guide", { scene: "full" }, undefined, undefined, {} as never);
		expect(full.content[0]).toMatchObject({ text: GENERATIVE_UI_PROMPT });
	});
});
