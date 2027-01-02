import { EventEmitter } from "node:events";
import { chmod, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	applyMainDocumentCspHeaders,
	blockUntrustedNavigation,
	buildDesktopMainDocumentCsp,
	isSafeDirectoryOpenPath,
	isSafeOpenPath,
	isTrustedApiAuthRequest,
	isTrustedLocalOrigin,
	isTrustedPermissionRequest,
	isTrustedWindowFrame,
	resolveSafeOpenPathAsync,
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
		// Empty/missing senderFrame.url is rejected when mainFrame exists or is absent (fail-closed).
		expect(isTrustedWindowFrame({ sender: win.webContents, senderFrame: { url: "" } }, win, 3456)).toBe(false);
		expect(isTrustedWindowFrame({ sender: win.webContents }, win, 3456)).toBe(false);
		const noMainFrameWin = { isDestroyed: () => false, webContents: {} };
		expect(isTrustedWindowFrame({ sender: noMainFrameWin.webContents }, noMainFrameWin, 3456)).toBe(false);
		expect(
			isTrustedWindowFrame(
				{ sender: noMainFrameWin.webContents, senderFrame: { url: "http://localhost:3456/" } },
				noMainFrameWin,
				3456,
			),
		).toBe(true);
	});

	it("restricts permissions to trusted main-frame clipboard and attaches main-document CSP without overwriting PPTist CSP", () => {
		expect(isTrustedPermissionRequest("clipboard-read", "http://localhost:3456/chat", { serverPort: 3456, isMainFrame: true })).toBe(true);
		expect(isTrustedPermissionRequest("clipboard-sanitized-write", "http://127.0.0.1:3456/", { serverPort: 3456, isMainFrame: true })).toBe(true);
		expect(isTrustedPermissionRequest("clipboard-read", "http://localhost:3456/chat", { serverPort: 3456, isMainFrame: false })).toBe(false);
		expect(isTrustedPermissionRequest("clipboard-read", "https://evil.example/", { serverPort: 3456, isMainFrame: true })).toBe(false);
		expect(isTrustedPermissionRequest("media", "http://localhost:3456/chat", { serverPort: 3456, isMainFrame: true })).toBe(false);

		const csp = buildDesktopMainDocumentCsp(3456);
		expect(csp).toContain("object-src 'none'");
		expect(csp).toContain("ws://127.0.0.1:3456");

		const mainHeaders = applyMainDocumentCspHeaders(
			{ resourceType: "mainFrame", url: "http://127.0.0.1:3456/", responseHeaders: {} },
			3456,
		);
		expect(mainHeaders["Content-Security-Policy"]?.[0]).toBe(csp);
		expect(mainHeaders["X-Content-Type-Options"]).toEqual(["nosniff"]);

		// Existing stricter CSP (e.g. PPTist) or subframe responses are preserved untouched.
		const preserved = applyMainDocumentCspHeaders(
			{ resourceType: "mainFrame", url: "http://127.0.0.1:3456/pptist/index.html", responseHeaders: { "content-security-policy": ["default-src 'none'"] } },
			3456,
		);
		expect(preserved["content-security-policy"]).toEqual(["default-src 'none'"]);
		expect(preserved["Content-Security-Policy"]).toBeUndefined();

		const subHeaders = applyMainDocumentCspHeaders(
			{ resourceType: "subFrame", url: "http://127.0.0.1:3456/pptist/index.html", responseHeaders: {} },
			3456,
		);
		expect(subHeaders["Content-Security-Policy"]).toBeUndefined();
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
		expect(isSafeOpenPath("/tmp/run.tool")).toBe(false);
		expect(isSafeOpenPath("/tmp/macro.docm")).toBe(false);
		expect(isSafeOpenPath("/tmp/macro.xlsm")).toBe(false);
		expect(isSafeOpenPath("/tmp/addin.xll")).toBe(false);
		expect(isSafeOpenPath("/tmp/module.psm1")).toBe(false);
		expect(isSafeOpenPath("/tmp/app.application")).toBe(false);
		expect(isSafeOpenPath("/tmp/evil.library-ms")).toBe(false);
		expect(isSafeOpenPath("/tmp/launcher.desktop")).toBe(false);
		// Windows UNC shares (including mixed slashes) and NTFS alternate data streams must be blocked.
		expect(isSafeOpenPath("\\\\attacker\\share\\report.pdf")).toBe(false);
		expect(isSafeOpenPath("//attacker/share/report.pdf")).toBe(false);
		expect(isSafeOpenPath("/\\attacker\\share\\report.pdf")).toBe(false);
		expect(isSafeOpenPath("\\/attacker/share/report.pdf")).toBe(false);
		expect(isSafeOpenPath("C:\\Users\\demo\\notes.pdf:evil.exe")).toBe(false);
		expect(isSafeOpenPath("/tmp/notes.pdf:hidden")).toBe(false);
	});

	it("allows project folder names with code suffixes in isSafeDirectoryOpenPath while blocking bundles/UNC", () => {
		expect(isSafeDirectoryOpenPath("/Users/demo/next.js")).toBe(true);
		expect(isSafeDirectoryOpenPath("/Users/demo/three.js")).toBe(true);
		expect(isSafeDirectoryOpenPath("/Applications/Terminal.app")).toBe(false);
		expect(isSafeDirectoryOpenPath("/tmp/run.workflow")).toBe(false);
		expect(isSafeDirectoryOpenPath("/tmp/ext.bundle")).toBe(false);
		expect(isSafeDirectoryOpenPath("/tmp/script.scptd")).toBe(false);
		expect(isSafeDirectoryOpenPath("\\\\attacker\\share\\folder")).toBe(false);
		expect(isSafeDirectoryOpenPath("//attacker/share/folder")).toBe(false);
		expect(isSafeDirectoryOpenPath("/\\attacker\\share\\folder")).toBe(false);
		expect(isSafeDirectoryOpenPath("\\/attacker/share\\folder")).toBe(false);
		expect(isSafeDirectoryOpenPath("/tmp/bad\0dir")).toBe(false);
	});

	it("restricts API Bearer token injection to trusted top-level window frames", () => {
		const mainFrame = { url: "http://localhost:3456/chat", parent: null };
		const searchFrame = { url: "http://localhost:3456/?window=search", parent: null };
		const mainWindow = { isDestroyed: () => false, webContents: { mainFrame } };
		const searchWindow = { isDestroyed: () => false, webContents: { mainFrame: searchFrame } };
		const ctx = { mainWindow, searchWindow, serverPort: 3456 };

		expect(
			isTrustedApiAuthRequest(
				{ url: "http://localhost:3456/api/chat", resourceType: "xhr", frame: mainFrame },
				ctx,
			),
		).toBe(true);
		expect(
			isTrustedApiAuthRequest(
				{ url: "http://localhost:3456/api/search", resourceType: "xhr", frame: searchFrame },
				ctx,
			),
		).toBe(true);
		// Subframe (e.g. same-origin PPTist or preview iframe) must never receive Bearer token.
		expect(
			isTrustedApiAuthRequest(
				{
					url: "http://localhost:3456/api/settings",
					resourceType: "xhr",
					frame: { url: "http://localhost:3456/pptist/index.html", parent: mainFrame },
				},
				ctx,
			),
		).toBe(false);
		expect(
			isTrustedApiAuthRequest(
				{ url: "http://localhost:3456/pptist/index.html", resourceType: "subFrame", frame: mainFrame },
				ctx,
			),
		).toBe(false);
		// Foreign frame or unknown webContents is rejected.
		expect(
			isTrustedApiAuthRequest(
				{ url: "http://localhost:3456/api/chat", resourceType: "xhr", frame: { url: "https://evil.example/", parent: null } },
				ctx,
			),
		).toBe(false);
		expect(
			isTrustedApiAuthRequest(
				{ url: "http://localhost:3456/api/chat", resourceType: "xhr", webContents: {} },
				ctx,
			),
		).toBe(false);
		// Fallback without `frame` requires matching webContents and trusted initiator.
		expect(
			isTrustedApiAuthRequest(
				{ url: "http://localhost:3456/api/chat", resourceType: "xhr", webContents: mainWindow.webContents, initiator: "http://localhost:3456" },
				ctx,
			),
		).toBe(true);
		expect(
			isTrustedApiAuthRequest(
				{ url: "http://localhost:3456/api/chat", resourceType: "xhr", webContents: mainWindow.webContents, initiator: "https://evil.example" },
				ctx,
			),
		).toBe(false);
	});

	it("blocks symlink escapes, dangling symlinks, and POSIX +x binaries in resolveSafeOpenPathAsync", async () => {
		const dir = await mkdtemp(join(tmpdir(), "inno-ipc-sec-"));
		try {
			const safeDoc = join(dir, "report.pdf");
			const passiveExecDoc = join(dir, "copied-from-fat.pdf");
			const hiddenExec = join(dir, "payload");
			const customExec = join(dir, "runner.dat");
			const evilCmd = join(dir, "run.command");
			const symlinkToEvil = join(dir, "innocent.pdf");
			const danglingLink = join(dir, "dangling.pdf");

			await writeFile(safeDoc, "%PDF-1.4");
			await writeFile(passiveExecDoc, "%PDF-1.4");
			await writeFile(hiddenExec, "#!/bin/sh\nid\n");
			await writeFile(customExec, "#!/bin/sh\nid\n");
			await writeFile(evilCmd, "#!/bin/sh\nid\n");
			if (process.platform !== "win32") {
				await chmod(passiveExecDoc, 0o755);
				await chmod(hiddenExec, 0o755);
				await chmod(customExec, 0o755);
			}
			await symlink(evilCmd, symlinkToEvil);
			await symlink(join(dir, "missing.app"), danglingLink);

			expect(await resolveSafeOpenPathAsync(safeDoc, "darwin")).toBe(await realpath(safeDoc));
			expect(await resolveSafeOpenPathAsync(passiveExecDoc, "darwin")).toBe(await realpath(passiveExecDoc));
			expect(await resolveSafeOpenPathAsync(symlinkToEvil, "darwin")).toBeNull();
			expect(await resolveSafeOpenPathAsync(danglingLink, "darwin")).toBeNull();
			if (process.platform !== "win32") {
				expect(await resolveSafeOpenPathAsync(hiddenExec, "darwin")).toBeNull();
				expect(await resolveSafeOpenPathAsync(customExec, "linux")).toBeNull();
			}
			// Non-existent regular path remains allowed for unit mocks / OS error reporting.
			const missingDoc = join(dir, "does-not-exist.pdf");
			expect(await resolveSafeOpenPathAsync(missingDoc, "darwin")).toBe(missingDoc);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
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

		const redirectEvent = { preventDefault: vi.fn() };
		wc.emit("will-redirect", redirectEvent, "https://evil.example/phish");
		expect(redirectEvent.preventDefault).toHaveBeenCalledOnce();

		// Dynamically follows port changes.
		port = 4099;
		const stalePortEvent = { preventDefault: vi.fn() };
		wc.emit("will-navigate", stalePortEvent, "http://localhost:3000/settings");
		expect(stalePortEvent.preventDefault).toHaveBeenCalledOnce();

		// Subframe navigation guard (`will-frame-navigate`): allows srcdoc/blank/local, blocks foreign & subframe file://.
		const srcdocEvent = { url: "about:srcdoc", isMainFrame: false, preventDefault: vi.fn() };
		wc.emit("will-frame-navigate", srcdocEvent);
		expect(srcdocEvent.preventDefault).not.toHaveBeenCalled();

		const blankEvent = { url: "about:blank", isMainFrame: false, preventDefault: vi.fn() };
		wc.emit("will-frame-navigate", blankEvent);
		expect(blankEvent.preventDefault).not.toHaveBeenCalled();

		const localSubframeEvent = { url: "http://localhost:4099/pptist/index.html", isMainFrame: false, preventDefault: vi.fn() };
		wc.emit("will-frame-navigate", localSubframeEvent);
		expect(localSubframeEvent.preventDefault).not.toHaveBeenCalled();

		const foreignSubframeEvent = { url: "https://evil.example/exfil", isMainFrame: false, preventDefault: vi.fn() };
		wc.emit("will-frame-navigate", foreignSubframeEvent);
		expect(foreignSubframeEvent.preventDefault).toHaveBeenCalledOnce();

		const fileSubframeEvent = { url: "file:///app/electron/loading.html", isMainFrame: false, preventDefault: vi.fn() };
		wc.emit("will-frame-navigate", fileSubframeEvent);
		expect(fileSubframeEvent.preventDefault).toHaveBeenCalledOnce();
	});
});
