import { extname, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

export const BLOCKED_OPEN_PATH_EXTENSIONS = new Set([
  ".app", ".command", ".sh", ".bash", ".zsh", ".exe", ".bat", ".cmd", ".com",
  ".msi", ".ps1", ".vbs", ".vbe", ".js", ".jse", ".wsf", ".wsh", ".scr", ".lnk",
  ".pkg", ".dmg", ".workflow", ".scpt", ".applescript", ".desktop", ".appimage",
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
  if (mainFrame && event.senderFrame !== mainFrame) return false;
  if (event.senderFrame && typeof event.senderFrame.url === "string" && event.senderFrame.url) {
    if (!isTrustedLocalOrigin(event.senderFrame.url, serverPort)) return false;
  }
  return true;
}

/**
 * Reject relative paths, NUL bytes, and executable/script extensions before
 * delegating to shell.openPath.
 */
export function isSafeOpenPath(filePath) {
  if (typeof filePath !== "string" || filePath.length === 0 || filePath.includes("\0") || !isAbsolute(filePath)) {
    return false;
  }
  return !BLOCKED_OPEN_PATH_EXTENSIONS.has(extname(filePath).toLowerCase());
}

/**
 * Prevent a BrowserWindow or WebContentsView from navigating away to untrusted
 * origins. Optionally allows the bundled loading.html file URL.
 */
export function blockUntrustedNavigation(webContents, { getServerPort, loadingHtmlPath = null }) {
  const loadingUrl = loadingHtmlPath ? pathToFileURL(loadingHtmlPath).href : null;
  webContents.on("will-navigate", (event, targetUrl) => {
    if (isTrustedLocalOrigin(targetUrl, getServerPort())) return;
    if (loadingUrl && targetUrl.startsWith(loadingUrl)) return;
    event.preventDefault();
  });
}
