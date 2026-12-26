// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { probeTextWidth } from "./token-dom.js";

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
