// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { tokenRegexFor, slotChar } from "./rules.js";
import { SlotOperationsController } from "./slot-operations.js";
import type { Slot } from "./types.js";

function createController(initialSlots: Slot[] = []) {
	const textarea = document.createElement("textarea");
	const slots = initialSlots;
	const sync = vi.fn();
	const returnFilesToAttachments = vi.fn();
	let nextId = initialSlots.reduce((max, slot) => Math.max(max, slot.id + 1), 1);
	const controller = new SlotOperationsController({
		textarea,
		getSlots: () => slots,
		setSlots: (next) => {
			slots.splice(0, slots.length, ...next);
		},
		nextSlotId: () => nextId++,
		getSettings: () => ({ enabled: true, allowAgentCommands: true }),
		buildToken: (slot) => ({ token: `{${slotChar(slot.id)}}`, re: tokenRegexFor(slot.id) }),
		returnFilesToAttachments,
		restoreScrollTop: vi.fn(),
		sync,
	});
	return { controller, textarea, slots, sync, returnFilesToAttachments };
}

describe("SlotOperationsController", () => {
	it("keeps agent command insertion and disposable removal atomic", () => {
		const { controller, textarea, slots, sync } = createController();

		const inserted = controller.insertAgentCommandAsBubble(" /review ");
		expect(inserted?.word).toBe("/review");
		expect(textarea.value).toBe(`{${slotChar(1)}} `);
		expect(slots).toHaveLength(1);

		controller.removeSlot(inserted!);
		expect(textarea.value).toBe("");
		expect(slots).toEqual([]);
		expect(sync).toHaveBeenCalledTimes(2);
	});

	it("merges matching file slots and keeps unique files on the target", () => {
		const rule = {
			id: "pdf",
			isPreset: true,
			keyword: "pdf",
			extensions: [".pdf"],
			allExtensions: false,
			excludeExtensions: [],
			enabled: true,
		};
		const source: Slot = { id: 1, word: "pdf", rule, files: [{ uid: 1, name: "a.pdf", path: "a.pdf", source: "workspace", state: "workspace", pct: 100 }] };
		const target: Slot = { id: 2, word: "pdf", rule, files: [{ uid: 2, name: "b.pdf", path: "b.pdf", source: "workspace", state: "workspace", pct: 100 }] };
		const { controller, textarea, slots } = createController([source, target]);
		textarea.value = `{${slotChar(1)}} {${slotChar(2)}}`;

		expect(controller.mergeSlots(source, target)).toBe(true);
		expect(slots).toEqual([target]);
		expect(target.files.map((file) => file.name)).toEqual(["b.pdf", "a.pdf"]);
		expect(textarea.value).toBe(` {${slotChar(2)}}`);
	});
});
