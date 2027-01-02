import { createDesktopUpdater } from "./updater.js";
import { createWindowStateController } from "./window-state.js";
import { applyMainDocumentCspHeaders, blockUntrustedNavigation as blockUntrustedNavigationGuard, isTrustedApiAuthRequest, isTrustedPermissionRequest, isTrustedWindowFrame as isTrustedWindowFrameOnPort } from "./ipc-security.js";
import { createLoadingOverlayController } from "./loading-overlay.js";
import { createSearchWindowController } from "./search-window.js";
import { createDesktopLogger, redactDesktopText } from "./logger.js";
import { createServerProcessManager, DEFAULT_SERVER_PORT } from "./server-process.js";
import { registerDesktopIpc } from "./desktop-ipc.js";
import { createCloseBehaviorController } from "./close-behavior.js";
import { app, autoUpdater, BrowserWindow, WebContentsView, Tray, Menu, shell, dialog, nativeImage, nativeTheme, ipcMain, screen, session } from "electron";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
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
  try {
    writeFileSync(configPath, JSON.stringify(defaults, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
  }
}

// ── 全局状态 ──────────────────────────────────────────────────────────────────
let mainWindow = null;
let tray = null;
// The renderer can veto a quit while saving. Do not stop or suppress backend
// recovery until Electron confirms all windows have actually closed.
let closingWindows = false;
let isQuitting = false;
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
  onInstallAborted() { closingWindows = false; },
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

const desktopIpc = registerDesktopIpc({
  ipcMain,
  Menu,
  app,
  dialog,
  nativeImage,
  shell,
  screen,
  isTrustedMainFrame,
  getMainWindow: () => mainWindow,
  getServerPort: () => serverProcessManager.getPort(),
  getApiToken: () => serverProcessManager.getApiToken(),
  getDesktopGrantSecret: () => serverProcessManager.getDesktopGrantSecret(),
});

const closeBehavior = createCloseBehaviorController({
  ipcMain,
  dialog,
  desktopLogger,
  configPath,
  getMainWindow: () => mainWindow,
  isTrustedMainFrame,
  serverProcessManager,
  loadingOverlay,
  quitApplication,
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
function quitApplication() {
  // If called from the window's `close` event, wait until the current event
  // finishes before asking Electron to close the window again.
  setImmediate(() => app.quit());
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
    desktopIpc.resetWindowResize();
    if (!mainWindow?.isDestroyed()) mainWindow?.webContents.send("inno-full-screen-change", true);
  });
  mainWindow.on("blur", () => { desktopIpc.resetWindowResize(); });
  mainWindow.on("maximize", () => { desktopIpc.resetWindowResize(); });
  mainWindow.webContents.on("will-prevent-unload", () => {
    if (!closingWindows) return;
    closingWindows = false;
    closeBehavior.resetState();
    showMainWindow();
  });
  mainWindow.webContents.on("render-process-gone", () => {
    desktopIpc.resetWindowResize();
    closeBehavior.resetState();
    loadingOverlay.destroy();
  });
  mainWindow.webContents.on("did-start-loading", () => {
    desktopIpc.resetWindowResize();
    closeBehavior.resetState();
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
    if (closingWindows || isQuitting) return;

    const behavior = closeBehavior.getConfiguredCloseBehavior();
    if (behavior === "hide") {
      event.preventDefault();
      mainWindow.hide();
    } else if (behavior === "ask") {
      event.preventDefault();
      void closeBehavior.askCloseBehavior();
    } else {
      event.preventDefault();
      quitApplication();
    }
  });
  mainWindow.on("closed", () => {
    loadingOverlay.destroy();
    closeBehavior.resetState();
    desktopIpc.resetWindowResize();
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
  if (isQuitting) return;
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

// Native updater quits can emit before-quit only after closing windows.
autoUpdater?.on("before-quit-for-update", () => { closingWindows = true; });
app.on("before-quit", () => { closingWindows = true; });

app.on("will-quit", (event) => {
  if (isQuitting) {
    serverProcessManager.handleWillQuit(event);
    return;
  }
  isQuitting = true;
  closeBehavior.clearCloseRequestAckTimer();
  windowState.flush();
  loadingOverlay.destroy();
  desktopLogger.info("desktop app shutting down");
  void desktopLogger.flush();
  serverProcessManager.handleWillQuit(event);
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
