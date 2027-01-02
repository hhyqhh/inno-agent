import type { SmartInputRule } from "../../../types/settings.js";
import type { AttachmentBinding, AttachmentRef } from "../../../types/chat.js";
import type { SlashCommandItem } from "../../../api/commands.js";
import { activeRules, nameMatchesRule } from "./kinds.js";
import {
	analyzeKeywords,
	TOKEN_RE,
	tokenRegexFor,
	type KwRange,
} from "./rules.js";
import { SmartClipboardHandler } from "./clipboard-handler.js";
import { DragFollowerController } from "./drag-follower.js";
import {
	agentDisplayName,
	mcpDisplayName,
	reconcileHitLayer,
	sessionDisplayName,
	type HitLayerHost,
} from "./hit-layer.js";
import { BubblePointerReorderController } from "./pointer-reorder.js";
import { SlotBindingsController } from "./slot-bindings.js";
import { TokenAtomicityController, type TokRect } from "./token-atomicity.js";
import {
	computeTokenLayout,
	rebuildStaleSlotTokens,
	rebuildTokensInTextarea,
	repairBrokenTokensIn,
	tokenMetricKey,
} from "./token-dom.js";
import { SmartTooltipController } from "./tooltip-helper.js";
import type { EngineAttachmentItem, Slot } from "./types.js";
import { MirrorLayoutController } from "./mirror-layout.js";
import { SlotOperationsController } from "./slot-operations.js";

export type { EngineAttachmentItem, Slot };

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
	onOpenMcpPicker?: (keyword: KwRange, anchor: HTMLElement) => void;
	onAgentBubbleClick?: (slot: Slot, anchor: HTMLElement) => void;
	onMcpBubbleClick?: (slot: Slot, anchor: HTMLElement) => void;
	onBubbleContextMenu: (event: MouseEvent, slot: Slot, anchor: HTMLElement) => void;
	onBubbleClose?: (slot: Slot, anchor: HTMLElement) => void;
	/** Filled-chip hover — drives the 250ms hover-open of the status panel. */
	onChipHover?: (slot: Slot, anchor: HTMLElement, entering: boolean) => void;
	/** Suppress smart tooltips while a floating smart-input panel or menu is open. */
	isPanelOpen?: () => boolean;
	onUploadLimitExceeded?: (count: number) => void;
	onWorkspaceHighlight: (paths: string[] | null) => void;
}

interface EngineData {
	getSettings: () => { enabled: boolean; allowDrag: boolean; allowRightClick: boolean; allowAgentCommands: boolean; allowMcpKeywords?: boolean };
	getRules: () => SmartInputRule[];
	takeAttachment: (path: string) => EngineAttachmentItem | undefined;
	returnAttachment: (item: EngineAttachmentItem) => void;
}

interface EngineLabels {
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
	private lastTokenMetricKey: string | null = null;
	private lastSlotSnapshot: { slotCount: number; boundFileCount: number } | null = null;
	private lastEmittedValue: string | null = null;
	private syncFrame: number | null = null;
	private resizeFrame: number | null = null;
	private resizeDeferTimer: ReturnType<typeof setTimeout> | null = null;
	private resizeObserver: ResizeObserver | null = null;
	private composing = false;
	private detached = false;
	private readonly tooltip: SmartTooltipController;
	private readonly dragFollowerCtrl: DragFollowerController;
	private readonly pointerReorder: BubblePointerReorderController;
	private readonly clipboard: SmartClipboardHandler;
	private readonly atomicity: TokenAtomicityController;
	private readonly bindings: SlotBindingsController;
	private readonly mirrorLayout: MirrorLayoutController;
	private readonly slotOperations: SlotOperationsController;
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
		this.tooltip = new SmartTooltipController({
			shouldSuppress: () => this.opts.callbacks.isPanelOpen?.() === true,
		});
		this.dragFollowerCtrl = new DragFollowerController({
			getDragMeta: () => this.dragMeta,
			getLabels: () => this.opts.labels(),
			onFallbackCancel: () => this.cancelBubbleDrag(),
		});
		this.mirrorLayout = new MirrorLayoutController({
			textarea: this.ta,
			mirror: this.mirror,
			hitLayer: this.hit,
			isDetached: () => this.detached,
			getSlots: () => this.slots,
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
		this.slotOperations = new SlotOperationsController({
			textarea: this.ta,
			getSlots: () => this.slots,
			setSlots: (slots) => { this.slots = slots; },
			nextSlotId: () => this.nextSlotId++,
			getSettings: () => this.opts.data.getSettings(),
			buildToken: (slot) => this.buildToken(slot),
			returnFilesToAttachments: (slot) => this.bindings.returnFilesToAttachments(slot),
			restoreScrollTop: (scrollTop) => this.restoreScrollTop(scrollTop),
			sync: () => this.sync(),
		});
		this.pointerReorder = new BubblePointerReorderController({
			textarea: this.ta,
			mirror: this.mirror,
			hitLayer: this.hit,
			getSlots: () => this.slots,
			canMergeSlots: (source, target) => this.slotOperations.canMergeSlots(source, target),
			mergeSlots: (source, target) => this.slotOperations.mergeSlots(source, target),
			sync: () => this.sync(),
			syncLayerLayout: () => this.syncLayerLayout(),
			hideTooltip: () => this.tooltip.hide(true),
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
			getActiveRules: () => activeRules(this.opts.data.getRules()),
			getAllowAgentCommands: () => this.opts.data.getSettings().allowAgentCommands,
			getAllowMcpKeywords: () => this.opts.data.getSettings().allowMcpKeywords !== false,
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
		ta.addEventListener("compositionstart", this.handleCompositionStart);
		ta.addEventListener("compositionend", this.handleCompositionEnd);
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
		this.pointerReorder.attach();
		document.addEventListener("selectionchange", this.handleDocumentSelectionChange);
		window.addEventListener("resize", this.handleWindowResize);
		if (typeof ResizeObserver === "function") {
			this.resizeObserver = new ResizeObserver((entries) => {
				const width = entries[0]?.contentRect.width;
				if (width !== undefined && width === this.mirrorLayout.getLayerWidth()) return;
				this.scheduleLayoutReposition();
			});
			this.resizeObserver.observe(ta);
		}
		this.lastTokenMetricKey = tokenMetricKey(ta);
		// Recompute padding for slots whose rendered label changed while detached (e.g. locale switch).
		if (!this.composing && this.opts.data.getSettings().enabled) rebuildStaleSlotTokens(ta, this.slots, (s) => this.chipLabel(s), (s) => this.buildToken(s));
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
		if (this.syncFrame !== null) { cancelAnimationFrame(this.syncFrame); this.syncFrame = null; }
		if (this.resizeFrame !== null) { cancelAnimationFrame(this.resizeFrame); this.resizeFrame = null; }
		if (this.resizeDeferTimer !== null) { clearTimeout(this.resizeDeferTimer); this.resizeDeferTimer = null; }
	}

	private scheduleLayoutReposition(): void {
		if (this.detached || this.resizeFrame !== null) return;
		const run = () => { this.resizeFrame = null; if (!this.detached) this.syncLayerLayout(); };
		if (typeof requestAnimationFrame === "function") this.resizeFrame = requestAnimationFrame(run);
		else run();
	}

	private runResizeSync = (): void => {
		const nextKey = tokenMetricKey(this.ta);
		if (nextKey !== this.lastTokenMetricKey) {
			this.lastTokenMetricKey = nextKey;
			if (!this.composing) rebuildTokensInTextarea(this.ta, this.slots, (slot) => this.buildToken(slot));
			this.sync();
			return;
		}
		this.syncLayerLayout();
	};

	private handleWindowResize = (): void => {
		if (this.detached) return;
		this.scheduleLayoutReposition();
		if (this.resizeDeferTimer !== null) clearTimeout(this.resizeDeferTimer);
		this.resizeDeferTimer = setTimeout(() => { this.resizeDeferTimer = null; this.runResizeSync(); }, 150);
	};

	private scheduleFrameSync(): void {
		if (this.syncFrame !== null) return;
		if (typeof requestAnimationFrame !== "function") {
			this.sync();
			return;
		}
		this.syncFrame = requestAnimationFrame(() => {
			this.syncFrame = null;
			this.sync(true);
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
		document.body.classList.remove("inno-smart-dragging", "inno-smart-drag-consumed");
		this.pointerReorder.detach();
		this.tooltip.destroy();
		this.ta.removeEventListener("input", this.handleInput);
		this.ta.removeEventListener("compositionstart", this.handleCompositionStart);
		this.ta.removeEventListener("compositionend", this.handleCompositionEnd);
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
		window.removeEventListener("resize", this.handleWindowResize);
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		this.mirrorLayout.reset();
		this.lastTokenMetricKey = null;
		this.lastSlotSnapshot = null;
		this.lastEmittedValue = null;
		this.renderedKeywords = [];
		this.renderedSlots = [];
		this.opts.callbacks.onWorkspaceHighlight(null);
	}

	private emitSnapshot(): void {
		const slotCount = this.slots.length;
		const boundFileCount = this.slots.reduce((sum, slot) => sum + slot.files.length, 0);
		if (
			!this.lastSlotSnapshot
			|| this.lastSlotSnapshot.slotCount !== slotCount
			|| this.lastSlotSnapshot.boundFileCount !== boundFileCount
		) {
			this.lastSlotSnapshot = { slotCount, boundFileCount };
			this.opts.callbacks.onSlotsSnapshot({ slotCount, boundFileCount });
		}
		if (this.lastEmittedValue !== this.ta.value) {
			this.lastEmittedValue = this.ta.value;
			this.opts.callbacks.onChange();
		}
	}

	// ── input / IME ─────────────────────────────────────────────────────────

	private handleCompositionStart = (): void => {
		this.composing = true;
	};

	private handleCompositionEnd = (): void => {
		this.composing = false;
		if (this.detached) return;
		this.cancelPendingSync();
		this.sync();
	};

	/**
	 * Lightweight mirror-only update during IME composition: keep the visible
	 * mirror text in sync (preserving existing slot spans so PUA tokens never
	 * flash), while skipping keyword regex analysis, hit-layer DOM rebuilds,
	 * and React snapshot callbacks until compositionend commits the text.
	 */
	private syncComposing(): void {
		if (this.detached) return;
		const value = this.ta.value;
		if (this.slots.length === 0) {
			this.renderMirror(value, [], []);
			return;
		}
		const slotIds = new Set(this.slots.map((slot) => slot.id));
		const slotRanges: Array<{ start: number; end: number; slotId: number }> = [];
		TOKEN_RE.lastIndex = 0;
		let match: RegExpExecArray | null;
		while ((match = TOKEN_RE.exec(value))) {
			const slotId = match[1].codePointAt(0)! - 0xE000;
			if (slotIds.has(slotId)) {
				slotRanges.push({ start: match.index, end: match.index + match[0].length, slotId });
			}
		}
		this.renderMirror(value, [], slotRanges);
	}

	private handleInput = (event: Event): void => {
		this.cancelPendingSync();
		// IME composition: update only the mirror text immediately so composition
		// stays responsive without running keyword regexes, hit-layer rebuilds,
		// or React onChange callbacks on every pinyin keystroke.
		const inputEvent = event as InputEvent;
		if (this.composing || inputEvent.isComposing) {
			this.syncComposing();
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
		if (!this.composing) this.atomicity.snapCaretOut();
		this.renderSelectionState();
	};

	private renderSelectionState(immediate = false): void {
		this.mirrorLayout.renderSelectionState(immediate, () => ({
			keywords: this.renderedKeywords,
			slots: this.renderedSlots,
		}));
	}

	private syncLayerLayout(): void {
		this.mirrorLayout.syncLayerLayout(
			this.renderedKeywords,
			this.renderedSlots,
			(rects) => { this.tokRects = rects; },
			(keywords, slots) => this.renderHitLayer(keywords, slots),
		);
	}

	private restoreScrollTop(scrollTop: number): void {
		this.mirrorLayout.restoreScrollTop(scrollTop, () => this.syncLayerLayout());
	}

	// ── analyze + render ────────────────────────────────────────────────────

	private repairBrokenTokens(): string {
		return repairBrokenTokensIn(this.ta, this.slots);
	}

	sync = (tailFastPath = false): void => {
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
		let removedAnySlot = false;
		this.slots = this.slots.filter((slot) => {
			if (alive.has(slot.id)) return true;
			removedAnySlot = true;
			this.returnFilesToAttachments(slot);
			return false;
		});

		const settings = this.opts.data.getSettings();
		if (!settings.enabled) {
			this.renderedKeywords = [];
			this.renderedSlots = [];
			this.renderMirror(value, [], []);
			this.hit.innerHTML = "";
			this.emitSnapshot();
			return;
		}

		const { kws, slots } = analyzeKeywords(
			value,
			activeRules(this.opts.data.getRules()),
			alive,
			settings.allowAgentCommands ? ["技能", "skill"] : [],
			settings.allowMcpKeywords !== false ? ["mcp", "连接器"] : [],
		);
		if (this.mirrorLayout.tryTailFastPath(
			value,
			kws,
			slots,
			tailFastPath,
			removedAnySlot,
			this.renderedKeywords,
			this.renderedSlots,
			this.slots,
			(rects) => { this.tokRects = rects; },
			(keywords, nextSlots) => this.renderHitLayer(keywords, nextSlots),
		)) {
			this.emitSnapshot();
			return;
		}

		this.renderedKeywords = kws;
		this.renderedSlots = slots;
		this.renderMirror(value, kws, slots);
		this.renderHitLayer(kws, slots);
		this.emitSnapshot();
	};

	private renderMirror(value: string, kws: KwRange[], slots: Array<{ start: number; end: number; slotId: number }>): void {
		this.mirrorLayout.renderMirror(value, kws, slots);
	}

	private renderHitLayer(kws: KwRange[], slots: Array<{ start: number; end: number; slotId: number }>): void {
		this.tokRects = reconcileHitLayer(
			this.hitLayerHost(),
			kws,
			slots,
			this.slots,
			this.mirrorLayout.selectionBounds(this.ta.value),
		);
	}

	// ── token construction (DOM-probe measurement) ──────────────────────────

	private chipLabel(slot: Slot): string {
		if (slot.bubbleType === "agent") return agentDisplayName(slot, this.opts.agentCommandLabel);
		if (slot.bubbleType === "mcp") return mcpDisplayName(slot);
		return slot.bubbleType === "session" ? sessionDisplayName(slot) : slot.word;
	}

	private tokenLayout(slot: Slot): { token: string; width: number; chipText: string } {
		const chipText = this.chipLabel(slot);
		return { ...computeTokenLayout(this.hit, slot, chipText, BUBBLE_SEAM_PX), chipText };
	}

	buildToken(slot: Slot): { token: string; re: RegExp } {
		const layout = this.tokenLayout(slot);
		slot._w = layout.width;
		slot._chipText = layout.chipText;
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
			onOpenMcpPicker: this.opts.callbacks.onOpenMcpPicker,
			onOpenFillMenu: this.opts.callbacks.onOpenFillMenu,
			onOpenStatusPanel: this.opts.callbacks.onOpenStatusPanel,
			onAgentBubbleClick: this.opts.callbacks.onAgentBubbleClick,
			onMcpBubbleClick: this.opts.callbacks.onMcpBubbleClick,
			onBubbleContextMenu: this.opts.callbacks.onBubbleContextMenu,
			onBubbleClose: this.opts.callbacks.onBubbleClose,
			onChipHover: this.opts.callbacks.onChipHover,
		};
	}

	stopDwellFollower(): void {
		this.dragFollowerCtrl.stopDwellFollower();
	}

	/** Hide any active or pending smart-input tooltip (e.g. when a floating panel opens). */
	hideTooltip(immediate = true): void {
		this.tooltip.hide(immediate);
	}

	trackDragPosition(x: number, y: number): void {
		this.dragFollowerCtrl.trackDragPosition(x, y);
	}

	/**
	 * Resolve the keyword used by the attachment-row context menu. Preset
	 * rules are more specific than a user rule that accepts every format, so
	 * they must win even when the user rule appears first in the settings list.
	 */
	private ruleForAttachment(name: string): SmartInputRule | undefined {
		const matches = activeRules(this.opts.data.getRules()).filter((rule) => nameMatchesRule(name, rule));
		return matches.find((rule) => rule.isPreset === true) ?? matches[0];
	}

	// ── slot operations ─────────────────────────────────────────────────────

	/** Insert a referenced-conversation smart bubble at `[start, end)`. */
	insertSessionAsBubble(
		session: { id: string; name: string },
		word: string,
		start = this.ta.selectionStart ?? this.ta.value.length,
		end = this.ta.selectionEnd ?? start,
	): Slot | null {
		return this.slotOperations.insertSessionAsBubble(session, word, start, end);
	}

	convertAgentKeywordToBubble(kw: KwRange, command: SlashCommandItem | string): Slot | null {
		return this.slotOperations.convertAgentKeywordToBubble(kw, command);
	}

	insertAgentCommandAsBubble(command: SlashCommandItem | string, start = 0, end = this.ta.value.length): Slot | null {
		return this.slotOperations.insertAgentCommandAsBubble(command, start, end);
	}

	replaceAgentBubbleCommand(slotOrId: Slot | number, command: SlashCommandItem | string): Slot | null {
		return this.slotOperations.replaceAgentBubbleCommand(slotOrId, command);
	}

	toBubble(kw: KwRange): Slot | null {
		return this.slotOperations.toBubble(kw);
	}

	removeSlot(slot: Slot): void {
		this.slotOperations.removeSlot(slot);
	}

	mergeSlots(source: Slot, target: Slot): boolean {
		return this.slotOperations.mergeSlots(source, target);
	}

	insertMcpAsBubble(serverName: string, word: string, start?: number, end?: number): Slot | null { const s = this.opts.data.getSettings(); return this.bindings.insertMcpAsBubble(serverName, word, start, end, s.enabled && s.allowMcpKeywords !== false); }
	convertMcpKeywordToBubble(kw: KwRange, serverName: string, word: string): Slot | null { const s = this.opts.data.getSettings(); return this.bindings.convertMcpKeywordToBubble(kw, serverName, word, s.enabled && s.allowMcpKeywords !== false); }
	replaceMcpBubbleServer(slotOrId: Slot | number, serverName: string, word: string): Slot | null { const s = this.opts.data.getSettings(); return this.bindings.replaceMcpBubbleServer(slotOrId, serverName, word, s.enabled && s.allowMcpKeywords !== false); }
	private returnFilesToAttachments(slot: Slot): void { this.bindings.returnFilesToAttachments(slot); }
	unbindAll(slot: Slot): void { this.bindings.unbindAll(slot); }
	bindFileToSlot(slot: Slot, item: EngineAttachmentItem): void { this.bindings.bindFileToSlot(slot, item); }
	bindWorkspaceFile(slot: Slot, path: string): void { this.bindings.bindWorkspaceFile(slot, path); }
	bindLocalFiles(slot: Slot, files: File[]): void { this.bindings.bindLocalFiles(slot, files); }
	private bindAttachmentFiles(slot: Slot, items: EngineAttachmentItem[]): { accepted: number; rejected: number } { return this.bindings.bindAttachmentFiles(slot, items); }
	removeBinding(slot: Slot, uid: number): void { this.bindings.removeBinding(slot, uid); }
	insertAttachmentAsBubble(item: EngineAttachmentItem): void { this.bindings.insertAttachmentAsBubble(item); }
	restoreBindings(bindings: AttachmentBinding[], options?: Parameters<SlotBindingsController["restoreBindings"]>[1]): AttachmentRef[] { return this.bindings.restoreBindings(bindings, options); }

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
		const slotById = new Map(this.slots.map((entry) => [entry.id, entry]));
		for (const chip of Array.from(this.hit.querySelectorAll<HTMLElement>(".inno-smart-chip"))) {
			const slot = slotById.get(Number(chip.dataset.slotId));
			// Agent bubbles are command selectors, not file-drop targets. Their
			// synthetic all-format rule would otherwise make them look like a
			// matching file bubble and trigger the drag breathing animation.
			if ((slot?.bubbleType ?? "file") === "file" && slot && files.some((file) => nameMatchesRule(file.name, slot.rule))) {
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
