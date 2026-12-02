import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "./test-utils.js";
import { WindowsTitleBar } from "./WindowsTitleBar.js";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("renders the startup badge logo and opens native desktop menus", () => {
	const openDesktopMenu = vi.fn();
	const onNewChat = vi.fn();
	vi.stubGlobal("innoDesktop", { openDesktopMenu });
	render(<WindowsTitleBar onNewChat={onNewChat} />);
	expect(screen.getByTestId("app-logo")).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: "desktop.menu.file" }));
	expect(openDesktopMenu).toHaveBeenCalledWith("file", expect.any(Number), expect.any(Number));
	fireEvent.keyDown(window, { key: "v", altKey: true });
	expect(openDesktopMenu).toHaveBeenCalledWith("view", expect.any(Number), expect.any(Number));
	fireEvent.keyDown(window, { key: "n", ctrlKey: true });
	expect(onNewChat).toHaveBeenCalledOnce();
});

it("keeps editor focus when opening the native Edit menu", () => {
	const openDesktopMenu = vi.fn();
	vi.stubGlobal("innoDesktop", { openDesktopMenu });
	render(<><textarea aria-label="draft" /><WindowsTitleBar onNewChat={vi.fn()} /></>);
	const editor = screen.getByRole("textbox", { name: "draft" });
	editor.focus();
	const editButton = screen.getByRole("button", { name: "desktop.menu.edit" });
	const mouseDownAllowed = fireEvent.mouseDown(editButton);
	expect(mouseDownAllowed).toBe(false);
	fireEvent.click(editButton);
	expect(document.activeElement).toBe(editor);
	expect(openDesktopMenu).toHaveBeenCalledWith("edit", expect.any(Number), expect.any(Number));
});
