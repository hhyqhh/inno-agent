export function isSearchResult(value) {
  if (!value || typeof value !== "object") return false;
  if (typeof value.id !== "string" || typeof value.title !== "string"
    || typeof value.subtitle !== "string" || typeof value.snippet !== "string") return false;
  if (!["conversation", "workspace", "file", "knowledge"].includes(value.category)) return false;
  if (value.category === "conversation") return typeof value.sessionId === "string";
  if (value.category === "workspace") return typeof value.workspaceId === "string";
  if (value.category === "file") return typeof value.workspaceId === "string" && typeof value.path === "string";
  return typeof value.path === "string";
}

/**
 * Manages the isolated desktop search window, Cmd/Ctrl+K shortcut binding,
 * and pending search navigation handoff back to the main window.
 */
export function createSearchWindowController({
  BrowserWindow,
  shell,
  preloadPath,
  getServerPort,
  getMainWindow,
  ensureMainWindow,
  showMainWindow,
  blockUntrustedNavigation,
  platform = process.platform,
}) {
  let searchWindow = null;
  let pendingSearchNavigation = null;

  function sendPendingNavigation() {
    const mainWindow = getMainWindow();
    if (!pendingSearchNavigation || !mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoading()) return;
    const result = pendingSearchNavigation;
    pendingSearchNavigation = null;
    mainWindow.webContents.send("inno-search-navigate", result);
  }

  function bindShortcut(window) {
    window.webContents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown" || input.key?.toLowerCase() !== "k") return;
      if (!(input.meta || input.control) || input.alt || input.shift) return;
      event.preventDefault();
      void window.webContents.executeJavaScript("document.documentElement.dataset.theme")
        .then((theme) => open(theme === "dark" ? "dark" : "light"))
        .catch(() => open());
    });
  }

  function open(theme = "light") {
    const backgroundColor = theme === "dark" ? "#171717" : "#f5f7fa";
    if (searchWindow && !searchWindow.isDestroyed()) {
      searchWindow.setBackgroundColor(backgroundColor);
      if (searchWindow.isMinimized()) searchWindow.restore();
      searchWindow.show();
      searchWindow.focus();
      return;
    }
    const mainWindow = getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) ensureMainWindow();

    searchWindow = new BrowserWindow({
      width: 800,
      height: 640,
      center: true,
      minWidth: 560,
      minHeight: 420,
      title: "Inno Agent Search",
      modal: false,
      titleBarStyle: platform === "darwin" ? "hidden" : undefined,
      trafficLightPosition: platform === "darwin" ? { x: 16, y: 12 } : undefined,
      backgroundColor,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        preload: preloadPath,
        zoomFactor: 1,
      },
    });
    blockUntrustedNavigation(searchWindow.webContents);
    const searchWindowUrl = new URL(`http://127.0.0.1:${getServerPort()}/`);
    searchWindowUrl.searchParams.set("window", "search");
    if (platform === "darwin") searchWindowUrl.searchParams.set("macTitlebar", "1");
    searchWindow.loadURL(searchWindowUrl.toString());
    searchWindow.webContents.on("did-finish-load", () => {
      if (searchWindow && !searchWindow.isDestroyed()) searchWindow.webContents.setZoomFactor(1);
    });
    searchWindow.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
      if (errorCode === -3) return;
      console.warn("[search-window] failed to load", { errorCode, errorDescription, validatedURL });
    });
    bindShortcut(searchWindow);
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

  function handleOpenResult(result) {
    if (!isSearchResult(result)) return false;
    pendingSearchNavigation = result;
    showMainWindow();
    sendPendingNavigation();
    searchWindow?.close();
    return true;
  }

  function syncBackgroundColor(shouldUseDarkColors) {
    if (searchWindow && !searchWindow.isDestroyed()) {
      searchWindow.setBackgroundColor(shouldUseDarkColors ? "#171717" : "#f5f7fa");
    }
  }

  return {
    getWindow: () => searchWindow,
    open,
    close: () => { if (searchWindow && !searchWindow.isDestroyed()) searchWindow.close(); },
    bindShortcut,
    sendPendingNavigation,
    handleOpenResult,
    syncBackgroundColor,
  };
}
