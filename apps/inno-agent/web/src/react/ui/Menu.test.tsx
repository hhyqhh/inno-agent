import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { afterEach, expect, it } from "vitest";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./Menu.js";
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
