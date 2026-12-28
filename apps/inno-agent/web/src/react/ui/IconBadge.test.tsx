// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
	ASSET_ICON_SIZE,
	AssetIcon,
	FALLBACK_GLYPH_SIZE,
	IconBadgeFrame,
} from "./IconBadge.js";

afterEach(cleanup);

describe("AssetIcon", () => {
	it("renders an accessible decorative image when src is provided and fallback when omitted", () => {
		const { container, rerender } = render(
			<AssetIcon src="/plugin-icons/word-editor.svg" size={36} fallback={<span data-testid="fallback">FB</span>} />,
		);

		const img = container.querySelector("img");
		expect(img).not.toBeNull();
		expect(img?.getAttribute("src")).toBe("/plugin-icons/word-editor.svg");
		expect(img?.getAttribute("width")).toBe("36");
		expect(img?.getAttribute("height")).toBe("36");
		expect(img?.getAttribute("alt")).toBe("");
		expect(img?.getAttribute("aria-hidden")).toBe("true");
		expect(screen.queryByTestId("fallback")).toBeNull();

		rerender(<AssetIcon size={36} fallback={<span data-testid="fallback">FB</span>} />);
		expect(container.querySelector("img")).toBeNull();
		expect(screen.getByTestId("fallback")).toBeTruthy();
	});

	it("retries asset A after switching A (fails) -> B (ok) -> A instead of sticking on fallback", () => {
		const { container, rerender } = render(
			<AssetIcon src="/icons/a.svg" size={32} fallback={<span data-testid="fallback">FB</span>} />,
		);

		const imgA = container.querySelector("img");
		expect(imgA?.getAttribute("src")).toBe("/icons/a.svg");

		fireEvent.error(imgA!);
		expect(container.querySelector("img")).toBeNull();
		expect(screen.getByTestId("fallback")).toBeTruthy();

		rerender(<AssetIcon src="/icons/b.svg" size={32} fallback={<span data-testid="fallback">FB</span>} />);
		const imgB = container.querySelector("img");
		expect(imgB?.getAttribute("src")).toBe("/icons/b.svg");
		expect(screen.queryByTestId("fallback")).toBeNull();

		rerender(<AssetIcon src="/icons/a.svg" size={32} fallback={<span data-testid="fallback">FB</span>} />);
		const retriedImgA = container.querySelector("img");
		expect(retriedImgA).not.toBeNull();
		expect(retriedImgA?.getAttribute("src")).toBe("/icons/a.svg");
		expect(screen.queryByTestId("fallback")).toBeNull();
	});
});

describe("IconBadgeFrame", () => {
	it.each([
		["sm", "h-7", "w-7", 28, 22],
		["md", "h-9", "w-9", 36, 28],
		["lg", "h-11", "w-11", 44, 34],
	] as const)("applies %s frame sizing and aligns artwork/fallback constants", (size, heightClass, widthClass, assetPx, fallbackPx) => {
		const { container } = render(
			<IconBadgeFrame size={size} className="custom-slot">
				<span data-testid="child" />
			</IconBadgeFrame>,
		);

		const frame = container.firstElementChild as HTMLElement;
		expect(frame.getAttribute("aria-hidden")).toBe("true");
		expect(frame.className).toContain(heightClass);
		expect(frame.className).toContain(widthClass);
		expect(frame.className).toContain("custom-slot");
		expect(screen.getByTestId("child")).toBeTruthy();
		expect(ASSET_ICON_SIZE[size]).toBe(assetPx);
		expect(FALLBACK_GLYPH_SIZE[size]).toBe(fallbackPx);
	});

	it("defaults to md sizing", () => {
		const { container } = render(
			<IconBadgeFrame>
				<span />
			</IconBadgeFrame>,
		);
		const frame = container.firstElementChild as HTMLElement;
		expect(frame.className).toContain("h-9");
		expect(frame.className).toContain("w-9");
	});
});
