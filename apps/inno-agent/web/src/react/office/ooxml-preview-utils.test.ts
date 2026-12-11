// @vitest-environment jsdom
import { unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { normalizeDocxForOoxmlPreview } from "./ooxml-preview-utils.js";

function makeDocx(documentXml: string): ArrayBuffer {
	const bytes = zipSync({ "word/document.xml": new TextEncoder().encode(documentXml) });
	return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function readDocumentXml(buf: ArrayBuffer): string {
	const files = unzipSync(new Uint8Array(buf));
	return new TextDecoder("utf-8").decode(files["word/document.xml"]);
}

describe("normalizeDocxForOoxmlPreview", () => {
	it("strips a redundant trailing page break immediately before an empty next-page section break", () => {
		const xml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Cover</w:t></w:r><w:r><w:br w:type="page"/></w:r></w:p>
    <w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr></w:p>
    <w:p><w:r><w:t>Abstract</w:t></w:r></w:p>
  </w:body>
</w:document>`;
		const normalized = normalizeDocxForOoxmlPreview(makeDocx(xml));
		const outXml = readDocumentXml(normalized);
		expect(outXml).not.toContain('w:type="page"');
		expect(outXml).toContain("sectPr");
		expect(outXml).toContain("Cover");
		expect(outXml).toContain("Abstract");
	});

	it("preserves page breaks before continuous section breaks or normal paragraphs", () => {
		const xml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Page 1</w:t></w:r><w:r><w:br w:type="page"/></w:r></w:p>
    <w:p><w:pPr><w:sectPr><w:type w:val="continuous"/></w:sectPr></w:pPr></w:p>
    <w:p><w:r><w:t>Page 2</w:t></w:r><w:r><w:br w:type="page"/></w:r></w:p>
    <w:p><w:r><w:t>Page 3</w:t></w:r></w:p>
  </w:body>
</w:document>`;
		const input = makeDocx(xml);
		const normalized = normalizeDocxForOoxmlPreview(input);
		expect(normalized).toBe(input);
	});

	it("disables grid snapping for auto line spacing > 1x when a lines docGrid is present", () => {
		const xml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:spacing w:line="300" w:lineRule="auto"/></w:pPr>
      <w:r><w:t>1.25x line</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:spacing w:line="240" w:lineRule="auto"/></w:pPr>
      <w:r><w:t>1.0x line</w:t></w:r>
    </w:p>
    <w:sectPr><w:docGrid w:type="lines" w:linePitch="312"/></w:sectPr>
  </w:body>
</w:document>`;
		const outXml = readDocumentXml(normalizeDocxForOoxmlPreview(makeDocx(xml)));
		expect(outXml.match(/snapToGrid/g)?.length).toBe(1);
		expect(outXml).toContain('val="0"');
	});
});
