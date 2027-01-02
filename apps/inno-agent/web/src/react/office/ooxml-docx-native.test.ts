import { crc32 } from "node:zlib";
import { openDocxDocument, type NodeCanvasFactory } from "@silurus/ooxml/node";
import { describe, expect, it } from "vitest";

function buildStoredZip(entries: ReadonlyArray<readonly [name: string, content: string]>): Uint8Array {
	const encoder = new TextEncoder();
	const localParts: Uint8Array[] = [];
	const centralParts: Uint8Array[] = [];
	let offset = 0;

	for (const [name, content] of entries) {
		const nameBytes = encoder.encode(name);
		const dataBytes = encoder.encode(content);
		const crc = crc32(dataBytes) >>> 0;

		const local = new Uint8Array(30 + nameBytes.length + dataBytes.length);
		const lv = new DataView(local.buffer);
		lv.setUint32(0, 0x04034b50, true);
		lv.setUint16(4, 20, true);
		lv.setUint32(14, crc, true);
		lv.setUint32(18, dataBytes.length, true);
		lv.setUint32(22, dataBytes.length, true);
		lv.setUint16(26, nameBytes.length, true);
		local.set(nameBytes, 30);
		local.set(dataBytes, 30 + nameBytes.length);
		localParts.push(local);

		const central = new Uint8Array(46 + nameBytes.length);
		const cv = new DataView(central.buffer);
		cv.setUint32(0, 0x02014b50, true);
		cv.setUint16(4, 20, true);
		cv.setUint16(6, 20, true);
		cv.setUint32(16, crc, true);
		cv.setUint32(20, dataBytes.length, true);
		cv.setUint32(24, dataBytes.length, true);
		cv.setUint16(28, nameBytes.length, true);
		cv.setUint32(42, offset, true);
		central.set(nameBytes, 46);
		centralParts.push(central);

		offset += local.length;
	}

	const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
	const eocd = new Uint8Array(22);
	const ev = new DataView(eocd.buffer);
	ev.setUint32(0, 0x06054b50, true);
	ev.setUint16(8, entries.length, true);
	ev.setUint16(10, entries.length, true);
	ev.setUint32(12, centralSize, true);
	ev.setUint32(16, offset, true);

	const out = new Uint8Array(offset + centralSize + eocd.length);
	let cursor = 0;
	for (const part of [...localParts, ...centralParts, eocd]) {
		out.set(part, cursor);
		cursor += part.length;
	}
	return out;
}

function makeDocx(documentXml: string): Uint8Array {
	const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
	const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
	return buildStoredZip([
		["[Content_Types].xml", contentTypes],
		["_rels/.rels", rels],
		["word/document.xml", documentXml],
	]);
}

const stubFactory: NodeCanvasFactory = {
	async loadImage() {
		throw new Error("unexpected loadImage");
	},
	createCanvas(width, height) {
		return {
			width,
			height,
			getContext() {
				let font = "10px serif";
				const px = () => Number.parseFloat(/([\d.]+)px/.exec(font)?.[1] ?? "10");
				return {
					get font() { return font; },
					set font(value: string) { font = value; },
					letterSpacing: "0px",
					measureText: (text: string) => ({
						width: [...text].length * px() * 0.5,
						fontBoundingBoxAscent: px() * 0.8,
						fontBoundingBoxDescent: px() * 0.2,
						actualBoundingBoxAscent: px() * 0.8,
						actualBoundingBoxDescent: px() * 0.2,
					}),
					save() {},
					restore() {},
					scale() {},
					translate() {},
					fillRect() {},
					fillText() {},
					beginPath() {},
					moveTo() {},
					lineTo() {},
					stroke() {},
					rect() {},
					clip() {},
				};
			},
		} as ReturnType<NodeCanvasFactory["createCanvas"]>;
	},
};

describe("@silurus/ooxml native DOCX pagination fixes", () => {
	it("collapses a trailing page break before an empty next-page section break without emitting a blank page", async () => {
		const xml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Cover</w:t></w:r><w:r><w:br w:type="page"/></w:r></w:p>
    <w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr></w:p>
    <w:p><w:r><w:t>Abstract</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>`;
		const doc = await openDocxDocument(makeDocx(xml), { factory: stubFactory });
		try {
			expect(doc.pageCount).toBe(2);
		} finally {
			await doc.close();
		}
	});

	it("does not round 1.25x auto line spacing up to 2x docGrid linePitch", async () => {
		// 20 single-line paragraphs on a 450pt body (600pt page - 150pt margins):
		// 1.25 * 15.6pt = 19.5pt => 390pt (1 page); 2 * 15.6pt = 31.2pt => 624pt (2 pages).
		const paragraphs = Array.from({ length: 20 }, (_, i) =>
			`<w:p><w:pPr><w:spacing w:line="300" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr><w:t>第${i + 1}行中文正文内容</w:t></w:r></w:p>`,
		).join("");
		const xml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${paragraphs}
    <w:sectPr><w:pgSz w:w="11906" w:h="12000"/><w:pgMar w:top="1500" w:right="1440" w:bottom="1500" w:left="1440"/><w:docGrid w:type="lines" w:linePitch="312"/></w:sectPr>
  </w:body>
</w:document>`;
		const doc = await openDocxDocument(makeDocx(xml), { factory: stubFactory });
		try {
			expect(doc.pageCount).toBe(1);
		} finally {
			await doc.close();
		}
	});
});
