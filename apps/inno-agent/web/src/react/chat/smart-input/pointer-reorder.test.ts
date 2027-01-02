// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BubblePointerReorderController } from "./pointer-reorder.js";
import { slotChar } from "./rules.js";
import type { Slot } from "./types.js";

function pointer(type: string, clientX: number, clientY: number, buttons = 1, pointerId = 1) {
	return new PointerEvent(type, { bubbles: true, cancelable: true, pointerId, pointerType: "mouse", clientX, clientY, buttons });
}

function setup() {
	const textarea = document.createElement("textarea");
	const mirror = document.createElement("div");
	const hitLayer = document.createElement("div");
	const slot: Slot = {
		id: 1, word: "pdf", files: [],
		rule: { id: "pdf", keyword: "pdf", isPreset: false, extensions: [".pdf"], excludeExtensions: [], allExtensions: false, enabled: true },
	};
	const token = `{${slotChar(slot.id)}}`;
	textarea.value = `a${token}b`;
	Object.defineProperties(textarea, { scrollHeight: { value: 700 }, clientHeight: { value: 100 } });
	const measure = vi.spyOn(textarea, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 100));
	vi.spyOn(mirror, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 100));
	const syncLayerLayout = vi.fn();
	const controller = new BubblePointerReorderController({
		textarea, mirror, hitLayer, getSlots: () => [slot], canMergeSlots: () => false, mergeSlots: () => false,
		sync: vi.fn(), syncLayerLayout,
	});
	controller.attach();
	controller.begin(slot, pointer("pointerdown", 20, 50));
	return { controller, textarea, hitLayer, measure, syncLayerLayout, token };
}

describe("inline bubble dragging", () => {
	beforeEach(() => { vi.useFakeTimers(); });
	afterEach(() => {
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	it("processes a burst once per frame and keeps scrolling while held at the edge", () => {
		const { controller, measure, syncLayerLayout } = setup();
		try {
			for (let y = 80; y < 100; y++) window.dispatchEvent(pointer("pointermove", 20, y));
			vi.advanceTimersToNextFrame();
			expect(syncLayerLayout).toHaveBeenCalledOnce();
			expect(measure).toHaveBeenCalledOnce();
			vi.advanceTimersToNextFrame();
			expect(syncLayerLayout).toHaveBeenCalledTimes(2);
			window.dispatchEvent(pointer("pointerup", 20, 99, 0));
			vi.advanceTimersToNextFrame();
			expect(syncLayerLayout).toHaveBeenCalledTimes(2);
		} finally {
			controller.detach();
		}
	});

	it("uses the release position even when it differs from the last move", () => {
		const { controller, textarea, token } = setup();
		try {
			window.dispatchEvent(pointer("pointermove", -1, -1));
			window.dispatchEvent(pointer("pointerup", 310, 50, 0));
			expect(textarea.value).toBe(`ab${token}`);
			vi.advanceTimersToNextFrame();
			expect(textarea.value).toBe(`ab${token}`);
		} finally {
			controller.detach();
		}
	});

	it("does not let another pointer cancel the active drag or leave the last frame behind on detach", () => {
		const { controller, syncLayerLayout } = setup();
		try {
			window.dispatchEvent(pointer("pointermove", 20, 99));
			window.dispatchEvent(pointer("pointercancel", 50, 60, 0, 2));
			vi.advanceTimersToNextFrame();
			expect(syncLayerLayout).toHaveBeenCalledOnce();
			controller.detach();
			vi.advanceTimersByTime(100);
			expect(syncLayerLayout).toHaveBeenCalledOnce();
			expect(document.body.classList.contains("inno-smart-bubble-dragging")).toBe(false);
		} finally {
			controller.detach();
		}
	});

	it.each(["blur", "buttons released", "pointercancel"])("stops edge scrolling and clears drag state on %s", (reason) => {
		const { controller, textarea, hitLayer } = setup();
		try {
			window.dispatchEvent(pointer("pointermove", 20, 99));
			vi.advanceTimersToNextFrame();
			const position = textarea.scrollTop;
			expect(position).toBeGreaterThan(0);
			window.dispatchEvent(reason === "blur" ? new Event("blur") : pointer(reason === "pointercancel" ? reason : "pointermove", 20, 99, 0));
			vi.advanceTimersByTime(100);
			expect(textarea.scrollTop).toBe(position);
			expect(hitLayer.classList.contains("is-pointer-down")).toBe(false);
			expect(document.body.classList.contains("inno-smart-bubble-dragging")).toBe(false);
		} finally {
			controller.detach();
		}
	});
});
