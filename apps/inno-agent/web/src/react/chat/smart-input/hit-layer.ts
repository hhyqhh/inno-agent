import type { SmartInputRule } from "../../../types/settings.js";
import { isReducedMotionPreferred } from "../../../utils/reduce-motion.js";
import { KIND_COLORS, kindFromRule, nameMatchesRule } from "./kinds.js";
import { normalizeAgentCommand, type KwRange } from "./rules.js";
import { dropMatchState as dropMatchStatePure, parseAttachmentTransfer, type DropMatchState } from "./drag-utils.js";
import { escapeHtml } from "./token-dom.js";
import type { SmartTooltipController } from "./tooltip-helper.js";
import type { EngineAttachmentItem, Slot } from "./types.js";

const DWELL_MS = 1000;
const BUBBLE_SEAM_PX = 3;
// Skip bubble entrance/exit animations once the draft exceeds 10 bubbles.
const BUBBLE_ANIMATION_MAX_SLOTS = 10;

export interface HitLayerHost {
	textarea: HTMLTextAreaElement;
	mirror: HTMLElement;
	hitLayer: HTMLElement;
	tooltip: SmartTooltipController;
	isDetached: () => boolean;
	getSlots: () => Slot[];
	getLabels: () => Record<string, string>;
	getAllowDrag: () => boolean;
	getDragMeta: () => { raw: string; files: EngineAttachmentItem[]; consumed?: boolean } | null;
	agentCommandLabel?: (command: string) => string;
	toBubble: (kw: KwRange) => Slot | null;
	removeSlot: (slot: Slot) => void;
	bindAttachmentFiles: (slot: Slot, items: EngineAttachmentItem[]) => { accepted: number; rejected: number };
	bindLocalFiles: (slot: Slot, files: File[]) => void;
	startDwellFollower: (color: string) => void;
	stopDwellFollower: () => void;
	stopDropStatusFollower: (slotId?: number) => void;
	showDropStatus: (target: { id: number; word: string }, state: DropMatchState, statusLabelOverride?: string) => void;
	beginBubblePointerDrag: (slot: Slot, event: PointerEvent) => void;
	consumeSuppressedBubbleClick: (slotId: number, event: MouseEvent) => boolean;
	onOpenAgentPicker?: (keyword: KwRange, anchor: HTMLElement) => void;
	onOpenMcpPicker?: (keyword: KwRange, anchor: HTMLElement) => void;
	onOpenFillMenu: (slot: Slot, anchor: HTMLElement) => void;
	onOpenStatusPanel: (slot: Slot, anchor: HTMLElement) => void;
	onAgentBubbleClick?: (slot: Slot, anchor: HTMLElement) => void;
	onMcpBubbleClick?: (slot: Slot, anchor: HTMLElement) => void;
	onBubbleContextMenu: (event: MouseEvent, slot: Slot, anchor: HTMLElement) => void;
	onBubbleClose?: (slot: Slot, anchor: HTMLElement) => void;
	onChipHover?: (slot: Slot, anchor: HTMLElement, entering: boolean) => void;
}

export function agentDisplayName(slot: Slot, agentCommandLabel?: (command: string) => string): string {
	const command = normalizeAgentCommand(slot.agentCommand ?? slot.word);
	const localized = agentCommandLabel?.(command)?.trim();
	if (localized) return localized.replace(/^\/+/, "");
	return command.startsWith("skill:") ? command.slice("skill:".length) : command;
}

function agentBubbleHint(commandValue: string, labels: Record<string, string>): string {
	const command = normalizeAgentCommand(commandValue);
	if (command === "recall") return labels.agentCommandRecallHint ?? "";
	if (command === "remember") return labels.agentCommandRememberHint ?? "";
	if (command === "wiki") return labels.agentCommandWikiHint ?? "";
	return "";
}

function agentIconMarkup(commandValue: string): string {
	const command = normalizeAgentCommand(commandValue);
	const paths = command.startsWith("skill:")
		? '<path d="m13 2-10 12h9l-1 8 10-12h-9z" />'
		: command === "recall"
			? '<path d="M3 12a9 9 0 1 0 3-7.7" /><path d="M3 4v5h5" />'
			: command === "remember"
				? '<path d="M6 3h12v18l-6-3-6 3V5a2 2 0 0 1 2-2Z" /><path d="M12 8v6M9 11h6" />'
				: command === "wiki"
					? '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" /><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z" />'
					: '<circle cx="12" cy="12" r="8" />';
	return `<svg class="inno-smart-agent-mark" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

export function sessionDisplayName(slot: Slot): string {
	const raw = (slot.sessionRef?.name || slot.word).trim();
	const chars = Array.from(raw);
	return chars.length > 24 ? `${chars.slice(0, 24).join("")}…` : raw;
}

function sessionIconMarkup(): string {
	return '<svg class="inno-smart-agent-mark" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>';
}

export function mcpDisplayName(slot: Slot): string {
	const raw = (slot.mcpRef?.name || slot.word).trim();
	const chars = Array.from(raw);
	return chars.length > 24 ? `${chars.slice(0, 24).join("")}…` : raw;
}

function mcpIconMarkup(): string {
	return '<svg class="inno-smart-agent-mark" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22v-5" /><path d="M9 8V2" /><path d="M15 8V2" /><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" /></svg>';
}

function ruleAccepts(rule: SmartInputRule, name: string): boolean {
	return nameMatchesRule(name, rule);
}

interface KwHitGeometry {
	left: number;
	top: number;
	width: number;
	height: number;
}

interface SlotChipGeometry {
	left: number;
	top: number;
	width: number;
	offsetLeft: number;
	offsetTop: number;
	spanWidth: number;
	spanHeight: number;
}

function measureKwHitGeometry(spans: HTMLElement[]): KwHitGeometry {
	const first = spans[0]!;
	const last = spans[spans.length - 1]!;
	const firstRect = first.getBoundingClientRect();
	const lastRect = last === first ? firstRect : last.getBoundingClientRect();
	const left = Math.min(...spans.map((entry) => entry.offsetLeft));
	const top = Math.min(...spans.map((entry) => entry.offsetTop));
	const right = Math.max(
		...spans.map((entry) => entry.offsetLeft + (entry === first ? firstRect.width : entry === last ? lastRect.width : entry.getBoundingClientRect().width)),
	);
	const bottom = Math.max(
		...spans.map((entry) => entry.offsetTop + (entry === first ? firstRect.height : entry === last ? lastRect.height : entry.getBoundingClientRect().height)),
	);
	return {
		left,
		top,
		width: Math.max(0, right - left),
		height: Math.max(0, bottom - top),
	};
}

function applyChipPosition(el: HTMLElement, left: number, top: number, width: number): void {
	// Use independent CSS `translate` instead of left/top so repositioning
	// dozens of chips during window resize skips layout and stays on compositor
	// without colliding with `transform: scale(...)` drop/merge animations.
	const nextTranslate = `${left}px ${top}px`;
	const nextWidth = `${width}px`;
	if (el.style.translate !== nextTranslate) el.style.translate = nextTranslate;
	if (el.style.width !== nextWidth) el.style.width = nextWidth;
}

function applyBoxStyle(el: HTMLElement, left: number, top: number, width: number, height?: number): void {
	const nextLeft = `${left}px`;
	const nextTop = `${top}px`;
	const nextWidth = `${width}px`;
	if (el.style.left !== nextLeft) el.style.left = nextLeft;
	if (el.style.top !== nextTop) el.style.top = nextTop;
	if (el.style.width !== nextWidth) el.style.width = nextWidth;
	if (height !== undefined) {
		const nextHeight = `${height}px`;
		if (el.style.height !== nextHeight) el.style.height = nextHeight;
	}
}

function slotChipSignature(slot: Slot, agentCommandLabel?: (command: string) => string): string {
	const kind = slot.bubbleType ?? "file";
	const label = kind === "agent"
		? agentDisplayName(slot, agentCommandLabel)
		: kind === "session"
			? sessionDisplayName(slot)
			: kind === "mcp"
				? mcpDisplayName(slot)
				: slot.word;
	let filesKey = "0";
	if (slot.files.length === 1) filesKey = `1:${slot.files[0]!.uid}:${slot.files[0]!.name}`;
	else if (slot.files.length > 1) {
		filesKey = String(slot.files.length);
		for (let i = 0; i < slot.files.length; i += 1) filesKey += `${i === 0 ? ":" : ","}${slot.files[i]!.uid}:${slot.files[i]!.name}`;
	}
	return `${kind}|${label}|${slot.agentCommand ?? ""}|${slot.mcpRef?.name ?? ""}|${slot.rule.id}|${filesKey}`;
}

export function reconcileHitLayer(
	host: HitLayerHost,
	kws: KwRange[],
	slots: Array<{ start: number; end: number; slotId: number }>,
	allSlots: Slot[],
	selection: { start: number; end: number } | null,
): Array<{ start: number; end: number; x0: number; x1: number; y0: number; y1: number }> {
	const { mirror, hitLayer } = host;
	if (kws.length === 0 && slots.length === 0) {
		if (hitLayer.childElementCount > 0) {
			host.tooltip.hide();
			hitLayer.textContent = "";
		}
		return [];
	}

	// Single read pass over mirror spans before mutating hitLayer.
	const kwSpansByRange = new Map<string, HTMLElement[]>();
	if (kws.length > 0) {
		for (const span of Array.from(mirror.querySelectorAll<HTMLElement>("span.inno-smart-kw"))) {
			const key = `${span.dataset.smartKwStart ?? ""}:${span.dataset.smartKwEnd ?? ""}`;
			const list = kwSpansByRange.get(key);
			if (list) list.push(span);
			else kwSpansByRange.set(key, [span]);
		}
	}
	const slotSpanById = new Map<number, HTMLElement>();
	if (slots.length > 0) {
		for (const span of Array.from(mirror.querySelectorAll<HTMLElement>("span.inno-smart-slot-tok"))) {
			slotSpanById.set(Number(span.dataset.slotId), span);
		}
	}

	const measuredKws: Array<{ kw: KwRange; spans: HTMLElement[]; geom: KwHitGeometry }> = [];
	for (const kw of kws) {
		const spans = kwSpansByRange.get(`${kw.start}:${kw.end}`);
		if (spans && spans.length > 0) {
			measuredKws.push({ kw, spans, geom: measureKwHitGeometry(spans) });
		}
	}

	const slotById = new Map(allSlots.map((entry) => [entry.id, entry]));
	const mirrorRect = mirror.getBoundingClientRect();
	const measuredSlots: Array<{
		range: { start: number; end: number; slotId: number };
		span: HTMLElement;
		slot: Slot;
		geom: SlotChipGeometry;
		selected: boolean;
		sig: string;
	}> = [];
	for (const slotRange of slots) {
		const span = slotSpanById.get(slotRange.slotId);
		const slot = slotById.get(slotRange.slotId);
		if (!span || !slot) continue;
		const geom = measureSlotChipGeometry(span, mirror, mirrorRect);
		const selected = selection !== null && selection.start < slotRange.end && selection.end > slotRange.start;
		measuredSlots.push({
			range: slotRange,
			span,
			slot,
			geom,
			selected,
			sig: slotChipSignature(slot, host.agentCommandLabel),
		});
	}

	// Keyed reuse of existing chip and keyword hit DOM nodes so typing with
	// 50+ bubbles never tears down unchanged nodes or rebinds their listeners.
	const existingChips = new Map<number, HTMLElement>();
	const existingKwHits = new Map<string, HTMLElement>();
	for (const child of Array.from(hitLayer.children) as HTMLElement[]) {
		if (child.classList.contains("inno-smart-chip") && child.dataset.slotId) {
			existingChips.set(Number(child.dataset.slotId), child);
		} else if (child.classList.contains("inno-smart-kw-hit") && child.dataset.kwSig) {
			existingKwHits.set(child.dataset.kwSig, child);
		} else {
			child.remove();
		}
	}

	const aliveChipIds = new Set<number>();
	const aliveKwSigs = new Set<string>();
	const toAppend = hitLayer.ownerDocument.createDocumentFragment();
	let structuralChange = false;
	for (const entry of measuredKws) {
		const kw = entry.kw;
		const sig = `${kw.start}:${kw.end}:${kw.kind ?? "file"}:${kw.rule.id}:${kw.hi ? 1 : 0}:${kw.word}`;
		aliveKwSigs.add(sig);
		const existingKw = existingKwHits.get(sig);
		if (existingKw) applyBoxStyle(existingKw, entry.geom.left, entry.geom.top, entry.geom.width, entry.geom.height);
		else { const button = buildKwHitButton(host, entry.spans, kw, entry.geom); button.dataset.kwSig = sig; toAppend.appendChild(button); structuralChange = true; }
	}
	for (const [sig, el] of existingKwHits) if (!aliveKwSigs.has(sig)) { el.remove(); structuralChange = true; }

	const tokRects: Array<{ start: number; end: number; x0: number; x1: number; y0: number; y1: number }> = [];
	for (const entry of measuredSlots) {
		aliveChipIds.add(entry.slot.id);
		const existing = existingChips.get(entry.slot.id);
		if (existing && existing.dataset.slotSig === entry.sig && !entry.slot._spawn) {
			applyChipPosition(existing, entry.geom.left, entry.geom.top, entry.geom.width);
			existing.classList.toggle("is-selected", entry.selected);
		} else {
			const chip = buildSlotChipElement(host, entry.span, entry.slot, entry.selected, entry.geom, measuredSlots.length);
			chip.dataset.slotSig = entry.sig;
			if (existing) existing.replaceWith(chip);
			else toAppend.appendChild(chip);
			structuralChange = true;
		}
		tokRects.push({
			start: entry.range.start,
			end: entry.range.end,
			x0: entry.geom.offsetLeft,
			x1: entry.geom.offsetLeft + entry.geom.spanWidth,
			y0: entry.geom.offsetTop,
			y1: entry.geom.offsetTop + entry.geom.spanHeight,
		});
	}

	for (const [id, el] of existingChips) {
		if (!aliveChipIds.has(id)) {
			el.remove();
			structuralChange = true;
		}
	}
	if (toAppend.childNodes.length > 0) hitLayer.appendChild(toAppend);
	if (structuralChange) host.tooltip.hide();
	return tokRects;
}

export function syncHitChipSelection(
	hitLayer: HTMLElement,
	renderedSlots: Array<{ start: number; end: number; slotId: number }>,
	selection: { start: number; end: number } | null,
): void {
	if (renderedSlots.length === 0) return;
	const ranges = new Map(renderedSlots.map((entry) => [entry.slotId, entry]));
	for (const chip of hitLayer.querySelectorAll<HTMLElement>(".inno-smart-chip[data-slot-id]")) {
		const range = ranges.get(Number(chip.dataset.slotId));
		const selected = range && selection !== null && selection.start < range.end && selection.end > range.start;
		chip.classList.toggle("is-selected", Boolean(selected));
	}
}

/**
 * In-place geometry update for existing hit-layer chips and keyword hit-zones
 * during resize/scroll: single read pass followed by a single write pass with
 * zero DOM teardown/recreation or event rebinding.
 */
export function repositionHitElements(
	mirror: HTMLElement,
	hitLayer: HTMLElement,
	kws: KwRange[],
	slots: Array<{ start: number; end: number; slotId: number }>,
): Array<{ start: number; end: number; x0: number; x1: number; y0: number; y1: number }> | null {
	const mirrorRect = mirror.getBoundingClientRect();
	const kwUpdates: Array<{ el: HTMLElement; geom: KwHitGeometry }> = [];
	if (kws.length > 0) {
		const kwSpansByRange = new Map<string, HTMLElement[]>();
		for (const span of Array.from(mirror.querySelectorAll<HTMLElement>("span.inno-smart-kw"))) {
			const key = `${span.dataset.smartKwStart ?? ""}:${span.dataset.smartKwEnd ?? ""}`;
			const list = kwSpansByRange.get(key);
			if (list) list.push(span);
			else kwSpansByRange.set(key, [span]);
		}
		const kwHitByRange = new Map<string, HTMLElement>();
		for (const el of Array.from(hitLayer.querySelectorAll<HTMLElement>(".inno-smart-kw-hit"))) {
			kwHitByRange.set(`${el.dataset.smartKwStart ?? ""}:${el.dataset.smartKwEnd ?? ""}`, el);
		}
		for (const kw of kws) {
			const key = `${kw.start}:${kw.end}`;
			const spans = kwSpansByRange.get(key);
			const el = kwHitByRange.get(key);
			if (!spans || spans.length === 0 || !el) return null;
			kwUpdates.push({ el, geom: measureKwHitGeometry(spans) });
		}
	}

	const slotUpdates: Array<{
		el: HTMLElement;
		range: { start: number; end: number; slotId: number };
		geom: SlotChipGeometry;
	}> = [];
	if (slots.length > 0) {
		const slotSpanById = new Map<number, HTMLElement>();
		const mirrorChildren = mirror.children;
		for (let i = 0; i < mirrorChildren.length; i += 1) {
			const el = mirrorChildren[i] as HTMLElement;
			if (el.dataset.slotId) slotSpanById.set(Number(el.dataset.slotId), el);
		}
		const chipById = new Map<number, HTMLElement>();
		const hitChildren = hitLayer.children;
		for (let i = 0; i < hitChildren.length; i += 1) {
			const el = hitChildren[i] as HTMLElement;
			if (el.dataset.slotId) chipById.set(Number(el.dataset.slotId), el);
		}
		for (const range of slots) {
			const span = slotSpanById.get(range.slotId);
			const el = chipById.get(range.slotId);
			if (!span || !el) return null;
			slotUpdates.push({ el, range, geom: measureSlotChipGeometry(span, mirror, mirrorRect) });
		}
	}

	for (const { el, geom } of kwUpdates) {
		applyBoxStyle(el, geom.left, geom.top, geom.width, geom.height);
	}
	const tokRects: Array<{ start: number; end: number; x0: number; x1: number; y0: number; y1: number }> = [];
	for (const { el, range, geom } of slotUpdates) {
		applyChipPosition(el, geom.left, geom.top, geom.width);
		tokRects.push({
			start: range.start,
			end: range.end,
			x0: geom.offsetLeft,
			x1: geom.offsetLeft + geom.spanWidth,
			y0: geom.offsetTop,
			y1: geom.offsetTop + geom.spanHeight,
		});
	}
	return tokRects;
}

function measureSlotChipGeometry(span: HTMLElement, mirror?: HTMLElement, premeasuredMirrorRect?: DOMRect): SlotChipGeometry {
	const mirrorRect = premeasuredMirrorRect ?? mirror?.getBoundingClientRect();
	if (mirrorRect && mirrorRect.width > 0 && typeof span.getClientRects === "function") {
		const rects = span.getClientRects();
		let primary: DOMRect | null = null;
		for (let i = 0; i < rects.length; i += 1) {
			const rect = rects[i]!;
			if ((rect.width > 0 || rect.height > 0) && (!primary || rect.width > primary.width)) {
				primary = rect;
			}
		}
		if (primary) {
			const offsetLeft = primary.left - mirrorRect.left;
			const offsetTop = primary.top - mirrorRect.top;
			const spanWidth = primary.width;
			const spanHeight = primary.height || 20;
			return {
				left: offsetLeft + BUBBLE_SEAM_PX,
				top: offsetTop + (spanHeight - 20) / 2,
				width: Math.max(0, spanWidth - BUBBLE_SEAM_PX * 2),
				offsetLeft,
				offsetTop,
				spanWidth,
				spanHeight,
			};
		}
	}
	const spanRect = span.getBoundingClientRect();
	const offsetLeft = span.offsetLeft;
	const offsetTop = span.offsetTop;
	const spanHeight = spanRect.height || span.offsetHeight || 20;
	return {
		left: offsetLeft + BUBBLE_SEAM_PX,
		top: offsetTop + (spanHeight - 20) / 2,
		width: Math.max(0, spanRect.width - BUBBLE_SEAM_PX * 2),
		offsetLeft,
		offsetTop,
		spanWidth: spanRect.width,
		spanHeight,
	};
}

/** Build one interactive keyword hit-zone button positioned over its mirror spans. */
function buildKwHitButton(host: HitLayerHost, spans: HTMLElement[], kw: KwRange, premeasured?: KwHitGeometry): HTMLElement {
	const button = document.createElement("button");
	const spanSelector = `span.inno-smart-kw[data-smart-kw-start="${kw.start}"][data-smart-kw-end="${kw.end}"]`;
	const currentSpans = (): HTMLElement[] => Array.from(host.mirror.querySelectorAll<HTMLElement>(spanSelector));
	const setHot = (hot: boolean): void => {
		for (const current of currentSpans()) current.classList.toggle("is-hot", hot);
	};
	button.type = "button";
	button.className = `inno-smart-kw-hit${kw.kind === "agent" ? " is-agent" : kw.kind === "mcp" ? " is-mcp" : ""}`;
	button.dataset.smartKwStart = String(kw.start);
	button.dataset.smartKwEnd = String(kw.end);
	const geom = premeasured ?? measureKwHitGeometry(spans);
	button.style.left = `${geom.left}px`;
	button.style.top = `${geom.top}px`;
	button.style.width = `${geom.width}px`;
	button.style.height = `${geom.height}px`;
	const labels = host.getLabels();
	host.tooltip.bind(
		button,
		kw.kind === "agent"
			? (labels.agentKwHitTitle ?? labels.kwHitTitle)
			: kw.kind === "mcp"
				? (labels.mcpKwHitTitle ?? labels.kwHitTitle)
				: labels.kwHitTitle,
	);
	button.addEventListener("mouseenter", (event) => { if (!event.buttons) setHot(true); });
	button.addEventListener("mouseleave", () => setHot(false));
	if (kw.kind === "agent") {
		button.addEventListener("click", () => host.onOpenAgentPicker?.(kw, button));
		return button;
	}
	if (kw.kind === "mcp") {
		button.addEventListener("click", () => host.onOpenMcpPicker?.(kw, button));
		return button;
	}
	button.addEventListener("click", () => {
		const slot = host.toBubble(kw);
		if (!slot) return;
		const chip = host.hitLayer.querySelector<HTMLElement>(`.inno-smart-chip[data-slot-id="${slot.id}"]`);
		if (chip) host.onOpenFillMenu(slot, chip);
	});
	let dwellTimer: number | null = null;
	const keywordStatusId = -(kw.start + 1);
	const clearDwell = () => {
		if (dwellTimer !== null) window.clearTimeout(dwellTimer);
		dwellTimer = null;
		host.stopDwellFollower();
		host.stopDropStatusFollower(keywordStatusId);
		setHot(false);
	};
	const matchesDrag = (): boolean => {
		const meta = host.getDragMeta();
		if (!meta || meta.consumed) return false;
		return meta.files.some((file) => ruleAccepts(kw.rule, file.name));
	};
	const autoConvert = (): Slot | null => {
		const meta = host.getDragMeta();
		if (!meta || !matchesDrag()) return null;
		if (host.textarea.value.slice(kw.start, kw.end) !== kw.word) return null;
		const items = [...meta.files];
		const slot = host.toBubble(kw);
		if (slot) {
			slot._spawn = true;
			const result = host.bindAttachmentFiles(slot, items);
			if (result.accepted > 0) {
				const state = dropMatchStatePure(items, (name) => ruleAccepts(slot.rule, name));
				host.showDropStatus(slot, state, host.getLabels().dropReleaseToFinish);
			}
			meta.consumed = true;
			document.body.classList.add("inno-smart-drag-consumed");
			document.body.classList.remove("inno-smart-dragging");
			host.hitLayer.querySelectorAll(".inno-smart-chip.is-drag-match").forEach((el) => el.classList.remove("is-drag-match"));
			return slot;
		}
		return null;
	};
	button.addEventListener("dragover", (event) => {
		const meta = host.getDragMeta();
		if (!host.getAllowDrag() || !meta) return;
		if (!matchesDrag()) {
			if (!meta.consumed && host.textarea.value.slice(kw.start, kw.end) === kw.word) {
				const state = dropMatchStatePure(meta.files, (name) => ruleAccepts(kw.rule, name));
				if (state !== "match") host.showDropStatus({ id: keywordStatusId, word: kw.word }, state);
			}
			return;
		}
		event.preventDefault();
		event.dataTransfer!.dropEffect = "copy";
		if (dwellTimer !== null) return;
		setHot(true);
		host.startDwellFollower(KIND_COLORS[kindFromRule(kw.rule)]);
		dwellTimer = window.setTimeout(() => {
			if (!button.isConnected || host.isDetached()) {
				clearDwell();
				return;
			}
			clearDwell();
			autoConvert();
		}, DWELL_MS);
	});
	button.addEventListener("dragleave", clearDwell);
	button.addEventListener("drop", (event) => {
		event.preventDefault();
		event.stopPropagation();
		if (!host.getAllowDrag() || !host.getDragMeta()) return;
		if (!matchesDrag()) return;
		clearDwell();
		autoConvert();
	});
	return button;
}

const CLOSE_ICON_SVG = '<svg viewBox="0 0 12 12" width="8" height="8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6"/></svg>';
const PLUS_ICON_SVG = '<svg viewBox="0 0 12 12" width="8" height="8" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M6 2.5v7M2.5 6h7"/></svg>';

function bindChipRemoveButton(remove: HTMLButtonElement, chip: HTMLElement, slot: Slot, host: HitLayerHost, removeLabel: string): void {
	remove.type = "button";
	remove.setAttribute("aria-label", removeLabel);
	const cancelBubbleHover = (event: Event) => {
		event.stopPropagation();
		host.onBubbleClose?.(slot, chip);
	};
	remove.addEventListener("pointerenter", () => host.onBubbleClose?.(slot, chip));
	remove.addEventListener("pointerdown", cancelBubbleHover);
	remove.addEventListener("click", (event) => {
		event.stopPropagation();
		if (chip.classList.contains("is-despawning")) return;
		if (isReducedMotionPreferred() || host.getSlots().length > BUBBLE_ANIMATION_MAX_SLOTS) {
			host.removeSlot(slot);
			return;
		}
		chip.classList.add("is-despawning");
		window.setTimeout(() => {
			if (host.isDetached() || !host.getSlots().some((entry) => entry.id === slot.id)) return;
			host.removeSlot(slot);
		}, 120);
	});
}

/** Build one interactive inline bubble chip aligned to its mirror token span. */
function buildSlotChipElement(host: HitLayerHost, span: HTMLElement, slot: Slot, selected: boolean, premeasured?: SlotChipGeometry, totalSlots = host.getSlots().length): HTMLElement {
	const chip = document.createElement("div");
	const isAgent = slot.bubbleType === "agent";
	const isSession = slot.bubbleType === "session";
	const isMcp = slot.bubbleType === "mcp";
	const displayWord = isAgent
		? agentDisplayName(slot, host.agentCommandLabel)
		: isSession
			? sessionDisplayName(slot)
			: isMcp
				? mcpDisplayName(slot)
				: slot.word;
	const labels = host.getLabels();
	const agentHint = isAgent ? agentBubbleHint(slot.agentCommand ?? slot.word, labels) : "";
	const count = slot.files.length;
	chip.className = `inno-smart-chip ${isAgent ? "is-agent is-filled inno-smart-agent-surface" : isSession ? "is-session is-filled" : isMcp ? "is-mcp is-filled" : `is-file-slot ${count ? "is-filled" : "is-empty"}`}`;
	if (selected) chip.classList.add("is-selected");
	if (slot._spawn) {
		if (totalSlots <= BUBBLE_ANIMATION_MAX_SLOTS) chip.classList.add("is-spawn");
		slot._spawn = false;
	}
	chip.dataset.slotId = String(slot.id);
	chip.setAttribute("role", "button");
	chip.tabIndex = 0;
	chip.addEventListener("keydown", (event) => {
		if (event.key === "Enter" || event.key === " ") {
			if (event.target !== chip) return;
			event.preventDefault();
			chip.click();
			return;
		}
		if (event.key === "Backspace" || event.key === "Delete") {
			event.preventDefault();
			host.removeSlot(slot);
		}
	});
	if (count > 0) {
		const fileNames = slot.files.map((file) => file.name).filter(Boolean);
		if (fileNames.length > 0) {
			// Filled file bubbles open `.inno-smart-panel--status` on hover; binding a
			// separate plain-filename tooltip causes duplicate overlapping popovers.
			chip.setAttribute("aria-label", `${slot.word}: ${fileNames.join(", ")}`);
		}
	}
	const mergeLabel = labels.mergeBubbleHint;
	if (mergeLabel) chip.dataset.mergeLabel = mergeLabel;
	chip.style.setProperty(
		"--smart-bc",
		isAgent
			? "var(--smart-type-agent, var(--inno-accent))"
			: isSession
				? "var(--smart-type-session, #0ea5e9)"
				: isMcp
					? "var(--smart-type-mcp, #10b981)"
					: KIND_COLORS[kindFromRule(slot.rule)],
	);
	const geom = premeasured ?? measureSlotChipGeometry(span, host.mirror);
	applyChipPosition(chip, geom.left, geom.top, geom.width);
	chip.innerHTML = isAgent
		? `${agentIconMarkup(slot.agentCommand ?? slot.word)}<span class="inno-smart-chip-word">${escapeHtml(displayWord)}</span>`
		: isSession
			? `${sessionIconMarkup()}<span class="inno-smart-chip-word">${escapeHtml(displayWord)}</span>`
			: isMcp
				? `${mcpIconMarkup()}<span class="inno-smart-chip-word">${escapeHtml(displayWord)}</span>`
				: `<span class="inno-smart-chip-word flex-1 text-center">${escapeHtml(slot.word)}</span>`;
	if (isAgent) {
		if (agentHint) host.tooltip.bind(chip, agentHint);
		chip.setAttribute("aria-label", agentHint ? `${displayWord}：${agentHint}` : displayWord);
	} else if (isSession) {
		const fullName = slot.sessionRef?.name || slot.word;
		host.tooltip.bind(chip, fullName);
		chip.setAttribute("aria-label", fullName);
	} else if (isMcp) {
		const fullName = slot.mcpRef?.name || slot.word;
		host.tooltip.bind(chip, fullName);
		chip.setAttribute("aria-label", fullName);
	}

	chip.addEventListener("pointerdown", (event) => host.beginBubblePointerDrag(slot, event));

	chip.addEventListener("contextmenu", (event) => {
		event.preventDefault();
		event.stopPropagation();
		host.onBubbleContextMenu(event, slot, chip);
	});

	if (isAgent || isSession || isMcp) {
		const remove = document.createElement("button");
		remove.className = "inno-smart-chip-x";
		remove.innerHTML = CLOSE_ICON_SVG;
		bindChipRemoveButton(remove, chip, slot, host, labels.removeBubble);
		chip.appendChild(remove);
		if (isAgent) {
			chip.addEventListener("click", (event) => {
				if (host.consumeSuppressedBubbleClick(slot.id, event)) return;
				host.onAgentBubbleClick?.(slot, chip);
			});
		} else if (isMcp) {
			chip.addEventListener("click", (event) => {
				if (host.consumeSuppressedBubbleClick(slot.id, event)) return;
				host.onMcpBubbleClick?.(slot, chip);
			});
		}
		return chip;
	}

	// File bubbles place `+`/count and the hover-revealed `×` inside the same
	// fixed 14px circular slot so hovering the word preserves count readability.
	const slotCap = document.createElement("button");
	const slotStateClass = count > 0
		? "is-filled border-transparent bg-[color-mix(in_srgb,var(--smart-bc,var(--inno-accent))_18%,transparent)] text-[color-mix(in_srgb,var(--smart-bc,var(--inno-accent))_52%,var(--inno-text))]"
		: "is-empty border-dashed border-[color-mix(in_srgb,var(--smart-bc,var(--inno-accent))_45%,transparent)] bg-transparent text-[color-mix(in_srgb,var(--smart-bc,var(--inno-accent))_56%,var(--inno-text-muted))]";
	slotCap.className = `inno-smart-slot-cap group/cap relative inline-flex flex-none items-center justify-center w-3.5 h-3.5 p-0 rounded-full border cursor-pointer transition-[background,border-color,color] duration-[var(--inno-dur-fast)] ease-inno-out motion-reduce:transition-none [@media(hover:none)]:pointer-events-none [@media(pointer:coarse)]:pointer-events-none before:content-[''] before:absolute before:-inset-[3px] before:rounded-full hover:bg-inno-danger-bg hover:border-solid hover:border-[color-mix(in_srgb,var(--inno-danger)_42%,transparent)] hover:text-inno-danger focus-visible:bg-inno-danger-bg focus-visible:border-solid focus-visible:border-[color-mix(in_srgb,var(--inno-danger)_42%,transparent)] focus-visible:text-inno-danger ${slotStateClass}`;
	const val = document.createElement("span");
	val.className = "inno-smart-slot-val absolute inset-0 inline-flex items-center justify-center text-inno-2xs font-semibold leading-none tabular-nums opacity-100 scale-100 transition-[opacity,transform] duration-[var(--inno-dur-fast)] ease-inno-out motion-reduce:transition-none group-hover/cap:opacity-0 group-hover/cap:scale-[0.62] group-focus-visible/cap:opacity-0 group-focus-visible/cap:scale-[0.62]";
	val.setAttribute("aria-hidden", "true");
	if (count > 0) {
		val.textContent = count > 9 ? "9+" : String(count);
		if (slot._bc !== count) {
			if (totalSlots <= BUBBLE_ANIMATION_MAX_SLOTS) val.classList.add("is-pop");
			slot._bc = count;
		}
	} else {
		val.innerHTML = PLUS_ICON_SVG;
		slot._bc = 0;
	}
	const closeMark = document.createElement("span");
	closeMark.className = "inno-smart-slot-x absolute inset-0 inline-flex items-center justify-center opacity-0 scale-[0.62] transition-[opacity,transform] duration-[var(--inno-dur-fast)] ease-inno-out motion-reduce:transition-none group-hover/cap:opacity-100 group-hover/cap:scale-100 group-focus-visible/cap:opacity-100 group-focus-visible/cap:scale-100";
	closeMark.setAttribute("aria-hidden", "true");
	closeMark.innerHTML = CLOSE_ICON_SVG;
	slotCap.append(val, closeMark);
	bindChipRemoveButton(slotCap, chip, slot, host, labels.removeBubble);
	host.tooltip.bind(slotCap, labels.removeBubble);
	chip.appendChild(slotCap);

	if (count > 0) {
		chip.addEventListener("click", (event) => {
			if (host.consumeSuppressedBubbleClick(slot.id, event)) return;
			host.onOpenStatusPanel(slot, chip);
		});
		chip.addEventListener("mouseenter", (event) => { if (!event.buttons) host.onChipHover?.(slot, chip, true); });
		chip.addEventListener("mouseleave", () => host.onChipHover?.(slot, chip, false));
	} else {
		host.tooltip.bind(chip, labels.emptyBubbleTitle);
		chip.addEventListener("click", (event) => {
			if (host.consumeSuppressedBubbleClick(slot.id, event)) return;
			host.onOpenFillMenu(slot, chip);
		});
	}

	let dropOkTimer: number | null = null;
	const clearDropHint = () => {
		if (dropOkTimer !== null) window.clearTimeout(dropOkTimer);
		dropOkTimer = null;
		chip.classList.remove("is-drop-ok", "is-drop-partial", "is-merge-ok");
		host.stopDropStatusFollower(slot.id);
	};
	chip.addEventListener("dragover", (event) => {
		if (!host.getAllowDrag()) return;
		const meta = host.getDragMeta();
		const nativeFiles = Array.from(event.dataTransfer?.files ?? []).map((file): EngineAttachmentItem => ({
			name: file.name,
			path: file.name,
			source: "local",
			file,
		}));
		const transferItems = parseAttachmentTransfer(event.dataTransfer);
		const files = meta && !meta.consumed
			? meta.files
			: meta?.consumed ? nativeFiles : transferItems.length > 0 ? transferItems : nativeFiles;
		if (files.length === 0) return;
		event.preventDefault();
		event.stopPropagation();
		event.dataTransfer!.dropEffect = "copy";
		const state = dropMatchStatePure(files, (name) => ruleAccepts(slot.rule, name));
		host.showDropStatus(slot, state);
		if (dropOkTimer !== null) window.clearTimeout(dropOkTimer);
		chip.classList.remove("is-drop-ok", "is-drop-partial");
		if (state === "match") chip.classList.add("is-drop-ok");
		if (state === "partial") chip.classList.add("is-drop-partial");
	});
	chip.addEventListener("dragleave", (event) => {
		if (chip.contains(event.relatedTarget as Node)) return;
		dropOkTimer = window.setTimeout(clearDropHint, 80);
	});
	chip.addEventListener("drop", (event) => {
		const meta = host.getDragMeta();
		event.preventDefault();
		event.stopPropagation();
		clearDropHint();
		if (!host.getAllowDrag() || meta?.consumed) return;
		const osFiles = Array.from(event.dataTransfer?.files ?? []);
		if (osFiles.length > 0) {
			host.bindLocalFiles(slot, osFiles);
			return;
		}
		if (meta && !meta.consumed) {
			host.bindAttachmentFiles(slot, meta.files);
			meta.consumed = true;
			return;
		}
		const transferItems = parseAttachmentTransfer(event.dataTransfer);
		if (transferItems.length > 0) {
			host.bindAttachmentFiles(slot, transferItems);
		}
	});
	return chip;
}
