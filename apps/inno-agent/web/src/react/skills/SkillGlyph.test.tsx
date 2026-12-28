// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SkillBadge, SkillGlyph } from "./SkillGlyph.js";

afterEach(cleanup);

describe("SkillBadge & SkillGlyph", () => {
	it("renders bundled SVG asset directly without an outer border box for known skills", () => {
		const { container } = render(<SkillBadge name="docx" size="md" />);
		const slot = container.firstElementChild as HTMLElement;
		expect(slot.getAttribute("aria-hidden")).toBe("true");
		expect(slot.className).not.toContain("border");
		const img = container.querySelector("img");
		expect(img).not.toBeNull();
		expect(img?.getAttribute("src")).toBe("/skill-icons/docx.svg");
		expect(img?.getAttribute("width")).toBe("36");
		expect(img?.getAttribute("alt")).toBe("");
		expect(container.querySelector("svg")).toBeNull();
	});

	it("preserves exact casing in asset path for mixed-case skill IDs", () => {
		const { container } = render(<SkillBadge name="exam2knowledge" size="sm" />);
		const img = container.querySelector("img");
		expect(img?.getAttribute("src")).toBe("/skill-icons/Exam2Knowledge.svg");
		expect(img?.getAttribute("width")).toBe("28");
	});

	it("renders duotone geometric fallback SVG for custom or unknown skills", () => {
		const { container } = render(<SkillBadge name="my-custom-skill" category="开发工具" size="lg" />);
		expect(container.querySelector("img")).toBeNull();
		const svg = container.querySelector("svg");
		expect(svg).not.toBeNull();
		expect(svg?.getAttribute("width")).toBe("34");
	});

	it("falls back to geometric SVG when image loading fails and recovers on skill change", () => {
		const { container, rerender } = render(<SkillGlyph name="docx" size={46} />);
		const img = container.querySelector("img");
		expect(img?.getAttribute("src")).toBe("/skill-icons/docx.svg");

		fireEvent.error(img!);
		expect(container.querySelector("img")).toBeNull();
		expect(container.querySelector("svg")).not.toBeNull();

		rerender(<SkillGlyph name="pdf" size={46} />);
		const nextImg = container.querySelector("img");
		expect(nextImg?.getAttribute("src")).toBe("/skill-icons/pdf.svg");
		expect(container.querySelector("svg")).toBeNull();
	});

	it("uses fallbackSize for FallbackSkillGlyph on both unknown skills and broken assets", () => {
		const { container, rerender } = render(<SkillGlyph name="my-custom-skill" category="开发工具" size={44} fallbackSize={34} />);
		expect(container.querySelector("img")).toBeNull();
		const customSvg = container.querySelector("svg");
		expect(customSvg?.getAttribute("width")).toBe("34");
		expect(customSvg?.getAttribute("height")).toBe("34");

		rerender(<SkillGlyph name="docx" size={44} fallbackSize={34} />);
		const img = container.querySelector("img");
		expect(img?.getAttribute("width")).toBe("44");
		fireEvent.error(img!);
		const brokenSvg = container.querySelector("svg");
		expect(brokenSvg?.getAttribute("width")).toBe("34");
		expect(brokenSvg?.getAttribute("height")).toBe("34");
	});
});
