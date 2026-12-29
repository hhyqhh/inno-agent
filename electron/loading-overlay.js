export const DEFAULT_LOADING_TIMINGS = {
  minAnimationMs: 200,
  exitDurationMs: 180,
  fallbackTimeoutMs: 4500,
  showFallbackMs: 850,
};

/**
 * Manages the startup loading WebContentsView overlay, its minimum animation
 * playback window, fallback timers, and clean teardown.
 */
export function createLoadingOverlayController({
  WebContentsView,
  loadingHtmlPath,
  getMainWindow,
  getStartupTheme,
  isQuitting,
  blockUntrustedNavigation,
  onExitStart,
  timings = DEFAULT_LOADING_TIMINGS,
}) {
  const {
    minAnimationMs = DEFAULT_LOADING_TIMINGS.minAnimationMs,
    exitDurationMs = DEFAULT_LOADING_TIMINGS.exitDurationMs,
    fallbackTimeoutMs = DEFAULT_LOADING_TIMINGS.fallbackTimeoutMs,
    showFallbackMs = DEFAULT_LOADING_TIMINGS.showFallbackMs,
  } = timings;

  let loadingView = null;
  let mainAppReady = false;
  let loadingAnimationReadyAt = 0;
  let loadingExitStarted = false;
  let exitNotified = false;
  let loadingDelayTimer = null;
  let loadingExitTimer = null;
  let loadingFallbackTimer = null;
  let loadingShowFallbackTimer = null;

  function notifyExitStart() {
    if (exitNotified) return;
    exitNotified = true;
    try {
      onExitStart?.();
    } catch { /* ignore */ }
  }

  function syncBounds() {
    const mainWindow = getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed() || !loadingView) return;
    const { width, height } = mainWindow.getContentBounds();
    loadingView.setBounds({ x: 0, y: 0, width, height });
  }

  function clearTimers() {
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

  function destroy() {
    clearTimers();
    const hadView = Boolean(loadingView);
    const mainWindow = getMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.removeListener("resize", syncBounds);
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
    if (hadView) {
      notifyExitStart();
    }
    loadingAnimationReadyAt = 0;
    loadingExitStarted = false;
  }

  function maybeDismiss() {
    if (!loadingView || loadingExitStarted || loadingAnimationReadyAt === 0 || !mainAppReady) return;
    const remaining = loadingAnimationReadyAt - Date.now();
    if (remaining > 0) {
      if (!loadingDelayTimer) {
        loadingDelayTimer = setTimeout(() => {
          loadingDelayTimer = null;
          maybeDismiss();
        }, remaining);
      }
      return;
    }
    loadingExitStarted = true;
    if (loadingFallbackTimer) {
      clearTimeout(loadingFallbackTimer);
      loadingFallbackTimer = null;
    }
    // Notify the renderer right before fading out the overlay so cold-start
    // home intro animations start in sync with the reveal instead of finishing unseen.
    notifyExitStart();
    try {
      void loadingView.webContents?.executeJavaScript?.("window.__innoStartExit?.()")?.catch?.(() => {});
    } catch { /* ignore */ }
    loadingExitTimer = setTimeout(() => {
      destroy();
    }, exitDurationMs);
  }

  function scheduleFallback() {
    if (!loadingView || loadingExitStarted || loadingFallbackTimer) return;
    loadingFallbackTimer = setTimeout(() => {
      loadingFallbackTimer = null;
      mainAppReady = true;
      maybeDismiss();
    }, fallbackTimeoutMs);
  }

  function attach(win, { deferShow = false } = {}) {
    if (typeof WebContentsView !== "function" || !win?.contentView?.addChildView) {
      return false;
    }
    destroy();
    mainAppReady = false;
    loadingAnimationReadyAt = 0;
    loadingExitStarted = false;
    exitNotified = false;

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
    syncBounds();
    win.on("resize", syncBounds);

    let startedPlay = false;
    const startLoadingPlayback = () => {
      if (startedPlay || isQuitting() || win.isDestroyed() || !loadingView) return;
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
      // Start minimum animation timer only after the window is visible and playback begins.
      loadingAnimationReadyAt = Date.now() + minAnimationMs;
      maybeDismiss();
    };

    // Always arm the playback fallback timer so a failed loading.html load on
    // reopen never leaves loadingAnimationReadyAt stuck at 0.
    loadingShowFallbackTimer = setTimeout(startLoadingPlayback, showFallbackMs);

    loadingView.webContents.once("did-finish-load", startLoadingPlayback);
    loadingView.webContents.once("did-fail-load", startLoadingPlayback);
    void loadingView.webContents.loadFile(loadingHtmlPath, {
      query: { theme: getStartupTheme(), waitPlay: "1" },
    });
    return true;
  }

  function markAppReady() {
    mainAppReady = true;
    maybeDismiss();
  }

  return {
    hasView: () => Boolean(loadingView),
    attach,
    markAppReady,
    scheduleFallback,
    destroy,
  };
}
