import { autoScrollDelta, offsetAtPointInAtoms, type FlowAtom } from "./drag-utils.js";
import { tokenRegexFor } from "./rules.js";
import { tokenRangesIn } from "./token-dom.js";
import type { Slot } from "./types.js";

export interface BubblePointerReorderHost {
	textarea: HTMLTextAreaElement;
	mirror: HTMLElement;
	hitLayer: HTMLElement;
	getSlots: () => Slot[];
	canMergeSlots: (source: Slot, target: Slot) => boolean;
	mergeSlots: (source: Slot, target: Slot) => boolean;
	sync: () => void;
	syncLayerLayout: () => void;
	hideTooltip?: () => void;
}

/**
 * Owns inline pointer-dragging of bubbles: auto-scrolling near textarea edges,
 * O(log N) binary-search caret hit-testing over the mirror, live token
 * repositioning, and bubble-to-bubble merge hints.
 */
export class BubblePointerReorderController {
	private readonly host: BubblePointerReorderHost;
	private drag: {
		slot: Slot;
		pointerId: number;
		startX: number;
		startY: number;
		clientX: number;
		clientY: number;
		moved: boolean;
		pendingMove: boolean;
	} | null = null;
	private dragFrame: number | null = null;
	private suppressedClickSlotId: number | null = null;
	private pointerHoldActive = false;
	private pendingHitHold: { pointerId: number; startX: number; startY: number } | null = null;
	private attached = false;

	constructor(host: BubblePointerReorderHost) {
		this.host = host;
	}

	attach(): void {
		if (this.attached) return;
		this.attached = true;
		document.addEventListener("pointerdown", this.handleGlobalPointerDown, true);
		window.addEventListener("pointermove", this.handleGlobalPointerMove, true);
		window.addEventListener("pointerup", this.handleGlobalPointerEnd, true);
		window.addEventListener("pointercancel", this.handleGlobalPointerEnd, true);
		window.addEventListener("dragstart", this.handleGlobalDragStart, true);
		window.addEventListener("dragenter", this.handleGlobalDragStart, true);
		window.addEventListener("blur", this.cancel);
	}

	detach(): void {
		if (!this.attached) return;
		this.attached = false;
		document.removeEventListener("pointerdown", this.handleGlobalPointerDown, true);
		window.removeEventListener("pointermove", this.handleGlobalPointerMove, true);
		window.removeEventListener("pointerup", this.handleGlobalPointerEnd, true);
		window.removeEventListener("pointercancel", this.handleGlobalPointerEnd, true);
		window.removeEventListener("dragstart", this.handleGlobalDragStart, true);
		window.removeEventListener("dragenter", this.handleGlobalDragStart, true);
		window.removeEventListener("blur", this.cancel);
		this.releasePointerHold();
		this.clear();
	}

	private activatePointerHold(): void {
		if (this.pointerHoldActive) return;
		this.pointerHoldActive = true;
		this.host.hitLayer.classList.add("is-pointer-down");
		this.host.hideTooltip?.();
	}

	private releasePointerHold = (): void => {
		this.pendingHitHold = null;
		if (!this.pointerHoldActive) return;
		this.pointerHoldActive = false;
		this.host.hitLayer.classList.remove("is-pointer-down");
	};

	private handleGlobalPointerDown = (event: PointerEvent): void => {
		if ((event.pointerType === "mouse" && event.button !== 0) || event.button > 0) return;
		const target = event.target as Node | null;
		if (target && this.host.hitLayer.contains(target)) {
			// Defer hit-layer passthrough until drag threshold so normal clicks still fire.
			this.pendingHitHold = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY };
			return;
		}
		this.activatePointerHold();
	};

	private handleGlobalPointerMove = (event: PointerEvent): void => {
		if (event.pointerType === "mouse" && event.buttons === 0) {
			if (!this.drag || this.drag.pointerId === event.pointerId) this.cancel();
			return;
		}
		const pending = this.pendingHitHold;
		if (!pending || pending.pointerId !== event.pointerId) return;
		if (Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY) < 4) return;
		this.pendingHitHold = null;
		this.activatePointerHold();
	};

	private handleGlobalPointerEnd = (event: PointerEvent): void => {
		if (this.drag && event.pointerId !== this.drag.pointerId) return;
		this.releasePointerHold();
	};

	private handleGlobalDragStart = (): void => {
		this.cancel();
	};

	begin(slot: Slot, event: PointerEvent): void {
		// `allowDrag` controls dragging files onto bubbles. Reordering a bubble
		// is an inline editing operation and must remain available independently.
		if ((event.pointerType === "mouse" && event.button !== 0) || event.button > 0) return;
		const target = event.target as HTMLElement | null;
		if (target?.closest?.(".inno-smart-chip-x, .inno-smart-slot-cap")) return;
		this.suppressedClickSlotId = null;
		this.clear();
		this.drag = {
			slot,
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			clientX: event.clientX,
			clientY: event.clientY,
			moved: false,
			pendingMove: false,
		};
		// Capture at the window rather than retargeting the pointer to the whole
		// document. This keeps the eventual click targeted at the chip while the
		// drag still receives moves after leaving the chip's own bounds.
		window.addEventListener("pointermove", this.handlePointerMove, true);
		window.addEventListener("pointerup", this.handlePointerUp, true);
		window.addEventListener("pointercancel", this.handlePointerCancel, true);
	}

	cancel = (): void => {
		this.releasePointerHold();
		if (this.drag) this.clear();
	};

	consumeSuppressedClick(slotId: number, event: MouseEvent): boolean {
		if (this.suppressedClickSlotId !== slotId) return false;
		this.suppressedClickSlotId = null;
		event.preventDefault();
		event.stopPropagation();
		return true;
	}

	private clear(): void {
		if (this.dragFrame !== null) {
			window.cancelAnimationFrame(this.dragFrame);
			this.dragFrame = null;
		}
		window.removeEventListener("pointermove", this.handlePointerMove, true);
		window.removeEventListener("pointerup", this.handlePointerUp, true);
		window.removeEventListener("pointercancel", this.handlePointerCancel, true);
		this.drag = null;
		document.body.classList.remove("inno-smart-bubble-dragging");
		this.host.hitLayer.querySelectorAll(".inno-smart-chip.is-merge-ok").forEach((el) => el.classList.remove("is-merge-ok", "is-merge-above"));
	}

	private handlePointerMove = (event: PointerEvent): void => {
		const drag = this.drag;
		if (!drag || drag.pointerId !== event.pointerId) return;
		drag.clientX = event.clientX;
		drag.clientY = event.clientY;
		if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) return;
		if (!drag.moved) {
			drag.moved = true;
			this.activatePointerHold();
			document.body.classList.add("inno-smart-bubble-dragging");
		}
		event.preventDefault();
		drag.pendingMove = true;
		this.scheduleDragFrame();
	};

	private handlePointerUp = (event: PointerEvent): void => {
		const drag = this.drag;
		if (!drag || drag.pointerId !== event.pointerId) return;
		if (!drag.moved) {
			this.clear();
			return;
		}
		event.preventDefault();
		// A quick drop may precede the queued frame or land beyond the last move.
		const placeAtRelease = drag.pendingMove || event.clientX !== drag.clientX || event.clientY !== drag.clientY;
		drag.clientY = event.clientY;
		if (drag.pendingMove) this.autoScroll();
		const targetChip = this.bubbleAtPoint(event.clientX, event.clientY, drag.slot.id);
		if (!targetChip && placeAtRelease) this.moveBubbleToPoint(drag.slot, event.clientX, event.clientY);
		const targetSlot = targetChip
			? this.host.getSlots().find((slot) => slot.id === Number(targetChip.dataset.slotId))
			: undefined;
		this.clear();
		if (targetSlot && this.host.canMergeSlots(drag.slot, targetSlot)) {
			this.host.mergeSlots(drag.slot, targetSlot);
			return;
		}
		this.suppressedClickSlotId = drag.slot.id;
		window.setTimeout(() => {
			if (this.suppressedClickSlotId === drag.slot.id) this.suppressedClickSlotId = null;
		}, 0);
	};

	private handlePointerCancel = (event: PointerEvent): void => {
		if (event.pointerId === this.drag?.pointerId) this.cancel();
	};

	private autoScroll(): boolean {
		const drag = this.drag;
		if (!drag || !drag.moved) return false;
		const ta = this.host.textarea;
		const rect = ta.getBoundingClientRect();
		const maxScroll = Math.max(0, ta.scrollHeight - ta.clientHeight);
		const delta = autoScrollDelta(drag.clientY, rect, maxScroll);
		if (delta === 0) return false;
		const nextScroll = Math.max(0, Math.min(maxScroll, ta.scrollTop + delta));
		if (nextScroll === ta.scrollTop) return false;
		ta.scrollTop = nextScroll;
		this.host.syncLayerLayout();
		return true;
	}

	// Pointer sampling can greatly exceed display refresh. A single frame owns
	// both caret hit-testing and edge scrolling, including a stationary pointer.
	private scheduleDragFrame(): void {
		if (this.dragFrame !== null) return;
		if (typeof window.requestAnimationFrame !== "function") this.applyDragFrame();
		else this.dragFrame = window.requestAnimationFrame(this.applyDragFrame);
	}

	private applyDragFrame = (): void => {
		this.dragFrame = null;
		const drag = this.drag;
		if (!drag?.moved) return;
		const scrolled = this.autoScroll();
		if (!drag.pendingMove && !scrolled) return;
		drag.pendingMove = false;
		const { clientX, clientY, slot } = drag;
		let target = this.bubbleAtPoint(clientX, clientY, slot.id);
		if (!target && this.moveBubbleToPoint(slot, clientX, clientY)) {
			// Reordering can wrap a neighbouring chip onto the pointer's line.
			target = this.bubbleAtPoint(clientX, clientY, slot.id);
		}
		this.updateMergeHint(slot, target);
		if (scrolled && this.drag === drag && typeof window.requestAnimationFrame === "function") this.scheduleDragFrame();
	};

	private updateMergeHint(source: Slot, targetChip: HTMLElement | null): void {
		this.host.hitLayer.querySelectorAll(".inno-smart-chip.is-merge-ok").forEach((el) => el.classList.remove("is-merge-ok", "is-merge-above"));
		const target = targetChip
			? this.host.getSlots().find((slot) => slot.id === Number(targetChip.dataset.slotId))
			: undefined;
		if (target && targetChip && this.host.canMergeSlots(source, target)) {
			targetChip.classList.add("is-merge-ok");
			// Flip the merge badge above the chip when it sits near the bottom of
			// the clipped smart-input wrapper so `overflow: hidden` does not cut it off.
			const chipRect = targetChip.getBoundingClientRect();
			const wrapRect = this.host.textarea.getBoundingClientRect();
			if (chipRect.bottom + 24 > wrapRect.bottom && chipRect.top - 24 >= wrapRect.top) {
				targetChip.classList.add("is-merge-above");
			}
		}
	}

	private bubbleAtPoint(clientX: number, clientY: number, excludeSlotId?: number): HTMLElement | null {
		for (const chip of Array.from(this.host.hitLayer.querySelectorAll<HTMLElement>(".inno-smart-chip"))) {
			if (excludeSlotId !== undefined && Number(chip.dataset.slotId) === excludeSlotId) continue;
			const rect = chip.getBoundingClientRect();
			if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) return chip;
		}
		return null;
	}

	private textOffsetAtPoint(clientX: number, clientY: number): number | null {
		const mirror = this.host.mirror;
		const ta = this.host.textarea;
		const doc = mirror.ownerDocument;
		const atomOffset = this.textOffsetAtPointInMirror(clientX, clientY);
		if (atomOffset !== null) return atomOffset;

		const docWithCaret = doc as Document & {
			caretRangeFromPoint?: (x: number, y: number) => Range | null;
			caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
		};
		const range = docWithCaret.caretRangeFromPoint?.(clientX, clientY) ?? (() => {
			const position = docWithCaret.caretPositionFromPoint?.(clientX, clientY);
			if (!position) return null;
			const next = doc.createRange();
			try {
				next.setStart(position.offsetNode, position.offset);
				next.collapse(true);
				return next;
			} catch {
				return null;
			}
		})();
		if (range) {
			const container = range.startContainer;
			if (container === mirror || mirror.contains(container)) {
				const before = doc.createRange();
				try {
					before.selectNodeContents(mirror);
					const limit = container.nodeType === Node.TEXT_NODE
						? container.textContent?.length ?? 0
						: container.childNodes.length;
					before.setEnd(container, Math.max(0, Math.min(range.startOffset, limit)));
					return Math.max(0, Math.min(ta.value.length, before.toString().length));
				} catch {
					// Fall through to the coarse viewport fallback below.
				}
			}
		}

		const rect = mirror.getBoundingClientRect();
		if (clientY <= rect.top && clientX <= rect.left) return 0;
		if (clientY >= rect.bottom || clientX >= rect.right) return ta.value.length;
		return null;
	}

	/**
	 * Resolve a caret offset from the mirror's layout without creating a Range
	 * for every character in the draft. Coarse node-level rects select only the
	 * text nodes overlapping `clientY`, and a single reused Range binary-searches
	 * the hit line in O(log N) instead of O(N) layout probes.
	 */
	private textOffsetAtPointInMirror(clientX: number, clientY: number): number | null {
		const ta = this.host.textarea;
		const mirror = this.host.mirror;
		const value = ta.value;
		const valueLength = value.length;
		if (valueLength === 0) return null;

		const tokenRanges = new Map<number, [number, number]>();
		for (const [start, end, id] of tokenRangesIn(value)) tokenRanges.set(id, [start, end]);

		const slotAtoms: FlowAtom[] = [];
		for (const span of Array.from(mirror.querySelectorAll<HTMLElement>(".inno-smart-slot-tok"))) {
			const id = Number(span.dataset.slotId);
			const range = tokenRanges.get(id);
			if (!range) continue;
			const rect = span.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0) continue;
			slotAtoms.push({ start: range[0], end: range[1], left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
		}

		interface TextRun {
			node: Text;
			textOffset: number;
			length: number;
			rects: DOMRect[];
			minTop: number;
			maxBottom: number;
		}
		const textRuns: TextRun[] = [];
		const sharedRange = mirror.ownerDocument.createRange();
		let textOffset = 0;
		const visitTextNodes = (parent: Node): void => {
			for (const node of Array.from(parent.childNodes)) {
				if (node.nodeType === Node.TEXT_NODE) {
					const text = node.textContent ?? "";
					const length = Math.min(text.length, Math.max(0, valueLength - textOffset));
					const insideToken = Boolean(node.parentElement?.closest(".inno-smart-slot-tok"));
					if (!insideToken && length > 0) {
						sharedRange.setStart(node, 0);
						sharedRange.setEnd(node, length);
						const rects = Array.from(sharedRange.getClientRects?.() ?? [])
							.filter((rect) => rect.width > 0 && rect.height > 0);
						if (rects.length > 0) {
							let minTop = rects[0]!.top;
							let maxBottom = rects[0]!.bottom;
							for (let index = 1; index < rects.length; index += 1) {
								const rect = rects[index]!;
								if (rect.top < minTop) minTop = rect.top;
								if (rect.bottom > maxBottom) maxBottom = rect.bottom;
							}
							textRuns.push({ node: node as Text, textOffset, length, rects, minTop, maxBottom });
						}
					}
					textOffset += text.length;
				} else {
					visitTextNodes(node);
				}
			}
		};

		try {
			visitTextNodes(mirror);
			if (slotAtoms.length === 0 && textRuns.length === 0) return null;

			const lineBands: Array<{ top: number; bottom: number }> = [];
			for (const atom of slotAtoms) lineBands.push({ top: atom.top, bottom: atom.bottom });
			for (const run of textRuns) {
				for (const rect of run.rects) lineBands.push({ top: rect.top, bottom: rect.bottom });
			}
			lineBands.sort((a, b) => a.top - b.top);

			let targetBand = lineBands.find((band) => clientY >= band.top && clientY <= band.bottom);
			if (!targetBand) {
				targetBand = clientY < lineBands[0]!.top ? lineBands[0]! : lineBands[lineBands.length - 1]!;
			}
			const bandCenterY = (targetBand.top + targetBand.bottom) / 2;

			const lineAtoms: FlowAtom[] = slotAtoms.filter(
				(atom) => atom.top <= targetBand.bottom + 2 && atom.bottom >= targetBand.top - 2,
			);

			const charRectAt = (node: Text, index: number): DOMRect | null => {
				sharedRange.setStart(node, index);
				sharedRange.setEnd(node, index + 1);
				return Array.from(sharedRange.getClientRects?.() ?? [])
					.find((rect) => rect.width > 0 && rect.height > 0) ?? null;
			};

			for (const run of textRuns) {
				if (run.maxBottom < targetBand.top - 2 || run.minTop > targetBand.bottom + 2) continue;

				let lo = 0;
				let hi = run.length - 1;
				let firstOnLine = run.length;
				while (lo <= hi) {
					const mid = (lo + hi) >> 1;
					const rect = charRectAt(run.node, mid);
					if (!rect) {
						lo = mid + 1;
						continue;
					}
					if (rect.bottom < targetBand.top - 2) {
						lo = mid + 1;
					} else {
						firstOnLine = mid;
						hi = mid - 1;
					}
				}
				if (firstOnLine >= run.length) continue;

				lo = firstOnLine;
				hi = run.length - 1;
				let lastOnLine = firstOnLine;
				while (lo <= hi) {
					const mid = (lo + hi) >> 1;
					const rect = charRectAt(run.node, mid);
					if (!rect) {
						hi = mid - 1;
						continue;
					}
					if (rect.top > targetBand.bottom + 2) {
						hi = mid - 1;
					} else {
						lastOnLine = mid;
						lo = mid + 1;
					}
				}

				const addCharAtom = (index: number) => {
					if (index < firstOnLine || index > lastOnLine) return;
					const rect = charRectAt(run.node, index);
					if (!rect || rect.top > targetBand.bottom + 2 || rect.bottom < targetBand.top - 2) return;
					lineAtoms.push({
						start: run.textOffset + index,
						end: run.textOffset + index + 1,
						left: rect.left,
						right: rect.right,
						top: rect.top,
						bottom: rect.bottom,
					});
				};
				addCharAtom(firstOnLine);
				if (lastOnLine !== firstOnLine) addCharAtom(lastOnLine);

				lo = firstOnLine;
				hi = lastOnLine;
				let hitIndex = firstOnLine;
				while (lo <= hi) {
					const mid = (lo + hi) >> 1;
					const rect = charRectAt(run.node, mid);
					if (!rect) {
						lo = mid + 1;
						continue;
					}
					hitIndex = mid;
					if (clientX < rect.left) hi = mid - 1;
					else if (clientX > rect.right) lo = mid + 1;
					else break;
				}
				addCharAtom(hitIndex);
				if (hitIndex > firstOnLine) addCharAtom(hitIndex - 1);
				if (hitIndex < lastOnLine) addCharAtom(hitIndex + 1);
			}

			return offsetAtPointInAtoms(lineAtoms, clientX, bandCenterY);
		} finally {
			sharedRange.detach?.();
		}
	}

	private moveBubbleToPoint(slot: Slot, clientX: number, clientY: number): boolean {
		const ta = this.host.textarea;
		const match = tokenRegexFor(slot.id).exec(ta.value);
		if (!match) return false;
		const rawOffset = this.textOffsetAtPoint(clientX, clientY);
		if (rawOffset === null) return false;
		const start = match.index;
		const end = start + match[0].length;
		if (rawOffset >= start && rawOffset <= end) return false;
		for (const [tokenStart, tokenEnd, tokenId] of tokenRangesIn(ta.value)) {
			if (tokenId !== slot.id && rawOffset > tokenStart && rawOffset < tokenEnd) return false;
		}

		const token = match[0];
		const without = ta.value.slice(0, start) + ta.value.slice(end);
		let insertion = rawOffset;
		if (insertion > end) insertion -= token.length;
		insertion = Math.max(0, Math.min(without.length, insertion));
		const nextValue = without.slice(0, insertion) + token + without.slice(insertion);
		if (nextValue === ta.value) return false;
		ta.value = nextValue;
		this.host.sync();
		return true;
	}
}
