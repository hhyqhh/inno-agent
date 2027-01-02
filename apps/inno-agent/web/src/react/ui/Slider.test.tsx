// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Slider } from "./Slider.js";

afterEach(cleanup);

const options = [
	{ value: "off", label: "Off" },
	{ value: "low", label: "Low" },
	{ value: "high", label: "High" },
] as const;
type Level = (typeof options)[number]["value"];

function Harness({ disabled = false, onValueChange = () => undefined }: { disabled?: boolean; onValueChange?: (level: Level) => void }) {
	const [value, setValue] = useState<Level>("low");
	return (
		<>
			<Slider
				aria-label="Thinking level"
				options={options}
				value={value}
				disabled={disabled}
				onValueChange={onValueChange}
				onValueCommit={setValue}
			/>
			<output data-testid="value">{value}</output>
		</>
	);
}

const range = () => screen.getByRole("slider", { name: "Thinking level" }) as HTMLInputElement;

describe("Slider", () => {
	it("names the current stop for assistive tech and draws one vertical pillar per stop", () => {
		render(<Harness />);
		expect(range().getAttribute("aria-valuetext")).toBe("Low");
		expect(document.querySelectorAll(".inno-ui-slider__stop")).toHaveLength(3);
		expect(document.querySelector(".inno-ui-slider")?.getAttribute("data-tier")).toBe("mid");
		// Non-max stops never mount the top-stop arrow, conduit, sparkles, or cap charge layers.
		expect(document.querySelector(".inno-ui-slider__fill")?.getAttribute("data-max")).toBeNull();
		expect(document.querySelector(".inno-ui-slider__arrow-lane")).toBeNull();
		expect(document.querySelector(".inno-ui-slider__conduit")).toBeNull();
		expect(document.querySelector(".inno-ui-slider__sparkle")).toBeNull();
		expect(document.querySelector(".inno-ui-slider__seat-charge")).toBeNull();
		expect(document.querySelector(".inno-ui-slider__core-peak")).toBeNull();
	});

	it("previews while the thumb moves and commits only when the gesture ends", () => {
		const preview = vi.fn();
		render(<Harness onValueChange={preview} />);
		fireEvent.change(range(), { target: { value: "2" } });
		expect(preview).toHaveBeenCalledExactlyOnceWith("high");
		// The thumb holds the dragged position so it does not snap back while the save is pending.
		expect(range().getAttribute("aria-valuetext")).toBe("High");
		expect(screen.getByTestId("value").textContent).toBe("low");

		fireEvent.pointerUp(range());
		expect(screen.getByTestId("value").textContent).toBe("high");
	});

	it("commits a keyboard move on key release, including back to the first stop", () => {
		render(<Harness />);
		fireEvent.change(range(), { target: { value: "2" } });
		fireEvent.keyUp(range(), { key: "End" });
		expect(screen.getByTestId("value").textContent).toBe("high");
		expect(document.querySelector(".inno-ui-slider")?.getAttribute("data-tier")).toBe("max");
		expect(document.querySelector(".inno-ui-slider__fill")?.getAttribute("data-max")).toBe("true");
		expect(document.querySelector<HTMLElement>(".inno-ui-slider__fill")?.style.transform).toBe("translate3d(0px, 0px, 0px)");
		// Top stop mounts the piercing arrow, center conduit, non-active pillar sparkles, and cap core charge.
		expect(document.querySelector(".inno-ui-slider__arrow-lane")).not.toBeNull();
		expect(document.querySelector(".inno-ui-slider__conduit")).not.toBeNull();
		expect(document.querySelectorAll(".inno-ui-slider__sparkle")).toHaveLength(2);
		expect(document.querySelector(".inno-ui-slider__seat-charge")).not.toBeNull();
		expect(document.querySelector(".inno-ui-slider__core-peak")).not.toBeNull();
		fireEvent.change(range(), { target: { value: "0" } });
		fireEvent.keyUp(range(), { key: "Home" });
		expect(screen.getByTestId("value").textContent).toBe("off");
		expect(document.querySelector(".inno-ui-slider")?.getAttribute("data-tier")).toBe("off");
		expect(document.querySelector(".inno-ui-slider__fill")?.getAttribute("data-max")).toBeNull();
		expect(document.querySelector(".inno-ui-slider__arrow-lane")).toBeNull();
		expect(document.querySelector(".inno-ui-slider__sparkle")).toBeNull();
	});

	it("does not commit when the thumb is released on the stop it started from", () => {
		render(<Harness />);
		fireEvent.pointerUp(range());
		expect(screen.getByTestId("value").textContent).toBe("low");
	});

	it("collapses the fill at the leftmost stop so nothing bleeds behind the thumb", () => {
		render(<Harness />);
		fireEvent.change(range(), { target: { value: "0" } });
		const fill = document.querySelector<HTMLElement>(".inno-ui-slider__fill");
		expect(fill?.getAttribute("data-empty")).toBe("true");
		expect(fill?.style.transform).toBe("translate3d(-100%, 0px, 0px)");
		expect(document.querySelector(".inno-ui-slider")?.getAttribute("data-max")).toBeNull();
	});

	it("caches bounding rect on pointer enter and skips hover measurement while dragging", () => {
		render(<Harness />);
		const input = range();
		const rectSpy = vi.spyOn(input, "getBoundingClientRect").mockReturnValue({
			left: 0,
			right: 224,
			top: 0,
			bottom: 30,
			width: 224,
			height: 30,
			x: 0,
			y: 0,
			toJSON: () => ({}),
		});

		fireEvent.pointerEnter(input, { pointerType: "mouse" });
		expect(rectSpy).toHaveBeenCalledTimes(1);

		// Hovering across stops reuses the cached rect without forcing layout.
		fireEvent.pointerMove(input, { clientX: 112, pointerType: "mouse", buttons: 0 });
		fireEvent.pointerMove(input, { clientX: 212, pointerType: "mouse", buttons: 0 });
		expect(rectSpy).toHaveBeenCalledTimes(1);
		expect(document.querySelectorAll(".inno-ui-slider__stop")[2]?.getAttribute("data-hovered")).toBe("true");

		// Dragging clears hover state and does not re-measure layout.
		fireEvent.pointerDown(input, { pointerType: "mouse", buttons: 1 });
		fireEvent.pointerMove(input, { clientX: 112, pointerType: "mouse", buttons: 1 });
		expect(rectSpy).toHaveBeenCalledTimes(1);
		expect(document.querySelector('.inno-ui-slider__stop[data-hovered="true"]')).toBeNull();

		fireEvent.pointerUp(input, { pointerType: "mouse" });
		rectSpy.mockRestore();
	});

	it("keeps the visual layer mounted and avoids falling back to index 0 when options change", () => {
		const { rerender } = render(
			<Slider
				aria-label="Thinking level"
				options={[
					{ value: "off", label: "Off" },
					{ value: "low", label: "Low" },
					{ value: "high", label: "High" },
					{ value: "xhigh", label: "Max" },
				]}
				value="high"
				onValueChange={() => undefined}
				onValueCommit={() => undefined}
			/>,
		);
		const visualBefore = document.querySelector(".inno-ui-slider__visual");
		// Simulate an in-flight preview that does not exist in the next model's stops.
		fireEvent.change(range(), { target: { value: "2" } });
		rerender(
			<Slider
				aria-label="Thinking level"
				options={[
					{ value: "off", label: "Off" },
					{ value: "low", label: "Low" },
					{ value: "medium", label: "Medium" },
					{ value: "xhigh", label: "Max" },
				]}
				value="medium"
				onValueChange={() => undefined}
				onValueCommit={() => undefined}
			/>,
		);
		expect(document.querySelector(".inno-ui-slider__visual")).toBe(visualBefore);
		expect(range().value).toBe("2");
		expect(range().getAttribute("aria-valuetext")).toBe("Medium");
	});

	it("resynchronizes the MAX arrow and sparkles together when switching between two maxed-out models", () => {
		const { rerender } = render(
			<Slider
				aria-label="Thinking level"
				options={[
					{ value: "off", label: "Off" },
					{ value: "low", label: "Low" },
					{ value: "high", label: "High" },
				]}
				value="high"
				onValueChange={() => undefined}
				onValueCommit={() => undefined}
			/>,
		);
		const arrowBefore = document.querySelector(".inno-ui-slider__arrow-lane");
		const firstSparkleBefore = document.querySelector(".inno-ui-slider__sparkle");
		expect(arrowBefore).not.toBeNull();
		expect(firstSparkleBefore).not.toBeNull();

		rerender(
			<Slider
				aria-label="Thinking level"
				options={[
					{ value: "off", label: "Off" },
					{ value: "minimal", label: "Minimal" },
					{ value: "low", label: "Low" },
					{ value: "medium", label: "Medium" },
					{ value: "high", label: "High" },
				]}
				value="high"
				onValueChange={() => undefined}
				onValueCommit={() => undefined}
			/>,
		);
		// Both the arrow lane and the reused stop's sparkle remount together so their CSS animation clocks stay aligned.
		expect(document.querySelector(".inno-ui-slider__arrow-lane")).not.toBe(arrowBefore);
		expect(document.querySelector(".inno-ui-slider__sparkle")).not.toBe(firstSparkleBefore);
		expect(document.querySelectorAll(".inno-ui-slider__sparkle")).toHaveLength(4);
	});

	it("draws the top stop like any other when maxMotion is off", () => {
		render(
			<Slider
				aria-label="Budget"
				maxMotion={false}
				options={options}
				value="high"
				onValueChange={() => undefined}
				onValueCommit={() => undefined}
			/>,
		);
		const root = document.querySelector(".inno-ui-slider")!;
		// The cap core animates off data-tier="max" in CSS, so the tier must not be max either.
		expect(root.getAttribute("data-tier")).toBe("mid");
		expect(root.hasAttribute("data-max")).toBe(false);
		expect(document.querySelector(".inno-ui-slider__arrow-lane")).toBeNull();
		expect(document.querySelector(".inno-ui-slider__conduit")).toBeNull();
		expect(document.querySelector(".inno-ui-slider__sparkle")).toBeNull();
		expect(document.querySelector(".inno-ui-slider__seat-charge")).toBeNull();
	});

	it("stays inert while disabled", () => {
		render(<Harness disabled />);
		const input = range();
		expect(input.getAttribute("aria-disabled")).toBe("true");
		// The press is cancelled so the native range cannot move, yet it still bubbles to let an open popover dismiss.
		const event = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
		input.dispatchEvent(event);
		expect(event.defaultPrevented).toBe(true);
		fireEvent.change(input, { target: { value: "2" } });
		fireEvent.pointerUp(input);
		expect(screen.getByTestId("value").textContent).toBe("low");
		expect(document.querySelector(".inno-ui-slider__arrow-lane")).toBeNull();
		expect(document.querySelector(".inno-ui-slider__sparkle")).toBeNull();
	});

	it("keeps keyframe-animated MAX layers on CSS transform instead of standalone translate/scale utilities", () => {
		render(
			<Slider
				aria-label="Thinking level"
				options={options}
				value="high"
				onValueChange={() => undefined}
				onValueCommit={() => undefined}
			/>,
		);
		const fillMax = document.querySelector(".inno-ui-slider__fill-max")!;
		const seatCharge = document.querySelector(".inno-ui-slider__seat-charge")!;
		const corePeak = document.querySelector(".inno-ui-slider__core-peak")!;
		// Standalone `translate-*` / `scale-*` in Tailwind v4 compose multiplicatively with
		// `@keyframes` `transform:` rules and shift/squish the MAX aurora and cap charge.
		expect(fillMax.className).not.toMatch(/(?:^|\s)-?translate-/);
		expect(fillMax.className).toContain("[transform:translate3d(-50%,0,0)]");
		expect(seatCharge.className).not.toMatch(/(?:^|\s)scale-/);
		expect(corePeak.className).not.toMatch(/(?:^|\s)scale-/);
	});
});
