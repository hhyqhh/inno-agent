// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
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

	it("hides broken images cleanly and retries A when switching A (fails) -> B (ok) -> A", () => {
		const { rerender } = render(<BrandIcon icon={{ src: "/provider-icons/a.svg" }} size={16} />);
		const imgA = document.querySelector("img.inno-vendor-icon")!;
		fireEvent.error(imgA);
		expect(icons()).toEqual([]);

		rerender(<BrandIcon icon={{ src: "/provider-icons/b.svg" }} size={16} />);
		expect(icons()).toEqual([{ src: "/provider-icons/b.svg", light: false, dark: false }]);

		rerender(<BrandIcon icon={{ src: "/provider-icons/a.svg" }} size={16} />);
		expect(icons()).toEqual([{ src: "/provider-icons/a.svg", light: false, dark: false }]);
	});

	it("hides failed light and dark twins independently and resets when darkSrc changes", () => {
		const { rerender } = render(
			<BrandIcon icon={{ src: "/provider-icons/openai.svg", darkSrc: "/provider-icons/openai-dark.svg" }} size={16} />,
		);
		const [lightImg, darkImg] = [...document.querySelectorAll("img.inno-vendor-icon")];
		fireEvent.error(lightImg!);
		expect(icons()).toEqual([{ src: "/provider-icons/openai-dark.svg", light: false, dark: true }]);

		fireEvent.error(darkImg!);
		expect(icons()).toEqual([]);

		rerender(<BrandIcon icon={{ src: "/provider-icons/grok.svg", darkSrc: "/provider-icons/grok-dark.svg" }} size={16} />);
		expect(icons()).toEqual([
			{ src: "/provider-icons/grok.svg", light: true, dark: false },
			{ src: "/provider-icons/grok-dark.svg", light: false, dark: true },
		]);
	});
});
