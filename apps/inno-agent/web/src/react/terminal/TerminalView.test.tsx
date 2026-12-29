import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTerminalStore } from "../../stores/terminal-store.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { TerminalDrawer } from "./TerminalDrawer.js";
import { resolveTerminalTheme } from "./TerminalView.js";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

afterEach(() => {
	cleanup();
	document.documentElement.style.cssText = "";
	useTerminalStore.setState({ drawerOpen: false, drawerTabs: [], activeDrawerTab: null, tabs: [] });
});

describe("resolveTerminalTheme", () => {
	it("prefers --inno-terminal-bg over --inno-workspace-bg so xterm matches its padded container in light and dark themes", () => {
		document.documentElement.style.setProperty("--inno-workspace-bg", "#ffffff");
		document.documentElement.style.setProperty("--inno-terminal-bg", "#f8fafc");
		document.documentElement.style.setProperty("--inno-text", "#1e293b");
		document.documentElement.style.setProperty("--inno-accent", "#0b57d0");

		const light = resolveTerminalTheme("light");
		expect(light.background).toBe("#f8fafc");
		expect(light.cursorAccent).toBe("#f8fafc");
		expect(light.foreground).toBe("#1e293b");
		expect(light.cursor).toBe("#0b57d0");

		document.documentElement.style.setProperty("--inno-workspace-bg", "#161616");
		document.documentElement.style.setProperty("--inno-terminal-bg", "#171717");
		document.documentElement.style.setProperty("--inno-text", "#e5e7eb");
		document.documentElement.style.setProperty("--inno-accent", "#aecbfa");

		const dark = resolveTerminalTheme("dark");
		expect(dark.background).toBe("#171717");
		expect(dark.cursorAccent).toBe("#171717");
	});

	it("falls back to the built-in theme palette when CSS variables are unset", () => {
		expect(resolveTerminalTheme("light").background).toBe("#f8fafc");
		expect(resolveTerminalTheme("dark").background).toBe("#171717");
	});
});

describe("TerminalDrawer resize handle", () => {
	it("floats the top resize handle over the top seam without consuming layout height above the header", () => {
		useTerminalStore.setState({ drawerOpen: true, drawerTabs: [], activeDrawerTab: null, tabs: [] });
		const { container } = render(<TerminalDrawer />);
		const shell = container.querySelector<HTMLElement>(".inno-terminal-shell");
		const handle = screen.getByRole("separator", { name: "terminal.resize" });
		expect(shell?.className).toContain("relative");
		expect(handle.className).toContain("absolute");
		expect(handle.className).toContain("-top-[3px]");
		expect(handle.className).toContain("after:top-[3px]");
	});
});
