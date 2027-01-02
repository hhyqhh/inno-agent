/** PDF.js 6.5.438 resets all cached selection layers on document pointerup,
 * keyup and selectionchange, even for controls outside the reader. Appending
 * the existing last child still removes and reinserts it in Chromium. */
export function patchPdfViewerSelection(code: string, id: string): string | null {
	if (!id.replaceAll("\\", "/").split("?")[0].endsWith("/pdfjs-dist/web/pdf_viewer.mjs")) return null;
	const original = "textLayer.append(end);";
	const guarded = "if (textLayer.lastChild !== end) textLayer.append(end);";
	if (code.includes(guarded)) return code;
	if (code.split(original).length !== 2) throw new Error("PDF.js selection reset no longer matches. Review the viewer compatibility transform.");
	return code.replace(original, guarded);
}
