import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTerminalStore, type TerminalTabSnapshot } from "../../stores/terminal-store.js";
import { flushSharedResizeCallbacks } from "../hooks.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { TerminalDrawer } from "./TerminalDrawer.js";
import { resolveTerminalTheme, TerminalView } from "./TerminalView.js";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const terminal = vi.hoisted(() => ({ fit: vi.fn(), cols: 80, rows: 24 }));
vi.mock("@xterm/xterm", () => ({
	Terminal: class {
		get cols() { return terminal.cols; }
		get rows() { return terminal.rows; }
		loadAddon() {}
		open() {}
		onData() { return { dispose() {} }; }
		dispose() {}
	},
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit = terminal.fit; } }));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
	delete document.body.dataset.windowResizing;
	document.documentElement.style.cssText = "";
	useTerminalStore.setState(useTerminalStore.getInitialState(), true);
});

describe("TerminalView resize", () => {
	it("coalesces native resize bursts, commits on release, and sends a grid size once per connection", () => {
		vi.useFakeTimers();
		let notify!: () => void;
		vi.stubGlobal("ResizeObserver", class {
			constructor(callback: (entries: Partial<ResizeObserverEntry>[]) => void) {
				notify = () => callback([{ contentRect: new DOMRect(0, 0, 800, 480) }]);
			}
			observe() {}
			disconnect() {}
		});
		const tab: TerminalTabSnapshot = {
			id: "tab", number: 1, placement: "drawer", innoSessionId: "session", workspaceId: null, terminalId: "pty",
			cwd: null, status: "connected", error: "", activeRunId: null, lastCommand: null,
		};
		const resize = vi.fn();
		useTerminalStore.setState({ tabs: [tab], connectTab: async () => {}, resize });
		const view = render(<TerminalView tabId="tab" innoSessionId="session" />);
		notify();
		resize.mockClear();
		terminal.fit.mockClear();
		document.body.dataset.windowResizing = "";
		terminal.cols = 105;
		for (let i = 0; i < 20; i++) notify();
		expect(terminal.fit).not.toHaveBeenCalled();
		delete document.body.dataset.windowResizing;
		flushSharedResizeCallbacks();
		expect(terminal.fit).toHaveBeenCalledOnce();
		notify();
		vi.advanceTimersByTime(200);
		expect(resize).toHaveBeenCalledExactlyOnceWith(105, 24, "tab");

		useTerminalStore.setState({ tabs: [{ ...tab, status: "connecting" }] });
		terminal.cols = 110;
		notify();
		expect(resize).toHaveBeenCalledOnce();
		useTerminalStore.setState({ tabs: [{ ...tab, terminalId: "new-pty" }] });
		expect(resize).toHaveBeenLastCalledWith(110, 24, "tab");
		view.unmount();
		useTerminalStore.setState({ tabs: [tab] });
		expect(resize).toHaveBeenCalledTimes(2);
	});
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
