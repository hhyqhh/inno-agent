// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentTraceTimeline } from "./AgentTraceTimeline.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (_key: string, fallback: string) => fallback }),
}));
vi.mock("../MarkdownArtifact.js", () => ({
	MarkdownArtifact: ({ content }: { content: string }) => <div>{content}</div>,
}));

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

function mountBody() {
	const observers: Array<{ callback: ResizeObserverCallback; target?: Element; disconnect: ReturnType<typeof vi.fn> }> = [];
	vi.stubGlobal("ResizeObserver", class {
		callback: ResizeObserverCallback;
		target?: Element;
		disconnect = vi.fn();
		constructor(callback: ResizeObserverCallback) { this.callback = callback; observers.push(this); }
		observe(target: Element) { this.target = target; }
		unobserve() {}
	});
	const pendingFrames = new Map<number, FrameRequestCallback>();
	let nextFrameId = 1;
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
		const id = nextFrameId++;
		pendingFrames.set(id, callback);
		return id;
	});
	vi.stubGlobal("cancelAnimationFrame", (id: number) => {
		pendingFrames.delete(id);
	});
	// LiveTraceBody only pins a height watermark while a step is actively streaming
	// (isSending && open status); settled steps reflow freely without an observer.
	const view = render(<AgentTraceTimeline showText liveBodies isSending steps={[
		{ id: "reply", kind: "answer", status: "running", title: "回复", text: "A long reply" },
	]} />);
	const body = view.container.querySelector<HTMLElement>(".inno-trace-body")!;
	const observer = observers.find((item) => item.target === body)!;
	let naturalHeight = 400;
	Object.defineProperty(body, "offsetHeight", { get: () => Math.max(naturalHeight, Number.parseFloat(body.style.minHeight) || 0) });
	return {
		...view, body, observer,
		resize(width: number, height: number) {
			naturalHeight = height;
			const box = [{ inlineSize: width, blockSize: height }];
			const entry: ResizeObserverEntry = {
				target: body, contentRect: new DOMRect(0, 0, width, height),
				borderBoxSize: box, contentBoxSize: box, devicePixelContentBoxSize: box,
			};
			act(() => {
				observer.callback([entry], {} as ResizeObserver);
				for (const [id, cb] of Array.from(pendingFrames.entries())) {
					pendingFrames.delete(id);
					cb(0);
				}
			});
		},
	};
}

describe("trace body height after window resize", () => {
	it("releases the narrow layout's height when the message becomes wider", () => {
		const view = mountBody();
		view.resize(780, 400);
		view.resize(320, 1400);
		expect(view.body.style.minHeight).toBe("1400px");
		view.resize(780, 400);
		expect(view.body.offsetHeight).toBe(400);
	});

	it("still protects a streaming reparse from shrinking at the same width", () => {
		const view = mountBody();
		view.resize(320, 1400);
		view.resize(320, 100);
		expect(view.body.offsetHeight).toBe(1400);
		view.resize(780, 400);
		view.resize(780, 100);
		expect(view.body.offsetHeight).toBe(400);
	});

	it("disconnects the observer when its message unmounts", () => {
		const view = mountBody();
		view.resize(780, 400);
		view.unmount();
		expect(view.observer.disconnect).toHaveBeenCalled();
	});
});
