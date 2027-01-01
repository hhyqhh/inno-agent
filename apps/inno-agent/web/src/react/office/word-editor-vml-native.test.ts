import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { build } from "esbuild";
import { beforeAll, describe, expect, it } from "vitest";
import { worksheetPart, worksheetShapes } from "./word-editor-vml-fixture.js";

/**
 * Pins what the unpatched EigenPal 2.47.0 engine does with the reported
 * worksheet's VML. It projects the preset shapes (oval / rect / roundrect /
 * line) and refuses document-defined `v:shapetype` templates and custom `path`
 * data on purpose: the chunk's template whitelist only admits four built-in
 * ids, and the only public hook (`DrawingRenderers.legacyTextArt`) covers text
 * paths alone. Shapes the engine refuses are simply absent from the page.
 *
 * This is a characterization test, not a desire. If an upgrade moves the
 * boundary, this fails and the Word editor notes must be revisited.
 */
type VmlNode = { localName: string; children?: VmlNode[] };
type VmlProjection = { vectorShape?: unknown; legacyGraphic?: { fragments: readonly string[] } } | null;
type Engine = {
	parse: (xml: string, options: { name: string; contentType: string }) => { ok: boolean; part: { root: VmlNode } };
	project: (pict: VmlNode) => VmlProjection;
	drawing: (pict: VmlNode, partName: string) => VmlProjection;
};

// Minified names are specific to the pinned build; drift must fail loudly here
// rather than silently test a different function.
let engine: Engine;
const coreDist = dirname(createRequire(import.meta.url).resolve("@docx-editor.dev/core"));
const chunk = join(coreDist, "chunk-HE5BRUQS.js");

beforeAll(async () => {
	const result = await build({
		entryPoints: [chunk], bundle: true, platform: "node", format: "esm", write: false, external: ["@napi-rs/canvas"],
		plugins: [{ name: "vml-native-test", setup(b) {
			b.onLoad({ filter: /chunk-HE5BRUQS\.js$/ }, async ({ path }) => ({
				contents: `${await readFile(path, "utf8")}\nexport { Ie as parse, nye as project, li as drawing };`, loader: "js",
			}));
		} }],
	});
	engine = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`);
});

function source(xml: string): VmlNode {
	const result = engine.parse(xml, { name: "/worksheet.xml", contentType: "application/xml" });
	expect(result.ok).toBe(true);
	return result.part.root;
}
function pictures(root: VmlNode): VmlNode[] {
	return root.localName === "pict" ? [root] : (root.children ?? []).flatMap(pictures);
}

// Document order: triangle, oval, cloud, star, rect, then the same run again.
const PRESET = [1, 4, 7, 10];
const CUSTOM = [0, 2, 3, 5, 6, 8, 9, 11];

describe("EigenPal 2.47.0 native VML projection", () => {
	it("projects the worksheet's preset ovals and rects without touching the source", () => {
		for (const index of PRESET) {
			const root = source(worksheetShapes[index]);
			const before = JSON.stringify(root);
			const result = engine.project(root);
			expect(result, `shape ${index}`).not.toBeNull();
			expect(result?.vectorShape, `shape ${index}`).toBeTruthy();
			expect(JSON.stringify(root)).toBe(before);
		}
	});

	it("refuses document-defined shapetypes and custom path data", () => {
		for (const index of CUSTOM) {
			expect(engine.project(source(worksheetShapes[index])), `shape ${index}`).toBeNull();
		}
	});

	it("reaches the same verdicts when the whole part is parsed", () => {
		const root = source(worksheetPart);
		const projected = pictures(root).map((pict) => engine.drawing(pict, "/worksheet.xml") !== null);
		expect(projected).toEqual(worksheetShapes.map((_, index) => PRESET.includes(index)));
	});
});
