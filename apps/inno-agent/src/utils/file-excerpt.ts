import { open, stat } from "node:fs/promises";
import { extname } from "node:path";
import { inflateRaw } from "node:zlib";
import { promisify } from "node:util";

const inflateRawAsync = promisify(inflateRaw);

const MAX_TEXT_READ_BYTES = 8 * 1024;
const MAX_ZIP_ENTRY_COMPRESSED_BYTES = 2 * 1024 * 1024;
const MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES = 512 * 1024;
const MAX_EXCERPT_LINES = 14;
const MAX_EXCERPT_CHARS = 700;
const CACHE_MAX_ENTRIES = 200;

const TEXT_EXTENSIONS = new Set([
	".md", ".markdown", ".txt", ".json", ".yaml", ".yml", ".toml", ".xml", ".csv", ".tsv", ".log", ".env", ".ini", ".conf",
	".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".rs", ".go", ".java", ".kt", ".c", ".h", ".cpp", ".hpp", ".cs",
	".rb", ".php", ".swift", ".sh", ".bash", ".zsh", ".sql", ".html", ".htm", ".css", ".scss", ".less", ".vue", ".svelte",
]);

const OOXML_EXTENSIONS = new Set([".docx", ".pptx", ".xlsx"]);

export interface FileExcerptResult {
	supported: boolean;
	excerpt: string;
	/** Optional compact metadata note (e.g. sheet names for xlsx). */
	meta?: string;
}

const excerptCache = new Map<string, FileExcerptResult>();

function cacheGet(key: string): FileExcerptResult | undefined {
	const value = excerptCache.get(key);
	if (!value) return undefined;
	// Refresh LRU order.
	excerptCache.delete(key);
	excerptCache.set(key, value);
	return value;
}

function cacheSet(key: string, value: FileExcerptResult): void {
	if (excerptCache.size >= CACHE_MAX_ENTRIES) {
		const oldest = excerptCache.keys().next().value;
		if (oldest !== undefined) excerptCache.delete(oldest);
	}
	excerptCache.set(key, value);
}

export function isExcerptSupportedExt(filePath: string): boolean {
	const ext = extname(filePath).toLowerCase();
	return TEXT_EXTENSIONS.has(ext) || OOXML_EXTENSIONS.has(ext);
}

function decodeXmlEntities(text: string): string {
	return text
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, "\"")
		.replace(/&apos;/g, "'")
		.replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
		.replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
		.replace(/&amp;/g, "&");
}

function clampExcerpt(raw: string): string {
	const normalized = raw.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
	if (!normalized) return "";
	const lines = normalized.split("\n").slice(0, MAX_EXCERPT_LINES).join("\n");
	return lines.length > MAX_EXCERPT_CHARS ? `${lines.slice(0, MAX_EXCERPT_CHARS)}…` : lines;
}

interface ZipEntryRef {
	name: string;
	compressionMethod: number;
	compressedSize: number;
	uncompressedSize: number;
	localHeaderOffset: number;
}

/**
 * Locate specific entries in a ZIP archive by reading only the End-of-Central-
 * Directory (tail <= 64KB) and Central Directory — never loading the whole file.
 */
async function readZipEntries(
	filePath: string,
	fileSize: number,
	wantNames: Set<string>,
): Promise<Map<string, string>> {
	const found = new Map<string, string>();
	if (fileSize < 22) return found;

	const fh = await open(filePath, "r");
	try {
		const tailLen = Math.min(fileSize, 65_557);
		const tailBuf = Buffer.alloc(tailLen);
		await fh.read(tailBuf, 0, tailLen, fileSize - tailLen);

		// Scan backward for EOCD signature 0x06054b50
		let eocdOffset = -1;
		for (let i = tailLen - 22; i >= 0; i -= 1) {
			if (
				tailBuf[i] === 0x50
				&& tailBuf[i + 1] === 0x4b
				&& tailBuf[i + 2] === 0x05
				&& tailBuf[i + 3] === 0x06
			) {
				eocdOffset = i;
				break;
			}
		}
		if (eocdOffset < 0) return found;

		const cdSize = tailBuf.readUInt32LE(eocdOffset + 12);
		const cdOffset = tailBuf.readUInt32LE(eocdOffset + 16);
		// Skip ZIP64 sentinel or suspiciously huge central directories.
		if (cdOffset === 0xffffffff || cdSize === 0xffffffff || cdSize === 0 || cdSize > 4 * 1024 * 1024) {
			return found;
		}
		if (cdOffset + cdSize > fileSize) return found;

		const cdBuf = Buffer.alloc(cdSize);
		await fh.read(cdBuf, 0, cdSize, cdOffset);

		const targets: ZipEntryRef[] = [];
		let pos = 0;
		while (pos + 46 <= cdBuf.length && targets.length < wantNames.size) {
			if (
				cdBuf[pos] !== 0x50
				|| cdBuf[pos + 1] !== 0x4b
				|| cdBuf[pos + 2] !== 0x01
				|| cdBuf[pos + 3] !== 0x02
			) {
				break;
			}
			const compressionMethod = cdBuf.readUInt16LE(pos + 10);
			const compressedSize = cdBuf.readUInt32LE(pos + 20);
			const uncompressedSize = cdBuf.readUInt32LE(pos + 24);
			const nameLen = cdBuf.readUInt16LE(pos + 28);
			const extraLen = cdBuf.readUInt16LE(pos + 30);
			const commentLen = cdBuf.readUInt16LE(pos + 32);
			const localHeaderOffset = cdBuf.readUInt32LE(pos + 42);
			const name = cdBuf.toString("utf8", pos + 46, pos + 46 + nameLen);

			if (wantNames.has(name)) {
				targets.push({ name, compressionMethod, compressedSize, uncompressedSize, localHeaderOffset });
			}
			pos += 46 + nameLen + extraLen + commentLen;
		}

		for (const entry of targets) {
			if (entry.compressedSize > MAX_ZIP_ENTRY_COMPRESSED_BYTES) continue;
			if (entry.localHeaderOffset + 30 > fileSize) continue;

			const localHeader = Buffer.alloc(30);
			await fh.read(localHeader, 0, 30, entry.localHeaderOffset);
			if (
				localHeader[0] !== 0x50
				|| localHeader[1] !== 0x4b
				|| localHeader[2] !== 0x03
				|| localHeader[3] !== 0x04
			) {
				continue;
			}
			const lhNameLen = localHeader.readUInt16LE(26);
			const lhExtraLen = localHeader.readUInt16LE(28);
			const dataOffset = entry.localHeaderOffset + 30 + lhNameLen + lhExtraLen;
			if (dataOffset + entry.compressedSize > fileSize) continue;

			const dataBuf = Buffer.alloc(entry.compressedSize);
			await fh.read(dataBuf, 0, entry.compressedSize, dataOffset);

			if (entry.compressionMethod === 0) {
				found.set(entry.name, dataBuf.subarray(0, MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES).toString("utf8"));
			} else if (entry.compressionMethod === 8) {
				try {
					const inflated = await inflateRawAsync(dataBuf, {
						maxOutputLength: MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES,
					});
					found.set(entry.name, inflated.toString("utf8"));
				} catch (err) {
					// If an XML entry exceeds maxOutputLength (e.g. huge document.xml),
					// inflateRaw throws ERR_BUFFER_TOO_LARGE; ignore cleanly.
					if ((err as NodeJS.ErrnoException)?.code !== "ERR_BUFFER_TOO_LARGE") {
						continue;
					}
				}
			}
		}
	} finally {
		await fh.close();
	}
	return found;
}

function extractDocxExcerpt(xml: string): string {
	// Split by paragraph end tags, collect <w:t> runs until we have enough text.
	const paragraphs = xml.split(/<\/w:p>/i);
	const lines: string[] = [];
	let totalChars = 0;
	for (const para of paragraphs) {
		const runs = para.match(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/gi);
		if (!runs) continue;
		const text = decodeXmlEntities(runs.map((r) => r.replace(/<[^>]+>/g, "")).join("")).trim();
		if (!text) continue;
		lines.push(text);
		totalChars += text.length;
		if (lines.length >= MAX_EXCERPT_LINES || totalChars >= MAX_EXCERPT_CHARS + 120) break;
	}
	return clampExcerpt(lines.join("\n"));
}

function extractPptxExcerpt(slidesXml: string[]): string {
	const lines: string[] = [];
	let totalChars = 0;
	for (const xml of slidesXml) {
		const runs = xml.match(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/gi);
		if (!runs) continue;
		const text = decodeXmlEntities(runs.map((r) => r.replace(/<[^>]+>/g, "")).join(" ")).replace(/\s+/g, " ").trim();
		if (!text) continue;
		lines.push(text);
		totalChars += text.length;
		if (lines.length >= MAX_EXCERPT_LINES || totalChars >= MAX_EXCERPT_CHARS + 120) break;
	}
	return clampExcerpt(lines.join("\n\n"));
}

function extractXlsxExcerpt(workbookXml?: string, sharedStringsXml?: string): { excerpt: string; meta?: string } {
	const sheetNames: string[] = [];
	if (workbookXml) {
		const matches = workbookXml.matchAll(/<sheet\b[^>]*\bname="([^"]+)"/gi);
		for (const m of matches) {
			if (m[1]) sheetNames.push(decodeXmlEntities(m[1]));
			if (sheetNames.length >= 6) break;
		}
	}

	const cells: string[] = [];
	let totalChars = 0;
	if (sharedStringsXml) {
		const siMatches = sharedStringsXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/gi);
		for (const m of siMatches) {
			const tRuns = m[1]?.match(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/gi);
			if (!tRuns) continue;
			const val = decodeXmlEntities(tRuns.map((r) => r.replace(/<[^>]+>/g, "")).join("")).replace(/\s+/g, " ").trim();
			if (!val) continue;
			cells.push(val);
			totalChars += val.length;
			if (cells.length >= 28 || totalChars >= MAX_EXCERPT_CHARS) break;
		}
	}

	const meta = sheetNames.length > 0 ? `工作表：${sheetNames.join("、")}` : undefined;
	const excerpt = clampExcerpt(cells.join(" · "));
	return { excerpt, meta };
}

/**
 * Extract a fast, bounded opening excerpt from text/code or OOXML documents
 * (docx / pptx / xlsx) without spawning subprocesses or loading large files.
 */
export async function getFileExcerptAsync(filePath: string): Promise<FileExcerptResult> {
	const ext = extname(filePath).toLowerCase();
	if (!TEXT_EXTENSIONS.has(ext) && !OOXML_EXTENSIONS.has(ext)) {
		return { supported: false, excerpt: "" };
	}

	const info = await stat(filePath);
	const cacheKey = `${filePath}:${info.mtimeMs}:${info.size}`;
	const cached = cacheGet(cacheKey);
	if (cached) return cached;

	let result: FileExcerptResult;
	if (TEXT_EXTENSIONS.has(ext)) {
		const readLen = Math.min(info.size, MAX_TEXT_READ_BYTES);
		if (readLen === 0) {
			result = { supported: true, excerpt: "" };
		} else {
			const fh = await open(filePath, "r");
			try {
				const buf = Buffer.alloc(readLen);
				const { bytesRead } = await fh.read(buf, 0, readLen, 0);
				result = { supported: true, excerpt: clampExcerpt(buf.toString("utf8", 0, bytesRead)) };
			} finally {
				await fh.close();
			}
		}
	} else if (ext === ".docx") {
		const entries = await readZipEntries(filePath, info.size, new Set(["word/document.xml"]));
		const xml = entries.get("word/document.xml");
		result = { supported: true, excerpt: xml ? extractDocxExcerpt(xml) : "" };
	} else if (ext === ".pptx") {
		const entries = await readZipEntries(filePath, info.size, new Set(["ppt/slides/slide1.xml", "ppt/slides/slide2.xml"]));
		const slides = [entries.get("ppt/slides/slide1.xml"), entries.get("ppt/slides/slide2.xml")].filter((s): s is string => Boolean(s));
		result = { supported: true, excerpt: slides.length > 0 ? extractPptxExcerpt(slides) : "" };
	} else {
		const entries = await readZipEntries(filePath, info.size, new Set(["xl/workbook.xml", "xl/sharedStrings.xml"]));
		const parsed = extractXlsxExcerpt(entries.get("xl/workbook.xml"), entries.get("xl/sharedStrings.xml"));
		result = { supported: true, ...parsed };
	}

	cacheSet(cacheKey, result);
	return result;
}
