// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BrandIcon } from "./BrandIcon.js";

afterEach(cleanup);

const icons = () => [...document.querySelectorAll("img.inno-vendor-icon")].map((img) => ({ src: img.getAttribute("src"), light: img.classList.contains("inno-vendor-icon-light"), dark: img.classList.contains("inno-vendor-icon-dark") }));

describe("BrandIcon", () => {
	it("renders a colored mark as one image that carries no theme class", () => {
		// The stylesheet hides `.inno-vendor-icon-light` on the dark theme, so that class must stay off single-file marks.
		render(<BrandIcon icon={{ src: "/provider-icons/deepseek.svg" }} size={16} />);
		expect(icons()).toEqual([{ src: "/provider-icons/deepseek.svg", light: false, dark: false }]);
	});

	it("renders a text-colored mark twice, once per theme", () => {
		render(<BrandIcon icon={{ src: "/provider-icons/openai.svg", darkSrc: "/provider-icons/openai-dark.svg" }} size={16} />);
		expect(icons()).toEqual([
			{ src: "/provider-icons/openai.svg", light: true, dark: false },
			{ src: "/provider-icons/openai-dark.svg", light: false, dark: true },
		]);
	});
});
