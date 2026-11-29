// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Popover, PopoverAnchor } from "../ui/index.js";
import { SlashCommandPalette } from "./SlashCommandPalette.js";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

afterEach(cleanup);

it("opens outside the clipping pane without taking focus from the composer", async () => {
	const layout = (open: boolean) => (
		<div style={{ overflow: "hidden" }}>
			<Popover open={open}>
				<PopoverAnchor asChild><textarea aria-label="Composer" /></PopoverAnchor>
				{open && <SlashCommandPalette entries={[]} activeIndex={-1} query="" onSelect={vi.fn()} onActiveChange={vi.fn()} />}
			</Popover>
		</div>
	);
	const { container, rerender } = render(layout(false));
	const composer = screen.getByRole("textbox");
	composer.focus();
	rerender(layout(true));

	const palette = await screen.findByRole("listbox");
	expect(container.contains(palette)).toBe(false);
	expect(document.activeElement).toBe(composer);
});
