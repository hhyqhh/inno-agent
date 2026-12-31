import { lstat, realpath, stat } from "node:fs/promises";
import { basename, extname, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

const BLOCKED_OPEN_PATH_EXTENSIONS = new Set([
  // macOS & POSIX executables, scripts, bundles, internet locations
  ".app", ".command", ".sh", ".bash", ".zsh", ".csh", ".tcsh", ".ksh", ".fish",
  ".tool", ".terminal", ".action", ".workflow", ".scpt", ".scptd", ".applescript",
  ".osa", ".osax", ".pkg", ".mpkg", ".dmg", ".iso", ".img", ".deb", ".rpm",
  ".snap", ".desktop", ".appimage", ".fileloc", ".inetloc", ".webloc",
  ".plugin", ".prefpane", ".qlgenerator",
  // Windows executables, installers, scripts, macro-enabled documents, shell shortcuts
  ".exe", ".bat", ".cmd", ".com", ".msi", ".msp", ".mst", ".msix", ".appx",
  ".ps1", ".psm1", ".psd1", ".vbs", ".vbe", ".vb", ".vbscript", ".js", ".jse",
  ".wsf", ".wsh", ".wsc", ".sct", ".scr", ".lnk", ".pif", ".hta", ".chm",
  ".msc", ".cpl", ".reg", ".url", ".application", ".appref-ms", ".jnlp", ".scf",
  ".diagcab", ".library-ms", ".searchconnector-ms", ".settingcontent-ms",
  ".vhd", ".vhdx", ".inf", ".ins", ".isp", ".job", ".paf", ".rgs", ".shb",
  ".shs", ".u3p", ".xbap",
  ".docm", ".xlsm", ".pptm", ".dotm", ".xltm", ".potm", ".xll", ".xlam",
  // Cross-platform interpreted scripts / archives with code execution
  ".jar", ".py", ".pyc", ".pyw", ".rb", ".pl", ".php",
]);

/** Passive document/media formats allowed even when copied from FAT/NTFS with +x mode bits on POSIX. */
const PASSIVE_OPEN_EXTENSIONS = new Set([
  ".pdf", ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".yaml", ".yml", ".xml", ".log",
  ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt", ".ods", ".odp", ".rtf", ".epub",
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".tif", ".tiff", ".heic", ".svg",
  ".mp3", ".wav", ".m4a", ".flac", ".ogg", ".mp4", ".mov", ".webm", ".mkv",
  ".zip", ".tar", ".gz", ".tgz", ".7z",
]);

const UNC_OR_DEVICE_PATH_RE = /^[/\\]{2}/;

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
    return typeof event.senderFrame?.url === "string" && isTrustedLocalOrigin(event.senderFrame.url, serverPort);
  }
  // Fail closed when `mainFrame` is unavailable unless `senderFrame.url` is explicitly trusted.
  return typeof event.senderFrame?.url === "string" && isTrustedLocalOrigin(event.senderFrame.url, serverPort);
}

const ALLOWED_DESKTOP_PERMISSIONS = new Set(["clipboard-read", "clipboard-sanitized-write"]);

/**
 * Shared guard for Electron `setPermissionRequestHandler` and
 * `setPermissionCheckHandler`: only allow clipboard access from the main frame
 * of our trusted loopback origin.
 */
export function isTrustedPermissionRequest(permission, origin, { serverPort, isMainFrame = true } = {}) {
  if (!ALLOWED_DESKTOP_PERMISSIONS.has(permission)) return false;
  if (isMainFrame === false) return false;
  if (typeof origin !== "string" || !origin) return false;
  return isTrustedLocalOrigin(origin, serverPort);
}

/**
 * Build a defense-in-depth Content-Security-Policy for the desktop app's main
 * and search SPA documents. Allows local Vite/WASM modules (`harfbuzz`,
 * `pdfjs-dist`, `@viz-js/viz`, `@ironcalc/workbook`) and loopback WS/SSE while
 * blocking remote scripts, remote network exfiltration, plugins, and base hijacks.
 */
export function buildDesktopMainDocumentCsp(serverPort) {
  const httpLoopback = `http://127.0.0.1:${serverPort} http://localhost:${serverPort}`;
  const wsLoopback = `ws://127.0.0.1:${serverPort} ws://localhost:${serverPort}`;
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' ${httpLoopback} ${wsLoopback} data: blob:`,
    "worker-src 'self' blob:",
    "child-src 'self' blob: data:",
    "frame-src 'self' blob: data:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

/**
 * Attach main-document CSP & nosniff headers on trusted loopback HTML mainFrame
 * responses that do not already declare their own CSP (preserving stricter
 * route-level policies such as `PPTIST_CSP`).
 */
export function applyMainDocumentCspHeaders(details, serverPort) {
  const headers = { ...(details?.responseHeaders ?? {}) };
  if (!details || details.resourceType !== "mainFrame" || !isTrustedLocalOrigin(details.url, serverPort)) {
    return headers;
  }
  const hasCsp = Object.keys(headers).some((key) => key.toLowerCase() === "content-security-policy");
  if (!hasCsp) {
    headers["Content-Security-Policy"] = [buildDesktopMainDocumentCsp(serverPort)];
  }
  const hasNoSniff = Object.keys(headers).some((key) => key.toLowerCase() === "x-content-type-options");
  if (!hasNoSniff) {
    headers["X-Content-Type-Options"] = ["nosniff"];
  }
  return headers;
}

/**
 * Restrict Electron `webRequest.onBeforeSendHeaders` Bearer token injection to
 * top-level frames of trusted app windows (`mainWindow` / `searchWindow`).
 * Subframes (e.g. PPTist embed or preview iframes) and foreign frames never
 * receive `INNO_API_TOKEN`.
 */
export function isTrustedApiAuthRequest(details, { mainWindow, searchWindow, serverPort }) {
  if (!details || details.resourceType === "subFrame") return false;
  const trustedWindows = [mainWindow, searchWindow].filter(
    (win) => win && !win.isDestroyed?.() && win.webContents,
  );
  if (trustedWindows.length === 0) return false;

  const frame = details.frame;
  if (frame) {
    if (frame.parent != null) return false;
    const owner = trustedWindows.find((win) => win.webContents.mainFrame === frame);
    if (!owner) return false;
    if (details.resourceType === "mainFrame") {
      return isTrustedLocalOrigin(details.url, serverPort);
    }
    return typeof frame.url === "string" && isTrustedLocalOrigin(frame.url, serverPort);
  }

  // Fallback when Electron omits `details.frame` (e.g. initial top-level fetch or
  // synthetic test stubs): require a matching trusted webContents and trusted origin.
  const owner = details.webContents
    ? trustedWindows.find((win) => win.webContents === details.webContents)
    : null;
  if (!owner) return false;
  if (details.resourceType === "mainFrame") {
    return isTrustedLocalOrigin(details.url, serverPort);
  }
  const initiator = details.initiator ?? details.referrer ?? "";
  return typeof initiator === "string" && isTrustedLocalOrigin(initiator, serverPort);
}

/**
 * Reject relative paths, NUL bytes, mixed-slash UNC/device paths, NTFS ADS,
 * and executable/script/macro extensions before delegating to shell.openPath.
 * Strips trailing slashes, dots, and whitespace so patterns like `.app/.`,
 * `evil.exe `, or `evil.bat.` cannot bypass checks.
 */
export function isSafeOpenPath(filePath) {
  if (typeof filePath !== "string" || filePath.length === 0 || filePath.includes("\0") || !isAbsolute(filePath)) {
    return false;
  }
  // Reject Windows UNC/device paths (`\\`, `//`, `/\`, `\/` leak NTLM hashes)
  // and NTFS Alternate Data Streams (`evil.exe:safe.txt`).
  if (UNC_OR_DEVICE_PATH_RE.test(filePath)) return false;
  const colonIdx = filePath.indexOf(":", /^[A-Za-z]:/.test(filePath) ? 2 : 0);
  if (colonIdx !== -1) return false;
  const normalized = filePath.replace(/[/\\.\s]+$/, "");
  if (!normalized || normalized === "/" || /^[A-Za-z]:$/.test(normalized)) return false;
  const finalName = basename(normalized).replace(/[.\s]+$/, "");
  if (!finalName) return false;
  return !BLOCKED_OPEN_PATH_EXTENSIONS.has(extname(finalName).toLowerCase());
}

/**
 * Symlink- and executable-bit-aware guard for `shell.openPath` / `open-with`.
 * Resolves existing symlinks via `realpath` before re-checking `isSafeOpenPath`,
 * rejects dangling symlinks fail-closed, and blocks POSIX `+x` executable files
 * outside passive document/media extensions (including extensionless binaries).
 */
export async function resolveSafeOpenPathAsync(filePath, platform = process.platform) {
  if (!isSafeOpenPath(filePath)) return null;
  let canonical;
  try {
    canonical = await realpath(filePath);
  } catch (err) {
    if (err && err.code === "ENOENT") {
      // Distinguish a non-existent path from a dangling symlink targeting an executable.
      const linkStat = await lstat(filePath).catch(() => null);
      if (linkStat?.isSymbolicLink()) return null;
      return filePath;
    }
    return null;
  }
  if (!isSafeOpenPath(canonical)) return null;
  try {
    const info = await stat(canonical);
    if (info.isFile() && platform !== "win32" && (info.mode & 0o111) !== 0) {
      const ext = extname(basename(canonical)).toLowerCase();
      if (!ext || !PASSIVE_OPEN_EXTENSIONS.has(ext)) return null;
    }
  } catch {
    return null;
  }
  return canonical;
}

const BLOCKED_OPEN_DIRECTORY_BUNDLE_EXTENSIONS = new Set([
  ".app", ".workflow", ".action", ".pkg", ".mpkg", ".bundle", ".prefpane", ".plugin", ".scptd",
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
  if (UNC_OR_DEVICE_PATH_RE.test(dirPath)) return false;
  const colonIdx = dirPath.indexOf(":", /^[A-Za-z]:/.test(dirPath) ? 2 : 0);
  if (colonIdx !== -1) return false;
  const normalized = dirPath.replace(/[/\\.\s]+$/, "");
  if (!normalized || normalized === "/" || /^[A-Za-z]:$/.test(normalized)) return false;
  const finalName = basename(normalized).replace(/[.\s]+$/, "");
  if (!finalName) return false;
  return !BLOCKED_OPEN_DIRECTORY_BUNDLE_EXTENSIONS.has(extname(finalName).toLowerCase());
}

/**
 * Prevent a BrowserWindow or WebContentsView (including nested iframes via
 * `will-frame-navigate`) from navigating or redirecting away to untrusted origins.
 * Optionally allows the bundled loading.html file URL on top-level navigations.
 */
export function blockUntrustedNavigation(webContents, { getServerPort, loadingHtmlPath = null }) {
  const loadingUrl = loadingHtmlPath ? pathToFileURL(loadingHtmlPath).href : null;
  const isAllowedLoadingFile = (targetUrl) => {
    if (!loadingUrl) return false;
    try {
      const target = new URL(targetUrl);
      const loading = new URL(loadingUrl);
      return target.protocol === "file:" && target.origin === loading.origin && target.pathname === loading.pathname;
    } catch {
      return false;
    }
  };
  const guard = (event, targetUrl) => {
    if (isTrustedLocalOrigin(targetUrl, getServerPort())) return;
    if (isAllowedLoadingFile(targetUrl)) return;
    event.preventDefault();
  };
  const frameGuard = (event, maybeUrl) => {
    const targetUrl = typeof maybeUrl === "string" ? maybeUrl : event?.url;
    if (typeof targetUrl === "string") {
      if (targetUrl === "about:blank" || targetUrl === "about:srcdoc") return;
      if (isTrustedLocalOrigin(targetUrl, getServerPort())) return;
      if (event?.isMainFrame && isAllowedLoadingFile(targetUrl)) return;
    }
    event?.preventDefault?.();
  };
  webContents.on("will-navigate", guard);
  webContents.on("will-redirect", guard);
  webContents.on("will-frame-navigate", frameGuard);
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
