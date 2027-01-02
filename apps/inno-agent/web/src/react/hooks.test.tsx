import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { flushSharedResizeCallbacks, isLiveLayoutResizing, subscribeLiveLayoutResizeEnd, observePanelPosition, useHorizontalOverflow, useTitleMarquee, useUnsavedChangesGuard } from "./hooks.js";
import { hasNotebookUnsavedChanges, useNotebookStore } from "../stores/notebook-store.js";
import { SessionTitleOverflowText } from "./sidebar/SessionTitleOverflowText.js";

it("protects a Wiki draft or pending save across views and releases the guard on cleanup", () => {
	const initial = useNotebookStore.getInitialState();
	const blocked = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
	const { unmount } = renderHook(() => {
		useUnsavedChangesGuard(useNotebookStore((s) => s.isSavingPage || hasNotebookUnsavedChanges(s)));
	});
	try {
		expect(blocked()).toBe(false);
		act(() => useNotebookStore.setState({
			currentPage: { path: "wiki/notes.md", content: "base" }, editBuffer: "draft", isEditing: true,
		}));
		expect(blocked()).toBe(true);
		act(() => useNotebookStore.setState({ editBuffer: "base", isSavingPage: true }));
		expect(blocked()).toBe(true);
		act(() => useNotebookStore.setState({ isSavingPage: false }));
		expect(blocked()).toBe(false);
		act(() => useNotebookStore.setState({ editBuffer: "draft" }));
		unmount();
		expect(blocked()).toBe(false);
	} finally {
		cleanup();
		useNotebookStore.setState(initial, true);
	}
});

class MockResizeObserver {
	static instances: MockResizeObserver[] = [];
	private readonly cb: ResizeObserverCallback;
	readonly observed = new Set<Element>();

	constructor(cb: ResizeObserverCallback) {
		this.cb = cb;
		MockResizeObserver.instances.push(this);
	}

	observe(target: Element) {
		this.observed.add(target);
	}

	unobserve(target: Element) {
		this.observed.delete(target);
	}

	disconnect() {
		this.observed.clear();
	}

	trigger(target: Element, width = 0) {
		if (!this.observed.has(target)) return;
		this.cb([{ target, contentRect: { width } } as ResizeObserverEntry], this as unknown as ResizeObserver);
	}
}

function TitleProbe({ name, hovered }: { name: string; hovered: boolean }) {
	const state = useTitleMarquee<HTMLDivElement>(name, hovered);
	return (
		<div
			ref={state.titleViewportRef}
			data-testid="viewport"
			data-overflowing={String(state.titleOverflowing)}
			data-marquee={String(state.marqueeActive)}
			data-shift={String(state.marqueeShift)}
		>
			<span ref={state.titleMeasureRef} data-testid="measure">
				{name}
			</span>
		</div>
	);
}

function PreviewProbe({ text }: { text: string }) {
	const { ref, overflowing } = useHorizontalOverflow<HTMLDivElement>(text);
	return (
		<div ref={ref} data-testid="preview" data-overflowing={String(overflowing)}>
			{text}
		</div>
	);
}

describe("useTitleMarquee & useHorizontalOverflow", () => {
	beforeAll(() => {
		vi.stubGlobal("ResizeObserver", MockResizeObserver);
		vi.stubGlobal("requestAnimationFrame", undefined);
	});

	afterEach(() => {
		cleanup();
	});

	afterAll(() => {
		MockResizeObserver.instances = [];
		vi.unstubAllGlobals();
	});

	it("triggers overflow for 1px clip (e.g. trailing parenthesis) and pads marquee shift for crisp right fade", () => {
		const { getByTestId, rerender } = render(
			<TitleProbe name="Please analyze the attached file(s)" hovered={false} />,
		);
		const viewport = getByTestId("viewport");
		const measure = getByTestId("measure");

		vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue({ width: 150 } as DOMRect);
		vi.spyOn(measure, "getBoundingClientRect").mockReturnValue({ width: 151 } as DOMRect);

		act(() => {
			for (const observer of MockResizeObserver.instances) observer.trigger(viewport);
		});

		expect(viewport.getAttribute("data-overflowing")).toBe("true");
		expect(viewport.getAttribute("data-marquee")).toBe("false");
		expect(viewport.getAttribute("data-shift")).toBe("3");

		rerender(<TitleProbe name="Please analyze the attached file(s)" hovered />);
		expect(viewport.getAttribute("data-marquee")).toBe("true");
	});

	it("ignores subpixel noise <= 0.5px in useTitleMarquee", () => {
		const { getByTestId } = render(<TitleProbe name="Short title" hovered={false} />);
		const viewport = getByTestId("viewport");
		const measure = getByTestId("measure");

		vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue({ width: 150 } as DOMRect);
		vi.spyOn(measure, "getBoundingClientRect").mockReturnValue({ width: 150.4 } as DOMRect);

		act(() => {
			for (const observer of MockResizeObserver.instances) observer.trigger(viewport);
		});

		expect(viewport.getAttribute("data-overflowing")).toBe("false");
	});

	it("coalesces window measurements, waits for resize end and cancels on unmount", () => {
		vi.useFakeTimers();
		const measure = vi.fn();
		const stop = observePanelPosition(measure, []);
		try {
			window.dispatchEvent(new Event("resize"));
			window.dispatchEvent(new Event("resize"));
			expect(measure).not.toHaveBeenCalled();
			vi.advanceTimersByTime(20);
			expect(measure).toHaveBeenCalledOnce();
			document.body.setAttribute("data-window-resizing", "");
			window.dispatchEvent(new Event("resize"));
			vi.advanceTimersByTime(30);
			expect(measure).toHaveBeenCalledOnce();
			document.body.removeAttribute("data-window-resizing");
			flushSharedResizeCallbacks();
			vi.advanceTimersByTime(20);
			expect(measure).toHaveBeenCalledTimes(2);
			window.dispatchEvent(new Event("resize"));
			stop();
			vi.runOnlyPendingTimers();
			expect(measure).toHaveBeenCalledTimes(2);
		} finally {
			document.body.removeAttribute("data-window-resizing");
			stop();
			vi.useRealTimers();
		}
	});

	it("tracks subtitle horizontal overflow dynamically when container width shrinks", () => {
		const { getByTestId } = render(<PreviewProbe text="Please analyze the attached file(s)" />);
		const preview = getByTestId("preview");

		let clientWidth = 200;
		Object.defineProperty(preview, "scrollWidth", { configurable: true, get: () => 180 });
		Object.defineProperty(preview, "clientWidth", { configurable: true, get: () => clientWidth });

		act(() => {
			for (const observer of MockResizeObserver.instances) observer.trigger(preview);
		});
		expect(preview.getAttribute("data-overflowing")).toBe("false");

		// Simulate hover action buttons expanding and shrinking preview width below scrollWidth
		clientWidth = 150;
		act(() => {
			for (const observer of MockResizeObserver.instances) observer.trigger(preview);
		});
		expect(preview.getAttribute("data-overflowing")).toBe("true");
	});

	it("updates the session fade in both drag directions without remeasuring layout or waiting for release", () => {
		const { container } = render(<SessionTitleOverflowText text="制作鸡兔同笼概念展示交互页面" weightClass="font-normal" />);
		const title = container.querySelector<HTMLElement>(".inno-sidebar-title")!;
		const original = container.querySelector<HTMLElement>('[data-session-title-copy="original"]')!;
		const resize = (target: Element, width: number) => act(() => {
			for (const observer of MockResizeObserver.instances) observer.trigger(target, width);
		});
		const viewportRead = vi.spyOn(title, "getBoundingClientRect");
		const textRead = vi.spyOn(original, "getBoundingClientRect");
		document.body.classList.add("inno-ui-resizing-columns");
		try {
			resize(title, 210);
			resize(original, 180);
			expect(title.classList.contains("inno-session-overflow-fade")).toBe(false);
			resize(title, 179);
			expect(title.classList.contains("inno-session-overflow-fade")).toBe(true);
			resize(title, 179.5);
			expect(title.classList.contains("inno-session-overflow-fade")).toBe(false);
			resize(original, 190);
			expect(title.classList.contains("inno-session-overflow-fade")).toBe(true);
			expect(viewportRead).not.toHaveBeenCalled();
			expect(textRead).not.toHaveBeenCalled();
		} finally {
			document.body.classList.remove("inno-ui-resizing-columns");
			viewportRead.mockRestore();
			textRead.mockRestore();
		}
	});

	it("treats window resizing attributes as active live layout resizing", () => {
		expect(isLiveLayoutResizing()).toBe(false);
		document.body.dataset.windowLayoutResizing = "";
		expect(isLiveLayoutResizing()).toBe(true);
		delete document.body.dataset.windowLayoutResizing;

		document.body.dataset.windowResizing = "e";
		expect(isLiveLayoutResizing()).toBe(true);
		delete document.body.dataset.windowResizing;
		expect(isLiveLayoutResizing()).toBe(false);
	});

	it("defers overflow updates during column resize and flushes immediately on release", () => {
		vi.useFakeTimers();
		try {
			const { getByTestId } = render(<PreviewProbe text="Long subtitle text that initially overflows" />);
			const preview = getByTestId("preview");
			let clientWidth = 100;
			Object.defineProperty(preview, "scrollWidth", { configurable: true, get: () => 200 });
			Object.defineProperty(preview, "clientWidth", { configurable: true, get: () => clientWidth });

			act(() => {
				for (const observer of MockResizeObserver.instances) observer.trigger(preview);
			});
			expect(preview.getAttribute("data-overflowing")).toBe("true");

			// Simulate column drag widening: updates stay deferred while body class is active.
			document.body.classList.add("inno-ui-resizing-columns");
			clientWidth = 260;
			act(() => {
				for (const observer of MockResizeObserver.instances) observer.trigger(preview);
			});
			expect(preview.getAttribute("data-overflowing")).toBe("true");
			act(() => {
				flushSharedResizeCallbacks();
			});
			expect(preview.getAttribute("data-overflowing")).toBe("true");

			// On release, remove class and flush immediately without waiting 150ms.
			document.body.classList.remove("inno-ui-resizing-columns");
			act(() => {
				flushSharedResizeCallbacks();
			});
			expect(preview.getAttribute("data-overflowing")).toBe("false");

			// Timer was cleared so advancing 150ms is a no-op.
			clientWidth = 100;
			act(() => {
				vi.advanceTimersByTime(150);
			});
			expect(preview.getAttribute("data-overflowing")).toBe("false");
		} finally {
			document.body.classList.remove("inno-ui-resizing-columns");
			vi.useRealTimers();
		}
	});

	it("notifies subscribeLiveLayoutResizeEnd listeners only once live resize flags clear", () => {
		const onResizeEnd = vi.fn();
		const unsubscribe = subscribeLiveLayoutResizeEnd(onResizeEnd);
		try {
			document.body.classList.add("workspace-resizing");
			flushSharedResizeCallbacks();
			expect(onResizeEnd).not.toHaveBeenCalled();

			document.body.classList.remove("workspace-resizing");
			flushSharedResizeCallbacks();
			expect(onResizeEnd).toHaveBeenCalledTimes(1);

			unsubscribe();
			flushSharedResizeCallbacks();
			expect(onResizeEnd).toHaveBeenCalledTimes(1);
		} finally {
			document.body.classList.remove("workspace-resizing");
			unsubscribe();
		}
	});
});
