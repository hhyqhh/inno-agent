import { basename, extname, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

export const BLOCKED_OPEN_PATH_EXTENSIONS = new Set([
  ".app", ".command", ".sh", ".bash", ".zsh", ".exe", ".bat", ".cmd", ".com",
  ".msi", ".msp", ".mst", ".msix", ".appx", ".ps1", ".vbs", ".vbe", ".js", ".jse",
  ".wsf", ".wsh", ".scr", ".lnk", ".pif", ".hta", ".chm", ".msc", ".cpl", ".reg",
  ".url", ".inetloc", ".webloc", ".terminal", ".action", ".jar", ".py", ".pyc",
  ".pyw", ".rb", ".pl", ".php", ".pkg", ".dmg", ".iso", ".img", ".deb", ".rpm",
  ".snap", ".workflow", ".scpt", ".applescript", ".desktop", ".appimage",
]);

/**
 * Return true only for the local backend origin on the currently negotiated port.
 */
export function isTrustedLocalOrigin(urlString, serverPort) {
  try {
    const parsed = new URL(urlString);
    return parsed.origin === `http://localhost:${serverPort}` || parsed.origin === `http://127.0.0.1:${serverPort}`;
  } catch {
    return false;
  }
}

/**
 * Guard privileged desktop IPC so subframes (e.g. preview iframes) or foreign
 * origins cannot invoke host capabilities.
 */
export function isTrustedWindowFrame(event, targetWindow, serverPort) {
  if (!targetWindow || targetWindow.isDestroyed() || event?.sender !== targetWindow.webContents) return false;
  const mainFrame = targetWindow.webContents.mainFrame;
  if (mainFrame) {
    if (event.senderFrame !== mainFrame) return false;
    if (!event.senderFrame || typeof event.senderFrame.url !== "string" || !isTrustedLocalOrigin(event.senderFrame.url, serverPort)) {
      return false;
    }
    return true;
  }
  if (event.senderFrame && typeof event.senderFrame.url === "string") {
    if (!event.senderFrame.url || !isTrustedLocalOrigin(event.senderFrame.url, serverPort)) return false;
  }
  return true;
}

/**
 * Reject relative paths, NUL bytes, and executable/script extensions before
 * delegating to shell.openPath. Strips trailing slashes, dots, and whitespace
 * so patterns like `.app/.`, `evil.exe `, or `evil.bat.` cannot bypass checks.
 */
export function isSafeOpenPath(filePath) {
  if (typeof filePath !== "string" || filePath.length === 0 || filePath.includes("\0") || !isAbsolute(filePath)) {
    return false;
  }
  // Reject Windows UNC/device paths (e.g. \\attacker\share\doc.pdf leaks NTLM hashes)
  // and NTFS Alternate Data Streams (`evil.exe:safe.txt`).
  if (/^(?:\\\\|\/\/)/.test(filePath)) return false;
  const colonIdx = filePath.indexOf(":", /^[A-Za-z]:/.test(filePath) ? 2 : 0);
  if (colonIdx !== -1) return false;
  const normalized = filePath.replace(/[/\\.\s]+$/, "");
  if (!normalized || normalized === "/" || /^[A-Za-z]:$/.test(normalized)) return false;
  const finalName = basename(normalized).replace(/[.\s]+$/, "");
  if (!finalName) return false;
  return !BLOCKED_OPEN_PATH_EXTENSIONS.has(extname(finalName).toLowerCase());
}

export const BLOCKED_OPEN_DIRECTORY_BUNDLE_EXTENSIONS = new Set([
  ".app", ".workflow", ".action", ".pkg", ".bundle", ".prefpane", ".plugin",
]);

/**
 * Reject relative paths, NUL bytes, UNC/ADS paths, and macOS executable bundle
 * suffixes before delegating a directory to shell.openPath. Unlike
 * isSafeOpenPath, allows ordinary project directories like `next.js`.
 */
export function isSafeDirectoryOpenPath(dirPath) {
  if (typeof dirPath !== "string" || dirPath.length === 0 || dirPath.includes("\0") || !isAbsolute(dirPath)) {
    return false;
  }
  if (/^(?:\\\\|\/\/)/.test(dirPath)) return false;
  const colonIdx = dirPath.indexOf(":", /^[A-Za-z]:/.test(dirPath) ? 2 : 0);
  if (colonIdx !== -1) return false;
  const normalized = dirPath.replace(/[/\\.\s]+$/, "");
  if (!normalized || normalized === "/" || /^[A-Za-z]:$/.test(normalized)) return false;
  const finalName = basename(normalized).replace(/[.\s]+$/, "");
  if (!finalName) return false;
  return !BLOCKED_OPEN_DIRECTORY_BUNDLE_EXTENSIONS.has(extname(finalName).toLowerCase());
}

/**
 * Prevent a BrowserWindow or WebContentsView from navigating or redirecting away
 * to untrusted origins. Optionally allows the bundled loading.html file URL.
 */
export function blockUntrustedNavigation(webContents, { getServerPort, loadingHtmlPath = null }) {
  const loadingUrl = loadingHtmlPath ? pathToFileURL(loadingHtmlPath).href : null;
  const guard = (event, targetUrl) => {
    if (isTrustedLocalOrigin(targetUrl, getServerPort())) return;
    if (loadingUrl) {
      try {
        const target = new URL(targetUrl);
        const loading = new URL(loadingUrl);
        if (target.protocol === "file:" && target.origin === loading.origin && target.pathname === loading.pathname) return;
      } catch { /* reject invalid URL */ }
    }
    event.preventDefault();
  };
  webContents.on("will-navigate", guard);
  webContents.on("will-redirect", guard);
}

/** Validate localized copy payloads sent over desktop close-dialog IPC. */
export function isCloseDialogCopy(value) {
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

export function isWindowExpansionSide(value) {
  return value === "left" || value === "right";
}

export function isWindowExpansionRequest(value) {
  return value
    && typeof value === "object"
    && isWindowExpansionSide(value.side)
    && Number.isFinite(value.additionalWidth)
    && value.additionalWidth >= 0;
}
