// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { computeTokenLayout, probeTextWidth } from "./token-dom.js";
import type { Slot } from "./types.js";

afterEach(() => {
	delete document.documentElement.dataset.uiScale;
	vi.restoreAllMocks();
});

describe("probeTextWidth cache invalidation", () => {
	it("re-measures widths when data-ui-scale changes at runtime", () => {
		const hitLayer = document.createElement("div");
		document.body.appendChild(hitLayer);
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => {
			const scale = document.documentElement.dataset.uiScale;
			const width = scale === "compact" ? 42 : 48;
			return { width, height: 18, top: 0, left: 0, right: width, bottom: 18, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
		});

		document.documentElement.dataset.uiScale = "comfortable";
		expect(probeTextWidth(hitLayer, "技能名", true)).toBe(48);

		document.documentElement.dataset.uiScale = "compact";
		expect(probeTextWidth(hitLayer, "技能名", true)).toBe(42);

		hitLayer.remove();
	});
});

describe("computeTokenLayout fixed-width slot reservation", () => {
	it("keeps file bubble token width identical regardless of bound file count", () => {
		const hitLayer = document.createElement("div");
		document.body.appendChild(hitLayer);
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
			const text = this.textContent ?? "";
			const isChip = this.classList.contains("inno-smart-chip-probe");
			const width = isChip ? text.length * 10 + 14 : text.length * 5;
			return { width, height: 18, top: 0, left: 0, right: width, bottom: 18, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
		});

		const baseRule = {
			id: "pdf",
			isPreset: true,
			keyword: "pdf",
			extensions: [".pdf"],
			allExtensions: false,
			excludeExtensions: [],
			enabled: true,
		};
		const makeFile = (uid: number) => ({
			uid,
			name: `doc-${uid}.pdf`,
			path: `doc-${uid}.pdf`,
			source: "workspace" as const,
			state: "workspace" as const,
			pct: 100,
		});

		const emptySlot: Slot = { id: 1, word: "pdf", rule: baseRule, files: [] };
		const singleSlot: Slot = { id: 1, word: "pdf", rule: baseRule, files: [makeFile(1)] };
		const manySlot: Slot = { id: 1, word: "pdf", rule: baseRule, files: Array.from({ length: 12 }, (_, idx) => makeFile(idx + 1)) };

		const emptyLayout = computeTokenLayout(hitLayer, emptySlot, "pdf", 3);
		const singleLayout = computeTokenLayout(hitLayer, singleSlot, "pdf", 3);
		const manyLayout = computeTokenLayout(hitLayer, manySlot, "pdf", 3);

		expect(singleLayout).toEqual(emptyLayout);
		expect(manyLayout).toEqual(emptyLayout);
		hitLayer.remove();
	});
});
