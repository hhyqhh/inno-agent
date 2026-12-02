import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const DEFAULT_REPO = "hhyqhh/inno-agent";
const DEFAULT_RELEASES_URL = `https://github.com/${DEFAULT_REPO}/releases`;

function compareVersions(a, b) {
  const parse = (raw) => {
    const cleaned = String(raw || "").trim().replace(/^v/i, "");
    const [main, pre] = cleaned.split("-", 2);
    const parts = main.split(".").map((n) => {
      const num = Number.parseInt(n, 10);
      return Number.isFinite(num) ? num : 0;
    });
    while (parts.length < 3) parts.push(0);
    return { parts, pre: pre ?? null };
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < Math.max(pa.parts.length, pb.parts.length); i++) {
    const diff = (pa.parts[i] ?? 0) - (pb.parts[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (pa.pre === null && pb.pre !== null) return 1;
  if (pa.pre !== null && pb.pre === null) return -1;
  if (pa.pre !== null && pb.pre !== null) return pa.pre.localeCompare(pb.pre);
  return 0;
}

function normalizeReleaseNotes(notes) {
  if (typeof notes === "string") return notes.trim() || null;
  if (Array.isArray(notes)) {
    const joined = notes
      .map((entry) => (typeof entry === "string" ? entry : typeof entry?.note === "string" ? entry.note : ""))
      .filter(Boolean)
      .join("\n\n");
    return joined || null;
  }
  return null;
}

/** Pick the best matching platform/arch installer asset from a GitHub Release. */
function pickPlatformAsset(assets, platform = process.platform, arch = process.arch) {
  if (!Array.isArray(assets) || assets.length === 0) return null;
  const candidates = assets.filter(
    (a) => a && typeof a.name === "string" && typeof a.browser_download_url === "string" && !a.name.endsWith(".blockmap"),
  );
  if (candidates.length === 0) return null;

  const score = (name) => {
    const lower = name.toLowerCase();
    let pts = 0;
    if (platform === "darwin") {
      if (lower.endsWith(".dmg")) pts += 100;
      else if (lower.endsWith(".zip") && (lower.includes("mac") || lower.includes("darwin") || lower.includes("arm64") || lower.includes("x64"))) pts += 80;
      else return -1;
      if (arch === "arm64" && (lower.includes("arm64") || lower.includes("aarch64"))) pts += 30;
      else if (arch === "x64" && (lower.includes("x64") || lower.includes("amd64"))) pts += 30;
      else if (lower.includes("universal")) pts += 20;
    } else if (platform === "win32") {
      if (lower.endsWith(".exe")) pts += 100;
      else if (lower.endsWith(".msi")) pts += 90;
      else return -1;
      if (arch === "arm64" && lower.includes("arm64")) pts += 30;
      else if (arch === "x64" && (lower.includes("x64") || lower.includes("win"))) pts += 20;
    } else {
      if (lower.endsWith(".appimage")) pts += 100;
      else if (lower.endsWith(".deb")) pts += 80;
      else return -1;
      if (arch === "arm64" && (lower.includes("arm64") || lower.includes("aarch64"))) pts += 30;
      else if (arch === "x64" && (lower.includes("x64") || lower.includes("x86_64"))) pts += 30;
    }
    return pts;
  };

  let best = null;
  let bestScore = -1;
  for (const asset of candidates) {
    const s = score(asset.name);
    if (s > bestScore) {
      bestScore = s;
      best = asset;
    }
  }
  return best;
}

/**
 * Unified desktop auto-updater controller.
 * - Packaged builds first use `electron-updater` (GitHub Releases: hhyqhh/inno-agent)
 *   for native in-app download + progress + `quitAndInstall`.
 * - If a GitHub Release does not yet include `latest-mac.yml`/`latest.yml` (or when
 *   running unpackaged Electron), falls back to downloading the matching platform
 *   installer asset directly in-app with live progress, then opens the installer and
 *   quits cleanly on "重启并安装".
 * - Respects the developer `skipUpdateCheck` preference before touching the network.
 */
export function createDesktopUpdater({ app, shell, onBeforeInstall, onStateChange }) {
  const currentVersion = typeof app.getVersion === "function" ? app.getVersion() : "0.0.0";
  const isPackaged = Boolean(app.isPackaged);
  const repo = process.env.INNO_UPDATE_REPO || DEFAULT_REPO;
  const releasesUrl = `https://github.com/${repo}/releases`;

  let state = {
    status: "idle",
    currentVersion,
    latestVersion: null,
    releaseUrl: releasesUrl,
    releaseNotes: null,
    progress: null,
    error: null,
    canAutoInstall: true,
    isDev: !isPackaged,
  };

  /** "auto-updater" (native electron-updater) | "installer" (direct GitHub asset download) */
  let installMode = isPackaged ? "auto-updater" : "installer";
  let fallbackAsset = null;
  let downloadedFilePath = null;
  let autoUpdaterPromise = null;
  let wired = false;

  function setState(patch) {
    state = { ...state, ...patch };
    try {
      onStateChange?.(state);
    } catch {
      // Renderer may already be destroyed.
    }
    return state;
  }

  async function getAutoUpdater() {
    if (!autoUpdaterPromise) {
      autoUpdaterPromise = import("electron-updater").then((mod) => {
        const updater = mod.autoUpdater ?? mod.default?.autoUpdater;
        if (!updater) throw new Error("electron-updater unavailable");
        if (!wired) {
          wired = true;
          updater.autoDownload = false;
          updater.autoInstallOnAppQuit = true;

          updater.on("checking-for-update", () => {
            setState({ status: "checking", error: null, progress: null });
          });

          updater.on("update-available", (info) => {
            installMode = "auto-updater";
            const latestVersion = typeof info?.version === "string" ? info.version.replace(/^v/i, "") : null;
            const releaseUrl = latestVersion
              ? `https://github.com/${repo}/releases/tag/v${latestVersion}`
              : releasesUrl;
            setState({
              status: "available",
              latestVersion,
              releaseUrl,
              releaseNotes: normalizeReleaseNotes(info?.releaseNotes),
              progress: null,
              error: null,
              canAutoInstall: true,
            });
          });

          updater.on("update-not-available", (info) => {
            const latestVersion = typeof info?.version === "string" ? info.version.replace(/^v/i, "") : currentVersion;
            setState({
              status: "not-available",
              latestVersion,
              progress: null,
              error: null,
            });
          });

          updater.on("download-progress", (progressObj) => {
            const percent = Number.isFinite(progressObj?.percent)
              ? Math.max(0, Math.min(100, Math.round(progressObj.percent)))
              : 0;
            setState({ status: "downloading", progress: percent, error: null });
          });

          updater.on("update-downloaded", (info) => {
            installMode = "auto-updater";
            const latestVersion = typeof info?.version === "string"
              ? info.version.replace(/^v/i, "")
              : state.latestVersion;
            setState({
              status: "downloaded",
              latestVersion,
              progress: 100,
              error: null,
              canAutoInstall: true,
            });
          });

          updater.on("error", (err) => {
            // Do not overwrite if we are about to fall back to GitHub API check.
            if (state.status !== "checking") {
              setState({
                status: "error",
                progress: null,
                error: err instanceof Error ? err.message : String(err || "Update error"),
              });
            }
          });
        }
        return updater;
      });
    }
    return autoUpdaterPromise;
  }

  async function checkViaGithubApi() {
    const endpoint = process.env.INNO_UPDATE_URL || `https://api.github.com/repos/${repo}/releases/latest`;
    setState({ status: "checking", error: null, progress: null });
    try {
      const res = await fetch(endpoint, {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": `inno-agent/${currentVersion}`,
        },
        signal: AbortSignal.timeout(8_000),
      });
      if (res.status === 404) {
        return setState({ status: "not-available", latestVersion: currentVersion, error: null });
      }
      if (!res.ok) {
        return setState({ status: "error", error: `HTTP ${res.status}` });
      }
      const data = await res.json();
      const rawTag = typeof data.tag_name === "string"
        ? data.tag_name
        : typeof data.version === "string"
          ? data.version
          : "";
      const latestVersion = rawTag.trim().replace(/^v/i, "") || null;
      const releaseUrl = typeof data.html_url === "string" && data.html_url.trim()
        ? data.html_url.trim()
        : releasesUrl;
      const releaseNotes = typeof data.body === "string" && data.body.trim() ? data.body.trim() : null;
      if (!latestVersion || compareVersions(latestVersion, currentVersion) <= 0) {
        fallbackAsset = null;
        return setState({
          status: "not-available",
          latestVersion: latestVersion || currentVersion,
          releaseUrl,
          releaseNotes,
          error: null,
        });
      }
      fallbackAsset = pickPlatformAsset(data.assets);
      installMode = "installer";
      return setState({
        status: "available",
        latestVersion,
        releaseUrl,
        releaseNotes,
        error: null,
        canAutoInstall: Boolean(fallbackAsset),
      });
    } catch (err) {
      return setState({
        status: "error",
        error: err instanceof Error ? err.message : "Network error",
      });
    }
  }

  async function downloadFallbackAsset() {
    if (!fallbackAsset?.browser_download_url) {
      return setState({ status: "error", progress: null, error: "No matching installer asset found for this platform" });
    }
    setState({ status: "downloading", progress: 0, error: null });
    try {
      const res = await fetch(fallbackAsset.browser_download_url, {
        headers: { "User-Agent": `inno-agent/${currentVersion}` },
        redirect: "follow",
      });
      if (!res.ok || !res.body) {
        return setState({ status: "error", progress: null, error: `Download failed (HTTP ${res.status})` });
      }
      const total = Number(res.headers.get("content-length") || 0);
      const updatesDir = join(app.getPath("userData"), "updates");
      await mkdir(updatesDir, { recursive: true });
      const safeName = basename(fallbackAsset.name).replace(/[^a-zA-Z0-9._-]/g, "_");
      const destPath = join(updatesDir, safeName);

      let received = 0;
      let lastPercent = -1;
      const reader = res.body.getReader();
      const nodeStream = new Readable({
        async read() {
          try {
            const { done, value } = await reader.read();
            if (done) {
              this.push(null);
              return;
            }
            received += value.byteLength;
            if (total > 0) {
              const pct = Math.max(0, Math.min(99, Math.round((received / total) * 100)));
              if (pct !== lastPercent) {
                lastPercent = pct;
                setState({ status: "downloading", progress: pct, error: null });
              }
            }
            this.push(Buffer.from(value));
          } catch (err) {
            this.destroy(err instanceof Error ? err : new Error(String(err)));
          }
        },
      });

      await pipeline(nodeStream, createWriteStream(destPath));
      downloadedFilePath = destPath;
      return setState({ status: "downloaded", progress: 100, error: null, canAutoInstall: true });
    } catch (err) {
      return setState({
        status: "error",
        progress: null,
        error: err instanceof Error ? err.message : String(err || "Download failed"),
      });
    }
  }

  return {
    getState() {
      return state;
    },
    async checkForUpdates(options = {}) {
      if (options?.skipUpdateCheck === true) {
        return setState({ status: "skipped", error: null, progress: null });
      }
      if (!isPackaged) {
        return checkViaGithubApi();
      }
      setState({ status: "checking", error: null, progress: null });
      try {
        const updater = await getAutoUpdater();
        await updater.checkForUpdates();
        return state;
      } catch {
        // Fallback when GitHub Release doesn't have latest-mac.yml / latest.yml yet.
        return checkViaGithubApi();
      }
    },
    async downloadUpdate() {
      if (installMode === "auto-updater" && isPackaged) {
        try {
          const updater = await getAutoUpdater();
          setState({ status: "downloading", progress: 0, error: null });
          await updater.downloadUpdate();
          return state;
        } catch (err) {
          return setState({
            status: "error",
            progress: null,
            error: err instanceof Error ? err.message : String(err || "Download failed"),
          });
        }
      }
      return downloadFallbackAsset();
    },
    async installUpdate() {
      if (state.status !== "downloaded") return false;
      onBeforeInstall?.();
      if (installMode === "auto-updater" && isPackaged) {
        const updater = await getAutoUpdater();
        updater.quitAndInstall(false, true);
        return true;
      }
      if (downloadedFilePath && shell?.openPath) {
        const openErr = await shell.openPath(downloadedFilePath);
        if (openErr) {
          setState({ status: "error", error: openErr });
          return false;
        }
        app.quit();
        return true;
      }
      return false;
    },
  };
}

export { DEFAULT_REPO, DEFAULT_RELEASES_URL, pickPlatformAsset };
