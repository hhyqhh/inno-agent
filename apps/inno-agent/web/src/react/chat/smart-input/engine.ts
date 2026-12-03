import type { SmartInputRule } from "../../../types/settings.js";
import type { AttachmentBinding, AttachmentRef } from "../../../types/chat.js";
import type { SlashCommandItem } from "../../../api/commands.js";
import { activeRules, nameMatchesRule, sameRuleFormat } from "./kinds.js";
import {
	analyzeKeywords,
	agentRule,
	normalizeAgentCommand,
	sessionRule,
	TOKEN_RE,
	tokenRegexFor,
	type KwRange,
} from "./rules.js";
import { SmartClipboardHandler } from "./clipboard-handler.js";
import { DragFollowerController } from "./drag-follower.js";
import {
	agentDisplayName,
	buildKwHitButton,
	buildSlotChipElement,
	sessionDisplayName,
	type HitLayerHost,
} from "./hit-layer.js";
import { BubblePointerReorderController } from "./pointer-reorder.js";
import { SlotBindingsController } from "./slot-bindings.js";
import { TokenAtomicityController, type TokRect } from "./token-atomicity.js";
import {
	buildMirrorHtml,
	computeTokenLayout,
	paintSelectionRects,
	repairBrokenTokensIn,
	selectionBoundsOf,
} from "./token-dom.js";
import { SmartTooltipController } from "./tooltip-helper.js";
import type { BoundFile, EngineAttachmentItem, Slot } from "./types.js";

export type { BoundFile, EngineAttachmentItem, Slot };

/**
 * SmartInputEngine — imperative port of the v76 prototype's three-layer
 * composer (mirror / textarea / hit layer). React owns the layer elements;
 * this class owns tokens, slots, rendering and the atomic-caret behavior.
 *
 * Layers:
 *   mirror  (bottom) — renders the visible text + red keyword underlines and
 *                      transparent token spans that size the in-text bubbles
 *   textarea (mid)   — transparent text, visible caret; the single source of
 *                      truth for the value
 *   hit     (top)    — absolutely positioned keyword hit-zones and bubble
 *                      chips; bubbles stay aligned to their inline token in
 *                      the mirror and can be reordered within the text flow
 */

export interface EngineSnapshot {
	slotCount: number;
	boundFileCount: number;
}

export interface EngineCallbacks {
	onChange: () => void;
	onSlotsSnapshot: (snapshot: EngineSnapshot) => void;
	onOpenStatusPanel: (slot: Slot, anchor: HTMLElement) => void;
	onOpenFillMenu: (slot: Slot, anchor: HTMLElement) => void;
	onOpenAgentPicker?: (keyword: KwRange, anchor: HTMLElement) => void;
	onAgentBubbleClick?: (slot: Slot, anchor: HTMLElement) => void;
	onBubbleContextMenu: (event: MouseEvent, slot: Slot, anchor: HTMLElement) => void;
	onBubbleClose?: (slot: Slot, anchor: HTMLElement) => void;
	/** Filled-chip hover — drives the 250ms hover-open of the status panel. */
	onChipHover?: (slot: Slot, anchor: HTMLElement, entering: boolean) => void;
	onUploadLimitExceeded?: (count: number) => void;
	onWorkspaceHighlight: (paths: string[] | null) => void;
}

export interface EngineData {
	getSettings: () => { enabled: boolean; allowDrag: boolean; allowRightClick: boolean; allowAgentCommands: boolean };
	getRules: () => SmartInputRule[];
	takeAttachment: (path: string) => EngineAttachmentItem | undefined;
	returnAttachment: (item: EngineAttachmentItem) => void;
}

export interface EngineLabels {
	[key: string]: string;
}

export interface SmartInputEngineOptions {
	textarea: HTMLTextAreaElement;
	mirror: HTMLElement;
	hitLayer: HTMLElement;
	labels: () => EngineLabels;
	/** Localized human-readable label for a command bubble. */
	agentCommandLabel?: (command: string) => string;
	data: EngineData;
	callbacks: EngineCallbacks;
}

const BUBBLE_SEAM_PX = 3;

export class SmartInputEngine {
	private readonly ta: HTMLTextAreaElement;
	private readonly mirror: HTMLElement;
	private readonly hit: HTMLElement;
	private readonly opts: SmartInputEngineOptions;

	slots: Slot[] = [];
	private nextSlotId = 1;
	private nextFileId = 1;
	private tokRects: TokRect[] = [];
	private renderedKeywords: KwRange[] = [];
	private renderedSlots: Array<{ start: number; end: number; slotId: number }> = [];
	private lastLayerWidth: number | null = null;
	private lastSelection: { start: number; end: number } | null = null;
	private selectionRenderScheduled = false;
	private syncFrame: number | null = null;
	private detached = false;
	private readonly tooltip = new SmartTooltipController();
	private readonly dragFollowerCtrl: DragFollowerController;
	private readonly pointerReorder: BubblePointerReorderController;
	private readonly clipboard: SmartClipboardHandler;
	private readonly atomicity: TokenAtomicityController;
	private readonly bindings: SlotBindingsController;
	/** Set while an in-page file drag is live (workspace handle / attachment chip). */
	dragMeta: {
		raw: string;
		files: EngineAttachmentItem[];
		consumed?: boolean;
	} | null = null;

	constructor(options: SmartInputEngineOptions) {
		this.opts = options;
		this.ta = options.textarea;
		this.mirror = options.mirror;
		this.hit = options.hitLayer;
		this.dragFollowerCtrl = new DragFollowerController({
			getDragMeta: () => this.dragMeta,
			getLabels: () => this.opts.labels(),
			onFallbackCancel: () => this.cancelBubbleDrag(),
		});
		this.pointerReorder = new BubblePointerReorderController({
			textarea: this.ta,
			mirror: this.mirror,
			hitLayer: this.hit,
			getSlots: () => this.slots,
			canMergeSlots: (source, target) => this.canMergeSlots(source, target),
			mergeSlots: (source, target) => this.mergeSlots(source, target),
			sync: () => this.sync(),
			syncLayerLayout: () => this.syncLayerLayout(),
		});
		this.bindings = new SlotBindingsController({
			textarea: this.ta,
			hitLayer: this.hit,
			getSlots: () => this.slots,
			setSlots: (slots) => { this.slots = slots; },
			nextSlotId: () => this.nextSlotId++,
			nextFileId: () => this.nextFileId++,
			getRules: () => this.opts.data.getRules(),
			ruleForAttachment: (name) => this.ruleForAttachment(name),
			takeAttachment: (path) => this.opts.data.takeAttachment(path),
			returnAttachment: (item) => this.opts.data.returnAttachment(item),
			buildToken: (slot) => this.buildToken(slot),
			restoreAllTokens: () => this.restoreAllTokens(),
			onUploadLimitExceeded: this.opts.callbacks.onUploadLimitExceeded,
			onPanelRefresh: () => this.opts.callbacks.onChange(),
			sync: () => this.sync(),
		});
		this.atomicity = new TokenAtomicityController({
			textarea: this.ta,
			mirror: this.mirror,
			seamPx: BUBBLE_SEAM_PX,
			getSlots: () => this.slots,
			setSlots: (slots) => { this.slots = slots; },
			getTokRects: () => this.tokRects,
			returnFilesToAttachments: (slot) => this.bindings.returnFilesToAttachments(slot),
			removeSlotById: (id) => this.removeSlotById(id),
			sync: () => this.sync(),
		});
		this.clipboard = new SmartClipboardHandler({
			textarea: this.ta,
			getSlots: () => this.slots,
			setSlots: (slots) => { this.slots = slots; },
			nextSlotId: () => this.nextSlotId++,
			nextFileId: () => this.nextFileId++,
			getActiveRules: () => this.activeRules(),
			getAllowAgentCommands: () => this.opts.data.getSettings().allowAgentCommands,
			buildToken: (slot) => this.buildToken(slot),
			returnFilesToAttachments: (slot) => this.bindings.returnFilesToAttachments(slot),
			deleteTokenSelection: (start, end, touched) => this.atomicity.deleteTokenSelection(start, end, touched),
			sync: () => this.sync(),
		});
	}

	// ── lifecycle ───────────────────────────────────────────────────────────

	attach(): void {
		const ta = this.ta;
		ta.addEventListener("input", this.handleInput);
		ta.addEventListener("beforeinput", this.atomicity.handleBeforeInput);
		ta.addEventListener("copy", this.clipboard.handleCopy);
		ta.addEventListener("cut", this.clipboard.handleCut);
		ta.addEventListener("paste", this.clipboard.handlePaste);
		ta.addEventListener("keydown", this.atomicity.handleKeyDown);
		ta.addEventListener("click", this.atomicity.snapCaretOut);
		ta.addEventListener("select", this.atomicity.snapCaretOut);
		ta.addEventListener("select", this.handleSelectionChange);
		ta.addEventListener("mousedown", this.atomicity.handleMouseDown);
		ta.addEventListener("scroll", this.handleScroll);
		document.addEventListener("selectionchange", this.handleDocumentSelectionChange);
		window.addEventListener("resize", this.sync);
		this.sync();
	}

	/**
	 * Flush a pending mirror update immediately after a paste or a programmatic
	 * textarea edit. The visible textarea is transparent while smart input is
	 * enabled, so waiting for a scheduled mirror update would briefly expose an
	 * empty mirror during rapid paste operations.
	 */
	syncNow(): void {
		if (this.detached) return;
		this.cancelPendingSync();
		this.sync();
	}

	/**
	 * Reapply layer geometry after the composer changes the textarea's overflow
	 * mode. A native scrollbar reduces the textarea's usable line width without
	 * changing the smart-input wrapper's width, so the mirror and hit layer must
	 * reserve the same gutter before they measure or paint another line.
	 */
	syncLayout(): void {
		if (this.detached) return;
		this.syncLayerLayout();
	}

	private cancelPendingSync(): void {
		if (this.syncFrame !== null) {
			cancelAnimationFrame(this.syncFrame);
			this.syncFrame = null;
		}
	}

	private scheduleFrameSync(): void {
		if (this.syncFrame !== null) return;
		if (typeof requestAnimationFrame !== "function") {
			this.sync();
			return;
		}
		this.syncFrame = requestAnimationFrame(() => {
			this.syncFrame = null;
			this.sync();
		});
	}

	/**
	 * Rehydrate slots when the composer DOM remounts (welcome ↔ conversation
	 * switch). Tokens in the surviving draft value keep their PUA slot ids, so
	 * the new engine instance adopts the old slot list as-is.
	 */
	adoptSlots(slots: Slot[]): void {
		this.slots = slots;
		this.nextSlotId = slots.reduce((max, slot) => Math.max(max, slot.id + 1), 1);
		this.nextFileId = slots.reduce(
			(max, slot) => slot.files.reduce((inner, file) => Math.max(inner, file.uid + 1), max),
			1,
		);
	}

	detach(): void {
		this.detached = true;
		this.teardown();
		// Settings only affect future input: restore any in-draft bubbles back
		// to their plain words so no PUA glyphs leak into the raw value. Bound
		// files leave the disabled bubble and return to the attachment row.
		this.restoreAllTokens();
		for (const slot of this.slots) this.returnFilesToAttachments(slot);
		this.slots = [];
		this.opts.callbacks.onWorkspaceHighlight(null);
		this.emitSnapshot();
	}

	/**
	 * Tear down for a composer DOM remount (welcome ↔ conversation switch):
	 * listeners and layers go away, but the draft value and slot list survive
	 * so the next engine instance picks up exactly where this one left off.
	 */
	detachForRemount(): void {
		this.detached = true;
		this.teardown();
	}

	private teardown(): void {
		this.cancelPendingSync();
		this.dragFollowerCtrl.stopDwellFollower();
		this.dragFollowerCtrl.stopDropStatusFollower();
		this.pointerReorder.cancel();
		this.tooltip.destroy();
		this.ta.removeEventListener("input", this.handleInput);
		this.ta.removeEventListener("beforeinput", this.atomicity.handleBeforeInput);
		this.ta.removeEventListener("copy", this.clipboard.handleCopy);
		this.ta.removeEventListener("cut", this.clipboard.handleCut);
		this.ta.removeEventListener("paste", this.clipboard.handlePaste);
		this.ta.removeEventListener("keydown", this.atomicity.handleKeyDown);
		this.ta.removeEventListener("click", this.atomicity.snapCaretOut);
		this.ta.removeEventListener("select", this.atomicity.snapCaretOut);
		this.ta.removeEventListener("select", this.handleSelectionChange);
		this.ta.removeEventListener("mousedown", this.atomicity.handleMouseDown);
		this.ta.removeEventListener("scroll", this.handleScroll);
		document.removeEventListener("selectionchange", this.handleDocumentSelectionChange);
		window.removeEventListener("resize", this.sync);
		this.mirror.innerHTML = "";
		this.hit.innerHTML = "";
		this.renderedKeywords = [];
		this.renderedSlots = [];
		this.opts.callbacks.onWorkspaceHighlight(null);
	}

	private emitSnapshot(): void {
		this.opts.callbacks.onSlotsSnapshot({
			slotCount: this.slots.length,
			boundFileCount: this.slots.reduce((sum, slot) => sum + slot.files.length, 0),
		});
		this.opts.callbacks.onChange();
	}

	// ── input / IME ─────────────────────────────────────────────────────────

	private handleInput = (event: Event): void => {
		this.cancelPendingSync();
		// IME composition: sync the mirror immediately so composition text
		// renders through the mirror and tokens never flash as raw glyphs.
		const inputEvent = event as InputEvent;
		if (inputEvent.isComposing) {
			this.sync();
			return;
		}
		// Pasting can fire repeatedly before the typing debounce expires. Flush
		// these edits synchronously so the transparent textarea never shows a
		// stale/empty mirror between two paste events.
		if (inputEvent.inputType === "insertFromPaste" || inputEvent.inputType === "insertFromDrop") {
			this.sync();
			return;
		}
		// Regular typing and deletion both sync once per animation frame. This
		// keeps fast English input visible without rebuilding the mirror for every
		// native event in a key-repeat burst.
		this.scheduleFrameSync();
	};

	private handleScroll = (): void => {
		this.tooltip.hide();
		this.syncLayerLayout();
	};

	/**
	 * The textarea is transparent while smart input is enabled. Its native
	 * selection therefore cannot paint the text the user actually sees: that
	 * text lives in the mirror below it. Repaint the mirror whenever the native
	 * selection changes so mouse selection and Ctrl/Cmd+A look identical to a
	 * normal textarea.
	 */
	private handleSelectionChange = (): void => {
		if (this.detached) return;
		this.renderSelectionState(true);
	};

	private handleDocumentSelectionChange = (): void => {
		if (this.detached || document.activeElement !== this.ta) return;
		this.renderSelectionState();
	};

	private renderSelectionState(immediate = false): void {
		// selectionchange fires dozens of times per second while dragging a
		// mouse selection; coalesce into one rebuild per frame and skip when
		// the selection did not actually move.
		const start = this.ta.selectionStart ?? 0;
		const end = this.ta.selectionEnd ?? start;
		if (this.lastSelection && start === this.lastSelection.start && end === this.lastSelection.end) return;
		this.lastSelection = { start, end };
		if (immediate) {
			this.selectionRenderScheduled = false;
			this.renderMirror(this.ta.value, this.renderedKeywords, this.renderedSlots);
			this.syncChipSelection();
			return;
		}
		if (this.selectionRenderScheduled) return;
		this.selectionRenderScheduled = true;
		const run = (): void => {
			this.selectionRenderScheduled = false;
			if (this.detached) return;
			this.renderMirror(this.ta.value, this.renderedKeywords, this.renderedSlots);
			this.syncChipSelection();
		};
		if (typeof window.requestAnimationFrame === "function") window.requestAnimationFrame(run);
		else run();
	}

	private applyScrollOffset(): boolean {
		const layerWidth = this.ta.clientWidth;
		const scrollbarGutter = Math.max(0, this.ta.offsetWidth - this.ta.clientWidth);
		const layoutChanged = this.lastLayerWidth !== null && this.lastLayerWidth !== layerWidth;
		this.lastLayerWidth = layerWidth;
		const transform = `translateY(${-this.ta.scrollTop}px)`;
		// The mirror and the hit layer share the same coordinate system. Moving
		// only the mirror makes text scroll while bubbles stay pinned to the old
		// line; keep both layers on the same scroll offset.
		// When the textarea reaches its maximum height, its native vertical
		// scrollbar takes horizontal space from text wrapping. The absolutely
		// positioned layers do not have that scrollbar, so reserve the measured
		// gutter on both layers to keep their line breaks and caret coordinates
		// identical to the textarea's.
		this.mirror.style.right = `${scrollbarGutter}px`;
		this.hit.style.right = `${scrollbarGutter}px`;
		this.mirror.style.transform = transform;
		this.hit.style.transform = transform;
		return layoutChanged;
	}

	private syncLayerLayout(): void {
		if (!this.applyScrollOffset()) return;
		if (this.renderedKeywords.length === 0 && this.renderedSlots.length === 0) return;
		this.renderHitLayer(this.renderedKeywords, this.renderedSlots);
	}

	private restoreScrollTop(scrollTop: number): void {
		const restore = () => {
			this.ta.scrollTop = scrollTop;
			this.syncLayerLayout();
		};
		restore();
		// Focusing and restoring the caret can trigger a browser-native scroll on
		// the next frame. Restore once more after that happens so converting an
		// earlier keyword does not jump a long draft to its last line.
		if (typeof window.requestAnimationFrame === "function") window.requestAnimationFrame(restore);
	}

	// ── analyze + render ────────────────────────────────────────────────────

	private activeRules(): SmartInputRule[] {
		return activeRules(this.opts.data.getRules());
	}

	private agentKeywords(): string[] {
		return this.opts.data.getSettings().allowAgentCommands ? ["技能", "skill"] : [];
	}

	private repairBrokenTokens(): string {
		return repairBrokenTokensIn(this.ta, this.slots);
	}

	sync = (): void => {
		if (this.detached) return;
		const value = this.repairBrokenTokens();

		// Slots whose token vanished (edited away) die; their files flow back
		// to the attachment row.
		const alive = new Set<number>();
		TOKEN_RE.lastIndex = 0;
		let match: RegExpExecArray | null;
		while ((match = TOKEN_RE.exec(value))) {
			alive.add(match[1].codePointAt(0)! - 0xE000);
		}
		this.slots = this.slots.filter((slot) => {
			if (alive.has(slot.id)) return true;
			this.returnFilesToAttachments(slot);
			return false;
		});

		if (!this.opts.data.getSettings().enabled) {
			this.renderedKeywords = [];
			this.renderedSlots = [];
			this.renderMirror(value, [], []);
			this.hit.innerHTML = "";
			this.emitSnapshot();
			return;
		}

		const { kws, slots } = analyzeKeywords(value, this.activeRules(), alive, this.agentKeywords());
		this.renderedKeywords = kws;
		this.renderedSlots = slots;
		this.renderMirror(value, kws, slots);
		this.renderHitLayer(kws, slots);
		this.emitSnapshot();
	};

	private selectionBounds(value: string): { start: number; end: number } | null {
		return selectionBoundsOf(this.ta, value);
	}

	private selectionOverlaps(start: number, end: number): boolean {
		const selection = this.selectionBounds(this.ta.value);
		return selection !== null && selection.start < end && selection.end > start;
	}

	private renderMirror(value: string, kws: KwRange[], slots: Array<{ start: number; end: number; slotId: number }>): void {
		this.mirror.innerHTML = buildMirrorHtml(value, kws, slots, this.slots, this.selectionBounds(value));
		this.applyScrollOffset();
		paintSelectionRects(this.mirror);
	}

	private renderHitLayer(kws: KwRange[], slots: Array<{ start: number; end: number; slotId: number }>): void {
		this.tooltip.hide();
		this.hit.innerHTML = "";
		// A native text selection that partially crosses a keyword splits that
		// keyword into multiple `.inno-smart-kw` spans in the mirror. Group by
		// `[start, end)` instead of indexing positionally so later keywords never
		// shift onto the wrong span.
		const kwSpansByRange = new Map<string, HTMLElement[]>();
		for (const span of Array.from(this.mirror.querySelectorAll<HTMLElement>("span.inno-smart-kw"))) {
			const key = `${span.dataset.smartKwStart ?? ""}:${span.dataset.smartKwEnd ?? ""}`;
			const list = kwSpansByRange.get(key);
			if (list) list.push(span);
			else kwSpansByRange.set(key, [span]);
		}
		const slotSpanById = new Map<number, HTMLElement>();
		for (const span of Array.from(this.mirror.querySelectorAll<HTMLElement>("span.inno-smart-slot-tok"))) {
			slotSpanById.set(Number(span.dataset.slotId), span);
		}

		for (const kw of kws) {
			const spans = kwSpansByRange.get(`${kw.start}:${kw.end}`);
			if (spans && spans.length > 0) this.hit.appendChild(this.makeKwHit(spans, kw));
		}
		this.tokRects = [];
		for (const slotRange of slots) {
			const span = slotSpanById.get(slotRange.slotId);
			const slot = this.slots.find((entry) => entry.id === slotRange.slotId);
			if (!span || !slot) continue;
			this.hit.appendChild(this.makeSlotChip(span, slot, this.selectionOverlaps(slotRange.start, slotRange.end)));
			this.tokRects.push({
				start: slotRange.start,
				end: slotRange.end,
				x0: span.offsetLeft,
				x1: span.offsetLeft + span.getBoundingClientRect().width,
			});
		}
	}

	private syncChipSelection(): void {
		if (this.renderedSlots.length === 0) return;
		const ranges = new Map(this.renderedSlots.map((entry) => [entry.slotId, entry]));
		const selection = this.selectionBounds(this.ta.value);
		for (const chip of this.hit.querySelectorAll<HTMLElement>(".inno-smart-chip[data-slot-id]")) {
			const range = ranges.get(Number(chip.dataset.slotId));
			const selected = range && selection !== null && selection.start < range.end && selection.end > range.start;
			chip.classList.toggle("is-selected", Boolean(selected));
		}
	}

	// ── token construction (DOM-probe measurement) ──────────────────────────

	private tokenLayout(slot: Slot): { token: string; width: number } {
		const chipText = slot.bubbleType === "agent"
			? this.agentDisplayName(slot)
			: slot.bubbleType === "session"
				? this.sessionDisplayName(slot)
				: slot.word;
		return computeTokenLayout(this.hit, slot, chipText, BUBBLE_SEAM_PX);
	}

	buildToken(slot: Slot): { token: string; re: RegExp } {
		const layout = this.tokenLayout(slot);
		slot._w = layout.width;
		return { token: layout.token, re: tokenRegexFor(slot.id) };
	}

	private hitLayerHost(): HitLayerHost {
		return {
			textarea: this.ta,
			mirror: this.mirror,
			hitLayer: this.hit,
			tooltip: this.tooltip,
			isDetached: () => this.detached,
			getSlots: () => this.slots,
			getLabels: () => this.opts.labels(),
			getAllowDrag: () => this.opts.data.getSettings().allowDrag,
			getDragMeta: () => this.dragMeta,
			agentCommandLabel: this.opts.agentCommandLabel,
			toBubble: (kw) => this.toBubble(kw),
			removeSlot: (slot) => this.removeSlot(slot),
			bindAttachmentFiles: (slot, items) => this.bindAttachmentFiles(slot, items),
			bindLocalFiles: (slot, files) => this.bindLocalFiles(slot, files),
			startDwellFollower: (color) => this.dragFollowerCtrl.startDwellFollower(color),
			stopDwellFollower: () => this.dragFollowerCtrl.stopDwellFollower(),
			stopDropStatusFollower: (slotId) => this.dragFollowerCtrl.stopDropStatusFollower(slotId),
			showDropStatus: (target, state, override) => this.dragFollowerCtrl.showDropStatus(target, state, override),
			beginBubblePointerDrag: (slot, event) => this.pointerReorder.begin(slot, event),
			consumeSuppressedBubbleClick: (slotId, event) => this.pointerReorder.consumeSuppressedClick(slotId, event),
			onOpenAgentPicker: this.opts.callbacks.onOpenAgentPicker,
			onOpenFillMenu: this.opts.callbacks.onOpenFillMenu,
			onOpenStatusPanel: this.opts.callbacks.onOpenStatusPanel,
			onAgentBubbleClick: this.opts.callbacks.onAgentBubbleClick,
			onBubbleContextMenu: this.opts.callbacks.onBubbleContextMenu,
			onBubbleClose: this.opts.callbacks.onBubbleClose,
			onChipHover: this.opts.callbacks.onChipHover,
		};
	}

	private makeKwHit(spans: HTMLElement[], kw: KwRange): HTMLElement {
		return buildKwHitButton(this.hitLayerHost(), spans, kw);
	}

	stopDwellFollower(): void {
		this.dragFollowerCtrl.stopDwellFollower();
	}

	trackDragPosition(x: number, y: number): void {
		this.dragFollowerCtrl.trackDragPosition(x, y);
	}

	// ── slot chips ──────────────────────────────────────────────────────────

	private canMergeSlots(source: Slot, target: Slot): boolean {
		return source.id !== target.id
			&& (source.bubbleType ?? "file") === "file"
			&& (target.bubbleType ?? "file") === "file"
			&& sameRuleFormat(source.rule, target.rule);
	}

	private ruleAccepts(rule: SmartInputRule, name: string): boolean {
		return nameMatchesRule(name, rule);
	}

	/**
	 * Resolve the keyword used by the attachment-row context menu. Preset
	 * rules are more specific than a user rule that accepts every format, so
	 * they must win even when the user rule appears first in the settings list.
	 */
	private ruleForAttachment(name: string): SmartInputRule | undefined {
		const matches = this.activeRules().filter((rule) => this.ruleAccepts(rule, name));
		return matches.find((rule) => rule.isPreset === true) ?? matches[0];
	}

	private makeSlotChip(span: HTMLElement, slot: Slot, selected: boolean): HTMLElement {
		return buildSlotChipElement(this.hitLayerHost(), span, slot, selected);
	}

	// ── slot operations ─────────────────────────────────────────────────────

	private agentDisplayName(slot: Slot): string {
		return agentDisplayName(slot, this.opts.agentCommandLabel);
	}

	private sessionDisplayName(slot: Slot): string {
		return sessionDisplayName(slot);
	}

	/** Insert a referenced-conversation smart bubble at `[start, end)`. */
	insertSessionAsBubble(
		session: { id: string; name: string },
		word: string,
		start = this.ta.selectionStart ?? this.ta.value.length,
		end = this.ta.selectionEnd ?? start,
	): Slot | null {
		if (!this.opts.data.getSettings().enabled) return null;
		const trimmedWord = word.trim();
		if (!session.id || !session.name.trim() || !trimmedWord) return null;
		const value = this.ta.value;
		const boundedStart = Math.max(0, Math.min(value.length, start));
		const boundedEnd = Math.max(boundedStart, Math.min(value.length, end));
		const nextChar = value[boundedEnd];
		const suffixSpace = nextChar && /\s/.test(nextChar) ? "" : " ";
		const slot: Slot = {
			id: this.nextSlotId++,
			word: trimmedWord,
			rule: sessionRule(session.id, trimmedWord),
			files: [],
			bubbleType: "session",
			sessionRef: { id: session.id, name: session.name.trim() },
			_spawn: true,
			_agentSpacer: suffixSpace.length > 0,
		};
		this.slots.push(slot);
		const { token } = this.buildToken(slot);
		const inserted = token + suffixSpace;
		this.ta.value = value.slice(0, boundedStart) + inserted + value.slice(boundedEnd);
		const caret = boundedStart + inserted.length;
		this.ta.focus({ preventScroll: true });
		this.ta.setSelectionRange(caret, caret);
		this.sync();
		return slot;
	}

	private createAgentSlot(command: SlashCommandItem | string): Slot {
		const agentCommand = normalizeAgentCommand(command);
		return {
			id: this.nextSlotId++,
			word: `/${agentCommand}`,
			rule: agentRule(agentCommand),
			files: [],
			bubbleType: "agent",
			agentCommand,
			_spawn: true,
		};
	}

	/** Convert a `技能`/`skill` keyword after the user picks a live skill. */
	convertAgentKeywordToBubble(kw: KwRange, command: SlashCommandItem | string): Slot | null {
		if (kw.kind !== "agent" || !this.opts.data.getSettings().allowAgentCommands) return null;
		const previousScrollTop = this.ta.scrollTop;
		if (this.ta.value.slice(kw.start, kw.end) !== kw.word) return null;
		const slot = this.createAgentSlot(command);
		slot._agentSpacer = false;
		this.slots.push(slot);
		const { token } = this.buildToken(slot);
		this.ta.value = this.ta.value.slice(0, kw.start) + token + this.ta.value.slice(kw.end);
		this.ta.setSelectionRange(kw.start + token.length, kw.start + token.length);
		this.ta.focus({ preventScroll: true });
		this.sync();
		this.restoreScrollTop(previousScrollTop);
		return slot;
	}

	/** Replace the current slash-palette draft with one Agent command bubble. */
	insertAgentCommandAsBubble(command: SlashCommandItem | string, start = 0, end = this.ta.value.length): Slot | null {
		if (!this.opts.data.getSettings().enabled || !this.opts.data.getSettings().allowAgentCommands) return null;
		const value = this.ta.value;
		const boundedStart = Math.max(0, Math.min(value.length, start));
		const boundedEnd = Math.max(boundedStart, Math.min(value.length, end));
		const suffixSpace = boundedEnd === value.length && !value.endsWith(" ") ? " " : "";
		const slot = this.createAgentSlot(command);
		slot._agentSpacer = suffixSpace.length > 0;
		this.slots.push(slot);
		const { token } = this.buildToken(slot);
		const inserted = token + suffixSpace;
		this.ta.value = value.slice(0, boundedStart) + inserted + value.slice(boundedEnd);
		const caret = boundedStart + inserted.length;
		this.ta.focus({ preventScroll: true });
		this.ta.setSelectionRange(caret, caret);
		this.sync();
		return slot;
	}

	/** Replace an existing skill bubble while keeping its atomic slot identity. */
	replaceAgentBubbleCommand(slotOrId: Slot | number, command: SlashCommandItem | string): Slot | null {
		if (!this.opts.data.getSettings().enabled || !this.opts.data.getSettings().allowAgentCommands) return null;
		const slot = typeof slotOrId === "number"
			? this.slots.find((entry) => entry.id === slotOrId)
			: slotOrId;
		if (!slot || slot.bubbleType !== "agent") return null;
		const agentCommand = normalizeAgentCommand(command);
		if (!agentCommand) return null;
		const match = tokenRegexFor(slot.id).exec(this.ta.value);
		if (!match) return null;
		const start = match.index;
		const oldEnd = start + match[0].length;
		const value = this.ta.value;
		const selectionStart = this.ta.selectionStart ?? oldEnd;
		const selectionEnd = this.ta.selectionEnd ?? selectionStart;
		slot.agentCommand = agentCommand;
		slot.word = `/${agentCommand}`;
		slot.rule = agentRule(agentCommand);
		const { token } = this.buildToken(slot);
		this.ta.value = value.slice(0, start) + token + value.slice(oldEnd);
		const mapPosition = (position: number): number => {
			if (position <= start) return position;
			if (position >= oldEnd) return position - (oldEnd - start) + token.length;
			return start + token.length;
		};
		this.ta.focus({ preventScroll: true });
		this.ta.setSelectionRange(mapPosition(selectionStart), mapPosition(selectionEnd));
		this.sync();
		return slot;
	}

	toBubble(kw: KwRange): Slot | null {
		if (!this.opts.data.getSettings().enabled || kw.kind === "agent") return null;
		const previousScrollTop = this.ta.scrollTop;
		const slot: Slot = { id: this.nextSlotId++, word: kw.word, rule: kw.rule, files: [], _spawn: true };
		this.slots.push(slot);
		const { token } = this.buildToken(slot);
		this.ta.value = this.ta.value.slice(0, kw.start) + token + this.ta.value.slice(kw.end);
		this.ta.setSelectionRange(kw.start + token.length, kw.start + token.length);
		this.ta.focus({ preventScroll: true });
		this.sync();
		this.restoreScrollTop(previousScrollTop);
		return slot;
	}

	removeSlot(slot: Slot): void {
		const { re } = this.buildToken(slot);
		const value = this.ta.value;
		const match = re.exec(value);
		if (match) {
			const start = match.index;
			const end = start + match[0].length;
			// Agent command and session reference bubbles are disposable tokens.
			// Unlike file keyword bubbles, deleting one must not restore raw text.
			const isDisposable = slot.bubbleType === "agent" || slot.bubbleType === "session";
			const replacement = isDisposable ? "" : slot.word;
			const removalEnd = isDisposable && slot._agentSpacer && value[end] === " " ? end + 1 : end;
			const nextValue = value.slice(0, start) + replacement + value.slice(removalEnd);
			const mapPosition = (position: number): number => {
				if (position <= start) return position;
				if (position >= removalEnd) return position - (removalEnd - start) + replacement.length;
				return start + replacement.length;
			};
			const selectionStart = this.ta.selectionStart ?? removalEnd;
			const selectionEnd = this.ta.selectionEnd ?? selectionStart;
			this.ta.value = nextValue;
			this.ta.focus({ preventScroll: true });
			this.ta.setSelectionRange(mapPosition(selectionStart), mapPosition(selectionEnd));
		}
		this.returnFilesToAttachments(slot);
		this.slots = this.slots.filter((entry) => entry.id !== slot.id);
		this.ta.focus({ preventScroll: true });
		this.sync();
	}

	/**
	 * Fuse one bubble into another. The target keeps its position and keyword;
	 * all unique source files move with it, and the source token is removed from
	 * the draft. This is intentionally explicit (dragging onto a target), so
	 * merely typing two same-format keywords never changes the user's text.
	 */
	mergeSlots(source: Slot, target: Slot): boolean {
		if (!this.canMergeSlots(source, target)) return false;
		const sourceMatch = tokenRegexFor(source.id).exec(this.ta.value);
		const targetMatch = tokenRegexFor(target.id).exec(this.ta.value);
		if (!sourceMatch || !targetMatch) return false;

		const existing = new Set(target.files.map((file) => `${file.name}\u0000${file.path}`));
		for (const file of source.files) {
			const key = `${file.name}\u0000${file.path}`;
			if (!existing.has(key)) {
				target.files.push(file);
				existing.add(key);
			}
		}
		source.files = [];

		const start = sourceMatch.index;
		const end = start + sourceMatch[0].length;
		const value = this.ta.value;
		const selectionStart = this.ta.selectionStart ?? end;
		const selectionEnd = this.ta.selectionEnd ?? selectionStart;
		const mapPosition = (position: number): number => {
			if (position <= start) return position;
			if (position >= end) return position - (end - start);
			return start;
		};
		this.ta.value = value.slice(0, start) + value.slice(end);
		this.slots = this.slots.filter((slot) => slot.id !== source.id);
		this.ta.focus({ preventScroll: true });
		this.ta.setSelectionRange(
			Math.max(0, Math.min(this.ta.value.length, mapPosition(selectionStart))),
			Math.max(0, Math.min(this.ta.value.length, mapPosition(selectionEnd))),
		);
		this.sync();
		return true;
	}

	private returnFilesToAttachments(slot: Slot): void {
		this.bindings.returnFilesToAttachments(slot);
	}

	unbindAll(slot: Slot): void {
		this.bindings.unbindAll(slot);
	}

	/** Bind one file (workspace row item or staged OS file) to a slot. */
	bindFileToSlot(slot: Slot, item: EngineAttachmentItem): void {
		this.bindings.bindFileToSlot(slot, item);
	}

	/** Bind an existing workspace file by path (fill menu / linkage pick). */
	bindWorkspaceFile(slot: Slot, path: string): void {
		this.bindings.bindWorkspaceFile(slot, path);
	}

	/**
	 * Bind every file from one native drop. Files that do not match the bubble
	 * rule stay visible in the loose attachment row so a mixed-format drop never
	 * loses the rejected files.
	 */
	bindLocalFiles(slot: Slot, files: File[]): void {
		this.bindings.bindLocalFiles(slot, files);
	}

	private bindAttachmentFiles(slot: Slot, items: EngineAttachmentItem[]): { accepted: number; rejected: number } {
		return this.bindings.bindAttachmentFiles(slot, items);
	}

	removeBinding(slot: Slot, uid: number): void {
		this.bindings.removeBinding(slot, uid);
	}

	/**
	 * Insert an attachment as a pre-bound bubble at the caret. The bubble's
	 * word comes from a matching preset when one exists; otherwise it uses the
	 * first enabled user rule whose extensions accept the file.
	 */
	insertAttachmentAsBubble(item: EngineAttachmentItem): void {
		this.bindings.insertAttachmentAsBubble(item);
	}

	/**
	 * Rehydrate persisted file bindings after a user message enters edit mode.
	 */
	restoreBindings(bindings: AttachmentBinding[]): AttachmentRef[] {
		return this.bindings.restoreBindings(bindings);
	}

	removeSlotById(id: number): void {
		const slot = this.slots.find((entry) => entry.id === id);
		if (slot) this.removeSlot(slot);
	}

	cancelBubbleDrag(): void {
		this.dragMeta = null;
		this.dragFollowerCtrl.stopDwellFollower();
		this.dragFollowerCtrl.removeDragFollower();
		document.body.classList.remove("inno-smart-dragging", "inno-smart-drag-consumed");
		this.hit.querySelectorAll(".inno-smart-chip.is-drag-match, .inno-smart-chip.is-merge-ok").forEach((el) => el.classList.remove("is-drag-match", "is-merge-ok", "is-merge-above"));
	}

	markDragStart(items: EngineAttachmentItem | EngineAttachmentItem[], raw: string): void {
		const files = Array.isArray(items) ? items : [items];
		if (files.length === 0) return;
		this.dragFollowerCtrl.removeDragFollower();
		this.dragMeta = { raw, files };
		document.body.classList.remove("inno-smart-drag-consumed");
		document.body.classList.add("inno-smart-dragging");
		for (const chip of Array.from(this.hit.querySelectorAll<HTMLElement>(".inno-smart-chip"))) {
			const slot = this.slots.find((entry) => entry.id === Number(chip.dataset.slotId));
			// Agent bubbles are command selectors, not file-drop targets. Their
			// synthetic all-format rule would otherwise make them look like a
			// matching file bubble and trigger the drag breathing animation.
			if ((slot?.bubbleType ?? "file") === "file" && slot && files.some((file) => this.ruleAccepts(slot.rule, file.name))) {
				chip.classList.add("is-drag-match");
			}
		}
	}

	// ── outgoing pipeline ───────────────────────────────────────────────────

	buildOutgoing() {
		return this.bindings.buildOutgoing();
	}

	setUploadProgress(uid: number, pct: number): void {
		this.bindings.setUploadProgress(uid, pct);
	}

	completeUpload(uid: number, uploadedPath: string): void {
		this.bindings.completeUpload(uid, uploadedPath);
	}

	failUpload(uid: number): void {
		this.bindings.failUpload(uid);
	}

	retryUpload(uid: number): void {
		this.bindings.retryUpload(uid);
	}

	/**
	 * Post-send cleanup: sent content is gone; files that could not ship
	 * (failed/staged uploads) flow back to the attachment row so the user can
	 * retry them with the next message.
	 */
	postSendCleanup(): void {
		this.bindings.postSendCleanup();
	}

	restoreAllTokens(): void {
		let value = this.ta.value;
		for (const slot of this.slots) {
			value = value.replace(tokenRegexFor(slot.id), slot.word);
		}
		this.ta.value = value;
	}

	/** Final bindings after uploads resolved (call once per send). */
	finalizeBindings(
		ready: Array<{ word: string; wordIndex: number; files: Array<{ uid: number; name: string; path: string }> }>,
		uploaded: Array<{ word: string; wordIndex: number; uid: number; path: string }>,
	): AttachmentBinding[] {
		return this.bindings.finalizeBindings(ready, uploaded);
	}
}
