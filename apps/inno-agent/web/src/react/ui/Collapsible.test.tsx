import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Collapsible } from "./Collapsible.js";

vi.mock("motion/react", async () => {
	const actual = await vi.importActual<typeof import("motion/react")>("motion/react");
	return { ...actual, useReducedMotion: () => false };
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

function stubAnimationFrames() {
	let nextId = 1;
	const queue = new Map<number, FrameRequestCallback>();
	vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
		const id = nextId++;
		queue.set(id, cb);
		return id;
	});
	vi.stubGlobal("cancelAnimationFrame", (id: number) => {
		queue.delete(id);
	});
	return () => {
		const pending = Array.from(queue.values());
		queue.clear();
		for (const cb of pending) cb(0);
	};
}

describe("Collapsible modal fallback timer", () => {
	it("waits until 320ms before settling an opening modal collapsible without transitionend", () => {
		vi.useFakeTimers();
		const flushFrames = stubAnimationFrames();

		const { container, rerender } = render(
			<Collapsible open={false} duration="modal">
				<div>content</div>
			</Collapsible>,
		);

		rerender(
			<Collapsible open duration="modal">
				<div>content</div>
			</Collapsible>,
		);

		const el = container.querySelector<HTMLElement>(".inno-ui-collapsible")!;
		expect(el.getAttribute("data-state")).toBe("closed");

		act(() => {
			flushFrames();
			flushFrames();
		});
		expect(el.getAttribute("data-state")).toBe("open");
		expect(el.getAttribute("data-settled")).toBeNull();

		act(() => {
			vi.advanceTimersByTime(240);
		});
		expect(el.getAttribute("data-settled")).toBeNull();

		act(() => {
			vi.advanceTimersByTime(79);
		});
		expect(el.getAttribute("data-settled")).toBeNull();

		act(() => {
			vi.advanceTimersByTime(1);
		});
		expect(el.getAttribute("data-settled")).toBe("true");
	});

	it("waits until 320ms before unmounting a closing modal collapsible without transitionend", () => {
		vi.useFakeTimers();
		stubAnimationFrames();

		const { container, rerender } = render(
			<Collapsible open duration="modal">
				<div>content</div>
			</Collapsible>,
		);
		expect(container.querySelector(".inno-ui-collapsible")?.getAttribute("data-settled")).toBe("true");

		rerender(
			<Collapsible open={false} duration="modal">
				<div>content</div>
			</Collapsible>,
		);
		expect(container.querySelector(".inno-ui-collapsible")?.getAttribute("data-state")).toBe("closed");

		act(() => {
			vi.advanceTimersByTime(240);
		});
		expect(container.querySelector(".inno-ui-collapsible")).not.toBeNull();

		act(() => {
			vi.advanceTimersByTime(80);
		});
		expect(container.querySelector(".inno-ui-collapsible")).toBeNull();
	});

	it("still settles immediately when grid-template-rows transitionend fires before 320ms", () => {
		vi.useFakeTimers();
		const flushFrames = stubAnimationFrames();

		const { container, rerender } = render(
			<Collapsible open={false} duration="modal">
				<div>content</div>
			</Collapsible>,
		);
		rerender(
			<Collapsible open duration="modal">
				<div>content</div>
			</Collapsible>,
		);

		const el = container.querySelector<HTMLElement>(".inno-ui-collapsible")!;
		act(() => {
			flushFrames();
			flushFrames();
		});
		expect(el.getAttribute("data-settled")).toBeNull();

		act(() => {
			const event = new Event("transitionend", { bubbles: true });
			Object.defineProperty(event, "propertyName", { value: "grid-template-rows" });
			el.dispatchEvent(event);
		});
		expect(el.getAttribute("data-settled")).toBe("true");
	});

	it("keeps keepMounted panels clipped while opening until transitionend or fallbackMs", () => {
		vi.useFakeTimers();
		stubAnimationFrames();

		const { container, rerender } = render(
			<Collapsible open={false} keepMounted duration="modal" fallbackMs={430}>
				<div>content</div>
			</Collapsible>,
		);

		const el = container.querySelector<HTMLElement>(".inno-ui-collapsible")!;
		expect(el.getAttribute("data-state")).toBe("closed");
		expect(el.getAttribute("data-settled")).toBeNull();

		rerender(
			<Collapsible open keepMounted duration="modal" fallbackMs={430}>
				<div>content</div>
			</Collapsible>,
		);

		// Pre-mounted panels open in the same commit but must not release overflow clipping early.
		expect(el.getAttribute("data-state")).toBe("open");
		expect(el.getAttribute("data-settled")).toBeNull();

		act(() => {
			vi.advanceTimersByTime(330);
		});
		expect(el.getAttribute("data-settled")).toBeNull();

		act(() => {
			vi.advanceTimersByTime(100);
		});
		expect(el.getAttribute("data-settled")).toBe("true");

		// Closing immediately re-engages overflow clipping without unmounting.
		rerender(
			<Collapsible open={false} keepMounted duration="modal" fallbackMs={430}>
				<div>content</div>
			</Collapsible>,
		);
		expect(el.getAttribute("data-state")).toBe("closed");
		expect(el.getAttribute("data-settled")).toBeNull();
	});
});
