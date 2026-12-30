import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { REDUCE_MOTION_CHANGED_EVENT } from "../../utils/reduce-motion.js";
import { useViewMotion } from "./motion.js";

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
