import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { expect, it } from "vitest";
import { patchPdfViewerSelection } from "./pdf-viewer-compat.js";

const viewer = createRequire(import.meta.url).resolve("pdfjs-dist/web/pdf_viewer.mjs");

it("skips redundant PDF selection marker moves but preserves reset after a selection", async () => {
	const code = await readFile(viewer, "utf8");
	const patched = patchPdfViewerSelection(code, viewer)!;
	expect(patched).toContain("if (textLayer.lastChild !== end) textLayer.append(end);");
	expect(patched).toContain('textLayer.classList.remove("selecting")');
	expect(patchPdfViewerSelection(patched, viewer + "?v=1")).toBe(patched);
	expect(patchPdfViewerSelection(code, "/other.mjs")).toBeNull();
	expect(() => patchPdfViewerSelection("unrecognized", viewer)).toThrow("no longer matches");
});
