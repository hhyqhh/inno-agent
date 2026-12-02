import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getFileExcerptAsync } from "./file-excerpt.js";

/** Build a minimal valid ZIP archive with deflated entries for unit testing. */
function makeZip(entries: Record<string, string>): Buffer {
	const localParts: Buffer[] = [];
	const cdParts: Buffer[] = [];
	let offset = 0;

	for (const [name, content] of Object.entries(entries)) {
		const nameBuf = Buffer.from(name, "utf8");
		const raw = Buffer.from(content, "utf8");
		const compressed = deflateRawSync(raw);

		const lh = Buffer.alloc(30);
		lh.writeUInt32LE(0x04034b50, 0);
		lh.writeUInt16LE(20, 4);
		lh.writeUInt16LE(8, 8); // deflate
		lh.writeUInt32LE(compressed.length, 18);
		lh.writeUInt32LE(raw.length, 22);
		lh.writeUInt16LE(nameBuf.length, 26);
		localParts.push(lh, nameBuf, compressed);

		const cd = Buffer.alloc(46);
		cd.writeUInt32LE(0x02014b50, 0);
		cd.writeUInt16LE(20, 4);
		cd.writeUInt16LE(20, 6);
		cd.writeUInt16LE(8, 10);
		cd.writeUInt32LE(compressed.length, 20);
		cd.writeUInt32LE(raw.length, 24);
		cd.writeUInt16LE(nameBuf.length, 28);
		cd.writeUInt32LE(offset, 42);
		cdParts.push(cd, nameBuf);

		offset += lh.length + nameBuf.length + compressed.length;
	}

	const cdBuf = Buffer.concat(cdParts);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(Object.keys(entries).length, 8);
	eocd.writeUInt16LE(Object.keys(entries).length, 10);
	eocd.writeUInt32LE(cdBuf.length, 12);
	eocd.writeUInt32LE(offset, 16);

	return Buffer.concat([...localParts, cdBuf, eocd]);
}

let dir = "";

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "inno-excerpt-"));
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

describe("getFileExcerptAsync", () => {
	it("extracts opening lines from markdown without reading whole large files", async () => {
		const path = join(dir, "notes.md");
		await writeFile(path, "# 第一章\n\n这是开头内容\n" + "x".repeat(20_000), "utf8");
		const res = await getFileExcerptAsync(path);
		expect(res.supported).toBe(true);
		expect(res.excerpt).toContain("# 第一章");
		expect(res.excerpt).toContain("这是开头内容");
		expect(res.excerpt.length).toBeLessThanOrEqual(701);
	});

	it("extracts opening paragraphs from .docx", async () => {
		const path = join(dir, "report.docx");
		const zip = makeZip({
			"word/document.xml": `<w:document><w:body><w:p><w:r><w:t>Python 基础学习笔记</w:t></w:r></w:p><w:p><w:r><w:t>变量与数据类型总结</w:t></w:r></w:p></w:body></w:document>`,
		});
		await writeFile(path, zip);
		const res = await getFileExcerptAsync(path);
		expect(res.supported).toBe(true);
		expect(res.excerpt).toBe("Python 基础学习笔记\n变量与数据类型总结");
	});

	it("extracts opening slide text from .pptx", async () => {
		const path = join(dir, "deck.pptx");
		const zip = makeZip({
			"ppt/slides/slide1.xml": `<p:sld><a:t>季度汇报</a:t><a:t>2026 Q4</a:t></p:sld>`,
			"ppt/slides/slide2.xml": `<p:sld><a:t>核心进展与下一步</a:t></p:sld>`,
		});
		await writeFile(path, zip);
		const res = await getFileExcerptAsync(path);
		expect(res.supported).toBe(true);
		expect(res.excerpt).toContain("季度汇报 2026 Q4");
		expect(res.excerpt).toContain("核心进展与下一步");
	});

	it("extracts sheet names and opening cells from .xlsx", async () => {
		const path = join(dir, "scores.xlsx");
		const zip = makeZip({
			"xl/workbook.xml": `<workbook><sheets><sheet name="期中成绩" sheetId="1"/><sheet name="统计汇总" sheetId="2"/></sheets></workbook>`,
			"xl/sharedStrings.xml": `<sst><si><t>姓名</t></si><si><t>数学成绩</t></si><si><t>张三</t></si></sst>`,
		});
		await writeFile(path, zip);
		const res = await getFileExcerptAsync(path);
		expect(res.supported).toBe(true);
		expect(res.meta).toBe("工作表：期中成绩、统计汇总");
		expect(res.excerpt).toBe("姓名 · 数学成绩 · 张三");
	});

	it("returns unsupported for binary formats like .pdf without error", async () => {
		const path = join(dir, "paper.pdf");
		await writeFile(path, "%PDF-1.4\n...");
		const res = await getFileExcerptAsync(path);
		expect(res.supported).toBe(false);
		expect(res.excerpt).toBe("");
	});
});
