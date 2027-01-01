/** Narrow rendering compatibility for EigenPal 2.47.0. */
const FONT_MARK_CHUNK = "/@docx-editor.dev/core/dist/chunk-C56KAWMI.js";
const FONT_LIMIT_CHUNK = "/@docx-editor.dev/core/dist/chunk-BK2XHSHQ.js";
const MARK = "/* inno 2.47 font compat */";

function normalizedPath(id: string): string {
	return id.replace(/\\/g, "/").split("?", 1)[0];
}

export function patchWordEditorRendering(code: string, id: string): string | null {
	const path = normalizedPath(id);
	if (path.endsWith(FONT_LIMIT_CHUNK)) {
		// A real CJK report already uses 94 MiB. Choosing YaHei adds 35 MiB,
		// exceeding the Western-oriented 128 MiB aggregate limit even after
		// alias deduplication. Keep the 64 MiB per-face limit and a bounded
		// 256 MiB aggregate, shared by admission, composition and HarfBuzz.
		if (code.includes("/* inno CJK aggregate */")) return code;
		const before = "K=64*1024*1024,v=256,T=128*1024*1024";
		if (code.split(before).length !== 2) throw new Error("EigenPal 2.47.0 font budget patch no longer matches; review before upgrading.");
		return code.replace(before, "K=64*1024*1024,v=256,T=256*1024*1024/* inno CJK aggregate */");
	}
	if (!path.endsWith(FONT_MARK_CHUNK)) return null;
	if (code.includes(MARK)) return code;
	const before = "attributes:{ascii:o,\nhAnsi:o}";
	if (code.split(before).length !== 2) throw new Error("EigenPal 2.47.0 font mark patch no longer matches; review before upgrading.");
	return code.replace(before, `${MARK}attributes:{ascii:o,eastAsia:o,cs:o,hAnsi:o}`);
}
