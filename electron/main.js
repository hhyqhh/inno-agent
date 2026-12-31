import { desktopMenuTemplate } from "./desktop-menu.js";
import { listFileApplications, openFileInApplication } from "./open-with.js";
import { createWorkspaceFileThumbnailHandler } from "./file-thumbnail.js";
import { getWindowResizeBounds, WINDOW_RESIZE_EDGES } from "./window-resize.js";
import { createDesktopUpdater } from "./updater.js";
import { createWindowStateController } from "./window-state.js";
import { applyMainDocumentCspHeaders, blockUntrustedNavigation as blockUntrustedNavigationGuard, isCloseDialogCopy, isSafeDirectoryOpenPath, isTrustedApiAuthRequest, isTrustedPermissionRequest, isTrustedWindowFrame as isTrustedWindowFrameOnPort, isWindowExpansionRequest, isWindowExpansionSide, resolveSafeOpenPathAsync } from "./ipc-security.js";
import { createLoadingOverlayController } from "./loading-overlay.js";
import { createSearchWindowController } from "./search-window.js";
import { createDesktopLogger, redactDesktopText } from "./logger.js";
import { createServerProcessManager, DEFAULT_SERVER_PORT } from "./server-process.js";
import { app, BrowserWindow, WebContentsView, Tray, Menu, shell, dialog, nativeImage, nativeTheme, ipcMain, screen, session } from "electron";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join, dirname, isAbsolute } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

// 仅在开发模式启用 mock keychain，避免已签名正式包绕过系统钥匙串加密
if (!app.isPackaged) {
  app.commandLine.appendSwitch("use-mock-keychain");
}

// 单实例锁：防止多开桌面实例并发读写同一份 ~/.inno-agent 配置与 SQLite 数据库
const hasSingleInstanceLock = typeof app.requestSingleInstanceLock === "function"
  ? app.requestSingleInstanceLock()
  : true;
if (!hasSingleInstanceLock && typeof app.quit === "function") {
  app.quit();
}

const __dirname = dirname(fileURLToPath(import.meta.url));

// ── 路径 ─────────────────────────────────────────────────────────────────────
const isDev = !app.isPackaged;
const serverScript = isDev
  ? join(__dirname, "../apps/inno-agent/dist/server.js")
  : join(app.getAppPath(), "apps/inno-agent/dist/server.js");

const innoHome = join(homedir(), ".inno-agent");
const configDir = join(innoHome, "config");
const configPath = join(configDir, "config.json");
const desktopLogger = createDesktopLogger({
  logDir: join(innoHome, "data", "log"),
  mirrorToConsole: isDev,
});
const windowState = createWindowStateController({ configPath, statePath: join(configDir, "window-state.json"), screen, logger: desktopLogger });
const loadingHtmlPath = join(__dirname, "loading.html");
const preloadPath = join(__dirname, "preload.cjs");
const DEFAULT_PORT = DEFAULT_SERVER_PORT;

// ── 首次启动创建默认配置（不要求 API Key） ────────────────────────────────────
function ensureConfig() {
  if (existsSync(configPath)) return;
  mkdirSync(configDir, { recursive: true });
  const defaults = {
    defaultProvider: "default",
    defaultModel: "claude-sonnet-4-6",
    providers: {
      default: {
        baseUrl: "https://api.innospark.cn",
        api: "anthropic-messages",
        apiKey: "",
        models: [
          {
            id: "claude-sonnet-4-6",
            name: "claude-sonnet-4-6",
            reasoning: false,
            contextWindow: 128000,
            maxTokens: 8192,
          },
        ],
      },
    },
    server: { port: DEFAULT_PORT },
    channels: {
      feishu: { enabled: false },
      qq: { enabled: false, mode: "bridge", sidecarBaseUrl: "http://127.0.0.1:4318" },
      wechat: { enabled: false, mode: "bridge", sidecarBaseUrl: "http://127.0.0.1:4319" },
    },
    bridge: { token: "" },
    subagents: { enabled: false },
    ui: { theme: "light", closeBehavior: "ask" },
  };
  writeFileSync(configPath, JSON.stringify(defaults, null, 2) + "\n", { mode: 0o600 });
}

// ── 全局状态 ──────────────────────────────────────────────────────────────────
let mainWindow = null;
let tray = null;
let isQuitting = false;
let isCloseDialogOpen = false;
let closeRequestAckTimer = null;
const CLOSE_REQUEST_ACK_TIMEOUT_MS = 600;

function clearCloseRequestAckTimer() {
  if (closeRequestAckTimer) {
    clearTimeout(closeRequestAckTimer);
    closeRequestAckTimer = null;
  }
}
let windowResize = null;

let desktopMenuCopy = null;

function updateDesktopMenu(copy) {
  desktopMenuCopy = copy;
  if (process.platform !== "darwin") return;
  Menu.setApplicationMenu(Menu.buildFromTemplate(desktopMenuTemplate(copy, sendDesktopMenuAction, process.platform)));
}

function sendDesktopMenuAction(action) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (action === "maximize") {
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return;
  }
  mainWindow.webContents.send("inno-desktop-menu-action", action);
}

ipcMain.on("inno-desktop-menu-copy", (event, copy) => {
  if (!isTrustedMainFrame(event) || !copy || typeof copy !== "object") return;
  const keys = ["file", "edit", "view", "window", "newChat", "openWorkspace", "close", "undo", "redo", "cut", "copy", "paste", "selectAll", "sidebar", "workspace", "terminal", "fullscreen", "minimize", "maximize", "about", "hide", "hideOthers", "showAll", "quit"];
  if (!keys.every((key) => typeof copy[key] === "string" && copy[key].length > 0 && copy[key].length < 100)) return;
  updateDesktopMenu(copy);
});

ipcMain.on("inno-open-desktop-menu", (event, request) => {
  if (process.platform !== "win32" || !isTrustedMainFrame(event)) return;
  if (!desktopMenuCopy || !request || typeof request !== "object") return;
  if (!["file", "edit", "view", "window"].includes(request.id)) return;
  const x = Number.isFinite(request.x) ? Math.round(request.x) : undefined;
  const y = Number.isFinite(request.y) ? Math.round(request.y) : undefined;
  const entry = desktopMenuTemplate(desktopMenuCopy, sendDesktopMenuAction, process.platform).find((item) => item.id === request.id);
  if (!entry || !Array.isArray(entry.submenu)) return;
  Menu.buildFromTemplate(entry.submenu).popup({ window: mainWindow, x, y });
});

ipcMain.on("inno-desktop-menu-command", (event, action) => {
  if (process.platform !== "win32" || !isTrustedMainFrame(event)) return;
  if (["undo", "redo", "cut", "copy", "paste", "selectAll"].includes(action)) {
    mainWindow.webContents[action]();
  } else if (action === "close") mainWindow.close();
  else if (action === "minimize") mainWindow.minimize();
  else if (action === "fullscreen") mainWindow.setFullScreen(!mainWindow.isFullScreen());
  else if (["newChat", "openWorkspace", "sidebar", "workspace", "terminal", "maximize"].includes(action)) sendDesktopMenuAction(action);
});

// Native resize borders are very narrow. The renderer's transparent inner
// hit strip forwards gestures here; it never owns or supplies window bounds.
// Read the real screen cursor so resizing left/top is stable as the content
// origin moves, and CSS zoom/display scaling cannot compound the delta.
ipcMain.on("inno-resize-window", (event, request) => {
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
// The renderer's default is light. Leaving nativeTheme on its system default
// gave a light app macOS's dark window outline when the OS was dark.
// The existing renderer preference owner updates this through the bridge.
nativeTheme.themeSource = "light";

function syncWindowBackgrounds() {
  // Keep mainWindow on an opaque, theme-matched surface on every platform
  // (including macOS) instead of transparent vibrancy ("under-window"), which
  // forces WindowServer to blur and alpha-composite the entire window every
  // frame even though the renderer paints opaque surfaces edge-to-edge.
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(nativeTheme.shouldUseDarkColors ? "#222222" : "#fafbfd");
    if (process.platform === "win32") mainWindow.setTitleBarOverlay({
      color: nativeTheme.shouldUseDarkColors ? "#222222" : "#fafbfd",
      symbolColor: nativeTheme.shouldUseDarkColors ? "#f4f4f4" : "#20242b",
      height: 36,
    });
  }
  searchWindowController.syncBackgroundColor(nativeTheme.shouldUseDarkColors);
}
nativeTheme.on("updated", syncWindowBackgrounds);

ipcMain.handle("inno-set-theme-preference", (event, preference) => {
  if (!isTrustedMainFrame(event) || !["light", "dark", "system"].includes(preference)) return null;
  nativeTheme.themeSource = preference;
  syncWindowBackgrounds();
  return nativeTheme.shouldUseDarkColors ? "dark" : "light";
});

const desktopUpdater = createDesktopUpdater({
  app, shell, logger: desktopLogger,
  async onBeforeInstall() { isQuitting = true; await serverProcessManager.stop(); },
  onInstallAborted() { isQuitting = false; },
  onStateChange(nextState) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("inno-update-state", nextState);
    }
  },
});

ipcMain.handle("inno-update-get-state", (event) => {
  if (!isTrustedMainFrame(event)) return null;
  return desktopUpdater.getState();
});

ipcMain.handle("inno-update-check", (event, options) => {
  if (!isTrustedMainFrame(event)) return null;
  const opts = options && typeof options === "object" ? options : {};
  return desktopUpdater.checkForUpdates({ skipUpdateCheck: opts.skipUpdateCheck === true, silent: opts.silent === true, respectCooldown: opts.respectCooldown === true });
});

ipcMain.handle("inno-update-download", (event) => {
  if (!isTrustedMainFrame(event)) return null;
  return desktopUpdater.downloadUpdate();
});

ipcMain.handle("inno-update-install", (event) => {
  if (!isTrustedMainFrame(event)) return false;
  return desktopUpdater.installUpdate();
});

let closeDialogCopy = {
  title: "关闭 Inno Agent",
  message: "要如何关闭 Inno Agent？",
  detail: "选择“关闭窗口”会让应用继续在后台运行；选择“退出应用”会停止后台服务。勾选“记住我的选择”后，下次将直接使用该选择，也可以在设置 > 通用中修改。",
  buttons: {
    hide: "关闭窗口",
    quit: "退出应用",
    cancel: "取消",
  },
  remember: "记住我的选择",
};

function isTrustedWindowFrame(event, targetWindow) {
  return isTrustedWindowFrameOnPort(event, targetWindow, serverProcessManager.getPort());
}

function isTrustedMainFrame(event) {
  return isTrustedWindowFrame(event, mainWindow);
}

function blockUntrustedNavigation(webContents, allowLoadingFile = false) {
  blockUntrustedNavigationGuard(webContents, {
    getServerPort: () => serverProcessManager.getPort(),
    loadingHtmlPath: allowLoadingFile ? loadingHtmlPath : null,
  });
}

ipcMain.handle("inno-open-path", async (event, path) => {
  const safePath = isTrustedMainFrame(event) ? await resolveSafeOpenPathAsync(path) : null;
  return safePath ? shell.openPath(safePath) : "Blocked path";
});

// All native actions resolve the original file in its owning workspace.
function isWorkspaceFileRequest(event, request) {
  return isTrustedMainFrame(event)
    && !!request && typeof request.path === "string" && !!request.path
    && (request.workspaceId == null || typeof request.workspaceId === "string");
}
async function resolveWorkspaceFile(request) {
  const params = new URLSearchParams({ path: request.path });
  if (request.workspaceId) params.set("workspaceId", request.workspaceId);
  const response = await fetch(`http://127.0.0.1:${serverProcessManager.getPort()}/api/workspace/file-location?${params}`, {
    headers: { Authorization: `Bearer ${serverProcessManager.getApiToken()}` },
    signal: AbortSignal.timeout(10_000), redirect: "error",
  });
  if (!response.ok) throw new Error("File unavailable");
  const result = await response.json();
  if (typeof result.absolutePath !== "string" || !isAbsolute(result.absolutePath)) throw new Error("Invalid file location");
  return result.absolutePath;
}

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
    return { applications, unavailable, fileManager: process.platform === "darwin" ? "finder" : process.platform === "win32" ? "explorer" : "files" };
  } catch { return null; }
});

ipcMain.handle("inno-open-workspace-file", async (event, request) => {
  if (!isWorkspaceFileRequest(event, request) || (request.applicationId != null && typeof request.applicationId !== "string")) return false;
  try {
    const path = await resolveSafeOpenPathAsync(await resolveWorkspaceFile(request));
    if (!path) return false;
    if (!request.applicationId || request.applicationId === "system-default") return (await shell.openPath(path)) === "";
    // A renderer cannot substitute an executable: only current system-registered
    // applications for this particular file are accepted.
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
  if (!isTrustedMainFrame(event)) return { canceled: true };
  const rawDefaultPath = options && typeof options === "object" && typeof options.defaultPath === "string"
    ? options.defaultPath
    : "";
  const defaultPath = rawDefaultPath && isAbsolute(rawDefaultPath) && !rawDefaultPath.includes("\0") && !/^[/\\]{2}/.test(rawDefaultPath)
    ? rawDefaultPath
    : undefined;
  const dialogResult = await dialog.showOpenDialog(mainWindow, {
    properties: ["openDirectory", "createDirectory"],
    ...(defaultPath ? { defaultPath } : {}),
  });
  if (dialogResult.canceled || !dialogResult.filePaths.length) {
    return { canceled: true };
  }
  const selectedPath = dialogResult.filePaths[0];
  try {
    const response = await fetch(`http://127.0.0.1:${serverProcessManager.getPort()}/api/workspaces/authorize-directory`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${serverProcessManager.getApiToken()}`,
        "X-Inno-Desktop-Grant-Secret": serverProcessManager.getDesktopGrantSecret(),
      },
      body: JSON.stringify({ path: selectedPath }),
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        canceled: false,
        error: typeof payload.error === "string" && payload.error.trim() ? payload.error : "Directory cannot be bound",
      };
    }
    if (typeof payload.path !== "string" || typeof payload.grantToken !== "string") {
      return { canceled: false, error: "Invalid directory authorization response" };
    }
    return { canceled: false, path: payload.path, grantToken: payload.grantToken };
  } catch {
    return { canceled: false, error: "Unable to authorize selected directory" };
  }
});

ipcMain.handle("inno-open-workspace-folder", async (event, workspaceId) => {
  if (!isTrustedMainFrame(event) || typeof workspaceId !== "string" || !workspaceId.trim()) return false;
  try {
    const response = await fetch(
      `http://127.0.0.1:${serverProcessManager.getPort()}/api/workspaces/${encodeURIComponent(workspaceId.trim())}/location`,
      {
        headers: { Authorization: `Bearer ${serverProcessManager.getApiToken()}` },
        signal: AbortSignal.timeout(10_000),
        redirect: "error",
      },
    );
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

ipcMain.handle("inno-is-full-screen", (event) => {
  if (!isTrustedMainFrame(event)) return false;
  return mainWindow.isFullScreen();
});

ipcMain.on("inno-close-dialog-copy", (event, copy) => {
  if (!isTrustedMainFrame(event) || !isCloseDialogCopy(copy)) return;
  closeDialogCopy = {
    title: copy.title,
    message: copy.message,
    detail: copy.detail,
    buttons: {
      hide: copy.buttons.hide,
      quit: copy.buttons.quit,
      cancel: copy.buttons.cancel,
    },
    remember: copy.remember,
  };
});

async function handleCloseResponse(event, payload) {
  if (!isTrustedMainFrame(event)) return;
  clearCloseRequestAckTimer();
  isCloseDialogOpen = false;
  if (!payload || typeof payload !== "object") return;
  const { action, remember } = payload;
  if (action !== "hide" && action !== "quit") return;
  if (remember === true) await rememberCloseBehavior(action);
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (action === "hide") {
    mainWindow.hide();
  } else {
    quitApplication();
  }
}

ipcMain.on("inno-close-request-ack", (event) => {
  if (!isTrustedMainFrame(event)) return;
  clearCloseRequestAckTimer();
});

ipcMain.handle("inno-close-response", handleCloseResponse);
ipcMain.on("inno-close-response", (event, payload) => {
  void handleCloseResponse(event, payload);
});

const searchWindowController = createSearchWindowController({
  BrowserWindow,
  shell,
  preloadPath,
  getServerPort: () => serverProcessManager.getPort(),
  getMainWindow: () => mainWindow,
  ensureMainWindow: () => openMainWindow(),
  showMainWindow: () => showMainWindow(),
  blockUntrustedNavigation: (webContents) => blockUntrustedNavigation(webContents),
});

ipcMain.handle("inno-open-search-window", (event, theme) => {
  if (!isTrustedMainFrame(event)) return false;
  searchWindowController.open(theme === "dark" ? "dark" : "light");
  return true;
});

ipcMain.on("inno-close-search-window", (event) => {
  if (isTrustedWindowFrame(event, searchWindowController.getWindow())) searchWindowController.close();
});

ipcMain.on("inno-search-open-result", (event, result) => {
  if (!isTrustedWindowFrame(event, searchWindowController.getWindow())) return;
  searchWindowController.handleOpenResult(result);
});

const MAX_WINDOW_EXPANSION = 1200;

ipcMain.handle("inno-expand-window-width", (event, request) => {
  if (!isWindowExpansionRequest(request)
    || windowResize
    || !isTrustedMainFrame(event)) {
    return false;
  }

  const additionalWidth = Math.min(Math.round(request.additionalWidth), MAX_WINDOW_EXPANSION);
  if (additionalWidth === 0) return true;

  const currentBounds = mainWindow.getBounds();
  const display = screen.getDisplayMatching(currentBounds);
  const workArea = display.workArea;
  const nextWidth = currentBounds.width + additionalWidth;

  // Never expand beyond the usable display area. In that case the renderer
  // keeps the panel collapsed instead of squeezing the chat into the gap.
  if (nextWidth > workArea.width) return false;

  const requestedX = request.side === "left"
    ? currentBounds.x - additionalWidth
    : currentBounds.x;
  const minX = workArea.x;
  const maxX = workArea.x + workArea.width - nextWidth;
  const nextX = Math.max(minX, Math.min(requestedX, maxX));

  mainWindow.setBounds({
    ...currentBounds,
    x: nextX,
    width: nextWidth,
  }, true);
  return true;
});

ipcMain.handle("inno-window-width-capacity", (event, side) => {
  if (!isWindowExpansionSide(side) || !isTrustedMainFrame(event)) {
    return 0;
  }

  const currentBounds = mainWindow.getBounds();
  const display = screen.getDisplayMatching(currentBounds);
  const workArea = display.workArea;
  const capacity = side === "left"
    ? currentBounds.x - workArea.x
    : workArea.x + workArea.width - (currentBounds.x + currentBounds.width);
  return Math.max(0, Math.min(MAX_WINDOW_EXPANSION, Math.floor(capacity)));
});

// ── 启动主题与覆盖层无缝交接 ──────────────────────────────────────────────────
function syncThemeFromConfig() {
  try {
    const raw = JSON.parse(readFileSync(configPath, "utf-8"));
    const theme = raw?.ui?.theme;
    if (theme === "light" || theme === "dark" || theme === "system") {
      nativeTheme.themeSource = theme;
      syncWindowBackgrounds();
    }
  } catch { /* 配置未就绪或损坏时保持默认 light */ }
}

function getStartupTheme() {
  return nativeTheme.shouldUseDarkColors ? "dark" : "light";
}

const loadingOverlay = createLoadingOverlayController({
  WebContentsView,
  loadingHtmlPath,
  getMainWindow: () => mainWindow,
  getStartupTheme,
  isQuitting: () => isQuitting,
  blockUntrustedNavigation,
  onExitStart: () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("inno-startup-reveal");
    }
  },
});

const serverProcessManager = createServerProcessManager({
  app,
  dialog,
  serverScript,
  innoHome,
  configDir,
  configPath,
  defaultPort: DEFAULT_PORT,
  isQuitting: () => isQuitting,
  onFailureBeforeDialog: () => loadingOverlay.destroy(),
});

function loadMainAppIntoWindow() {
  if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
  const appUrl = new URL(`http://127.0.0.1:${serverProcessManager.getPort()}/`);
  if (loadingOverlay.hasView()) {
    appUrl.searchParams.set("electronShell", "1");
  }
  appUrl.searchParams.set("startupTheme", getStartupTheme());
  mainWindow.loadURL(appUrl.toString());
}

ipcMain.on("inno-startup-ready", (event) => {
  if (!isTrustedMainFrame(event)) return;
  loadingOverlay.markAppReady();
});

// ── 主窗口 ────────────────────────────────────────────────────────────────────
function getConfiguredCloseBehavior() {
  try {
    const raw = JSON.parse(readFileSync(configPath, "utf-8"));
    const behavior = raw?.ui?.closeBehavior;
    if (behavior === "hide" || behavior === "quit") return behavior;
  } catch { /* 配置尚未生成或无法读取时使用安全默认值 */ }
  return "ask";
}

async function rememberCloseBehavior(closeBehavior) {
  try {
    const response = await fetch(`http://127.0.0.1:${serverProcessManager.getPort()}/api/settings/close-behavior`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${serverProcessManager.getApiToken()}`,
      },
      body: JSON.stringify({ closeBehavior }),
      signal: AbortSignal.timeout(2_000),
    });
    if (response.ok) return;
    throw new Error(`settings request failed with status ${response.status}`);
  } catch (error) {
    // Keep the preference even if the local server is already stopping.
    // Atomic unique-tmp write + 0o600 matches backend saveConfig/updateConfigAsync
    // so a crash or concurrent backend write cannot truncate or relax permissions.
    try {
      const raw = JSON.parse(readFileSync(configPath, "utf-8"));
      const ui = raw?.ui && typeof raw.ui === "object" && !Array.isArray(raw.ui) ? raw.ui : {};
      raw.ui = { ...ui, closeBehavior };
      const tmpPath = `${configPath}.${process.pid}.${randomUUID()}.tmp`;
      try {
        writeFileSync(tmpPath, `${JSON.stringify(raw, null, 2)}\n`, { encoding: "utf-8", mode: 0o600 });
        renameSync(tmpPath, configPath);
        try { chmodSync(configPath, 0o600); } catch { /* best-effort on Windows */ }
      } catch (writeErr) {
        try { unlinkSync(tmpPath); } catch { /* best-effort cleanup */ }
        throw writeErr;
      }
    } catch (fallbackError) {
      desktopLogger.warn("failed to remember close behavior", { err: error, fallbackError });
    }
  }
}

function quitApplication() {
  isQuitting = true;
  // If called from the window's `close` event, wait until the current event
  // finishes before asking Electron to close the window again.
  setImmediate(() => app.quit());
}

async function showNativeCloseDialog() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    isCloseDialogOpen = false;
    return;
  }
  try {
    const result = await dialog.showMessageBox(mainWindow, {
      type: "question",
      title: closeDialogCopy.title,
      message: closeDialogCopy.message,
      detail: closeDialogCopy.detail,
      buttons: [closeDialogCopy.buttons.hide, closeDialogCopy.buttons.quit, closeDialogCopy.buttons.cancel],
      defaultId: 0,
      cancelId: 2,
      checkboxLabel: closeDialogCopy.remember,
      noLink: true,
    });

    if (!mainWindow || mainWindow.isDestroyed()) return;
    const selectedBehavior = result.response === 0 ? "hide" : result.response === 1 ? "quit" : null;
    if (!selectedBehavior) return;
    if (result.checkboxChecked) await rememberCloseBehavior(selectedBehavior);

    if (selectedBehavior === "hide") {
      mainWindow.hide();
    } else {
      quitApplication();
    }
  } catch (error) {
    desktopLogger.warn("close confirmation failed", { err: error });
  } finally {
    isCloseDialogOpen = false;
  }
}

async function askCloseBehavior() {
  if (isCloseDialogOpen || !mainWindow || mainWindow.isDestroyed()) return;
  isCloseDialogOpen = true;

  // Only delegate to the in-page modal when the main app is visible and ready
  // (no loadingView covering it). Fall back to the native dialog if the renderer
  // fails to acknowledge within CLOSE_REQUEST_ACK_TIMEOUT_MS (e.g. crashed/hung/error boundary).
  if (serverProcessManager.isReady() && !loadingOverlay.hasView() && !mainWindow.webContents.isLoading()) {
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
    clearCloseRequestAckTimer();
    closeRequestAckTimer = setTimeout(() => {
      closeRequestAckTimer = null;
      if (!isCloseDialogOpen) return;
      void showNativeCloseDialog();
    }, CLOSE_REQUEST_ACK_TIMEOUT_MS);
    mainWindow.webContents.send("inno-close-request");
    return;
  }

  await showNativeCloseDialog();
}

function openMainWindow({ showLoadingOverlay = false, deferShow = false } = {}) {
  if (mainWindow) { mainWindow.focus(); return; }

  const canAttachOverlay = showLoadingOverlay && !serverProcessManager.isReady()
    && typeof WebContentsView === "function";

  const deferShowWindow = deferShow && canAttachOverlay;
  mainWindow = new BrowserWindow({
    ...windowState.getInitialWindowOptions(),
    show: !deferShowWindow,
    // Match 428px chat minimum (CHAT_BASELINE_WIDTH) + 52px persistent desktop rail.
    minWidth: 480,
    minHeight: 600,
    title: "Inno Agent",
    // Keep macOS traffic lights while using an opaque theme-matched surface to avoid vibrancy blur cost.
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hidden",
          trafficLightPosition: { x: 16, y: 15 },
          backgroundColor: nativeTheme.shouldUseDarkColors ? "#222222" : "#fafbfd",
        }
      : {
          backgroundColor: nativeTheme.shouldUseDarkColors ? "#222222" : "#fafbfd",
          ...(process.platform === "win32" ? {
            icon: join(__dirname, "assets", "app-icon.png"),
            titleBarStyle: "hidden",
            titleBarOverlay: { color: nativeTheme.shouldUseDarkColors ? "#222222" : "#fafbfd", symbolColor: nativeTheme.shouldUseDarkColors ? "#f4f4f4" : "#20242b", height: 36 },
            autoHideMenuBar: true,
          } : {}),
        }),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: preloadPath,
      zoomFactor: 1,
    },
  });
  if (process.platform === "win32") mainWindow.setMenu(null);
  windowState.attach(mainWindow, { deferMaximize: deferShowWindow });
  blockUntrustedNavigation(mainWindow.webContents, true);

  mainWindow.on("enter-full-screen", () => {
    windowResize = null;
    if (!mainWindow?.isDestroyed()) mainWindow?.webContents.send("inno-full-screen-change", true);
  });
  mainWindow.on("blur", () => { windowResize = null; });
  mainWindow.on("maximize", () => { windowResize = null; });
  mainWindow.webContents.on("render-process-gone", () => {
    windowResize = null;
    isCloseDialogOpen = false;
    clearCloseRequestAckTimer();
    loadingOverlay.destroy();
  });
  mainWindow.webContents.on("did-start-loading", () => {
    windowResize = null;
    isCloseDialogOpen = false;
    clearCloseRequestAckTimer();
  });
  mainWindow.webContents.on("did-fail-load", () => {
    if (loadingOverlay.hasView()) loadingOverlay.destroy();
  });
  mainWindow.on("leave-full-screen", () => {
    if (!mainWindow?.isDestroyed()) mainWindow?.webContents.send("inno-full-screen-change", false);
  });

  if (showLoadingOverlay && !serverProcessManager.isReady()) {
    if (!loadingOverlay.attach(mainWindow, { deferShow })) {
      if (deferShow && !mainWindow.isVisible()) mainWindow.show();
      mainWindow.loadFile(loadingHtmlPath, {
        query: { theme: getStartupTheme() },
      });
    }
  } else {
    mainWindow.loadURL(`http://127.0.0.1:${serverProcessManager.getPort()}/`);
  }

  // Chromium remembers per-origin page zoom. Reset it for the local app so a
  // previous Ctrl +/- does not compound Windows display scaling on restart.
  mainWindow.webContents.on("did-finish-load", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.setZoomFactor(1);
    }
    if (serverProcessManager.isReady() && loadingOverlay.hasView()) {
      loadingOverlay.scheduleFallback();
    }
    searchWindowController.sendPendingNavigation();
  });
  searchWindowController.bindShortcut(mainWindow);

  // 原生右键菜单：Electron 默认不弹出系统菜单，这里补上文本编辑的基础项。
  mainWindow.webContents.on("context-menu", (_event, params) => {
    const items = [];
    if (params.selectionText) {
      items.push({ role: "cut", label: "剪切", enabled: params.isEditable });
      items.push({ role: "copy", label: "复制" });
    }
    if (params.isEditable) {
      items.push({ role: "paste", label: "粘贴" });
      items.push({ role: "selectAll", label: "全选" });
    }
    if (items.length === 0) return;
    const menu = Menu.buildFromTemplate(items);
    menu.popup({ window: mainWindow });
  });

  // 关闭按钮的行为由跨平台设置决定：询问、隐藏窗口或退出应用。
  mainWindow.on("close", (event) => {
    if (isQuitting) return;

    const behavior = getConfiguredCloseBehavior();
    if (behavior === "hide") {
      event.preventDefault();
      mainWindow.hide();
    } else if (behavior === "ask") {
      event.preventDefault();
      void askCloseBehavior();
    } else {
      event.preventDefault();
      quitApplication();
    }
  });
  mainWindow.on("closed", () => {
    loadingOverlay.destroy();
    clearCloseRequestAckTimer();
    isCloseDialogOpen = false;
    windowResize = null;
    mainWindow = null;
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // Only http(s) may leave the app — file://, smb:// and custom schemes
    // handed to shell.openExternal can trigger OS-level handlers (issue #162).
    try {
      const protocol = new URL(url).protocol;
      if (protocol === "https:" || protocol === "http:") {
        shell.openExternal(url);
      }
    } catch {
      // unparseable URL — deny
    }
    return { action: "deny" };
  });
}

function showMainWindow() {
  if (!mainWindow) {
    openMainWindow({ showLoadingOverlay: !serverProcessManager.isReady() });
    return;
  }

  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createTrayIcon() {
  if (process.platform === "darwin") {
    const icon = nativeImage.createFromPath(join(__dirname, "assets", "trayTemplate.png"));
    if (!icon.isEmpty()) {
      icon.setTemplateImage(true);
      return icon;
    }
    return nativeImage.createEmpty();
  }
  const icon = nativeImage.createFromPath(join(__dirname, "assets", "app-icon.png"));
  return icon.isEmpty() ? nativeImage.createEmpty() : icon.resize({ width: 16, height: 16 });
}

// ── 应用生命周期 ──────────────────────────────────────────────────────────────
app.on("second-instance", () => {
  showMainWindow();
});

app.on("web-contents-created", (_event, contents) => {
  contents.on("will-attach-webview", (attachEvent) => {
    attachEvent.preventDefault();
  });
});

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return;
  ensureConfig();
  syncThemeFromConfig();

  // Deny dangerous browser permissions by default and gate clipboard access strictly
  // to the main frame of our trusted local origin in both request & check handlers.
  session?.defaultSession?.setPermissionRequestHandler?.((_wc, permission, callback, details) => {
    const origin = details?.requestingUrl || _wc?.getURL?.() || "";
    callback(isTrustedPermissionRequest(permission, origin, { serverPort: serverProcessManager.getPort(), isMainFrame: details?.isMainFrame }));
  });
  session?.defaultSession?.setPermissionCheckHandler?.((_wc, permission, requestingOrigin, details) => (
    isTrustedPermissionRequest(permission, requestingOrigin || _wc?.getURL?.() || "", { serverPort: serverProcessManager.getPort(), isMainFrame: details?.isMainFrame })
  ));

  // Start spawning the backend server immediately in parallel with tray/window creation.
  void serverProcessManager.start(() => {
    const port = serverProcessManager.getPort();
    const token = serverProcessManager.getApiToken();
    const loopbackUrls = [`http://127.0.0.1:${port}/*`, `http://localhost:${port}/*`, `ws://127.0.0.1:${port}/*`, `ws://localhost:${port}/*`];
    // Inject per-launch Bearer token exclusively on loopback requests from trusted top-level frames.
    session?.defaultSession?.webRequest?.onBeforeSendHeaders({ urls: loopbackUrls }, (details, callback) => {
      const trusted = isTrustedApiAuthRequest(details, { mainWindow, searchWindow: searchWindowController.getWindow(), serverPort: port });
      callback({ requestHeaders: trusted ? { ...details.requestHeaders, Authorization: `Bearer ${token}` } : details.requestHeaders });
    });
    session?.defaultSession?.webRequest?.onHeadersReceived?.({ urls: loopbackUrls.slice(0, 2) }, (details, callback) => {
      callback({ responseHeaders: applyMainDocumentCspHeaders(details, port) });
    });
    if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
    // 上层 loadingView 遮罩保持连续动画播放，底层主窗口立即静默加载主应用
    loadMainAppIntoWindow();
  });

  if (process.platform === "darwin" && app.dock) {
    const dockIcon = nativeImage.createFromPath(join(__dirname, "assets", "app-icon.png"));
    if (!dockIcon.isEmpty()) app.dock.setIcon(dockIcon);
  }
  tray = new Tray(createTrayIcon());
  tray.setToolTip("Inno Agent");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: "打开 Inno Agent",
        click: showMainWindow,
      },
      { type: "separator" },
      { label: "退出", click: () => app.quit() },
    ])
  );
  tray.on("click", showMainWindow);

  openMainWindow({ showLoadingOverlay: true, deferShow: true });
});

app.on("window-all-closed", () => {
  // macOS 上关闭所有窗口不退出，保持在托盘运行
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (!app.isReady()) return;
  showMainWindow();
});

app.on("before-quit", (event) => {
  isQuitting = true;
  clearCloseRequestAckTimer();
  windowState.flush();
  loadingOverlay.destroy();
  desktopLogger.info("desktop app shutting down");
  void desktopLogger.flush();
  serverProcessManager.handleBeforeQuit(event);
});

if (!globalThis.__innoElectronErrorHandlersInstalled) {
  globalThis.__innoElectronErrorHandlersInstalled = true;
  process.on("uncaughtException", (error) => {
    desktopLogger.error("electron main uncaughtException", { err: error, detail: redactDesktopText(error?.stack || error?.message || String(error)) });
  });

  process.on("unhandledRejection", (reason) => {
    desktopLogger.error("electron main unhandledRejection", { err: reason instanceof Error ? reason : new Error(String(reason)) });
  });
}
