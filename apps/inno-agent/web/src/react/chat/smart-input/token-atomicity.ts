import { tokenRangesIn } from "./token-dom.js";
import type { Slot } from "./types.js";

export interface TokRect {
	start: number;
	end: number;
	x0: number;
	x1: number;
	y0: number;
	y1: number;
}

export interface TokenAtomicityHost {
	textarea: HTMLTextAreaElement;
	mirror: HTMLElement;
	seamPx: number;
	getSlots: () => Slot[];
	setSlots: (slots: Slot[]) => void;
	getTokRects: () => TokRect[];
	returnFilesToAttachments: (slot: Slot) => void;
	removeSlotById: (id: number) => void;
	sync: () => void;
}

/**
 * Enforces atomic `{PUA}\u00A0*` token behavior across keyboard navigation,
 * beforeinput/keydown deletions, caret snapping, and seam-click positioning.
 */
export class TokenAtomicityController {
	private readonly host: TokenAtomicityHost;
	private cachedValue: string | null = null;
	private cachedRanges: Array<[number, number, number]> = [];

	constructor(host: TokenAtomicityHost) {
		this.host = host;
	}

	private tokenRanges(): Array<[number, number, number]> {
		const value = this.host.textarea.value;
		if (value !== this.cachedValue) {
			this.cachedValue = value;
			this.cachedRanges = tokenRangesIn(value);
		}
		return this.cachedRanges;
	}

	deleteTokenSelection(selectionStart: number, selectionEnd: number, touched: Array<[number, number, number]>): void {
		const intervals = [
			[selectionStart, selectionEnd] as [number, number],
			...touched.map(([start, end]) => [start, end] as [number, number]),
		].sort((a, b) => a[0] - b[0]);
		const merged: Array<[number, number]> = [];
		for (const [start, end] of intervals) {
			const previous = merged[merged.length - 1];
			if (previous && start <= previous[1]) previous[1] = Math.max(previous[1], end);
			else merged.push([start, end]);
		}

		const ta = this.host.textarea;
		const value = ta.value;
		let nextValue = "";
		let cursor = 0;
		for (const [start, end] of merged) {
			nextValue += value.slice(cursor, start);
			cursor = end;
		}
		nextValue += value.slice(cursor);
		const removedIds = new Set(touched.map(([, , id]) => id));
		const slots = this.host.getSlots();
		for (const slot of slots) {
			if (removedIds.has(slot.id)) this.host.returnFilesToAttachments(slot);
		}
		this.host.setSlots(slots.filter((slot) => !removedIds.has(slot.id)));
		ta.value = nextValue;
		ta.focus({ preventScroll: true });
		const caret = merged[0]?.[0] ?? selectionStart;
		ta.setSelectionRange(Math.min(caret, nextValue.length), Math.min(caret, nextValue.length));
		this.host.sync();
	}

	handleBeforeInput = (event: InputEvent): void => {
		if (event.isComposing || !event.inputType.startsWith("delete")) return;
		const ta = this.host.textarea;
		const selectionStart = ta.selectionStart ?? 0;
		const selectionEnd = ta.selectionEnd ?? selectionStart;
		const touched = this.tokenRanges().filter(([start, end]) => {
			if (selectionStart !== selectionEnd) return selectionStart < end && selectionEnd > start;
			if (event.inputType.toLowerCase().includes("forward")) return selectionStart >= start && selectionStart < end;
			return selectionStart > start && selectionStart <= end;
		});
		if (touched.length === 0) return;

		event.preventDefault();
		if (selectionStart === selectionEnd && touched.length === 1) {
			this.host.removeSlotById(touched[0][2]);
			return;
		}
		this.deleteTokenSelection(selectionStart, selectionEnd, touched);
	};

	handleKeyDown = (event: KeyboardEvent): void => {
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		if (event.isComposing || event.keyCode === 229) return;
		const ta = this.host.textarea;
		const selectionStart = ta.selectionStart ?? 0;
		const selectionEnd = ta.selectionEnd ?? selectionStart;
		const ranges = this.tokenRanges();
		if (event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
			const collapsed = selectionStart === selectionEnd;
			const backward = collapsed ? event.key === "ArrowLeft" : ta.selectionDirection === "backward";
			const anchor = backward ? selectionEnd : selectionStart;
			const focus = backward ? selectionStart : selectionEnd;
			for (const [start, end] of ranges) {
				if (event.key === "ArrowLeft" && (focus === end || (focus > start && focus < end))) {
					event.preventDefault();
					const nextStart = Math.min(anchor, start);
					const nextEnd = Math.max(anchor, start);
					ta.setSelectionRange(nextStart, nextEnd, start < anchor ? "backward" : "forward");
					return;
				}
				if (event.key === "ArrowRight" && (focus === start || (focus > start && focus < end))) {
					event.preventDefault();
					const nextStart = Math.min(anchor, end);
					const nextEnd = Math.max(anchor, end);
					ta.setSelectionRange(nextStart, nextEnd, end < anchor ? "backward" : "forward");
					return;
				}
			}
			return;
		}
		if (selectionStart !== selectionEnd) {
			if (event.key === "Backspace" || event.key === "Delete") {
				const touched = ranges.filter(([start, end]) => selectionStart < end && selectionEnd > start);
				if (touched.length > 0) {
					event.preventDefault();
					this.deleteTokenSelection(selectionStart, selectionEnd, touched);
				}
			}
			return;
		}
		const pos = selectionStart;
		if (event.key === "ArrowLeft") {
			for (const [start, end] of ranges) {
				if (pos === end || (pos > start && pos < end)) {
					event.preventDefault();
					ta.setSelectionRange(start, start);
					return;
				}
			}
		} else if (event.key === "ArrowRight") {
			for (const [start, end] of ranges) {
				if (pos === start || (pos > start && pos < end)) {
					event.preventDefault();
					ta.setSelectionRange(end, end);
					return;
				}
			}
		} else if (event.key === "Backspace") {
			for (const [start, end, id] of ranges) {
				if (pos > start && pos <= end) {
					event.preventDefault();
					this.host.removeSlotById(id);
					return;
				}
			}
		} else if (event.key === "Delete") {
			for (const [start, end, id] of ranges) {
				if (pos === start || (pos > start && pos < end)) {
					event.preventDefault();
					this.host.removeSlotById(id);
					return;
				}
			}
		}
	};

	snapCaretOut = (): void => {
		const ta = this.host.textarea;
		if (ta.selectionStart !== ta.selectionEnd) return;
		const pos = ta.selectionStart;
		for (const [start, end] of this.tokenRanges()) {
			if (pos > start && pos < end) {
				const target = pos <= (start + end) / 2 ? start : end;
				ta.setSelectionRange(target, target);
				return;
			}
		}
	};

	handleMouseDown = (event: MouseEvent): void => {
		const mirrorRect = this.host.mirror.getBoundingClientRect();
		const x = event.clientX - mirrorRect.left;
		const y = event.clientY - mirrorRect.top;
		for (const rect of this.host.getTokRects()) {
			if (y < rect.y0 || y > rect.y1) continue;
			let target: number | null = null;
			if (x < rect.x0 && rect.x0 - x <= this.host.seamPx) target = rect.start;
			else if (x > rect.x1 && x - rect.x1 <= this.host.seamPx) target = rect.end;
			if (target !== null) {
				requestAnimationFrame(() => {
					// Preserve drag-selections started near a token seam.
					if (this.host.textarea.selectionStart !== this.host.textarea.selectionEnd) return;
					this.host.textarea.setSelectionRange(target, target);
				});
				return;
			}
		}
	};
}
