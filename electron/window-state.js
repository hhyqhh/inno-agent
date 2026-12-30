import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const DEFAULT_WINDOW_SIZE = { width: 1200, height: 800 };
export const MIN_WINDOW_SIZE = { width: 480, height: 600 };
const DEFAULT_SAVE_DEBOUNCE_MS = 250;
const MIN_VISIBLE_WIDTH = 100;
const MIN_VISIBLE_HEIGHT = 40;

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function isValidWorkArea(area) {
  return Boolean(
    area
      && isFiniteNumber(area.x)
      && isFiniteNumber(area.y)
      && isFiniteNumber(area.width)
      && isFiniteNumber(area.height)
      && area.width > 0
      && area.height > 0,
  );
}

function readAllDisplays(screen) {
  try {
    const rawDisplays = screen?.getAllDisplays?.();
    if (!Array.isArray(rawDisplays)) return [];
    return rawDisplays.filter((display) => isValidWorkArea(display?.workArea));
  } catch {
    return [];
  }
}

export function readRememberWindowBoundsFromConfig(configPath) {
  try {
    const raw = JSON.parse(readFileSync(configPath, "utf-8"));
    return raw?.ui?.rememberWindowBounds !== false;
  } catch {
    return true;
  }
}

export function sanitizeWindowState(raw, { defaultSize = DEFAULT_WINDOW_SIZE, minSize = MIN_WINDOW_SIZE } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { width: defaultSize.width, height: defaultSize.height, isMaximized: false };
  }
  const width = isFiniteNumber(raw.width) && raw.width >= minSize.width
    ? Math.round(raw.width)
    : defaultSize.width;
  const height = isFiniteNumber(raw.height) && raw.height >= minSize.height
    ? Math.round(raw.height)
    : defaultSize.height;
  const hasPosition = isFiniteNumber(raw.x) && isFiniteNumber(raw.y);
  return {
    ...(hasPosition ? { x: Math.round(raw.x), y: Math.round(raw.y) } : {}),
    width,
    height,
    isMaximized: raw.isMaximized === true,
  };
}

function clampSizeToWorkArea(size, workArea, minSize) {
  const minW = Math.min(minSize.width, Math.floor(workArea.width));
  const minH = Math.min(minSize.height, Math.floor(workArea.height));
  return {
    width: Math.max(minW, Math.min(size.width, Math.floor(workArea.width))),
    height: Math.max(minH, Math.min(size.height, Math.floor(workArea.height))),
  };
}

function findBestVisibleDisplay(bounds, displays) {
  const requiredW = Math.min(MIN_VISIBLE_WIDTH, bounds.width);
  const requiredH = Math.min(MIN_VISIBLE_HEIGHT, bounds.height);
  let best = null;
  let bestArea = 0;

  for (const display of displays) {
    const area = display.workArea;
    const overlapW = Math.min(area.x + area.width, bounds.x + bounds.width) - Math.max(area.x, bounds.x);
    const overlapH = Math.min(area.y + area.height, bounds.y + bounds.height) - Math.max(area.y, bounds.y);
    if (overlapW < requiredW || overlapH < requiredH) continue;
    const overlapArea = overlapW * overlapH;
    if (overlapArea > bestArea) {
      bestArea = overlapArea;
      best = display;
    }
  }
  return best;
}

export function resolveInitialWindowState(
  saved,
  displays = [],
  { defaultSize = DEFAULT_WINDOW_SIZE, minSize = MIN_WINDOW_SIZE } = {},
) {
  const state = sanitizeWindowState(saved, { defaultSize, minSize });
  const validDisplays = Array.isArray(displays) ? displays.filter((d) => isValidWorkArea(d?.workArea)) : [];
  if (validDisplays.length === 0) {
    return state;
  }

  const hasPosition = isFiniteNumber(state.x) && isFiniteNumber(state.y);
  const matchedDisplay = hasPosition ? findBestVisibleDisplay(state, validDisplays) : null;
  if (!matchedDisplay) {
    const fallback = clampSizeToWorkArea(state, validDisplays[0].workArea, minSize);
    return {
      width: fallback.width,
      height: fallback.height,
      isMaximized: state.isMaximized,
    };
  }

  const area = matchedDisplay.workArea;
  const clampedSize = clampSizeToWorkArea(state, area, minSize);
  const minX = Math.round(area.x);
  const maxX = Math.round(area.x + area.width - clampedSize.width);
  const minY = Math.round(area.y);
  const maxY = Math.round(area.y + area.height - clampedSize.height);
  return {
    x: Math.max(minX, Math.min(state.x, maxX)),
    y: Math.max(minY, Math.min(state.y, maxY)),
    width: clampedSize.width,
    height: clampedSize.height,
    isMaximized: state.isMaximized,
  };
}

function isSameState(a, b) {
  return Boolean(
    a && b
      && a.x === b.x
      && a.y === b.y
      && a.width === b.width
      && a.height === b.height
      && a.isMaximized === b.isMaximized,
  );
}

function writeJsonAtomic(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmpPath, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf-8", mode: 0o600 });
    renameSync(tmpPath, filePath);
    try { chmodSync(filePath, 0o600); } catch { /* best-effort on Windows */ }
  } catch (error) {
    try { unlinkSync(tmpPath); } catch { /* best-effort cleanup */ }
    throw error;
  }
}

/**
 * Owns main-window geometry persistence independently of backend config.json
 * so drag/resize events never contend with ConfigStore writes.
 */
export function createWindowStateController({
  configPath,
  statePath,
  screen,
  isEnabled = () => readRememberWindowBoundsFromConfig(configPath),
  defaultSize = DEFAULT_WINDOW_SIZE,
  minSize = MIN_WINDOW_SIZE,
  debounceMs = DEFAULT_SAVE_DEBOUNCE_MS,
  logger,
}) {
  let currentState = { width: defaultSize.width, height: defaultSize.height, isMaximized: false };
  let pendingMaximize = false;
  let dirty = false;
  let saveTimer = null;
  let attachedWindow = null;
  let cleanupListeners = null;

  function clearSaveTimer() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
  }

  function readSavedState() {
    try {
      return JSON.parse(readFileSync(statePath, "utf-8"));
    } catch {
      return null;
    }
  }

  function normalizeRect(rect) {
    if (
      !rect
      || !isFiniteNumber(rect.x)
      || !isFiniteNumber(rect.y)
      || !isFiniteNumber(rect.width)
      || !isFiniteNumber(rect.height)
      || rect.width < minSize.width
      || rect.height < minSize.height
    ) {
      return null;
    }
    return {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  }

  function captureState(win) {
    if (!win || win.isDestroyed?.() || pendingMaximize || win.isMinimized?.()) return;
    // Do not overwrite normal bounds or maximized flag while in fullscreen.
    if (win.isFullScreen?.()) return;

    if (win.isMaximized?.()) {
      const normalRect = (currentState.x === undefined || currentState.y === undefined)
        ? normalizeRect(win.getNormalBounds?.())
        : null;
      const next = {
        ...currentState,
        ...(normalRect ?? {}),
        isMaximized: true,
      };
      if (!isSameState(currentState, next)) {
        currentState = next;
        dirty = true;
      }
      return;
    }

    const rect = normalizeRect(win.getBounds?.());
    if (!rect) return;
    const next = { ...rect, isMaximized: false };
    if (!isSameState(currentState, next)) {
      currentState = next;
      dirty = true;
    }
  }

  function persistNow() {
    clearSaveTimer();
    if (!dirty) return;
    // Read rememberWindowBounds only when persisting/flushing instead of on every
    // resize/move event so rapid window dragging never stalls the main thread on disk I/O.
    if (!isEnabled()) {
      dirty = false;
      return;
    }
    try {
      writeJsonAtomic(statePath, currentState);
      dirty = false;
    } catch (error) {
      logger?.warn?.("failed to persist window state", { err: error });
    }
  }

  function scheduleSave() {
    captureState(attachedWindow);
    if (!dirty) return;
    clearSaveTimer();
    saveTimer = setTimeout(() => {
      saveTimer = null;
      persistNow();
    }, debounceMs);
    saveTimer.unref?.();
  }

  function detach() {
    if (cleanupListeners) {
      cleanupListeners();
      cleanupListeners = null;
    }
    attachedWindow = null;
  }

  function getInitialWindowOptions() {
    if (!isEnabled()) {
      pendingMaximize = false;
      currentState = { width: defaultSize.width, height: defaultSize.height, isMaximized: false };
      dirty = false;
      return { width: defaultSize.width, height: defaultSize.height };
    }
    const resolved = resolveInitialWindowState(readSavedState(), readAllDisplays(screen), { defaultSize, minSize });
    currentState = resolved;
    pendingMaximize = resolved.isMaximized;
    dirty = false;
    return {
      width: resolved.width,
      height: resolved.height,
      ...(isFiniteNumber(resolved.x) && isFiniteNumber(resolved.y) ? { x: resolved.x, y: resolved.y } : {}),
    };
  }

  function attach(win, { deferMaximize = false } = {}) {
    detach();
    if (!win || win.isDestroyed?.()) return;
    attachedWindow = win;

    const applyPendingMaximize = () => {
      if (!pendingMaximize) return;
      pendingMaximize = false;
      if (win.isDestroyed?.()) return;
      try {
        win.maximize?.();
      } catch (error) {
        logger?.warn?.("failed to restore maximized window state", { err: error });
      }
    };

    const onResize = () => scheduleSave();
    const onMove = () => scheduleSave();
    const onMaximize = () => {
      if (win.isDestroyed?.() || pendingMaximize || win.isFullScreen?.()) return;
      if (!currentState.isMaximized) {
        const normalRect = (currentState.x === undefined || currentState.y === undefined)
          ? normalizeRect(win.getNormalBounds?.())
          : null;
        currentState = { ...currentState, ...(normalRect ?? {}), isMaximized: true };
        dirty = true;
      }
      scheduleSave();
    };
    const onUnmaximize = () => scheduleSave();
    const onClose = () => flush();
    const onClosed = () => {
      flush();
      detach();
    };

    win.on?.("resize", onResize);
    win.on?.("move", onMove);
    win.on?.("maximize", onMaximize);
    win.on?.("unmaximize", onUnmaximize);
    win.on?.("close", onClose);
    win.on?.("closed", onClosed);

    let showAttached = false;
    if (pendingMaximize) {
      if (deferMaximize && !win.isVisible?.()) {
        showAttached = true;
        win.once?.("show", applyPendingMaximize);
      } else {
        applyPendingMaximize();
      }
    }

    cleanupListeners = () => {
      win.removeListener?.("resize", onResize);
      win.removeListener?.("move", onMove);
      win.removeListener?.("maximize", onMaximize);
      win.removeListener?.("unmaximize", onUnmaximize);
      win.removeListener?.("close", onClose);
      win.removeListener?.("closed", onClosed);
      if (showAttached) win.removeListener?.("show", applyPendingMaximize);
    };
  }

  function flush() {
    clearSaveTimer();
    if (attachedWindow && !attachedWindow.isDestroyed?.()) {
      captureState(attachedWindow);
    }
    persistNow();
  }

  return {
    getInitialWindowOptions,
    attach,
    flush,
    detach,
  };
}
