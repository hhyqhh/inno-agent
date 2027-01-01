import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { patchWordEditorRendering } from "./word-editor-render-compat.js";

const coreDist = dirname(createRequire(import.meta.url).resolve("@docx-editor.dev/core"));
const fontChunk = join(coreDist, "chunk-BK2XHSHQ.js");
const markChunk = join(coreDist, "chunk-C56KAWMI.js");

describe("EigenPal 2.47.0 rendering compatibility", () => {
	it("raises only the bounded aggregate CJK font budget", async () => {
		const code = await readFile(fontChunk, "utf8");
		const patched = patchWordEditorRendering(code, fontChunk)!;
		expect(patched).toContain("T=256*1024*1024/* inno CJK aggregate */");
		expect(patched).toContain("K=64*1024*1024");
		expect(patchWordEditorRendering(patched, `${fontChunk}?v=1`)).toBe(patched);
	});

	it("applies the selected font family to every Word font slot", async () => {
		const code = await readFile(markChunk, "utf8");
		const patched = patchWordEditorRendering(code, markChunk)!;
		expect(patched).toContain("eastAsia:o,cs:o");
		expect(patchWordEditorRendering(patched, markChunk)).toBe(patched);
	});

	it("rejects dependency drift and ignores unrelated chunks", () => {
		expect(patchWordEditorRendering("other", "/other.js")).toBeNull();
		expect(() => patchWordEditorRendering("new upstream", "/@docx-editor.dev/core/dist/chunk-BK2XHSHQ.js")).toThrow("no longer matches");
	});
});
