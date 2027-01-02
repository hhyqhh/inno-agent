import { desktopMenuTemplate } from "./desktop-menu.js";
import { listFileApplications, openFileInApplication } from "./open-with.js";
import { createWorkspaceFileThumbnailHandler } from "./file-thumbnail.js";
import { getWindowResizeBounds, WINDOW_RESIZE_EDGES } from "./window-resize.js";
import { isSafeDirectoryOpenPath, isWindowExpansionRequest, isWindowExpansionSide, resolveSafeOpenPathAsync } from "./ipc-security.js";
import { lstat } from "node:fs/promises";
import { isAbsolute } from "node:path";

export function registerDesktopIpc({
	ipcMain,
	Menu,
	app,
	dialog,
	nativeImage,
	shell,
	screen,
	platform = process.platform,
	isTrustedMainFrame,
	getMainWindow,
	getServerPort,
	getApiToken,
	getDesktopGrantSecret,
}) {
	let desktopMenuCopy = null;
	let windowResize = null;

	const sendDesktopMenuAction = (action) => {
		const mainWindow = getMainWindow();
		if (!mainWindow || mainWindow.isDestroyed()) return;
		if (action === "maximize") {
			if (mainWindow.isMaximized()) mainWindow.unmaximize();
			else mainWindow.maximize();
			return;
		}
		mainWindow.webContents.send("inno-desktop-menu-action", action);
	};

	const updateDesktopMenu = (copy) => {
		desktopMenuCopy = copy;
		if (platform !== "darwin") return;
		Menu.setApplicationMenu(Menu.buildFromTemplate(desktopMenuTemplate(copy, sendDesktopMenuAction, platform)));
	};

	ipcMain.on("inno-desktop-menu-copy", (event, copy) => {
		if (!isTrustedMainFrame(event) || !copy || typeof copy !== "object") return;
		const keys = ["file", "edit", "view", "window", "newChat", "openWorkspace", "close", "undo", "redo", "cut", "copy", "paste", "selectAll", "sidebar", "workspace", "terminal", "fullscreen", "minimize", "maximize", "about", "hide", "hideOthers", "showAll", "quit"];
		if (!keys.every((key) => typeof copy[key] === "string" && copy[key].length > 0 && copy[key].length < 100)) return;
		updateDesktopMenu(copy);
	});

	ipcMain.on("inno-open-desktop-menu", (event, request) => {
		const mainWindow = getMainWindow();
		if (platform !== "win32" || !isTrustedMainFrame(event)) return;
		if (!desktopMenuCopy || !request || typeof request !== "object") return;
		if (!["file", "edit", "view", "window"].includes(request.id)) return;
		const x = Number.isFinite(request.x) ? Math.round(request.x) : undefined;
		const y = Number.isFinite(request.y) ? Math.round(request.y) : undefined;
		const entry = desktopMenuTemplate(desktopMenuCopy, sendDesktopMenuAction, platform).find((item) => item.id === request.id);
		if (!entry || !Array.isArray(entry.submenu)) return;
		Menu.buildFromTemplate(entry.submenu).popup({ window: mainWindow, x, y });
	});

	ipcMain.on("inno-desktop-menu-command", (event, action) => {
		const mainWindow = getMainWindow();
		if (platform !== "win32" || !isTrustedMainFrame(event)) return;
		if (["undo", "redo", "cut", "copy", "paste", "selectAll"].includes(action)) {
			mainWindow.webContents[action]();
		} else if (action === "close") mainWindow.close();
		else if (action === "minimize") mainWindow.minimize();
		else if (action === "fullscreen") mainWindow.setFullScreen(!mainWindow.isFullScreen());
		else if (["newChat", "openWorkspace", "sidebar", "workspace", "terminal", "maximize"].includes(action)) sendDesktopMenuAction(action);
	});

	ipcMain.on("inno-resize-window", (event, request) => {
		const mainWindow = getMainWindow();
		if (!isTrustedMainFrame(event)
			|| !request || !["start", "update", "end", "cancel"].includes(request.action)) return;
		if (request.action === "cancel") { windowResize = null; return; }
		if (mainWindow.isFullScreen() || mainWindow.isMaximized() || !mainWindow.isResizable()) {
			windowResize = null;
			return;
		}
		if (request.action === "start") {
			if (!WINDOW_RESIZE_EDGES.includes(request.edge)) return;
			windowResize = { bounds: mainWindow.getBounds(), point: screen.getCursorScreenPoint(), edge: request.edge };
			return;
		}
		if (!windowResize) return;
		const point = screen.getCursorScreenPoint();
		mainWindow.setBounds(getWindowResizeBounds(
			windowResize.bounds, windowResize.edge,
			{ x: point.x - windowResize.point.x, y: point.y - windowResize.point.y },
			mainWindow.getMinimumSize(), mainWindow.getMaximumSize(),
		), false);
		if (request.action === "end") windowResize = null;
	});

	const isWorkspaceFileRequest = (event, request) => isTrustedMainFrame(event)
		&& !!request && typeof request.path === "string" && !!request.path
		&& (request.workspaceId == null || typeof request.workspaceId === "string");

	const resolveWorkspaceFile = async (request) => {
		const params = new URLSearchParams({ path: request.path });
		if (request.workspaceId) params.set("workspaceId", request.workspaceId);
		const response = await fetch(`http://127.0.0.1:${getServerPort()}/api/workspace/file-location?${params}`, {
			headers: { Authorization: `Bearer ${getApiToken()}` },
			signal: AbortSignal.timeout(10_000), redirect: "error",
		});
		if (!response.ok) throw new Error("File unavailable");
		const result = await response.json();
		if (typeof result.absolutePath !== "string" || !isAbsolute(result.absolutePath)) throw new Error("Invalid file location");
		return result.absolutePath;
	};

	ipcMain.handle("inno-open-path", async (event, path) => {
		const safePath = isTrustedMainFrame(event) ? await resolveSafeOpenPathAsync(path) : null;
		return safePath ? shell.openPath(safePath) : "Blocked path";
	});

	ipcMain.handle("inno-workspace-file-applications", async (event, request) => {
		if (!isWorkspaceFileRequest(event, request)) return null;
		try {
			const path = await resolveWorkspaceFile(request);
			let apps;
			let unavailable = false;
			try { apps = await listFileApplications(path); }
			catch { apps = [{ id: "system-default", name: "", isDefault: true }]; unavailable = true; }
			const applications = await Promise.all(apps.map(async (entry) => {
				if (entry.icon) return entry;
				try { return { ...entry, icon: (await app.getFileIcon(entry.id === "system-default" ? path : entry.id, { size: "small" })).toDataURL() }; }
				catch { return entry; }
			}));
			return { applications, unavailable, fileManager: platform === "darwin" ? "finder" : platform === "win32" ? "explorer" : "files" };
		} catch { return null; }
	});

	ipcMain.handle("inno-open-workspace-file", async (event, request) => {
		if (!isWorkspaceFileRequest(event, request) || (request.applicationId != null && typeof request.applicationId !== "string")) return false;
		try {
			const path = await resolveSafeOpenPathAsync(await resolveWorkspaceFile(request));
			if (!path) return false;
			if (!request.applicationId || request.applicationId === "system-default") return (await shell.openPath(path)) === "";
			const apps = await listFileApplications(path);
			if (!apps.some((entry) => entry.id === request.applicationId)) return false;
			await openFileInApplication(path, request.applicationId);
			return true;
		} catch { return false; }
	});

	ipcMain.handle("inno-reveal-workspace-file", async (event, request) => {
		if (!isWorkspaceFileRequest(event, request)) return false;
		try { shell.showItemInFolder(await resolveWorkspaceFile(request)); return true; } catch { return false; }
	});
	ipcMain.handle("inno-workspace-file-thumbnail", createWorkspaceFileThumbnailHandler({ nativeImage, isWorkspaceFileRequest, resolveWorkspaceFile }));

	ipcMain.handle("inno-pick-workspace-directory", async (event, options) => {
		const mainWindow = getMainWindow();
		if (!isTrustedMainFrame(event)) return { canceled: true };
		const rawDefaultPath = options && typeof options === "object" && typeof options.defaultPath === "string" ? options.defaultPath : "";
		const defaultPath = rawDefaultPath && isAbsolute(rawDefaultPath) && !rawDefaultPath.includes("\0") && !/^[/\\]{2}/.test(rawDefaultPath)
			? rawDefaultPath
			: undefined;
		const dialogResult = await dialog.showOpenDialog(mainWindow, {
			properties: ["openDirectory", "createDirectory"],
			...(defaultPath ? { defaultPath } : {}),
		});
		if (dialogResult.canceled || !dialogResult.filePaths.length) return { canceled: true };
		const selectedPath = dialogResult.filePaths[0];
		try {
			const response = await fetch(`http://127.0.0.1:${getServerPort()}/api/workspaces/authorize-directory`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${getApiToken()}`,
					"X-Inno-Desktop-Grant-Secret": getDesktopGrantSecret(),
				},
				body: JSON.stringify({ path: selectedPath }),
				signal: AbortSignal.timeout(10_000),
				redirect: "error",
			});
			const payload = await response.json().catch(() => ({}));
			if (!response.ok) return { canceled: false, error: typeof payload.error === "string" && payload.error.trim() ? payload.error : "Directory cannot be bound" };
			if (typeof payload.path !== "string" || typeof payload.grantToken !== "string") return { canceled: false, error: "Invalid directory authorization response" };
			return { canceled: false, path: payload.path, grantToken: payload.grantToken };
		} catch {
			return { canceled: false, error: "Unable to authorize selected directory" };
		}
	});

	ipcMain.handle("inno-open-workspace-folder", async (event, workspaceId) => {
		if (!isTrustedMainFrame(event) || typeof workspaceId !== "string" || !workspaceId.trim()) return false;
		try {
			const response = await fetch(`http://127.0.0.1:${getServerPort()}/api/workspaces/${encodeURIComponent(workspaceId.trim())}/location`, {
				headers: { Authorization: `Bearer ${getApiToken()}` },
				signal: AbortSignal.timeout(10_000), redirect: "error",
			});
			if (!response.ok) return false;
			const result = await response.json();
			if (typeof result.absolutePath !== "string" || !isAbsolute(result.absolutePath)) return false;
			if (!isSafeDirectoryOpenPath(result.absolutePath)) return false;
			const info = await lstat(result.absolutePath).catch(() => null);
			if (!info || !info.isDirectory()) return false;
			return (await shell.openPath(result.absolutePath)) === "";
		} catch {
			return false;
		}
	});

	const MAX_WINDOW_EXPANSION = 1200;
	ipcMain.handle("inno-expand-window-width", (event, request) => {
		const mainWindow = getMainWindow();
		if (!isWindowExpansionRequest(request) || windowResize || !isTrustedMainFrame(event)) return false;
		const additionalWidth = Math.min(Math.round(request.additionalWidth), MAX_WINDOW_EXPANSION);
		if (additionalWidth === 0) return true;
		const currentBounds = mainWindow.getBounds();
		const workArea = screen.getDisplayMatching(currentBounds).workArea;
		const nextWidth = currentBounds.width + additionalWidth;
		if (nextWidth > workArea.width) return false;
		const requestedX = request.side === "left" ? currentBounds.x - additionalWidth : currentBounds.x;
		const nextX = Math.max(workArea.x, Math.min(requestedX, workArea.x + workArea.width - nextWidth));
		mainWindow.setBounds({ ...currentBounds, x: nextX, width: nextWidth }, true);
		return true;
	});

	ipcMain.handle("inno-window-width-capacity", (event, side) => {
		const mainWindow = getMainWindow();
		if (!isWindowExpansionSide(side) || !isTrustedMainFrame(event)) return 0;
		const currentBounds = mainWindow.getBounds();
		const workArea = screen.getDisplayMatching(currentBounds).workArea;
		const capacity = side === "left"
			? currentBounds.x - workArea.x
			: workArea.x + workArea.width - (currentBounds.x + currentBounds.width);
		return Math.max(0, Math.min(MAX_WINDOW_EXPANSION, Math.floor(capacity)));
	});

	// The macOS renderer seeds its native-fullscreen state through this query and
	// calls it without a rejection handler, so the channel must always be registered.
	ipcMain.handle("inno-is-full-screen", (event) => {
		if (!isTrustedMainFrame(event)) return false;
		return getMainWindow().isFullScreen();
	});

	return {
		resetWindowResize: () => { windowResize = null; },
		getWorkspaceFileResolver: () => resolveWorkspaceFile,
		isWorkspaceFileRequest,
	};
}
