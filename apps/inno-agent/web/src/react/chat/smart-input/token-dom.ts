import { PUA_BASE, slotChar, TOKEN_RE, type KwRange } from "./rules.js";
import type { Slot } from "./types.js";

export function escapeHtml(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function tokenRangesIn(value: string): Array<[number, number, number]> {
	const out: Array<[number, number, number]> = [];
	TOKEN_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = TOKEN_RE.exec(value))) {
		out.push([match.index, match.index + match[0].length, match[1].codePointAt(0)! - PUA_BASE]);
	}
	return out;
}

export function selectionBoundsOf(
	ta: HTMLTextAreaElement,
	value: string,
): { start: number; end: number } | null {
	const anchor = ta.selectionStart ?? 0;
	const focus = ta.selectionEnd ?? anchor;
	const start = Math.max(0, Math.min(value.length, Math.min(anchor, focus)));
	const end = Math.max(0, Math.min(value.length, Math.max(anchor, focus)));
	return start < end ? { start, end } : null;
}

/**
 * Native editing can still split a token before keydown reaches us (for
 * example, deleting a selected range or using word-delete). Never let the
 * implementation marker leak into the visible textarea: restore a known
 * broken token to its plain keyword, and discard an orphan marker.
 */
export function repairBrokenTokensIn(ta: HTMLTextAreaElement, slots: Slot[]): string {
	const original = ta.value;
	if (!original) return original;
	// Fast path: plain typing with no slots and no marker/brace/orphan
	// syntax cannot need repair, and the scans below run on every sync.
	if (slots.length === 0 && !/[\uE000-\uF8FF{}]/.test(original)) return original;

	const fragmentFor = (markerIndex: number): { start: number; end: number } => {
		let start = markerIndex;
		let end = markerIndex + 1;
		if (start > 0 && original[start - 1] === "{") start -= 1;
		if (start > 0 && original[start - 1] === "\u200B") start -= 1;
		if (original[end] === "}") end += 1;
		while (original[end] === "\u00A0" || original[end] === "\u200B") end += 1;
		return { start, end };
	};

	// Single-pass token + PUA scan avoids O(S * L) regex loops across 50-500 bubbles.
	const firstValidById = new Map<number, { start: number; end: number; markerIndex: number }>();
	TOKEN_RE.lastIndex = 0;
	let tokenMatch: RegExpExecArray | null;
	while ((tokenMatch = TOKEN_RE.exec(original))) {
		const id = tokenMatch[1].codePointAt(0)! - PUA_BASE;
		if (!firstValidById.has(id)) {
			const markerIndex = original.indexOf(tokenMatch[1], tokenMatch.index);
			firstValidById.set(id, { start: tokenMatch.index, end: tokenMatch.index + tokenMatch[0].length, markerIndex });
		}
	}
	const markerRe = /[\uE000-\uF8FF]/g;
	const orphanSyntaxRe = /(?:\{\}|\{|\})\u00A0+/g;
	let puaCount = 0;
	let marker: RegExpExecArray | null;
	while ((marker = markerRe.exec(original))) {
		puaCount += 1;
		if (puaCount > slots.length) break;
	}
	if (puaCount === slots.length) {
		let allSlotsValid = true;
		for (const slot of slots) {
			if (!firstValidById.has(slot.id)) {
				allSlotsValid = false;
				break;
			}
		}
		if (allSlotsValid && !orphanSyntaxRe.test(original)) return original;
	}
	const allMarkers: Array<{ index: number; id: number }> = [];
	markerRe.lastIndex = 0;
	while ((marker = markerRe.exec(original))) {
		allMarkers.push({ index: marker.index, id: marker[0].codePointAt(0)! - PUA_BASE });
	}
	orphanSyntaxRe.lastIndex = 0;

	const firstMarkerById = new Map<number, number>();
	for (const entry of allMarkers) {
		if (!firstMarkerById.has(entry.id)) firstMarkerById.set(entry.id, entry.index);
	}

	const replacements: Array<{ start: number; end: number; text: string }> = [];
	const protectedRanges: Array<{ start: number; end: number }> = [];
	const covered = (index: number): boolean =>
		replacements.some((replacement) => index >= replacement.start && index < replacement.end) ||
		protectedRanges.some((range) => index >= range.start && index < range.end);

	for (const slot of slots) {
		const valid = firstValidById.get(slot.id);
		if (valid) {
			protectedRanges.push(fragmentFor(valid.markerIndex));
			continue;
		}
		const markerIndex = firstMarkerById.get(slot.id);
		if (markerIndex === undefined) continue;
		const fragment = fragmentFor(markerIndex);
		replacements.push({ ...fragment, text: slot.word });
	}

	// A stale slot can survive a remount or a selection edit. It has no word
	// to restore, so remove its marker and any adjacent token syntax instead
	// of rendering a private-use glyph to the user.
	for (const entry of allMarkers) {
		if (!covered(entry.index)) {
			const fragment = fragmentFor(entry.index);
			replacements.push({ ...fragment, text: "" });
		}
	}
	// If the private-use marker itself was deleted, the native control can
	// leave only `{`/`}` plus the internal NBSP padding. Those NBSPs are not
	// user text, so this narrow cleanup is safe and removes the last visible
	// piece of a broken token without touching ordinary braces or spaces.
	let orphanSyntax: RegExpExecArray | null;
	while ((orphanSyntax = orphanSyntaxRe.exec(original))) {
		if (!covered(orphanSyntax.index)) {
			replacements.push({ start: orphanSyntax.index, end: orphanSyntax.index + orphanSyntax[0].length, text: "" });
		}
	}
	if (replacements.length === 0) return original;

	const selectionStart = ta.selectionStart ?? original.length;
	const selectionEnd = ta.selectionEnd ?? selectionStart;
	let nextStart = selectionStart;
	let nextEnd = selectionEnd;
	let value = original;
	for (const replacement of replacements.sort((a, b) => b.start - a.start)) {
		value = value.slice(0, replacement.start) + replacement.text + value.slice(replacement.end);
		const delta = replacement.text.length - (replacement.end - replacement.start);
		const mapPosition = (position: number): number => {
			if (position < replacement.start) return position;
			if (position > replacement.end) return position + delta;
			if (position === replacement.start) return position;
			return replacement.start + replacement.text.length;
		};
		nextStart = mapPosition(nextStart);
		nextEnd = mapPosition(nextEnd);
	}

	ta.value = value;
	ta.setSelectionRange(
		Math.max(0, Math.min(value.length, nextStart)),
		Math.max(0, Math.min(value.length, nextEnd)),
	);
	return value;
}

export function buildMirrorHtml(
	value: string,
	kws: KwRange[],
	slots: Array<{ start: number; end: number; slotId: number }>,
	_allSlots: Slot[],
	selection: { start: number; end: number } | null,
): string {
	const appendRange = (start: number, end: number, className?: string, attributes = ""): string => {
		if (end <= start) return "";
		const cuts = [start, end];
		if (selection && selection.start > start && selection.start < end) cuts.push(selection.start);
		if (selection && selection.end > start && selection.end < end) cuts.push(selection.end);
		cuts.sort((a, b) => a - b);
		let output = "";
		for (let index = 0; index < cuts.length - 1; index += 1) {
			const partStart = cuts[index]!;
			const partEnd = cuts[index + 1]!;
			const text = escapeHtml(value.slice(partStart, partEnd));
			const styled = className ? `<span class="${className}"${attributes}>${text}</span>` : text;
			const selected = selection !== null && partStart >= selection.start && partEnd <= selection.end;
			output += selected ? `<span class="inno-smart-selection">${styled}</span>` : styled;
		}
		return output;
	};

	let html = "";
	let pos = 0;
	const ranges: Array<{ start: number; end: number; kind: "kw" | "slot"; kw?: KwRange; slotId?: number }> = [
		...kws.map((kw) => ({ start: kw.start, end: kw.end, kind: "kw" as const, kw })),
		...slots.map((slot) => ({ start: slot.start, end: slot.end, kind: "slot" as const, slotId: slot.slotId })),
	].sort((a, b) => a.start - b.start);
	for (const range of ranges) {
		html += appendRange(pos, range.start);
		if (range.kind === "kw") {
			const kindClass = range.kw?.kind === "mcp" ? " is-mcp" : range.kw?.kind === "agent" ? " is-agent" : "";
			html += appendRange(
				range.start,
				range.end,
				`inno-smart-kw${range.kw?.hi ? " is-hi" : ""}${kindClass}`,
				` data-smart-kw-start="${range.start}" data-smart-kw-end="${range.end}"`,
			);
		} else {
			const selected = selection !== null && selection.start < range.end && selection.end > range.start;
			// Let the mirror span size naturally from the exact `{PUA}\u00A0*`
			// token text instead of pinning a cached pixel width. Pinning a
			// Canvas-measured width diverges from native textarea layout under
			// page zoom or PUA fallback glyphs, shifting line wraps and caret.
			html += `<span class="inno-smart-slot-tok${selected ? " is-selected" : ""}" data-slot-id="${range.slotId ?? ""}">${escapeHtml(value.slice(range.start, range.end))}</span>`;
		}
		pos = range.end;
	}
	return html + appendRange(pos, value.length) + "\n";
}

/**
 * Paint multi-line selections as seamless, right-aligned line rectangles
 * behind the mirror text (matching native textarea selection geometry).
 * Falls back to inline `.inno-smart-selection` backgrounds in environments
 * without layout geometry (e.g. jsdom).
 */
export function paintSelectionRects(mirror: HTMLElement): void {
	mirror.querySelector(".inno-smart-selection-layer")?.remove();
	mirror.classList.remove("has-selection-rects");

	const selectedNodes = Array.from(
		mirror.querySelectorAll<HTMLElement>(".inno-smart-selection, .inno-smart-slot-tok.is-selected"),
	);
	if (selectedNodes.length === 0) return;

	const mirrorRect = mirror.getBoundingClientRect();
	if (mirrorRect.width <= 0) return;
	const style = window.getComputedStyle(mirror);
	const paddingLeft = Number.parseFloat(style.paddingLeft) || 8;
	const paddingRight = Number.parseFloat(style.paddingRight) || 8;
	const lineHeight = Number.parseFloat(style.lineHeight) || 20;
	const contentLeft = paddingLeft;
	const contentRight = Math.max(contentLeft, mirror.clientWidth - paddingRight);

	interface RowBox {
		minLeft: number;
		maxRight: number;
		top: number;
		bottom: number;
	}
	const rows: RowBox[] = [];
	const rowBuckets = new Map<number, RowBox[]>();
	const pushRect = (rect: DOMRect) => {
		if (rect.width <= 0 || rect.height <= 0) return;
		const left = rect.left - mirrorRect.left;
		const right = rect.right - mirrorRect.left;
		const top = rect.top - mirrorRect.top;
		const bottom = rect.bottom - mirrorRect.top;
		const centerY = (top + bottom) / 2;
		const bucket = Math.round(centerY / lineHeight);
		let existing: RowBox | undefined;
		for (let b = bucket - 1; b <= bucket + 1 && !existing; b += 1) {
			const list = rowBuckets.get(b);
			if (!list) continue;
			for (const row of list) {
				if (Math.abs((row.top + row.bottom) / 2 - centerY) < lineHeight * 0.5) {
					existing = row;
					break;
				}
			}
		}
		if (existing) {
			existing.minLeft = Math.min(existing.minLeft, left);
			existing.maxRight = Math.max(existing.maxRight, right);
			existing.top = Math.min(existing.top, top);
			existing.bottom = Math.max(existing.bottom, bottom);
		} else {
			const created = { minLeft: left, maxRight: right, top, bottom };
			rows.push(created);
			const list = rowBuckets.get(bucket);
			if (list) list.push(created);
			else rowBuckets.set(bucket, [created]);
		}
	};

	for (const node of selectedNodes) {
		for (const rect of Array.from(node.getClientRects?.() ?? [])) {
			pushRect(rect);
		}
	}
	if (rows.length === 0) return;
	rows.sort((a, b) => a.top - b.top);

	const layer = mirror.ownerDocument.createElement("div");
	layer.className = "inno-smart-selection-layer";
	layer.setAttribute("aria-hidden", "true");

	// Normalize each visual row to full line-height and extend non-final rows
	// flush to the right content edge so multi-line selections form a crisp,
	// justified block without jagged right edges or inter-line gaps.
	const normalized = rows.map((row) => {
		const center = (row.top + row.bottom) / 2;
		const top = Math.max(0, center - lineHeight / 2);
		return { ...row, normTop: top, normBottom: top + lineHeight };
	});
	for (let index = 0; index < normalized.length; index += 1) {
		const row = normalized[index]!;
		const next = normalized[index + 1];
		const left = index === 0 ? row.minLeft : contentLeft;
		const right = index < normalized.length - 1 ? Math.max(row.maxRight, contentRight) : row.maxRight;
		const top = row.normTop;
		const bottom = next ? Math.max(row.normBottom, next.normTop) : row.normBottom;
		const box = mirror.ownerDocument.createElement("span");
		box.className = "inno-smart-selection-rect";
		box.style.left = `${left}px`;
		box.style.top = `${top}px`;
		box.style.width = `${Math.max(0, right - left)}px`;
		box.style.height = `${Math.max(0, bottom - top)}px`;
		layer.appendChild(box);
	}

	mirror.classList.add("has-selection-rects");
	mirror.prepend(layer);
}

/** Check whether keyword and slot ranges match the last full mirror render. */
export function sameKeywordAndSlotRanges(
	kws: KwRange[],
	prevKws: KwRange[],
	slots: Array<{ start: number; end: number; slotId: number }>,
	prevSlots: Array<{ start: number; end: number; slotId: number }>,
): boolean {
	if (kws.length !== prevKws.length || slots.length !== prevSlots.length) return false;
	for (let i = 0; i < slots.length; i += 1) {
		const a = slots[i]!;
		const b = prevSlots[i]!;
		if (a.start !== b.start || a.end !== b.end || a.slotId !== b.slotId) return false;
	}
	for (let i = 0; i < kws.length; i += 1) {
		const a = kws[i]!;
		const b = prevKws[i]!;
		if (a.start !== b.start || a.end !== b.end || a.hi !== b.hi || a.kind !== b.kind || a.rule.id !== b.rule.id || a.word !== b.word) return false;
	}
	return true;
}

/** Cache the trailing Text node after a full mirror render so tail typing avoids innerHTML rebuilds. */
export function captureMirrorTail(
	mirror: HTMLElement,
	value: string,
	kws: KwRange[],
	slots: Array<{ start: number; end: number; slotId: number }>,
	selection: { start: number; end: number } | null,
): { node: Text; prefix: string; rangeEnd: number } | null {
	if (selection !== null || (kws.length === 0 && slots.length === 0) || mirror.lastChild?.nodeType !== 3) return null;
	const rangeEnd = Math.max(
		kws.length > 0 ? kws[kws.length - 1]!.end : 0,
		slots.length > 0 ? slots[slots.length - 1]!.end : 0,
	);
	return { node: mirror.lastChild as Text, prefix: value.slice(0, rangeEnd), rangeEnd };
}

interface ProbeStyleMetrics {
	font: string;
	chrome: number;
	canUseCanvas: boolean;
}

interface HitLayerProbeCache {
	uiScale: string;
	chipStyle?: ProbeStyleMetrics;
	taStyle?: ProbeStyleMetrics;
	widths: Map<string, number>;
}

const PROBE_CACHE_LIMIT = 512;
const probeCaches = new WeakMap<HTMLElement, HitLayerProbeCache>();
let measureCanvasCtx: CanvasRenderingContext2D | null | undefined;

function getHitLayerProbeCache(hitLayer: HTMLElement): HitLayerProbeCache {
	// Key cached metrics on uiScale + devicePixelRatio so toggling
	// comfortable <-> compact or browser/Electron zoom refreshes measurements.
	const uiScale = typeof document !== "undefined" ? (document.documentElement.dataset.uiScale ?? "") : "";
	const dpr = typeof window !== "undefined" && Number.isFinite(window.devicePixelRatio) ? window.devicePixelRatio : 1;
	const cacheKey = `${uiScale}@${dpr}`;
	const existing = probeCaches.get(hitLayer);
	if (existing && existing.uiScale === cacheKey) return existing;
	const fresh: HitLayerProbeCache = { uiScale: cacheKey, widths: new Map() };
	probeCaches.set(hitLayer, fresh);
	return fresh;
}

function getMeasureCanvasContext(): CanvasRenderingContext2D | null {
	if (measureCanvasCtx !== undefined) return measureCanvasCtx;
	if (typeof document === "undefined") {
		measureCanvasCtx = null;
		return null;
	}
	try {
		const canvas = document.createElement("canvas");
		measureCanvasCtx = canvas.getContext("2d");
	} catch {
		measureCanvasCtx = null;
	}
	return measureCanvasCtx;
}

function getProbeStyleMetrics(hitLayer: HTMLElement, chip: boolean): ProbeStyleMetrics {
	const cache = getHitLayerProbeCache(hitLayer);
	const existing = chip ? cache.chipStyle : cache.taStyle;
	if (existing) return existing;

	const probe = document.createElement("span");
	probe.className = chip ? "inno-smart-chip-probe" : "inno-smart-ta-probe";
	probe.textContent = "M";
	hitLayer.appendChild(probe);
	const computed = typeof window !== "undefined" && typeof window.getComputedStyle === "function"
		? window.getComputedStyle(probe)
		: null;
	const rectWidth = probe.getBoundingClientRect().width;
	probe.remove();

	const fontStyle = computed?.fontStyle || "normal";
	const fontWeight = computed?.fontWeight || (chip ? "600" : "400");
	const fontSize = computed?.fontSize || "";
	const fontFamily = computed?.fontFamily || "";
	const font = fontSize && fontFamily ? `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}` : "";
	const chrome = computed
		? (Number.parseFloat(computed.paddingLeft) || 0)
			+ (Number.parseFloat(computed.paddingRight) || 0)
			+ (Number.parseFloat(computed.borderLeftWidth) || 0)
			+ (Number.parseFloat(computed.borderRightWidth) || 0)
		: 0;
	const letterSpacing = computed?.letterSpacing || "normal";
	const ctx = getMeasureCanvasContext();
	let canUseCanvas = false;
	if (ctx && font && rectWidth > 0 && (letterSpacing === "normal" || letterSpacing === "0px")) {
		ctx.font = font;
		canUseCanvas = ctx.measureText("M").width > 0;
	}

	const metrics: ProbeStyleMetrics = { font, chrome, canUseCanvas };
	if (chip) cache.chipStyle = metrics;
	else cache.taStyle = metrics;
	return metrics;
}

export function probeTextWidth(hitLayer: HTMLElement, text: string, chip: boolean): number {
	const cache = getHitLayerProbeCache(hitLayer);
	const key = `${chip ? "c" : "t"}:${text}`;
	const cached = cache.widths.get(key);
	if (cached !== undefined) return cached;

	const metrics = getProbeStyleMetrics(hitLayer, chip);
	// Only PUA markers require a DOM probe (for fallback glyph width); NBSP
	// and chip labels use Canvas when available to avoid per-bubble reflows.
	const needsDomProbe = !chip && /[\uE000-\uF8FF]/.test(text);
	let width: number;
	if (metrics.canUseCanvas && !needsDomProbe) {
		const ctx = getMeasureCanvasContext()!;
		ctx.font = metrics.font;
		width = ctx.measureText(text).width + metrics.chrome;
	} else {
		const probe = document.createElement("span");
		probe.className = chip ? "inno-smart-chip-probe" : "inno-smart-ta-probe";
		probe.textContent = text;
		hitLayer.appendChild(probe);
		width = probe.getBoundingClientRect().width;
		probe.remove();
	}

	if (cache.widths.size >= PROBE_CACHE_LIMIT) cache.widths.clear();
	cache.widths.set(key, width);
	return width;
}

export function computeTokenLayout(
	hitLayer: HTMLElement,
	slot: Slot,
	chipText: string,
	seamPx: number,
): { token: string; width: number } {
	const core = `{${slotChar(slot.id)}}`;
	// NBSPs are internal caret padding only. TOKEN_RE deliberately excludes
	// ordinary spaces, so a user-entered space after the bubble stays outside
	// the token and cannot stretch it.
	const isSpecialChip = slot.bubbleType === "agent" || slot.bubbleType === "session" || slot.bubbleType === "mcp";
	// Reserve room for the chip's icon/circular slot cap plus gap/padding delta
	// over `.inno-smart-chip-probe` so the rendered chip never overflows its
	// right seam into the caret.
	const adornmentWidth = isSpecialChip ? 18 : 16;
	const minChipWidth = isSpecialChip ? 36 : 44;
	const chipWidth = Math.max(minChipWidth, probeTextWidth(hitLayer, chipText, true) + adornmentWidth);
	const targetWidth = chipWidth + seamPx * 2;
	const coreWidth = probeTextWidth(hitLayer, core, false);
	const spaceWidth = probeTextWidth(hitLayer, "\u00A0", false) || 4.6;
	const padding = Math.max(0, Math.ceil((targetWidth - coreWidth) / spaceWidth));
	// Wrap with zero-width spaces so adjacent bubbles always have valid line-break
	// boundaries and never get split mid-bubble or overlap when wrapping.
	const token = `\u200B${core}${"\u00A0".repeat(padding)}\u200B`;
	// Derive width from cached core + NBSP metrics without another DOM reflow.
	return { token, width: coreWidth + padding * spaceWidth };
}

export function tokenMetricKey(ta: HTMLTextAreaElement): string {
	const uiScale = typeof document !== "undefined" ? (document.documentElement.dataset.uiScale ?? "") : "";
	const dpr = typeof window !== "undefined" && Number.isFinite(window.devicePixelRatio) ? window.devicePixelRatio : 1;
	const fontSize = typeof window !== "undefined" && typeof window.getComputedStyle === "function"
		? (window.getComputedStyle(ta).fontSize || "")
		: "";
	return `${uiScale}@${dpr}@${fontSize}`;
}

export function rebuildStaleSlotTokens(
	ta: HTMLTextAreaElement,
	slots: Slot[],
	getChipText: (slot: Slot) => string,
	buildToken: (slot: Slot) => { token: string },
): void {
	const stale = slots.filter((slot) => slot._chipText !== undefined && slot._chipText !== getChipText(slot));
	if (stale.length > 0) rebuildTokensInTextarea(ta, stale, buildToken);
}

export function rebuildTokensInTextarea(
	ta: HTMLTextAreaElement,
	slots: Slot[],
	buildToken: (slot: Slot) => { token: string },
): void {
	if (slots.length === 0) return;
	const original = ta.value;
	const firstTokenById = new Map<number, { start: number; end: number; raw: string }>();
	TOKEN_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = TOKEN_RE.exec(original))) {
		const id = match[1].codePointAt(0)! - PUA_BASE;
		if (!firstTokenById.has(id)) {
			firstTokenById.set(id, { start: match.index, end: match.index + match[0].length, raw: match[0] });
		}
	}
	const replacements: Array<{ start: number; end: number; token: string }> = [];
	for (const slot of slots) {
		const found = firstTokenById.get(slot.id);
		if (!found) continue;
		const { token } = buildToken(slot);
		if (token !== found.raw) replacements.push({ start: found.start, end: found.end, token });
	}
	if (replacements.length === 0) return;
	replacements.sort((a, b) => a.start - b.start);
	let selectionStart = ta.selectionStart ?? original.length;
	let selectionEnd = ta.selectionEnd ?? selectionStart;
	let deltaSoFar = 0;
	const origSelStart = selectionStart;
	const origSelEnd = selectionEnd;
	const chunks: string[] = [];
	let cursor = 0;
	for (const rep of replacements) {
		chunks.push(original.slice(cursor, rep.start), rep.token);
		const delta = rep.token.length - (rep.end - rep.start);
		if (origSelStart > rep.start) {
			selectionStart = origSelStart >= rep.end ? selectionStart + delta : rep.start + deltaSoFar + rep.token.length;
		}
		if (origSelEnd > rep.start) {
			selectionEnd = origSelEnd >= rep.end ? selectionEnd + delta : rep.start + deltaSoFar + rep.token.length;
		}
		deltaSoFar += delta;
		cursor = rep.end;
	}
	chunks.push(original.slice(cursor));
	const value = chunks.join("");
	const previousScrollTop = ta.scrollTop;
	ta.value = value;
	if (document.activeElement === ta) {
		ta.setSelectionRange(
			Math.max(0, Math.min(value.length, selectionStart)),
			Math.max(0, Math.min(value.length, selectionEnd)),
		);
	}
	ta.scrollTop = previousScrollTop;
}
