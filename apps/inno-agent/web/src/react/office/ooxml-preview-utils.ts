import { unzipSync, zipSync, type Zippable } from "fflate";
import { fontResolver, officeFontSubstitutions, type FontSource } from "@silurus/ooxml/docx";
import { apiRawFetch } from "../../api/client.js";
import type { LocalFontFace } from "./word-editor-fonts.js";

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const M_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math";

const normalizeFontName = (name: string) => name.trim().toLowerCase();

let cachedCatalog: Promise<readonly LocalFontFace[]> | null = null;

function getLocalFontCatalog(): Promise<readonly LocalFontFace[]> {
	if (!cachedCatalog) {
		cachedCatalog = apiRawFetch("/api/settings/fonts")
			.then(async (res) => {
				if (!res.ok) return [] as LocalFontFace[];
				const data = await res.json() as { faces?: LocalFontFace[] };
				return Array.isArray(data.faces) ? data.faces : [];
			})
			.catch(() => {
				cachedCatalog = null;
				return [] as LocalFontFace[];
			});
	}
	return cachedCatalog;
}

/**
 * Bridge the host's installed system fonts (/api/settings/fonts) into @silurus/ooxml
 * so Chinese fonts (宋体, 仿宋_GB2312, 华文细黑, etc.) and Times New Roman use
 * authentic local glyphs and metrics instead of generic browser fallbacks.
 */
export function createOoxmlFontSources(): readonly FontSource[] {
	const resolver = fontResolver(
		async (demand) => {
			const catalog = await getLocalFontCatalog();
			if (catalog.length === 0) return [];
			const requested = new Set([...demand.authoredFamilies, ...demand.fallbackFamilies]);
			const declarations: Array<{ family: string; url: string; weight: number; style: string }> = [];
			for (const family of requested) {
				const target = normalizeFontName(family);
				if (!target) continue;
				// Browser FontFace cannot pick non-zero TTC faceIndex; prefer faceIndex 0.
				const candidates = catalog.filter(
					(face) =>
						face.faceIndex === 0
						&& [face.family, ...face.aliases].some((alias) => normalizeFontName(alias) === target),
				);
				if (candidates.length === 0) continue;
				const seen = new Set<string>();
				for (const weight of [400, 700]) {
					for (const style of ["normal", "italic"] as const) {
						const best = [...candidates].sort(
							(a, b) =>
								(Number(a.style !== style) * 1000 + Math.abs(a.weight - weight))
								- (Number(b.style !== style) * 1000 + Math.abs(b.weight - weight)),
						)[0];
						if (!best) continue;
						const key = `${best.weight}:${best.style}`;
						if (seen.has(key)) continue;
						seen.add(key);
						declarations.push({
							family,
							url: `/api/settings/fonts/${encodeURIComponent(best.id)}`,
							weight: best.weight,
							style: best.style,
						});
					}
				}
			}
			return declarations;
		},
		{ substitutions: officeFontSubstitutions },
	);
	return [resolver];
}

function hasVisibleParagraphContent(paragraph: Element): boolean {
	if (
		paragraph.getElementsByTagNameNS(W_NS, "drawing").length > 0
		|| paragraph.getElementsByTagNameNS(W_NS, "pict").length > 0
		|| paragraph.getElementsByTagNameNS(W_NS, "object").length > 0
		|| paragraph.getElementsByTagNameNS(M_NS, "oMath").length > 0
	) {
		return true;
	}
	const texts = paragraph.getElementsByTagNameNS(W_NS, "t");
	for (let i = 0; i < texts.length; i++) {
		if ((texts[i].textContent ?? "").trim().length > 0) return true;
	}
	return false;
}

function isNextPageSectionBreakParagraph(el: Element): boolean {
	if (el.localName !== "p" || el.namespaceURI !== W_NS) return false;
	if (hasVisibleParagraphContent(el)) return false;
	const pPr = Array.from(el.childNodes).find(
		(n): n is Element => n.nodeType === 1 && (n as Element).localName === "pPr" && (n as Element).namespaceURI === W_NS,
	);
	if (!pPr) return false;
	const sectPr = Array.from(pPr.childNodes).find(
		(n): n is Element => n.nodeType === 1 && (n as Element).localName === "sectPr" && (n as Element).namespaceURI === W_NS,
	);
	if (!sectPr) return false;
	const typeEl = Array.from(sectPr.childNodes).find(
		(n): n is Element => n.nodeType === 1 && (n as Element).localName === "type" && (n as Element).namespaceURI === W_NS,
	);
	const val = typeEl?.getAttributeNS(W_NS, "val") ?? typeEl?.getAttribute("w:val") ?? "";
	// Continuous section breaks do not force a new page, so keep preceding page breaks.
	return val !== "continuous";
}

function stripTrailingPageBreak(paragraph: Element): boolean {
	if (paragraph.localName !== "p" || paragraph.namespaceURI !== W_NS) return false;
	// Find the last element child of <w:p> that is a <w:r> (ignoring bookmarks/proofErr).
	const children = Array.from(paragraph.childNodes).filter((n): n is Element => n.nodeType === 1);
	for (let i = children.length - 1; i >= 0; i--) {
		const child = children[i];
		if (child.localName === "pPr" || child.localName === "bookmarkStart" || child.localName === "bookmarkEnd") continue;
		if (child.localName !== "r" || child.namespaceURI !== W_NS) return false;
		const brs = Array.from(child.childNodes).filter(
			(n): n is Element =>
				n.nodeType === 1
				&& (n as Element).localName === "br"
				&& (n as Element).namespaceURI === W_NS
				&& ((n as Element).getAttributeNS(W_NS, "type") === "page" || (n as Element).getAttribute("w:type") === "page"),
		);
		if (brs.length === 0) return false;
		const lastBr = brs[brs.length - 1];
		child.removeChild(lastBr);
		// Remove the run too if it now only holds formatting (<w:rPr>) and no content.
		const remainingContent = Array.from(child.childNodes).some(
			(n) => n.nodeType === 1 && (n as Element).localName !== "rPr",
		);
		if (!remainingContent) paragraph.removeChild(child);
		return true;
	}
	return false;
}

function hasLineDocGrid(dom: Document): boolean {
	const grids = dom.getElementsByTagNameNS(W_NS, "docGrid");
	for (let i = 0; i < grids.length; i++) {
		const type = grids[i].getAttributeNS(W_NS, "type") ?? grids[i].getAttribute("w:type") ?? "";
		if (type === "lines" || type === "linesAndChars") return true;
	}
	return false;
}

/**
 * Prevent @silurus/ooxml from snapping non-single auto line spacing (e.g. 1.25x,
 * w:line="300") up to 2x docGrid linePitch, which inflates Chinese body line height
 * to ~27-31pt and leaves large gaps at the bottom of pages.
 */
function disableGridSnapForMultiAutoSpacing(dom: Document): boolean {
	if (!hasLineDocGrid(dom)) return false;
	const pPrs = dom.getElementsByTagNameNS(W_NS, "pPr");
	let changed = false;
	for (let i = 0; i < pPrs.length; i++) {
		const pPr = pPrs[i];
		const spacing = Array.from(pPr.childNodes).find(
			(n): n is Element => n.nodeType === 1 && (n as Element).localName === "spacing" && (n as Element).namespaceURI === W_NS,
		);
		if (!spacing) continue;
		const lineRule = spacing.getAttributeNS(W_NS, "lineRule") ?? spacing.getAttribute("w:lineRule") ?? "auto";
		const line = Number(spacing.getAttributeNS(W_NS, "line") ?? spacing.getAttribute("w:line") ?? "0");
		if (lineRule !== "auto" || !Number.isFinite(line) || line <= 240) continue;
		const existingSnap = Array.from(pPr.childNodes).find(
			(n): n is Element => n.nodeType === 1 && (n as Element).localName === "snapToGrid" && (n as Element).namespaceURI === W_NS,
		);
		if (existingSnap) continue;
		const snap = dom.createElementNS(W_NS, "w:snapToGrid");
		snap.setAttributeNS(W_NS, "w:val", "0");
		pPr.appendChild(snap);
		changed = true;
	}
	return changed;
}

/**
 * In-memory read-only normalization for .docx preview bytes:
 * 1. Microsoft Word collapses an explicit page break (<w:br w:type="page"/>) when it is
 *    immediately followed by an empty next-page section-break paragraph (<w:p><w:pPr><w:sectPr/></w:pPr></w:p>),
 *    whereas @silurus/ooxml breaks twice and emits a ghost blank page.
 * 2. When a document defines a lines docGrid alongside auto line spacing > 1.0x (w:line > 240),
 *    @silurus/ooxml rounds each line up to 2x grid pitch; adding <w:snapToGrid w:val="0"/>
 *    restores natural line spacing and prevents oversized bottom-of-page gaps.
 */
export function normalizeDocxForOoxmlPreview(source: ArrayBuffer): ArrayBuffer {
	if (typeof DOMParser === "undefined" || typeof XMLSerializer === "undefined") return source;
	let files: Record<string, Uint8Array>;
	try {
		files = unzipSync(new Uint8Array(source));
	} catch {
		return source;
	}
	const docEntry = files["word/document.xml"];
	if (!docEntry) return source;

	const xmlText = new TextDecoder("utf-8").decode(docEntry);
	// Fast path: skip DOM parsing if neither pattern can match.
	const mayHaveDoubleBreak = xmlText.includes("sectPr") && xmlText.includes("page");
	const mayHaveLineGrid = xmlText.includes("docGrid") && xmlText.includes("spacing");
	if (!mayHaveDoubleBreak && !mayHaveLineGrid) return source;

	const dom = new DOMParser().parseFromString(xmlText, "application/xml");
	if (dom.getElementsByTagName("parsererror").length > 0) return source;
	const body = dom.getElementsByTagNameNS(W_NS, "body")[0];
	if (!body) return source;

	let changed = false;
	if (mayHaveDoubleBreak) {
		const bodyElements = Array.from(body.childNodes).filter((n): n is Element => n.nodeType === 1);
		for (let i = 1; i < bodyElements.length; i++) {
			if (isNextPageSectionBreakParagraph(bodyElements[i])) {
				if (stripTrailingPageBreak(bodyElements[i - 1])) {
					changed = true;
				}
			}
		}
	}
	if (mayHaveLineGrid && disableGridSnapForMultiAutoSpacing(dom)) {
		changed = true;
	}
	if (!changed) return source;

	const updatedXml = new TextEncoder().encode(new XMLSerializer().serializeToString(dom));
	const out: Zippable = {};
	for (const [name, data] of Object.entries(files)) {
		// Store media/binary entries uncompressed (level 0) to keep re-zipping ~10-20ms on large docs.
		out[name] = name === "word/document.xml" ? [updatedXml, { level: 1 }] : [data, { level: 0 }];
	}
	const zipped = zipSync(out);
	return zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength) as ArrayBuffer;
}
