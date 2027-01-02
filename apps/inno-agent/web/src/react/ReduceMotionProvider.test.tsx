import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { applyReduceMotion, REDUCE_MOTION_STORAGE_KEY } from "../utils/reduce-motion.js";
import { ReduceMotionProvider } from "./ReduceMotionProvider.js";
import { useUITransition } from "./ui/motion.js";
import { WorkingLogo } from "./ui/BrandLogo.js";

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	delete document.documentElement.dataset.reduceMotion;
	delete document.documentElement.dataset.effectiveMotion;
	localStorage.removeItem(REDUCE_MOTION_STORAGE_KEY);
});

function Probe() {
	const transition = useUITransition("layout");
	return <output>{transition.duration}</output>;
}

it("keeps layout motion in step with app overrides and live system changes", () => {
	const media = Object.assign(new EventTarget(), { matches: true, addListener: vi.fn() });
	vi.stubGlobal("matchMedia", () => media);
	applyReduceMotion("off");
	const { container } = render(<ReduceMotionProvider><Probe /></ReduceMotionProvider>);
	expect(container.textContent).toBe("0.22");
	act(() => applyReduceMotion("system"));
	expect(container.textContent).toBe("0");
	act(() => {
		media.matches = false;
		media.dispatchEvent(new Event("change"));
	});
	expect(container.textContent).toBe("0.22");
	expect(document.documentElement.dataset.effectiveMotion).toBe("full");
	act(() => applyReduceMotion("on"));
	expect(container.textContent).toBe("0");
	act(() => applyReduceMotion("off"));
	expect(container.textContent).toBe("0.22");
});

it("animates visible loading marks together and resumes after scrolling back into view", () => {
	const frames = new Map<number, FrameRequestCallback>();
	let handle = 0;
	vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
		frames.set(++handle, cb);
		return handle;
	});
	vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
	const observed = new Map<Element, (visible: boolean) => void>();
	vi.stubGlobal("IntersectionObserver", class {
		constructor(private callback: (entries: { target: Element; isIntersecting: boolean }[]) => void) {}
		observe(target: Element) {
			observed.set(target, (isIntersecting) => this.callback([{ target, isIntersecting }]));
		}
		unobserve(target: Element) { observed.delete(target); }
		disconnect() { observed.clear(); }
	});
	applyReduceMotion("off");
	const { container, unmount } = render(<ReduceMotionProvider><WorkingLogo /><WorkingLogo /></ReduceMotionProvider>);
	const marks = container.querySelectorAll("svg");
	const tick = (time: number) => {
		const callbacks = [...frames.values()];
		frames.clear();
		for (const callback of callbacks) callback(time);
	};
	for (const show of observed.values()) show(true);
	expect(frames.size).toBe(1);
	const now = performance.now();
	tick(now);
	const d = () => marks[0].querySelector("path")?.getAttribute("d");
	const initial = d();
	tick(now + 250);
	expect(d()).not.toBe(initial);
	expect(marks[1].querySelector("path")?.getAttribute("d")).toBe(d());
	for (const show of observed.values()) show(false);
	expect(frames.size).toBe(0);
	observed.get(marks[0])!(true);
	expect(frames.size).toBe(1);
	act(() => applyReduceMotion("on"));
	expect(frames.size).toBe(0);
	act(() => applyReduceMotion("off"));
	observed.get(marks[0])!(true);
	expect(frames.size).toBe(1);
	unmount();
	expect(frames.size).toBe(0);
	expect(observed.size).toBe(0);
});
