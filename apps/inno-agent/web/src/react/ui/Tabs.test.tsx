import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SegmentedControl, Tabs } from "./Tabs.js";
import { renderWithTooltipProvider } from "../test-utils.js";

afterEach(cleanup);

it.each([false, true])("shows only the close hint when hovering a closable tab's close icon (from tab=%s)", async (fromTab) => {
	renderWithTooltipProvider(<Tabs id="preview" ariaLabel="Previews" value="start" onValueChange={vi.fn()}
		items={[{ value: "start", label: "Start page", title: "Start page", close: { label: "Close preview", onClose: vi.fn() } }]} />);
	const tab = screen.getByRole("tab", { name: "Start page" });
	if (fromTab) {
		fireEvent.pointerMove(tab, { pointerType: "mouse" });
		expect((await screen.findByRole("tooltip")).textContent).toBe("Start page");
	}
	fireEvent.pointerMove(tab.querySelector("[data-inno-tab-close] svg")!, { pointerType: "mouse" });
	await waitFor(() => {
		expect(screen.getAllByRole("tooltip")).toHaveLength(1);
		expect(screen.getByRole("tooltip").textContent).toBe("Close preview");
	});
});

it("passes right-clicks on a tab trigger to the item's context menu handler", () => {
	const onContextMenu = vi.fn();
	render(
		<Tabs
			id="tabs"
			ariaLabel="Tabs"
			value="a"
			onValueChange={() => {}}
			items={[{ value: "a", label: "A", onContextMenu }, { value: "b", label: "B" }]}
		/>,
	);
	fireEvent.contextMenu(screen.getByRole("tab", { name: "A" }));
	expect(onContextMenu).toHaveBeenCalledTimes(1);
	fireEvent.contextMenu(screen.getByRole("tab", { name: "B" }));
	expect(onContextMenu).toHaveBeenCalledTimes(1);
});

it("renders the ghost variant with borderless sizing, closable padding, and hover-reveal close button", () => {
	renderWithTooltipProvider(
		<Tabs
			id="ghost-tabs"
			ariaLabel="Ghost tabs"
			variant="ghost"
			value="a"
			onValueChange={vi.fn()}
			items={[
				{ value: "a", label: "File A", close: { label: "Close A", onClose: vi.fn() } },
				{ value: "b", label: "File B" },
			]}
		/>,
	);
	const list = screen.getByRole("tablist", { name: "Ghost tabs" });
	expect(list.className).toContain("inno-ui-tabs--ghost");
	const closableTab = screen.getByRole("tab", { name: "File A" });
	const plainTab = screen.getByRole("tab", { name: "File B" });
	expect(closableTab.className).toContain("max-w-full");
	expect(closableTab.className).toContain("pr-[24px]");
	expect(closableTab.className).toContain("group/tab");
	expect(plainTab.className).toContain("pr-[10px]");
	const closeBtn = closableTab.querySelector("[data-inno-tab-close]");
	expect(closeBtn?.className).toContain("opacity-0");
	expect(closeBtn?.className).toContain("group-aria-[selected=true]/tab:opacity-100");
});

it("excludes collapsed rail options from keyboard navigation and hover until reopened", async () => {
	const onValueChange = vi.fn();
	const onValuePreview = vi.fn();
	const props = {
		value: "files",
		ariaLabel: "Sidebar views",
		onValueChange,
		onValuePreview,
		items: [{ value: "messages", label: "Messages" }, { value: "files", label: "Files" }],
	};
	const { rerender } = render(<SegmentedControl {...props} variant="rail" collapsed orientation="vertical" />);
	const messages = screen.getByRole("radio", { name: "Messages" });
	const hiddenFiles = screen.getAllByRole("radio", { hidden: true })[1] as HTMLButtonElement;
	expect(hiddenFiles.disabled).toBe(true);
	expect(hiddenFiles.hasAttribute("inert")).toBe(true);
	expect(hiddenFiles.tabIndex).toBe(-1);
	expect(messages.tabIndex).toBe(0);
	fireEvent.keyDown(messages, { key: "End" });
	fireEvent.keyDown(messages, { key: "ArrowDown" });
	fireEvent.pointerEnter(hiddenFiles);
	fireEvent.focus(hiddenFiles);
	expect(onValueChange).not.toHaveBeenCalled();
	expect(onValuePreview).not.toHaveBeenCalled();
	rerender(<SegmentedControl {...props} variant="rail" orientation="vertical" />);
	expect(screen.getByRole("radio", { name: "Files" })).toBe(hiddenFiles);
	expect(hiddenFiles.disabled).toBe(false);
	expect(hiddenFiles.hasAttribute("inert")).toBe(false);
	fireEvent.keyDown(messages, { key: "ArrowDown" });
	await waitFor(() => expect(document.activeElement).toBe(hiddenFiles));
	expect(onValueChange).toHaveBeenLastCalledWith("files");
});

it("morphs to longPressLabel after 150ms, fires onLongPress at threshold, and suppresses the trailing click", () => {
	vi.useFakeTimers();
	try {
		const onValueChange = vi.fn();
		const onLongPress = vi.fn();
		render(
			<SegmentedControl
				value="messages"
				ariaLabel="Sidebar views"
				onValueChange={onValueChange}
				items={[
					{ value: "messages", label: "Chat", longPressLabel: "Home", onLongPress, longPressMs: 550 },
					{ value: "files", label: "Files" },
				]}
			/>,
		);
		const button = screen.getByRole("radio", { name: "Chat" });
		const stack = button.querySelector(".inno-ui-segmented-control__label-stack");
		expect(stack?.getAttribute("data-show-hint")).toBeNull();

		fireEvent.pointerDown(button, { button: 0 });
		act(() => { vi.advanceTimersByTime(150); });
		expect(button.getAttribute("data-long-press-hint")).toBe("true");
		expect(stack?.getAttribute("data-show-hint")).toBe("true");
		expect(onLongPress).not.toHaveBeenCalled();

		act(() => { vi.advanceTimersByTime(400); });
		expect(onLongPress).toHaveBeenCalledTimes(1);
		expect(button.getAttribute("data-long-press-hint")).toBeNull();

		fireEvent.pointerUp(button);
		fireEvent.click(button);
		expect(onValueChange).not.toHaveBeenCalled();
	} finally {
		vi.useRealTimers();
	}
});

it("cancels long-press on early release or pointer leave and supports resting showLongPressLabel", () => {
	vi.useFakeTimers();
	try {
		const onValueChange = vi.fn();
		const onLongPress = vi.fn();
		const { rerender } = render(
			<SegmentedControl
				value="messages"
				ariaLabel="Sidebar views"
				onValueChange={onValueChange}
				items={[
					{ value: "messages", label: "Chat", longPressLabel: "Home", onLongPress, longPressMs: 550 },
					{ value: "files", label: "Files" },
				]}
			/>,
		);
		const button = screen.getByRole("radio", { name: "Chat" });
		fireEvent.pointerDown(button, { button: 0 });
		act(() => { vi.advanceTimersByTime(200); });
		fireEvent.pointerLeave(button);
		act(() => { vi.advanceTimersByTime(500); });
		expect(onLongPress).not.toHaveBeenCalled();
		expect(button.getAttribute("data-long-press-hint")).toBeNull();

		fireEvent.click(button);
		expect(onValueChange).toHaveBeenCalledWith("messages");

		rerender(
			<SegmentedControl
				value="messages"
				ariaLabel="Sidebar views"
				onValueChange={onValueChange}
				items={[
					{ value: "messages", label: "Chat", longPressLabel: "Home", showLongPressLabel: true },
					{ value: "files", label: "Files" },
				]}
			/>,
		);
		const stack = button.querySelector(".inno-ui-segmented-control__label-stack");
		expect(stack?.getAttribute("data-show-hint")).toBe("true");
		expect(button.getAttribute("data-long-press-hint")).toBeNull();
	} finally {
		vi.useRealTimers();
	}
});

it("applies the full-width modifier class only when fullWidth is enabled", () => {
	const props = {
		value: "current",
		ariaLabel: "Scope",
		onValueChange: vi.fn(),
		items: [{ value: "current", label: "Current" }, { value: "all", label: "All" }],
	};
	const { rerender } = render(<SegmentedControl {...props} />);
	const group = screen.getByRole("radiogroup", { name: "Scope" });
	expect(group.classList.contains("inno-ui-segmented-control--full-width")).toBe(false);

	rerender(<SegmentedControl {...props} fullWidth />);
	expect(group.classList.contains("inno-ui-segmented-control--full-width")).toBe(true);
});

it("renders sliding indicators for underline/pill Tabs and supports Delete/close without activating inactive tabs", async () => {
	const onValueChange = vi.fn();
	const onCloseSecond = vi.fn();
	const { container, rerender } = renderWithTooltipProvider(
		<Tabs
			id="demo-tabs"
			ariaLabel="Demo"
			variant="underline"
			value="first"
			onValueChange={onValueChange}
			items={[
				{ value: "first", label: "First" },
				{ value: "second", label: "Second", close: { label: "Close second", onClose: onCloseSecond } },
			]}
		/>,
	);
	expect(container.querySelector(".inno-ui-tabs__indicator")).toBeTruthy();
	expect(container.querySelector(".inno-ui-tabs__pill-indicator")).toBeNull();

	const secondTab = screen.getByRole("tab", { name: "Second" });
	const closeBtn = secondTab.querySelector("[data-inno-tab-close]")!;
	fireEvent.mouseDown(closeBtn);
	fireEvent.click(closeBtn);
	expect(onCloseSecond).toHaveBeenCalledTimes(1);
	expect(onValueChange).not.toHaveBeenCalled();

	fireEvent.keyDown(secondTab, { key: "Delete" });
	expect(onCloseSecond).toHaveBeenCalledTimes(2);

	const firstTab = screen.getByRole("tab", { name: "First" });
	firstTab.focus();
	fireEvent.keyDown(firstTab, { key: "ArrowRight" });
	await waitFor(() => expect(document.activeElement).toBe(secondTab));
	expect(onValueChange).toHaveBeenCalledWith("second");

	rerender(
		<Tabs
			id="demo-tabs"
			ariaLabel="Demo"
			variant="pill"
			value="first"
			onValueChange={onValueChange}
			items={[
				{ value: "first", label: "First" },
				{ value: "second", label: "Second" },
			]}
		/>,
	);
	expect(container.querySelector(".inno-ui-tabs__pill-indicator")).toBeTruthy();
	expect(container.querySelector(".inno-ui-tabs__indicator")).toBeNull();
});
