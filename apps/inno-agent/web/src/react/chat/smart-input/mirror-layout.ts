import { repositionHitElements, syncHitChipSelection } from "./hit-layer.js";
import {
	buildMirrorHtml,
	captureMirrorTail,
	paintSelectionRects,
	selectionBoundsOf,
	sameKeywordAndSlotRanges,
} from "./token-dom.js";
import type { TokRect } from "./token-atomicity.js";
import type { KwRange } from "./rules.js";
import type { Slot } from "./types.js";

type RenderedSlotRange = { start: number; end: number; slotId: number };
type SelectionBounds = { start: number; end: number } | null;

export interface MirrorLayoutOptions {
	textarea: HTMLTextAreaElement;
	mirror: HTMLElement;
	hitLayer: HTMLElement;
	isDetached: () => boolean;
	getSlots: () => Slot[];
}

export class MirrorLayoutController {
	private readonly ta: HTMLTextAreaElement;
	private readonly mirror: HTMLElement;
	private readonly hit: HTMLElement;
	private readonly isDetached: () => boolean;
	private readonly getSlots: () => Slot[];
	private lastLayerWidth: number | null = null;
	private lastScrollbarGutter: number | null = null;
	private lastScrollTop: number | null = null;
	private lastSelection: SelectionBounds | undefined;
	private plainTextNode: Text | null = null;
	private mirrorIsPlainText = false;
	private mirrorTail: { node: Text; prefix: string; rangeEnd: number } | null = null;
	private lastMirrorHtml: string | null = null;
	private selectionRenderScheduled = false;

	constructor(options: MirrorLayoutOptions) {
		this.ta = options.textarea;
		this.mirror = options.mirror;
		this.hit = options.hitLayer;
		this.isDetached = options.isDetached;
		this.getSlots = options.getSlots;
	}

	getLayerWidth(): number | null {
		return this.lastLayerWidth;
	}

	selectionBounds(value: string): SelectionBounds {
		return selectionBoundsOf(this.ta, value);
	}

	private applyScrollOffset(): boolean {
		const layerWidth = this.ta.clientWidth;
		const scrollbarGutter = Math.max(0, this.ta.offsetWidth - this.ta.clientWidth);
		const scrollTop = this.ta.scrollTop;
		const layoutChanged = this.lastLayerWidth !== null && this.lastLayerWidth !== layerWidth;
		this.lastLayerWidth = layerWidth;
		if (this.lastScrollbarGutter !== scrollbarGutter) {
			this.lastScrollbarGutter = scrollbarGutter;
			const gutterPx = `${scrollbarGutter}px`;
			this.mirror.style.right = gutterPx;
			this.hit.style.right = gutterPx;
		}
		if (this.lastScrollTop !== scrollTop) {
			this.lastScrollTop = scrollTop;
			const transform = `translateY(${-scrollTop}px)`;
			this.mirror.style.transform = transform;
			this.hit.style.transform = transform;
		}
		return layoutChanged;
	}

	syncLayerLayout(
		renderedKeywords: KwRange[],
		renderedSlots: RenderedSlotRange[],
		setTokRects: (rects: TokRect[]) => void,
		renderHitLayer: (keywords: KwRange[], slots: RenderedSlotRange[]) => void,
	): void {
		if (!this.applyScrollOffset()) return;
		if (renderedKeywords.length === 0 && renderedSlots.length === 0) return;
		const updated = repositionHitElements(this.mirror, this.hit, renderedKeywords, renderedSlots);
		if (updated) setTokRects(updated);
		else renderHitLayer(renderedKeywords, renderedSlots);
	}

	restoreScrollTop(scrollTop: number, syncLayerLayout: () => void): void {
		const restore = () => {
			this.ta.scrollTop = scrollTop;
			syncLayerLayout();
		};
		restore();
		if (typeof window.requestAnimationFrame === "function") window.requestAnimationFrame(restore);
	}

	renderSelectionState(
		immediate: boolean,
		getRanges: () => { keywords: KwRange[]; slots: RenderedSlotRange[] },
	): void {
		// selectionchange fires on every collapsed caret move (arrow keys, click)
		// as well as while dragging a selection. Compare normalized non-empty
		// selection bounds (null when collapsed) so moving a caret without an
		// active selection skips rebuilding the mirror completely.
		const next = this.selectionBounds(this.ta.value);
		const sameSelection = (this.lastSelection === null && next === null)
			|| (this.lastSelection != null && next !== null
				&& this.lastSelection.start === next.start
				&& this.lastSelection.end === next.end);
		if (sameSelection) return;
		this.lastSelection = next;
		const render = () => {
			// A synchronous edit can replace the ranges before this frame runs.
			const { keywords, slots } = getRanges();
			this.renderMirror(this.ta.value, keywords, slots);
			syncHitChipSelection(this.hit, slots, this.selectionBounds(this.ta.value));
		};
		if (immediate) {
			this.selectionRenderScheduled = false;
			render();
			return;
		}
		if (this.selectionRenderScheduled) return;
		this.selectionRenderScheduled = true;
		const run = (): void => {
			this.selectionRenderScheduled = false;
			if (this.isDetached()) return;
			render();
		};
		if (typeof window.requestAnimationFrame === "function") window.requestAnimationFrame(run);
		else run();
	}

	renderMirror(value: string, keywords: KwRange[], slots: RenderedSlotRange[]): void {
		const selection = this.selectionBounds(value);
		this.lastSelection = selection;
		if (keywords.length === 0 && slots.length === 0 && selection === null) {
			const nextText = `${value}\n`;
			if (!this.mirrorIsPlainText || !this.plainTextNode || this.plainTextNode.parentNode !== this.mirror) {
				this.mirror.classList.remove("has-selection-rects");
				this.plainTextNode = this.mirror.ownerDocument.createTextNode(nextText);
				this.mirror.replaceChildren(this.plainTextNode);
				this.mirrorIsPlainText = true;
				this.mirrorTail = null;
				this.lastMirrorHtml = null;
			} else if (this.plainTextNode.data !== nextText) {
				this.plainTextNode.data = nextText;
			}
			this.applyScrollOffset();
			return;
		}
		const html = buildMirrorHtml(value, keywords, slots, this.getSlots(), selection);
		if (this.mirrorIsPlainText || html !== this.lastMirrorHtml) {
			this.mirrorIsPlainText = false;
			this.plainTextNode = null;
			this.lastMirrorHtml = html;
			this.mirror.innerHTML = html;
			this.mirrorTail = captureMirrorTail(this.mirror, value, keywords, slots, selection);
			this.applyScrollOffset();
			paintSelectionRects(this.mirror);
			return;
		}
		this.applyScrollOffset();
	}

	tryTailFastPath(
		value: string,
		keywords: KwRange[],
		slots: RenderedSlotRange[],
		tailFastPath: boolean,
		removedAnySlot: boolean,
		renderedKeywords: KwRange[],
		renderedSlots: RenderedSlotRange[],
		allSlots: Slot[],
		setTokRects: (rects: TokRect[]) => void,
		renderHitLayer: (nextKeywords: KwRange[], nextSlots: RenderedSlotRange[]) => void,
	): boolean {
		const selection = this.selectionBounds(value);
		const tail = this.mirrorTail;
		if (
			!tailFastPath || removedAnySlot || selection !== null || (keywords.length === 0 && slots.length === 0)
			|| this.mirrorIsPlainText || !tail || tail.node.parentNode !== this.mirror
			|| !value.startsWith(tail.prefix)
			|| !sameKeywordAndSlotRanges(keywords, renderedKeywords, slots, renderedSlots)
			|| allSlots.some((slot) => slot._spawn)
		) return false;
		this.lastSelection = null;
		const nextTail = `${value.slice(tail.rangeEnd)}\n`;
		if (tail.node.data !== nextTail) {
			tail.node.data = nextTail;
			this.lastMirrorHtml = null;
		}
		if (this.applyScrollOffset()) {
			const updated = repositionHitElements(this.mirror, this.hit, keywords, slots);
			if (updated) setTokRects(updated);
			else renderHitLayer(keywords, slots);
		}
		return true;
	}

	reset(): void {
		this.mirror.innerHTML = "";
		this.hit.innerHTML = "";
		this.plainTextNode = null;
		this.mirrorIsPlainText = false;
		this.mirrorTail = null;
		this.lastMirrorHtml = null;
		this.lastSelection = undefined;
		this.lastLayerWidth = null;
		this.lastScrollbarGutter = null;
		this.lastScrollTop = null;
		this.selectionRenderScheduled = false;
	}
}
