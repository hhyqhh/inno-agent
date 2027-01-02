// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { onWorkspaceSlideEnd, waitForWorkspaceSlide } from "./workspace-slide.js";

class Slide {
	transitionProperty = "width";
	playState = "running";
	done = Promise.withResolvers<void>();
	finished = this.done.promise;
}

afterEach(() => vi.unstubAllGlobals());

it("holds expensive initialization through a reversal, ignoring other animations", async () => {
	vi.stubGlobal("CSSTransition", Slide);
	const panel = document.createElement("aside");
	panel.className = "workspace-panel";
	panel.dataset.animateWidth = "";
	const first = new Slide();
	const reverse = new Slide();
	const fade = new Slide();
	fade.transitionProperty = "opacity";
	let active = first;
	Object.defineProperty(panel, "getAnimations", { value: () => [fade, active] });
	const run = vi.fn();
	const task = waitForWorkspaceSlide(panel).then(run);
	active = reverse;
	first.done.reject(new Error("reversed"));
	await Promise.resolve();
	await Promise.resolve();
	expect(run).not.toHaveBeenCalled();
	reverse.done.resolve();
	await task;
	expect(run).toHaveBeenCalledOnce();
});

it("does not delay a stationary or reduced-motion editor", async () => {
	const host = document.createElement("div");
	host.className = "workspace-panel";
	const getAnimations = vi.fn();
	host.getAnimations = getAnimations;
	await waitForWorkspaceSlide(host);
	expect(getAnimations).not.toHaveBeenCalled();
});

it("keeps the viewport stable past a slow first paint and settles once after cancellation", async () => {
	vi.useFakeTimers();
	try {
		vi.stubGlobal("CSSTransition", Slide);
		const panel = document.createElement("aside");
		panel.className = "workspace-panel";
		panel.dataset.animateWidth = "";
		const slide = new Slide();
		Object.defineProperty(panel, "getAnimations", { value: () => [slide] });
		const settle = vi.fn();
		const cleanup = onWorkspaceSlideEnd(panel, () => true, settle);
		await vi.advanceTimersByTimeAsync(300);
		expect(settle).not.toHaveBeenCalled();
		slide.done.reject(new Error("cancelled"));
		await vi.advanceTimersByTimeAsync(0);
		expect(settle).toHaveBeenCalledOnce();
		cleanup();
	} finally { vi.useRealTimers(); }
});
