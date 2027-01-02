// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PluginBadge } from "./PluginGlyph.js";

afterEach(cleanup);

describe("PluginBadge", () => {
	it("renders bundled SVG asset directly without an outer border box", () => {
		const { container } = render(<PluginBadge id="word-editor" size="md" />);
		const slot = container.firstElementChild as HTMLElement;
		expect(slot.getAttribute("aria-hidden")).toBe("true");
		expect(slot.className).not.toContain("border");
		const img = container.querySelector("img");
		expect(img).not.toBeNull();
		expect(img?.getAttribute("src")).toBe("/plugin-icons/word-editor.svg");
		expect(img?.getAttribute("width")).toBe("36");
		expect(img?.getAttribute("alt")).toBe("");
		expect(container.querySelector("svg")).toBeNull();
	});

	it("scales asset size across sm/md/lg variants and falls back to puzzle icon on load error", () => {
		const { container, rerender } = render(<PluginBadge id="office-engine" size="lg" />);
		const img = container.querySelector("img");
		expect(img?.getAttribute("src")).toBe("/plugin-icons/office-engine.svg");
		expect(img?.getAttribute("width")).toBe("44");

		fireEvent.error(img!);
		expect(container.querySelector("img")).toBeNull();
		expect(container.querySelector("svg")).not.toBeNull();

		rerender(<PluginBadge id="codemode" size="sm" />);
		const nextImg = container.querySelector("img");
		expect(nextImg?.getAttribute("src")).toBe("/plugin-icons/codemode.svg");
		expect(nextImg?.getAttribute("width")).toBe("28");
	});
});
