import { desktopMenuTemplate } from "./desktop-menu.js";
import { listFileApplications, openFileInApplication } from "./open-with.js";
import { getWindowResizeBounds, WINDOW_RESIZE_EDGES } from "./window-resize.js";
import { createDesktopUpdater } from "./updater.js";
import { app, BrowserWindow, WebContentsView, Tray, Menu, shell, dialog, nativeImage, nativeTheme, ipcMain, screen } from "electron";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer as createNetServer } from "node:net";
import { join, dirname, extname, isAbsolute } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

// macOS 上避免未签名 app 触发钥匙串权限弹窗
app.commandLine.appendSwitch("use-mock-keychain");

const __dirname = dirname(fileURLToPath(import.meta.url));

// ── 路径 ─────────────────────────────────────────────────────────────────────
const isDev = !app.isPackaged;
const serverScript = isDev
  ? join(__dirname, "../apps/inno-agent/dist/server.js")
  : join(app.getAppPath(), "apps/inno-agent/dist/server.js");

const innoHome = join(homedir(), ".inno-agent");
const configDir = join(innoHome, "config");
const configPath = join(configDir, "config.json");
const DEFAULT_PORT = 3000;
let serverPort = DEFAULT_PORT;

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
let searchWindow = null;
let loadingView = null;
let serverProcess = null;
let serverReady = false;
let mainAppReady = false;
let loadingAnimationReadyAt = 0;
let loadingExitStarted = false;
let loadingDelayTimer = null;
let loadingExitTimer = null;
let loadingFallbackTimer = null;
let loadingShowFallbackTimer = null;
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
let pendingSearchNavigation = null;
let windowResize = null;
const STARTUP_MIN_ANIMATION_MS = 1400;
const LOADING_EXIT_DURATION_MS = 340;
const LOADING_FALLBACK_TIMEOUT_MS = 4500;
const LOADING_SHOW_FALLBACK_MS = 850;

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
    mainWindow.setBackgroundColor(nativeTheme.shouldUseDarkColors ? "#202020" : "#f8fafd");
    if (process.platform === "win32") mainWindow.setTitleBarOverlay({
      color: nativeTheme.shouldUseDarkColors ? "#171717" : "#f8fafd",
      symbolColor: nativeTheme.shouldUseDarkColors ? "#f4f4f4" : "#20242b",
      height: 36,
    });
  }
  if (searchWindow && !searchWindow.isDestroyed()) searchWindow.setBackgroundColor(nativeTheme.shouldUseDarkColors ? "#171717" : "#f5f7fa");
}
nativeTheme.on("updated", syncWindowBackgrounds);

ipcMain.handle("inno-set-theme-preference", (event, preference) => {
  if (!isTrustedMainFrame(event) || !["light", "dark", "system"].includes(preference)) return null;
  nativeTheme.themeSource = preference;
  syncWindowBackgrounds();
  return nativeTheme.shouldUseDarkColors ? "dark" : "light";
});

const desktopUpdater = createDesktopUpdater({
  app,
  shell,
  onBeforeInstall() {
    isQuitting = true;
  },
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
  const skipUpdateCheck = Boolean(options && typeof options === "object" && options.skipUpdateCheck === true);
  return desktopUpdater.checkForUpdates({ skipUpdateCheck });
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

function isCloseDialogCopy(value) {
  if (!value || typeof value !== "object") return false;
  const copy = value;
  const buttons = copy.buttons;
  return typeof copy.title === "string"
    && typeof copy.message === "string"
    && typeof copy.detail === "string"
    && typeof copy.remember === "string"
    && buttons
    && typeof buttons === "object"
    && typeof buttons.hide === "string"
    && typeof buttons.quit === "string"
    && typeof buttons.cancel === "string";
}

const BLOCKED_OPEN_PATH_EXTENSIONS = new Set([
  ".app", ".command", ".sh", ".bash", ".zsh", ".exe", ".bat", ".cmd", ".com",
  ".msi", ".ps1", ".vbs", ".vbe", ".js", ".jse", ".wsf", ".wsh", ".scr", ".lnk",
  ".pkg", ".dmg", ".workflow", ".scpt", ".applescript", ".desktop", ".appimage",
]);

function isTrustedLocalOrigin(urlString) {
  try {
    const parsed = new URL(urlString);
    return parsed.origin === `http://localhost:${serverPort}` || parsed.origin === `http://127.0.0.1:${serverPort}`;
  } catch {
    return false;
  }
}

// Guard privileged desktop IPC so subframes (e.g. preview iframes) or foreign origins cannot invoke it.
function isTrustedWindowFrame(event, targetWindow) {
  if (!targetWindow || targetWindow.isDestroyed() || event?.sender !== targetWindow.webContents) return false;
  const mainFrame = targetWindow.webContents.mainFrame;
  if (mainFrame && event.senderFrame !== mainFrame) return false;
  if (event.senderFrame && typeof event.senderFrame.url === "string" && event.senderFrame.url) {
    if (!isTrustedLocalOrigin(event.senderFrame.url)) return false;
  }
  return true;
}

function isTrustedMainFrame(event) {
  return isTrustedWindowFrame(event, mainWindow);
}

function isSafeOpenPath(filePath) {
  if (typeof filePath !== "string" || filePath.length === 0 || filePath.includes("\0") || !isAbsolute(filePath)) {
    return false;
  }
  return !BLOCKED_OPEN_PATH_EXTENSIONS.has(extname(filePath).toLowerCase());
}

function blockUntrustedNavigation(webContents, allowLoadingFile = false) {
  const loadingUrl = allowLoadingFile ? pathToFileURL(join(__dirname, "loading.html")).href : null;
  webContents.on("will-navigate", (event, targetUrl) => {
    if (isTrustedLocalOrigin(targetUrl)) return;
    if (loadingUrl && targetUrl.startsWith(loadingUrl)) return;
    event.preventDefault();
  });
}

ipcMain.handle("inno-open-path", (event, path) => {
  if (!isTrustedMainFrame(event) || !isSafeOpenPath(path)) {
    return "Blocked path";
  }
  return shell.openPath(path);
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
  const response = await fetch(`http://localhost:${serverPort}/api/workspace/file-location?${params}`, {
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
    const path = await resolveWorkspaceFile(request);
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
  try { shell.showItemInFolder(await resolveWorkspaceFile(request)); return true; }
  catch { return false; }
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

function isSearchResult(value) {
  if (!value || typeof value !== "object") return false;
  if (typeof value.id !== "string" || typeof value.title !== "string"
    || typeof value.subtitle !== "string" || typeof value.snippet !== "string") return false;
  if (!["conversation", "workspace", "file", "knowledge"].includes(value.category)) return false;
  if (value.category === "conversation") return typeof value.sessionId === "string";
  if (value.category === "workspace") return typeof value.workspaceId === "string";
  if (value.category === "file") return typeof value.workspaceId === "string" && typeof value.path === "string";
  return typeof value.path === "string";
}

function sendPendingSearchNavigation() {
  if (!pendingSearchNavigation || !mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoading()) return;
  const result = pendingSearchNavigation;
  pendingSearchNavigation = null;
  mainWindow.webContents.send("inno-search-navigate", result);
}

function bindSearchShortcut(window) {
  window.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.key?.toLowerCase() !== "k") return;
    if (!(input.meta || input.control) || input.alt || input.shift) return;
    event.preventDefault();
    void window.webContents.executeJavaScript("document.documentElement.dataset.theme")
      .then((theme) => openSearchWindow(theme === "dark" ? "dark" : "light"))
      .catch(() => openSearchWindow());
  });
}

function openSearchWindow(theme = "light") {
  const backgroundColor = theme === "dark" ? "#171717" : "#f5f7fa";
  if (searchWindow && !searchWindow.isDestroyed()) {
    searchWindow.setBackgroundColor(backgroundColor);
    if (searchWindow.isMinimized()) searchWindow.restore();
    searchWindow.show();
    searchWindow.focus();
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed()) openMainWindow();

  searchWindow = new BrowserWindow({
    width: 800,
    height: 640,
    center: true,
    minWidth: 560,
    minHeight: 420,
    title: "Inno Agent Search",
    modal: false,
    titleBarStyle: process.platform === "darwin" ? "hidden" : undefined,
    trafficLightPosition: process.platform === "darwin" ? { x: 16, y: 12 } : undefined,
    backgroundColor,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: join(__dirname, "preload.cjs"),
      zoomFactor: 1,
    },
  });
  blockUntrustedNavigation(searchWindow.webContents);
  const searchWindowUrl = new URL(`http://localhost:${serverPort}/`);
  searchWindowUrl.searchParams.set("window", "search");
  if (process.platform === "darwin") searchWindowUrl.searchParams.set("macTitlebar", "1");
  searchWindow.loadURL(searchWindowUrl.toString());
  searchWindow.webContents.on("did-finish-load", () => {
    if (searchWindow && !searchWindow.isDestroyed()) searchWindow.webContents.setZoomFactor(1);
  });
  bindSearchShortcut(searchWindow);
  searchWindow.on("closed", () => { searchWindow = null; });
  searchWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const protocol = new URL(url).protocol;
      if (protocol === "https:" || protocol === "http:") shell.openExternal(url);
    } catch { /* deny unparseable URL */ }
    return { action: "deny" };
  });
  searchWindow.show();
  searchWindow.focus();
}

ipcMain.handle("inno-open-search-window", (event, theme) => {
  if (!isTrustedMainFrame(event)) return false;
  openSearchWindow(theme === "dark" ? "dark" : "light");
  return true;
});

ipcMain.on("inno-close-search-window", (event) => {
  if (isTrustedWindowFrame(event, searchWindow)) searchWindow.close();
});

ipcMain.on("inno-search-open-result", (event, result) => {
  if (!isTrustedWindowFrame(event, searchWindow) || !isSearchResult(result)) return;
  pendingSearchNavigation = result;
  showMainWindow();
  sendPendingSearchNavigation();
  searchWindow?.close();
});

const MAX_WINDOW_EXPANSION = 1200;

function isWindowExpansionSide(value) {
  return value === "left" || value === "right";
}

function isWindowExpansionRequest(value) {
  return value
    && typeof value === "object"
    && isWindowExpansionSide(value.side)
    && Number.isFinite(value.additionalWidth)
    && value.additionalWidth >= 0;
}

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

function syncLoadingViewBounds() {
  if (!mainWindow || mainWindow.isDestroyed() || !loadingView) return;
  const { width, height } = mainWindow.getContentBounds();
  loadingView.setBounds({ x: 0, y: 0, width, height });
}

function clearLoadingTimers() {
  if (loadingDelayTimer) {
    clearTimeout(loadingDelayTimer);
    loadingDelayTimer = null;
  }
  if (loadingExitTimer) {
    clearTimeout(loadingExitTimer);
    loadingExitTimer = null;
  }
  if (loadingFallbackTimer) {
    clearTimeout(loadingFallbackTimer);
    loadingFallbackTimer = null;
  }
  if (loadingShowFallbackTimer) {
    clearTimeout(loadingShowFallbackTimer);
    loadingShowFallbackTimer = null;
  }
}

function destroyLoadingView() {
  clearLoadingTimers();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.removeListener("resize", syncLoadingViewBounds);
    if (loadingView) {
      try {
        mainWindow.contentView?.removeChildView?.(loadingView);
      } catch { /* ignore */ }
    }
  }
  if (loadingView) {
    try {
      loadingView.webContents?.close?.();
    } catch { /* ignore */ }
    loadingView = null;
  }
  loadingAnimationReadyAt = 0;
  loadingExitStarted = false;
}

function maybeDismissLoadingView() {
  if (!loadingView || loadingExitStarted || loadingAnimationReadyAt === 0 || !mainAppReady) return;
  const remaining = loadingAnimationReadyAt - Date.now();
  if (remaining > 0) {
    if (!loadingDelayTimer) {
      loadingDelayTimer = setTimeout(() => {
        loadingDelayTimer = null;
        maybeDismissLoadingView();
      }, remaining);
    }
    return;
  }
  loadingExitStarted = true;
  if (loadingFallbackTimer) {
    clearTimeout(loadingFallbackTimer);
    loadingFallbackTimer = null;
  }
  try {
    void loadingView.webContents?.executeJavaScript?.("window.__innoStartExit?.()")?.catch?.(() => {});
  } catch { /* ignore */ }
  loadingExitTimer = setTimeout(() => {
    destroyLoadingView();
  }, LOADING_EXIT_DURATION_MS);
}

function scheduleLoadingFallback() {
  if (!loadingView || loadingExitStarted || loadingFallbackTimer) return;
  loadingFallbackTimer = setTimeout(() => {
    loadingFallbackTimer = null;
    mainAppReady = true;
    maybeDismissLoadingView();
  }, LOADING_FALLBACK_TIMEOUT_MS);
}

function attachLoadingView(win, { deferShow = false } = {}) {
  if (typeof WebContentsView !== "function" || !win?.contentView?.addChildView) {
    return false;
  }
  destroyLoadingView();
  mainAppReady = false;
  loadingAnimationReadyAt = 0;
  loadingExitStarted = false;

  loadingView = new WebContentsView({
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  blockUntrustedNavigation(loadingView.webContents, true);
  loadingView.setBackgroundColor("#00000000");
  win.contentView.addChildView(loadingView);
  syncLoadingViewBounds();
  win.on("resize", syncLoadingViewBounds);

  let startedPlay = false;
  const startLoadingPlayback = () => {
    if (startedPlay || isQuitting || win.isDestroyed() || !loadingView) return;
    startedPlay = true;
    if (loadingShowFallbackTimer) {
      clearTimeout(loadingShowFallbackTimer);
      loadingShowFallbackTimer = null;
    }
    if (deferShow && !win.isVisible()) {
      win.show();
    }
    try {
      void loadingView.webContents?.executeJavaScript?.("window.__innoPlayStartup?.()")?.catch?.(() => {});
    } catch { /* ignore */ }
    // 窗口已 show 且显式触发播放后才开始计满动画时长，杜绝冷启动预热吞掉首帧
    loadingAnimationReadyAt = Date.now() + STARTUP_MIN_ANIMATION_MS;
    maybeDismissLoadingView();
  };

  // Always arm the playback fallback timer (not only when deferShow is true) so
  // a failed loading.html load on reopen never leaves loadingAnimationReadyAt stuck at 0.
  loadingShowFallbackTimer = setTimeout(startLoadingPlayback, LOADING_SHOW_FALLBACK_MS);

  loadingView.webContents.once("did-finish-load", startLoadingPlayback);
  loadingView.webContents.once("did-fail-load", startLoadingPlayback);
  void loadingView.webContents.loadFile(join(__dirname, "loading.html"), {
    query: { theme: getStartupTheme(), waitPlay: "1" },
  });
  return true;
}

function loadMainAppIntoWindow() {
  if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
  const appUrl = new URL(`http://localhost:${serverPort}/`);
  if (loadingView) {
    appUrl.searchParams.set("electronShell", "1");
  }
  appUrl.searchParams.set("startupTheme", getStartupTheme());
  mainWindow.loadURL(appUrl.toString());
}

ipcMain.on("inno-startup-ready", (event) => {
  if (!isTrustedMainFrame(event)) return;
  mainAppReady = true;
  maybeDismissLoadingView();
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
    const response = await fetch(`http://localhost:${serverPort}/api/settings/close-behavior`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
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
      console.warn("[window] failed to remember close behavior", error, fallbackError);
    }
  }
}

function quitApplication() {
  isQuitting = true;
  // If called from the window's `close` event, wait until the current event
  // finishes before asking Electron to close the window again.
  setImmediate(() => app.quit());
}

/**
 * Probe a port using the same wildcard bind as the HTTP server. The probe is
 * closed before returning; the server child receives the selected port and
 * owns the real listener.
 */
function probePort(port) {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(port, () => {
      const address = probe.address();
      const selectedPort = address && typeof address === "object" ? address.port : port;
      probe.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(selectedPort);
      });
    });
  });
}

/**
 * Keep the conventional port when possible, but let the desktop app coexist
 * with a separately started dev server, Docker container, or another Inno
 * instance. Without this negotiation the child exits with EADDRINUSE while
 * the renderer may accidentally attach to the other process on port 3000.
 */
async function selectServerPort() {
  try {
    return await probePort(DEFAULT_PORT);
  } catch (error) {
    if (error?.code !== "EADDRINUSE") throw error;
    const fallbackPort = await probePort(0);
    console.warn(`[server] port ${DEFAULT_PORT} is busy; using port ${fallbackPort}`);
    return fallbackPort;
  }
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
    console.warn("[window] close confirmation failed", error);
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
  if (serverReady && !loadingView && !mainWindow.webContents.isLoading()) {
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

  const canAttachOverlay = showLoadingOverlay && !serverReady
    && typeof WebContentsView === "function";

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    show: !(deferShow && canAttachOverlay),
    // Match the 428px chat minimum (CHAT_BASELINE_WIDTH) plus the persistent 52px desktop rail.
    minWidth: 480,
    minHeight: 600,
    title: "Inno Agent",
    // Keep the macOS traffic lights, but let the renderer own the area below
    // them so the app no longer gets the separate native title-bar strip.
    // Use an opaque theme-matched backgroundColor (synced via syncWindowBackgrounds)
    // to prevent resize gutters without paying macOS full-window vibrancy blur cost.
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hidden",
          trafficLightPosition: { x: 16, y: 18 },
          backgroundColor: nativeTheme.shouldUseDarkColors ? "#202020" : "#f8fafd",
        }
      : {
          backgroundColor: nativeTheme.shouldUseDarkColors ? "#202020" : "#f8fafd",
          ...(process.platform === "win32" ? {
            icon: join(__dirname, "assets", "app-icon.png"),
            titleBarStyle: "hidden",
            titleBarOverlay: { color: nativeTheme.shouldUseDarkColors ? "#171717" : "#f8fafd", symbolColor: nativeTheme.shouldUseDarkColors ? "#f4f4f4" : "#20242b", height: 36 },
            autoHideMenuBar: true,
          } : {}),
        }),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: join(__dirname, "preload.cjs"),
      zoomFactor: 1,
    },
  });
  if (process.platform === "win32") mainWindow.setMenu(null);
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
    destroyLoadingView();
  });
  mainWindow.webContents.on("did-start-loading", () => {
    windowResize = null;
    isCloseDialogOpen = false;
    clearCloseRequestAckTimer();
  });
  mainWindow.webContents.on("did-fail-load", () => {
    if (loadingView) destroyLoadingView();
  });
  mainWindow.on("leave-full-screen", () => {
    if (!mainWindow?.isDestroyed()) mainWindow?.webContents.send("inno-full-screen-change", false);
  });

  if (showLoadingOverlay && !serverReady) {
    if (!attachLoadingView(mainWindow, { deferShow })) {
      if (deferShow && !mainWindow.isVisible()) mainWindow.show();
      mainWindow.loadFile(join(__dirname, "loading.html"), {
        query: { theme: getStartupTheme() },
      });
    }
  } else {
    mainWindow.loadURL(`http://localhost:${serverPort}`);
  }

  // Chromium remembers per-origin page zoom. Reset it for the local app so a
  // previous Ctrl +/- does not compound Windows display scaling on restart.
  mainWindow.webContents.on("did-finish-load", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.setZoomFactor(1);
    }
    if (serverReady && loadingView) {
      scheduleLoadingFallback();
    }
    sendPendingSearchNavigation();
  });
  bindSearchShortcut(mainWindow);

  // 原生右键菜单：Electron 默认不弹出系统菜单，这里补上文本编辑的基础项。
  mainWindow.webContents.on("context-menu", (event, params) => {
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
    destroyLoadingView();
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
    openMainWindow({ showLoadingOverlay: !serverReady });
    return;
  }

  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// ── 启动后端服务器 ────────────────────────────────────────────────────────────
async function startServer(onReady) {
  let serverOutput = "";
  let failureReported = false;
  let poll = null;

  const appendServerOutput = (chunk) => {
    serverOutput = `${serverOutput}${chunk.toString()}`.slice(-8000);
  };
  const reportFailure = (message) => {
    if (failureReported || isQuitting) return;
    failureReported = true;
    if (poll) {
      clearInterval(poll);
      poll = null;
    }
    destroyLoadingView();
    const output = serverOutput.trim();
    const detail = output
      ? `${message}\n\n后端输出：\n${output}\n\n日志目录：${join(innoHome, "data", "log")}`
      : `${message}\n\n日志目录：${join(innoHome, "data", "log")}`;
    dialog.showErrorBox("Inno Agent 服务启动失败", detail);
  };

  try {
    serverPort = await selectServerPort();
  } catch (error) {
    reportFailure(`无法为后端服务分配端口：${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  if (isQuitting) return;

  process.env.INNO_HOME = innoHome;
  process.env.INNO_CONFIG_DIR = configDir;
  process.env.INNO_CONFIG_FILE = configPath;
  process.env.INNO_DATA_DIR = join(innoHome, "data");
  process.env.INNO_SKILLS_DIR = join(innoHome, "skills");
  process.env.INNO_WORKSPACE_DIR = join(homedir(), "Documents");
  process.env.INNO_PORT = String(serverPort);

  serverProcess = spawn(process.execPath, [serverScript, "--server", "--port", String(serverPort)], {
    // INNO_DESKTOP marks the desktop (Electron) runtime: gates desktop-only
    // capabilities like computer-use (see plugins.computerUse in config.ts).
    // INNO_EAGER_BOOT ensures tray/background launches start cron jobs and
    // Feishu/WeChat channels immediately without waiting for the first UI request.
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      INNO_DESKTOP: "1",
      INNO_EAGER_BOOT: "1",
      ...(app.isPackaged ? { INNO_BUNDLED_TOOLS_DIR: process.resourcesPath } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  serverProcess.stdout.on("data", (d) => {
    appendServerOutput(d);
    console.log("[server]", d.toString());
  });
  serverProcess.stderr.on("data", (d) => {
    appendServerOutput(d);
    console.error("[server]", d.toString());
  });

  serverProcess.on("error", (error) => {
    appendServerOutput(error.stack || error.message);
    reportFailure(`无法启动后端进程：${error.message}`);
  });

  serverProcess.on("exit", (code, signal) => {
    if (isQuitting) return;
    if (code !== 0 && code !== null) {
      reportFailure(`服务器进程以代码 ${code} 退出。`);
    } else if (signal) {
      reportFailure(`服务器进程被信号 ${signal} 终止。`);
    } else if (!serverReady) {
      reportFailure("服务器进程在就绪前意外退出。");
    }
  });

  // 轮询 /health，最多等待 30s
  let elapsed = 0;
  poll = setInterval(async () => {
    try {
      const r = await fetch(`http://localhost:${serverPort}/health`);
      if (r.ok) {
        clearInterval(poll);
        poll = null;
        onReady?.();
      }
    } catch { /* 还未就绪 */ }
    elapsed += 500;
    if (elapsed >= 30000) {
      serverProcess?.kill();
      reportFailure("后端服务在 30 秒内未能就绪。");
    }
  }, 500);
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
app.whenReady().then(async () => {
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

  ensureConfig();
  syncThemeFromConfig();
  openMainWindow({ showLoadingOverlay: true, deferShow: true });
  startServer(() => {
    serverReady = true;
    if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
    // 上层 loadingView 遮罩保持连续动画播放，底层主窗口立即静默加载主应用
    loadMainAppIntoWindow();
  });
});

app.on("window-all-closed", () => {
  // macOS 上关闭所有窗口不退出，保持在托盘运行
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (!app.isReady()) return;
  showMainWindow();
});

let quitServerWaitDone = false;

app.on("before-quit", (event) => {
  isQuitting = true;
  clearCloseRequestAckTimer();
  destroyLoadingView();
  const proc = serverProcess;
  if (!proc || proc.exitCode !== null || quitServerWaitDone) return;

  // Delay process exit briefly so the backend server can finish graceful
  // shutdown (HTTP/WS close + channel stop + async JSON sidecar flush) before
  // falling back to SIGKILL. Timeout (4.5s) sits above server.ts's desktop
  // exit budget (2.5s server close + 1.5s async flush).
  event?.preventDefault?.();
  quitServerWaitDone = true;
  let settled = false;
  const finishQuit = () => {
    if (settled) return;
    settled = true;
    clearTimeout(forceKillTimer);
    if (typeof app.exit === "function") app.exit(0);
  };
  const forceKillTimer = setTimeout(() => {
    try {
      if (proc.exitCode === null) proc.kill("SIGKILL");
    } catch { /* process already exited */ }
    finishQuit();
  }, 4_500);
  forceKillTimer.unref?.();

  proc.once("exit", finishQuit);
  try {
    if (!proc.killed) proc.kill();
  } catch {
    finishQuit();
  }
});
