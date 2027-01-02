import { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResizeHandle } from "./ResizeHandle.js";
import * as hooks from "../hooks.js";

function pointer(target: HTMLElement | Window, type: string, clientX: number, pointerId = 1, buttons = 0, clientY = 100) {
	const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons, clientX, clientY });
	Object.defineProperty(event, "pointerId", { value: pointerId });
	fireEvent(target, event);
}

// Drag moves are applied once per animation frame; let the pending frame run.
async function flushFrame() {
	await act(async () => {
		await new Promise((resolve) => requestAnimationFrame(resolve));
	});
}

function Splitter({ onChange = vi.fn() }: { onChange?: (value: number) => void }) {
	const [value, setValue] = useState(246);
	return <ResizeHandle aria-label="Resize" value={value} min={220} max={480} onValueChange={(next) => { setValue(next); onChange(next); }} />;
}

afterEach(cleanup);

describe("ResizeHandle", () => {
	it("resizes with the captured pointer and clamps to the available range", async () => {
		render(<Splitter />);
		const handle = screen.getByRole("separator", { name: "Resize" });
		pointer(handle, "pointerdown", 300);
		pointer(window, "pointermove", 360, 2);
		await flushFrame();
		expect(handle.getAttribute("aria-valuenow")).toBe("246");
		pointer(window, "pointermove", 360);
		await flushFrame();
		expect(handle.getAttribute("aria-valuenow")).toBe("306");
		pointer(window, "pointermove", 1000);
		await flushFrame();
		expect(handle.getAttribute("aria-valuenow")).toBe("480");
		pointer(window, "pointermove", 0);
		await flushFrame();
		expect(handle.getAttribute("aria-valuenow")).toBe("220");
		pointer(window, "pointerup", 360);
		expect(handle.getAttribute("aria-valuenow")).toBe("306");
		expect(document.body.classList.contains("inno-ui-resizing-columns")).toBe(false);
		pointer(window, "pointermove", 400);
		await flushFrame();
		expect(handle.getAttribute("aria-valuenow")).toBe("306");
		// Pointer styling must not blur the splitter: keyboard sizing stays ready.
		expect(document.activeElement).toBe(handle);
		fireEvent.keyDown(handle, { key: "ArrowRight" });
		expect(handle.getAttribute("aria-valuenow")).toBe("314");
	});

	it("applies at most one width update per frame during a drag", async () => {
		const onChange = vi.fn();
		render(<Splitter onChange={onChange} />);
		const handle = screen.getByRole("separator", { name: "Resize" });
		pointer(handle, "pointerdown", 300);
		pointer(window, "pointermove", 360);
		pointer(window, "pointermove", 400);
		expect(onChange).not.toHaveBeenCalled();
		await flushFrame();
		expect(onChange).toHaveBeenCalledExactlyOnceWith(346);
		pointer(window, "pointerup", 400);
		expect(handle.getAttribute("aria-valuenow")).toBe("346");
	});

	it.each(["Escape", "pointercancel"])("restores the starting width on %s", (cancel) => {
		render(<Splitter />);
		const handle = screen.getByRole("separator", { name: "Resize" });
		pointer(handle, "pointerdown", 300);
		pointer(window, "pointermove", 360);
		if (cancel === "Escape") fireEvent.keyDown(handle, { key: "Escape" });
		else pointer(window, cancel, 360);
		expect(handle.getAttribute("aria-valuenow")).toBe("246");
		expect(document.body.classList.contains("inno-ui-resizing-columns")).toBe(false);
	});

	it("keeps dragging when lostpointercapture fires while the button is still pressed", async () => {
		render(<Splitter />);
		const handle = screen.getByRole("separator", { name: "Resize" });
		pointer(handle, "pointerdown", 300, 1, 1);
		pointer(window, "pointermove", 360, 1, 1);
		await flushFrame();
		expect(handle.getAttribute("aria-valuenow")).toBe("306");
		pointer(window, "lostpointercapture", 360, 1, 1);
		expect(document.body.classList.contains("inno-ui-resizing-columns")).toBe(true);
		expect(handle.getAttribute("aria-valuenow")).toBe("306");
		pointer(window, "pointermove", 400, 1, 1);
		pointer(window, "pointerup", 400, 1, 0);
		expect(handle.getAttribute("aria-valuenow")).toBe("346");
		expect(document.body.classList.contains("inno-ui-resizing-columns")).toBe(false);
	});

	it.each(["lostpointercapture", "blur"])("commits the latest dragged width on %s after release", (end) => {
		render(<Splitter />);
		const handle = screen.getByRole("separator", { name: "Resize" });
		pointer(handle, "pointerdown", 300, 1, 1);
		pointer(window, "pointermove", 360, 1, 1);
		if (end === "lostpointercapture") pointer(window, "lostpointercapture", 360, 1, 0);
		else fireEvent.blur(window);
		expect(handle.getAttribute("aria-valuenow")).toBe("306");
		expect(document.body.classList.contains("inno-ui-resizing-columns")).toBe(false);
	});

	it("supports keyboard sizing and range endpoints", () => {
		render(<Splitter />);
		const handle = screen.getByRole("separator", { name: "Resize" });
		fireEvent.keyDown(handle, { key: "ArrowRight" });
		expect(handle.getAttribute("aria-valuenow")).toBe("254");
		fireEvent.keyDown(handle, { key: "ArrowLeft", shiftKey: true });
		expect(handle.getAttribute("aria-valuenow")).toBe("222");
		fireEvent.keyDown(handle, { key: "Home" });
		expect(handle.getAttribute("aria-valuenow")).toBe("220");
		fireEvent.keyDown(handle, { key: "End" });
		expect(handle.getAttribute("aria-valuenow")).toBe("480");
	});

	it("uses vertical movement and only commits successful changes to the height", async () => {
		const onCommit = vi.fn();
		function RowSplitter() {
			const [height, setHeight] = useState(288);
			return <ResizeHandle axis="y" aria-label="Height" value={height} min={160} max={960}
				onValueChange={setHeight} onValueCommit={onCommit} />;
		}

		render(<RowSplitter />);
		const handle = screen.getByRole("separator", { name: "Height" });
		expect(handle.getAttribute("data-orientation")).toBe("horizontal");
		pointer(handle, "pointerdown", 200);
		pointer(window, "pointermove", 300, 1, 1, 156);
		await flushFrame();
		expect(handle.getAttribute("aria-valuenow")).toBe("344");
		expect(onCommit).not.toHaveBeenCalled();
		fireEvent.keyDown(handle, { key: "Escape" });
		expect(handle.getAttribute("aria-valuenow")).toBe("288");
		expect(onCommit).not.toHaveBeenCalled();

		pointer(handle, "pointerdown", 200);
		pointer(window, "pointerup", 300, 1, 0, 164);
		expect(onCommit).toHaveBeenNthCalledWith(1, 352);
		fireEvent.keyDown(handle, { key: "ArrowDown" });
		expect(onCommit).toHaveBeenNthCalledWith(2, 360);
	});

	it("releases an unfinished resize and its global listeners on unmount", () => {
		const onChange = vi.fn();
		const { unmount } = render(<Splitter onChange={onChange} />);
		pointer(screen.getByRole("separator", { name: "Resize" }), "pointerdown", 300);
		pointer(window, "pointermove", 360);
		unmount();
		expect(onChange).toHaveBeenLastCalledWith(246);
		expect(document.body.classList.contains("inno-ui-resizing-columns")).toBe(false);
		onChange.mockClear();
		pointer(window, "pointermove", 400);
		expect(onChange).not.toHaveBeenCalled();
	});

	it("previews collapse past threshold and removes the body resizing class synchronously before invoking onCollapse on release", async () => {
		let resizingClassDuringCollapse: boolean | null = null;
		const onCollapse = vi.fn(() => {
			resizingClassDuringCollapse = document.body.classList.contains("inno-ui-resizing-columns");
		});
		const onCollapsePreviewChange = vi.fn();
		const onCommit = vi.fn();
		function CollapsibleSplitter() {
			const [value, setValue] = useState(300);
			return (
				<ResizeHandle
					aria-label="Collapsible"
					value={value}
					min={220}
					max={480}
					onValueChange={setValue}
					onValueCommit={onCommit}
					onCollapse={onCollapse}
					onCollapsePreviewChange={onCollapsePreviewChange}
				/>
			);
		}
		render(<CollapsibleSplitter />);
		pointer(screen.getByRole("separator", { name: "Collapsible" }), "pointerdown", 300);
		expect(document.body.classList.contains("inno-ui-resizing-columns")).toBe(true);
		pointer(window, "pointermove", 120);
		await flushFrame();
		// Still holding pointer: visually collapsed via preview, but drag stays alive for regret.
		expect(onCollapsePreviewChange).toHaveBeenCalledExactlyOnceWith(true);
		expect(onCollapse).not.toHaveBeenCalled();
		expect(document.body.classList.contains("inno-ui-resizing-columns")).toBe(true);
		pointer(window, "pointerup", 120);
		expect(onCollapse).toHaveBeenCalledTimes(1);
		expect(onCommit).not.toHaveBeenCalled();
		expect(resizingClassDuringCollapse).toBe(false);
	});

	it("lets the user drag back outward before release to cancel collapse (with hysteresis) and resume resizing", async () => {
		const onCollapse = vi.fn();
		const onCollapsePreviewChange = vi.fn();
		const onCommit = vi.fn();
		function CollapsibleSplitter() {
			const [value, setValue] = useState(300);
			return (
				<ResizeHandle
					aria-label="Collapsible"
					value={value}
					min={220}
					max={480}
					onValueChange={setValue}
					onValueCommit={onCommit}
					onCollapse={onCollapse}
					onCollapsePreviewChange={onCollapsePreviewChange}
				/>
			);
		}
		render(<CollapsibleSplitter />);
		const handle = screen.getByRole("separator", { name: "Collapsible" });
		pointer(handle, "pointerdown", 300);
		// Cross collapse edge: rawValue = 300 + (120 - 300) = 120 (<= 220 - 100).
		pointer(window, "pointermove", 120);
		await flushFrame();
		expect(onCollapsePreviewChange).toHaveBeenLastCalledWith(true);
		// Minor outward jitter inside 20px hysteresis (rawValue = 139) keeps collapse armed.
		pointer(window, "pointermove", 139);
		await flushFrame();
		expect(onCollapsePreviewChange).toHaveBeenCalledTimes(1);
		// Pulling back outward past hysteresis (rawValue = 140) cancels collapse preview.
		pointer(window, "pointermove", 140);
		await flushFrame();
		expect(onCollapsePreviewChange).toHaveBeenLastCalledWith(false);
		expect(handle.getAttribute("aria-valuenow")).toBe("220");
		// Continuing outward resizes normally and commits on release without collapsing.
		pointer(window, "pointermove", 280);
		await flushFrame();
		expect(handle.getAttribute("aria-valuenow")).toBe("280");
		pointer(window, "pointerup", 280);
		expect(onCollapse).not.toHaveBeenCalled();
		expect(onCommit).toHaveBeenCalledExactlyOnceWith(280);
	});

	it.each(["Escape", "pointercancel"])("cancels an armed collapse on %s without invoking onCollapse", async (cancel) => {
		const onCollapse = vi.fn();
		const onCollapsePreviewChange = vi.fn();
		function CollapsibleSplitter() {
			const [value, setValue] = useState(300);
			return (
				<ResizeHandle
					aria-label="Collapsible"
					value={value}
					min={220}
					max={480}
					onValueChange={setValue}
					onCollapse={onCollapse}
					onCollapsePreviewChange={onCollapsePreviewChange}
				/>
			);
		}
		render(<CollapsibleSplitter />);
		const handle = screen.getByRole("separator", { name: "Collapsible" });
		pointer(handle, "pointerdown", 300);
		pointer(window, "pointermove", 120);
		await flushFrame();
		expect(onCollapsePreviewChange).toHaveBeenLastCalledWith(true);
		if (cancel === "Escape") fireEvent.keyDown(handle, { key: "Escape" });
		else pointer(window, cancel, 120);
		expect(onCollapsePreviewChange).toHaveBeenLastCalledWith(false);
		expect(onCollapse).not.toHaveBeenCalled();
		expect(handle.getAttribute("aria-valuenow")).toBe("300");
		expect(document.body.classList.contains("inno-ui-resizing-columns")).toBe(false);
	});

	it("evaluates functional max getters dynamically during resize and End key", () => {
		let maxBound = 320;
		function DynamicSplitter() {
			const [value, setValue] = useState(246);
			return <ResizeHandle aria-label="Dynamic" value={value} min={220} max={() => maxBound} onValueChange={setValue} />;
		}
		render(<DynamicSplitter />);
		const handle = screen.getByRole("separator", { name: "Dynamic" });
		fireEvent.keyDown(handle, { key: "End" });
		expect(handle.getAttribute("aria-valuenow")).toBe("320");
		maxBound = 400;
		fireEvent.keyDown(handle, { key: "End" });
		expect(handle.getAttribute("aria-valuenow")).toBe("400");
	});

	it("flushes shared resize callbacks on x-axis release but not y-axis release", () => {
		const flushSpy = vi.spyOn(hooks, "flushSharedResizeCallbacks");
		const { unmount: unmountX } = render(<Splitter />);
		pointer(screen.getByRole("separator", { name: "Resize" }), "pointerdown", 300);
		pointer(window, "pointerup", 320);
		expect(flushSpy).toHaveBeenCalledTimes(1);
		unmountX();

		flushSpy.mockClear();
		function RowSplitter() {
			const [height, setHeight] = useState(288);
			return <ResizeHandle axis="y" aria-label="Height" value={height} min={160} max={960} onValueChange={setHeight} />;
		}
		const { unmount: unmountY } = render(<RowSplitter />);
		pointer(screen.getByRole("separator", { name: "Height" }), "pointerdown", 200);
		pointer(window, "pointerup", 200, 1, 0, 220);
		expect(flushSpy).not.toHaveBeenCalled();
		unmountY();
		flushSpy.mockRestore();
	});
});
