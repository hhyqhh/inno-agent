import { useRef, useState } from "react";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { afterEach, expect, it, vi } from "vitest";
import { ContextMenu } from "./ContextMenu.js";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "./Menu.js";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "./Popover.js";
import { Select, SelectContent, SelectOption, SelectTrigger, SelectValue } from "./Select.js";

afterEach(() => {
	cleanup();
	document.documentElement.removeAttribute("data-theme");
});

it.each(["light", "dark"])("switches from an open menu to a neighboring popover in one click (%s)", async (theme) => {
	document.documentElement.setAttribute("data-theme", theme);
	render(
		<>
			<DropdownMenu>
				<DropdownMenuTrigger>Actions</DropdownMenuTrigger>
				<DropdownMenuContent>
					<DropdownMenuItem>Action</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<Popover>
				<PopoverTrigger>Options</PopoverTrigger>
				<PopoverContent>Option panel</PopoverContent>
			</Popover>
		</>,
	);

	fireEvent.keyDown(screen.getByRole("button", { name: "Actions" }), { key: "Enter" });
	expect(screen.getByRole("menuitem", { name: "Action" })).toBeTruthy();
	const options = screen.getByText("Options");
	// jsdom dispatches synthetic events even on elements a browser cannot hit.
	expect(getComputedStyle(options).pointerEvents).not.toBe("none");

	// Radix installs outside-pointer handling after the opening event.
	await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
	fireEvent.pointerDown(options, { button: 0, pointerType: "mouse" });
	fireEvent.click(options);

	expect(screen.queryByRole("menu")).toBeNull();
	expect(screen.getByRole("dialog").textContent).toBe("Option panel");
});

it.each(["light", "dark"])("restores focus silently after cancelling a popover (%s)", async (theme) => {
	document.documentElement.dataset.theme = theme;
	render(<>
		<button>Other</button>
		<Popover>
			<PopoverTrigger title="Create workspace">Create</PopoverTrigger>
			<PopoverContent><PopoverClose>Cancel</PopoverClose></PopoverContent>
		</Popover>
	</>);
	const trigger = screen.getByRole("button", { name: "Create" });
	act(() => trigger.focus());
	fireEvent.click(trigger);
	const cancel = screen.getByRole("button", { name: "Cancel" });
	act(() => cancel.focus());
	fireEvent.click(cancel, { detail: 1 });

	await waitFor(() => expect(document.activeElement).toBe(trigger));
	expect(screen.queryByRole("tooltip")).toBeNull();
	act(() => screen.getByRole("button", { name: "Other" }).focus());
	fireEvent.keyDown(document, { key: "Tab" });
	act(() => trigger.focus());
	expect((await screen.findByRole("tooltip")).textContent).toBe("Create workspace");
});

it("restores focus silently after choosing a menu item", async () => {
	render(<DropdownMenu>
		<DropdownMenuTrigger title="Workspace order">Sort</DropdownMenuTrigger>
		<DropdownMenuContent><DropdownMenuItem>By name</DropdownMenuItem></DropdownMenuContent>
	</DropdownMenu>);
	const trigger = screen.getByRole("button", { name: "Sort" });
	act(() => trigger.focus());
	fireEvent.keyDown(trigger, { key: "Enter" });
	fireEvent.click(screen.getByRole("menuitem", { name: "By name" }));

	await waitFor(() => expect(document.activeElement).toBe(trigger));
	expect(screen.queryByRole("tooltip")).toBeNull();
});

it("restores focus silently when a select closes on Escape", async () => {
	render(<Select defaultValue="name">
		<SelectTrigger title="Sort by"><SelectValue /></SelectTrigger>
		<SelectContent>
			<SelectOption value="name" label="Name" />
			<SelectOption value="date" label="Date" />
		</SelectContent>
	</Select>);
	const trigger = screen.getByRole("combobox");
	act(() => trigger.focus());
	fireEvent.keyDown(trigger, { key: "Enter" });
	fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });

	await waitFor(() => expect(document.activeElement).toBe(trigger));
	expect(screen.queryByRole("tooltip")).toBeNull();
});

it("ignores outside clicks on triggerRef in ContextMenu while closing on other outside targets", async () => {
	const onClose = vi.fn();
	function Harness() {
		const triggerRef = useRef<HTMLButtonElement>(null);
		const [open, setOpen] = useState(true);
		return (
			<>
				<button ref={triggerRef} type="button">More</button>
				<button type="button">Outside</button>
				{open ? (
					<ContextMenu
						x={10}
						y={10}
						triggerRef={triggerRef}
						items={[{ label: "Rename", onSelect: vi.fn() }]}
						onClose={() => { onClose(); setOpen(false); }}
					/>
				) : null}
			</>
		);
	}
	render(<Harness />);
	expect(screen.getByRole("menuitem", { name: "Rename" })).toBeTruthy();

	await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
	fireEvent.pointerDown(screen.getByRole("button", { name: "More" }), { button: 0, pointerType: "mouse" });
	expect(onClose).not.toHaveBeenCalled();

	fireEvent.pointerDown(screen.getByRole("button", { name: "Outside" }), { button: 0, pointerType: "mouse" });
	expect(onClose).toHaveBeenCalledTimes(1);
});

it("keeps checked menu radio and checkbox items free of accent background fills", () => {
	render(
		<DropdownMenu open>
			<DropdownMenuTrigger>Options</DropdownMenuTrigger>
			<DropdownMenuContent>
				<DropdownMenuRadioGroup value="a">
					<DropdownMenuRadioItem value="a">Option A</DropdownMenuRadioItem>
				</DropdownMenuRadioGroup>
				<DropdownMenuCheckboxItem checked>Hide installed</DropdownMenuCheckboxItem>
			</DropdownMenuContent>
		</DropdownMenu>,
	);
	const radio = screen.getByRole("menuitemradio", { name: "Option A" });
	const checkbox = screen.getByRole("menuitemcheckbox", { name: "Hide installed" });
	for (const item of [radio, checkbox]) {
		expect(item.className).not.toContain("bg-inno-accent-soft");
		expect(item.className).not.toContain("text-inno-accent");
		expect(item.className).toContain("data-[state=checked]:bg-transparent");
		expect(item.className).toContain("data-[state=checked]:text-inno-text");
	}
});
