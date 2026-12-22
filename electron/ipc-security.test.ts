import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import {
	blockUntrustedNavigation,
	isSafeDirectoryOpenPath,
	isSafeOpenPath,
	isTrustedLocalOrigin,
	isTrustedWindowFrame,
} from "./ipc-security.js";

describe("electron/ipc-security", () => {
	it("accepts only localhost and 127.0.0.1 on the negotiated server port", () => {
		expect(isTrustedLocalOrigin("http://localhost:3000/", 3000)).toBe(true);
		expect(isTrustedLocalOrigin("http://127.0.0.1:4123/chat?id=1", 4123)).toBe(true);
		expect(isTrustedLocalOrigin("http://localhost:3001/", 3000)).toBe(false);
		expect(isTrustedLocalOrigin("https://localhost:3000/", 3000)).toBe(false);
		expect(isTrustedLocalOrigin("http://evil.example:3000/", 3000)).toBe(false);
		expect(isTrustedLocalOrigin("not-a-url", 3000)).toBe(false);
	});

	it("guards privileged IPC against subframes, destroyed windows, and foreign origins", () => {
		const mainFrame = { url: "http://localhost:3456/chat" };
		const win = {
			isDestroyed: () => false,
			webContents: { mainFrame },
		};

		expect(isTrustedWindowFrame({ sender: win.webContents, senderFrame: mainFrame }, win, 3456)).toBe(true);
		// Subframe on the same origin is rejected.
		expect(isTrustedWindowFrame({ sender: win.webContents, senderFrame: { url: "http://localhost:3456/preview" } }, win, 3456)).toBe(false);
		// Main frame navigated to an untrusted origin is rejected.
		const foreignMainFrame = { url: "https://attacker.example/" };
		const foreignWin = { isDestroyed: () => false, webContents: { mainFrame: foreignMainFrame } };
		expect(isTrustedWindowFrame({ sender: foreignWin.webContents, senderFrame: foreignMainFrame }, foreignWin, 3456)).toBe(false);
		// Destroyed window or mismatched sender is rejected.
		expect(isTrustedWindowFrame({ sender: {}, senderFrame: mainFrame }, win, 3456)).toBe(false);
		expect(isTrustedWindowFrame({ sender: win.webContents, senderFrame: mainFrame }, { ...win, isDestroyed: () => true }, 3456)).toBe(false);
		// Empty/missing senderFrame.url is rejected when mainFrame exists.
		expect(isTrustedWindowFrame({ sender: win.webContents, senderFrame: { url: "" } }, win, 3456)).toBe(false);
		expect(isTrustedWindowFrame({ sender: win.webContents }, win, 3456)).toBe(false);
	});

	it("blocks relative paths, NUL bytes, and executable extensions", () => {
		expect(isSafeOpenPath("/tmp/notes.pdf")).toBe(true);
		expect(isSafeOpenPath("/Users/demo/slides.pptx")).toBe(true);
		expect(isSafeOpenPath("relative/notes.pdf")).toBe(false);
		expect(isSafeOpenPath("/tmp/bad\0.pdf")).toBe(false);
		expect(isSafeOpenPath("")).toBe(false);
		expect(isSafeOpenPath("/Applications/Terminal.app")).toBe(false);
		expect(isSafeOpenPath("/Applications/Terminal.app/.")).toBe(false);
		expect(isSafeOpenPath("/Applications/Terminal.app/ ")).toBe(false);
		expect(isSafeOpenPath("/tmp/run.SH")).toBe(false);
		expect(isSafeOpenPath("/tmp/installer.pkg")).toBe(false);
		expect(isSafeOpenPath("/tmp/payload.command")).toBe(false);
		expect(isSafeOpenPath("/tmp/evil.exe ")).toBe(false);
		expect(isSafeOpenPath("/tmp/evil.bat.")).toBe(false);
		expect(isSafeOpenPath("/tmp/link.webloc")).toBe(false);
		expect(isSafeOpenPath("/tmp/panel.hta")).toBe(false);
		expect(isSafeOpenPath("/tmp/tool.jar")).toBe(false);
		expect(isSafeOpenPath("/tmp/script.py")).toBe(false);
	});

	it("validates workspace directories separately from executable bundles", () => {
		expect(isSafeDirectoryOpenPath("/Users/demo/next.js")).toBe(true);
		expect(isSafeDirectoryOpenPath("/Users/demo/project-a")).toBe(true);
		expect(isSafeDirectoryOpenPath("/Applications/Terminal.app")).toBe(false);
		expect(isSafeDirectoryOpenPath("/tmp/installer.pkg")).toBe(false);
		expect(isSafeDirectoryOpenPath("/tmp/evil.workflow/")).toBe(false);
		expect(isSafeDirectoryOpenPath("/")).toBe(false);
		expect(isSafeDirectoryOpenPath("relative/dir")).toBe(false);
		expect(isSafeDirectoryOpenPath("\\\\server\\share\\dir")).toBe(false);
		expect(isSafeDirectoryOpenPath("/tmp/dir:stream")).toBe(false);
	});

	it("blocks untrusted navigations while allowing current local port and optional loading.html", () => {
		const wc = new EventEmitter();
		let port = 3000;
		blockUntrustedNavigation(wc, {
			getServerPort: () => port,
			loadingHtmlPath: "/app/electron/loading.html",
		});

		const localEvent = { preventDefault: vi.fn() };
		wc.emit("will-navigate", localEvent, "http://localhost:3000/settings");
		expect(localEvent.preventDefault).not.toHaveBeenCalled();

		const loadingEvent = { preventDefault: vi.fn() };
		wc.emit("will-navigate", loadingEvent, "file:///app/electron/loading.html?theme=dark");
		expect(loadingEvent.preventDefault).not.toHaveBeenCalled();

		const prefixSpoofEvent = { preventDefault: vi.fn() };
		wc.emit("will-navigate", prefixSpoofEvent, "file:///app/electron/loading.html.evil.html");
		expect(prefixSpoofEvent.preventDefault).toHaveBeenCalledOnce();

		const foreignEvent = { preventDefault: vi.fn() };
		wc.emit("will-navigate", foreignEvent, "https://example.com/");
		expect(foreignEvent.preventDefault).toHaveBeenCalledOnce();

		// Dynamically follows port changes.
		port = 4099;
		const stalePortEvent = { preventDefault: vi.fn() };
		wc.emit("will-navigate", stalePortEvent, "http://localhost:3000/settings");
		expect(stalePortEvent.preventDefault).toHaveBeenCalledOnce();
	});
});
