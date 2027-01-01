import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { build } from "esbuild";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * Locks the EigenPal 2.47.0 behaviour that made two retired rendering patches
 * unnecessary: a TTC face is extracted natively, and font loading only asks for
 * families the rendered content uses. The minified names belong to the pinned
 * build, so dependency drift fails here instead of testing another function.
 */
type Engine = {
	extractFace: (bytes: Uint8Array, faceIndex?: number) => Uint8Array;
	requestedFamilies: (session: Record<string, unknown>) => string[];
};

let engine: Engine;
const coreDist = dirname(createRequire(import.meta.url).resolve("@docx-editor.dev/core"));

beforeAll(async () => {
	const result = await build({
		entryPoints: [join(coreDist, "chunk-XFNXMDIS.js")], bundle: true, platform: "node", format: "esm", write: false, external: ["@napi-rs/canvas"],
		plugins: [{ name: "fonts-native-test", setup(b) {
			b.onLoad({ filter: /chunk-XFNXMDIS\.js$/ }, async ({ path }) => ({
				contents: `${await readFile(path, "utf8")}\nexport { Ife as extractFace, XY as requestedFamilies };`, loader: "js",
			}));
		} }],
	});
	engine = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`);
});

/** A two-face collection wrapping a real font, as Word ships for CJK families. */
async function twoFaceCollection(): Promise<Uint8Array> {
	const original = new Uint8Array(await readFile(new URL("../../../public/fonts/math/KaTeX_Size1-Regular.ttf", import.meta.url)));
	const collection = new Uint8Array(original.length + 20);
	const view = new DataView(collection.buffer);
	collection.set([116, 116, 99, 102]); // "ttcf"
	view.setUint32(4, 0x10000);
	view.setUint32(8, 2);
	view.setUint32(12, 20);
	view.setUint32(16, 20);
	collection.set(original, 20);
	for (let i = 0; i < view.getUint16(24); i++) {
		const at = 20 + 12 + i * 16 + 8;
		view.setUint32(at, view.getUint32(at) + 20);
	}
	return collection;
}

describe("EigenPal 2.47.0 native font handling", () => {
	it("extracts the selected TTC face as standalone bytes shared by shaping and paint", async () => {
		const collection = await twoFaceCollection();
		const before = collection.slice();
		const face = engine.extractFace(collection, 1);
		expect(face.length).toBeLessThan(collection.length);
		expect(new DataView(face.buffer, face.byteOffset, 4).getUint32(0)).toBe(0x10000);
		expect(collection).toEqual(before);
		expect(() => engine.extractFace(collection, 9)).toThrow();
	});

	it("loads only families used by rendered content without consulting latent styles", () => {
		const session = {
			packageRevision: () => 0, storyParts: () => [], stylesRoot: () => null, numberingRoot: () => null,
			documentThemeFonts: () => ({}), symbolFontFamilies: () => [],
			currentPackage: () => ({ listParts: () => [], parts: new Map(), partBytes: new Map() }),
			documentFonts: () => { throw new Error("latent style families must not be loaded"); },
		};
		expect(engine.requestedFamilies(session)).toEqual([]);
	});
});
