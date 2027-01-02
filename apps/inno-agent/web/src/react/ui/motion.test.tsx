import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { REDUCE_MOTION_CHANGED_EVENT } from "../../utils/reduce-motion.js";
import { animateView, useViewMotion } from "./motion.js";

function Panel({ detail }: { detail: boolean }) {
	const ref = useViewMotion(detail, "page", detail ? 1 : 0);
	return <div ref={ref} data-testid="pane" />;
}

const original = document.documentElement.dataset.reduceMotion;
afterEach(() => {
	cleanup();
	if (original === undefined) delete document.documentElement.dataset.reduceMotion;
	else document.documentElement.dataset.reduceMotion = original;
});

it("animates only navigation, cancels on reversal and restores the list offset", () => {
	document.documentElement.dataset.reduceMotion = "off";
	const { getByTestId, rerender } = render(<Panel detail={false} />);
	const pane = getByTestId("pane");
	const cancel = vi.fn();
	const animate = vi.fn(() => ({ cancel }));
	Object.defineProperty(pane, "animate", { value: animate });
	pane.scrollTop = 175;
	fireEvent.scroll(pane);
	rerender(<Panel detail={true} />);
	expect(pane.scrollTop).toBe(0);
	rerender(<Panel detail={true} />);
	expect(animate).toHaveBeenCalledTimes(1);
	rerender(<Panel detail={false} />);
	expect(cancel).toHaveBeenCalledOnce();
	expect(pane.scrollTop).toBe(175);
	expect(animate).toHaveBeenCalledTimes(2);
});

it("stops a running entrance and skips the next one when reduced motion is enabled", () => {
	document.documentElement.dataset.reduceMotion = "off";
	const { getByTestId, rerender } = render(<Panel detail={false} />);
	const cancel = vi.fn();
	const animate = vi.fn(() => ({ cancel }));
	Object.defineProperty(getByTestId("pane"), "animate", { value: animate });
	rerender(<Panel detail />);
	document.documentElement.dataset.reduceMotion = "on";
	window.dispatchEvent(new Event(REDUCE_MOTION_CHANGED_EVENT));
	expect(cancel).toHaveBeenCalledOnce();
	rerender(<Panel detail={false} />);
	expect(animate).toHaveBeenCalledOnce();
});

it("avoids animating scale on text views while keeping icon lead pops", () => {
	document.documentElement.dataset.reduceMotion = "off";
	const root = document.createElement("div");
	const lead = document.createElement("span");
	lead.setAttribute("data-view-lead", "");
	const body = document.createElement("div");
	body.setAttribute("data-view-body", "");
	root.append(lead, body);

	const rootAnimate = vi.fn((_keyframes: Keyframe[] | PropertyIndexedKeyframes | null) => ({ cancel: vi.fn() }));
	const leadAnimate = vi.fn((_keyframes: Keyframe[] | PropertyIndexedKeyframes | null) => ({ cancel: vi.fn() }));
	const bodyAnimate = vi.fn((_keyframes: Keyframe[] | PropertyIndexedKeyframes | null) => ({ cancel: vi.fn() }));
	Object.defineProperty(root, "animate", { value: rootAnimate });
	Object.defineProperty(lead, "animate", { value: leadAnimate });
	Object.defineProperty(body, "animate", { value: bodyAnimate });

	animateView(root, "sheet", 1);
	expect(rootAnimate.mock.calls[0]?.[0]).toEqual([
		{ opacity: 0.25, translate: "0 12px" },
		{ opacity: 1, translate: "0 0" },
	]);
	expect(bodyAnimate.mock.calls[0]?.[0]).toEqual([
		{ opacity: 0.35, translate: "0 7px" },
		{ opacity: 1, translate: "0 0" },
	]);

	rootAnimate.mockClear();
	leadAnimate.mockClear();
	bodyAnimate.mockClear();
	animateView(root, "page", 1);
	expect(rootAnimate.mock.calls[0]?.[0]).toEqual([
		{ opacity: 0.22, translate: "14px 0" },
		{ opacity: 1, translate: "0 0" },
	]);
	expect(leadAnimate.mock.calls[0]?.[0]).toEqual([
		{ opacity: 0.5, scale: 0.88 },
		{ opacity: 1, scale: 1 },
	]);

	leadAnimate.mockClear();
	bodyAnimate.mockClear();
	animateView(root, "shuffle", 1);
	expect(leadAnimate.mock.calls[0]?.[0]).toEqual([
		{ opacity: 0.15, translate: "0 7px" },
		{ opacity: 1, translate: "0 0" },
	]);
});
