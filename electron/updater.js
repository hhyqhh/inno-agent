import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, mkdir, rename, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

const DEFAULT_REPO = "hhyqhh/inno-agent";
const ALLOWED_UPDATE_HOSTS = new Set([
  "api.github.com",
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "github-releases.githubusercontent.com",
]);
const UPDATE_DOWNLOAD_TIMEOUT_MS = 120_000;
const AUTO_CHECK_COOLDOWN_MS = 4 * 60 * 60 * 1000;

function isTrustedUpdateUrl(rawUrl, extraAllowedHosts = []) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    return ALLOWED_UPDATE_HOSTS.has(parsed.hostname) || extraAllowedHosts.includes(parsed.hostname);
  } catch {
    return false;
  }
}

function parseSha256Digest(digest) {
  if (typeof digest !== "string") return null;
  const match = /^sha256:([a-f0-9]{64})$/i.exec(digest.trim());
  return match ? match[1].toLowerCase() : null;
}

function isMissingUpdateManifestError(err) {
  const msg = err instanceof Error ? err.message : String(err || "");
  // Only fall back when the manifest is genuinely absent (404/ENOENT/no versions).
  // Never match bare `latest*.yml` substrings — TLS, signature, or SHA-512 errors
  // also mention the manifest filename and MUST fail closed.
  return /(?:404|Cannot find latest|No published versions|ENOENT)/i.test(msg);
}

async function computeFileSha256(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest("hex").toLowerCase();
}

async function fetchWithVerifiedRedirects(initialUrl, init = {}, extraAllowedHosts = [], maxRedirects = 5) {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (!isTrustedUpdateUrl(currentUrl, extraAllowedHosts)) {
      throw new Error(`Blocked untrusted update URL: ${currentUrl}`);
    }
    const res = await fetch(currentUrl, { ...init, redirect: "manual" });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) throw new Error("Update redirect missing Location header");
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }
    return res;
  }
  throw new Error("Too many update redirects");
}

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

function normalizePublishedAt(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed && Number.isFinite(Date.parse(trimmed)) ? trimmed : null;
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
export function createDesktopUpdater({ app, shell, onBeforeInstall, onInstallAborted, onStateChange, logger }) {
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
    publishedAt: null,
    progress: null,
    error: null,
    canAutoInstall: true,
    isDev: !isPackaged,
  };

  /** "auto-updater" (native electron-updater) | "installer" (direct GitHub asset download) */
  let installMode = isPackaged ? "auto-updater" : "installer";
  let fallbackAsset = null;
  let downloadedFilePath = null;
  let downloadedFileSha256 = null;
  let downloadInFlight = null;
  let inFlightCheck = null;
  let currentCheckSilent = false;
  let lastCheckAt = 0;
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
            if (!currentCheckSilent) {
              setState({ status: "checking", error: null, progress: null, publishedAt: null });
            }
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
              publishedAt: normalizePublishedAt(info?.releaseDate),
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
              publishedAt: normalizePublishedAt(info?.releaseDate),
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
              publishedAt: normalizePublishedAt(info?.releaseDate) ?? state.publishedAt,
              progress: 100,
              error: null,
              canAutoInstall: true,
            });
          });

          updater.on("error", (err) => {
            // Install failures can be emitted instead of thrown by native updaters.
            if (state.status === "downloaded") onInstallAborted?.();
            // Do not overwrite during a silent background check or while falling back to GitHub API.
            if (currentCheckSilent) {
              logger?.warn?.("silent auto-update check failed", { err });
              return;
            }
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

  async function checkViaGithubApi({ silent = false } = {}) {
    const endpoint = process.env.INNO_UPDATE_URL || `https://api.github.com/repos/${repo}/releases/latest`;
    const extraHosts = [];
    if (process.env.INNO_UPDATE_URL) {
      try { extraHosts.push(new URL(process.env.INNO_UPDATE_URL).hostname); } catch { /* reject in isTrustedUpdateUrl */ }
    }
    const prevState = state;
    if (!silent) {
      setState({ status: "checking", error: null, progress: null, publishedAt: null });
    }
    try {
      const res = await fetchWithVerifiedRedirects(
        endpoint,
        {
          headers: {
            Accept: "application/vnd.github+json",
            "User-Agent": `inno-agent/${currentVersion}`,
          },
          signal: AbortSignal.timeout(8_000),
        },
        extraHosts,
      );
      if (res.status === 404) {
        return setState({ status: "not-available", latestVersion: currentVersion, publishedAt: null, error: null });
      }
      if (!res.ok) {
        if (silent) {
          logger?.warn?.("silent GitHub update check returned non-OK status", { status: res.status });
          return prevState;
        }
        return setState({ status: "error", publishedAt: null, error: `HTTP ${res.status}` });
      }
      const data = await res.json();
      const rawTag = typeof data.tag_name === "string"
        ? data.tag_name
        : typeof data.version === "string"
          ? data.version
          : "";
      const latestVersion = rawTag.trim().replace(/^v/i, "") || null;
      const rawReleaseUrl = typeof data.html_url === "string" ? data.html_url.trim() : "";
      const releaseUrl = rawReleaseUrl && isTrustedUpdateUrl(rawReleaseUrl, extraHosts)
        ? rawReleaseUrl
        : releasesUrl;
      const releaseNotes = typeof data.body === "string" && data.body.trim() ? data.body.trim() : null;
      const publishedAt = normalizePublishedAt(data.published_at);
      if (!latestVersion || compareVersions(latestVersion, currentVersion) <= 0) {
        fallbackAsset = null;
        return setState({
          status: "not-available",
          latestVersion: latestVersion || currentVersion,
          releaseUrl,
          releaseNotes,
          publishedAt,
          error: null,
        });
      }
      fallbackAsset = pickPlatformAsset(data.assets);
      installMode = "installer";
      const hasDigest = Boolean(parseSha256Digest(fallbackAsset?.digest));
      return setState({
        status: "available",
        latestVersion,
        releaseUrl,
        releaseNotes,
        publishedAt,
        error: null,
        canAutoInstall: Boolean(fallbackAsset && hasDigest),
      });
    } catch (err) {
      if (silent) {
        logger?.warn?.("silent GitHub update check failed", { err });
        return prevState;
      }
      return setState({
        status: "error",
        publishedAt: null,
        error: err instanceof Error ? err.message : "Network error",
      });
    }
  }

  async function downloadFallbackAsset() {
    if (downloadInFlight) return downloadInFlight;
    if (!fallbackAsset?.browser_download_url) {
      return setState({ status: "error", progress: null, error: "No matching installer asset found for this platform" });
    }
    const expectedSha256 = parseSha256Digest(fallbackAsset.digest);
    if (!expectedSha256) {
      return setState({
        status: "error",
        progress: null,
        error: "Release asset lacks a SHA-256 digest; download manually from the release page",
      });
    }
    setState({ status: "downloading", progress: 0, error: null });
    downloadInFlight = (async () => {
      let tmpPath = null;
      try {
        const res = await fetchWithVerifiedRedirects(fallbackAsset.browser_download_url, {
          headers: { "User-Agent": `inno-agent/${currentVersion}` },
          signal: AbortSignal.timeout(UPDATE_DOWNLOAD_TIMEOUT_MS),
        });
        if (!res.ok || !res.body) {
          return setState({ status: "error", progress: null, error: `Download failed (HTTP ${res.status})` });
        }
        const total = Number(res.headers.get("content-length") || 0);
        const updatesDir = join(app.getPath("userData"), "updates");
        await mkdir(updatesDir, { recursive: true });
        const safeName = basename(fallbackAsset.name).replace(/[^a-zA-Z0-9._-]/g, "_");
        const destPath = join(updatesDir, safeName);
        tmpPath = `${destPath}.tmp-${process.pid}-${Date.now()}`;

        let received = 0;
        let lastPercent = -1;
        const hash = createHash("sha256");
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
        const hasher = new Transform({
          transform(chunk, _encoding, callback) {
            hash.update(chunk);
            callback(null, chunk);
          },
        });

        await pipeline(nodeStream, hasher, createWriteStream(tmpPath));
        const actualSha256 = hash.digest("hex").toLowerCase();
        if (actualSha256 !== expectedSha256) {
          throw new Error("Update installer checksum verification failed");
        }
        await rename(tmpPath, destPath);
        tmpPath = null;
        if (process.platform === "linux" && destPath.toLowerCase().endsWith(".appimage")) {
          await chmod(destPath, 0o755).catch(() => undefined);
        }
        downloadedFilePath = destPath;
        downloadedFileSha256 = expectedSha256;
        return setState({ status: "downloaded", progress: 100, error: null, canAutoInstall: true });
      } catch (err) {
        if (tmpPath) {
          await rm(tmpPath, { force: true }).catch(() => undefined);
        }
        return setState({
          status: "error",
          progress: null,
          error: err instanceof Error ? err.message : String(err || "Download failed"),
        });
      } finally {
        downloadInFlight = null;
      }
    })();
    return downloadInFlight;
  }

  return {
    getState() {
      return state;
    },
    async checkForUpdates(options = {}) {
      const skipUpdateCheck = options?.skipUpdateCheck === true;
      const silent = options?.silent === true;
      const respectCooldown = options?.respectCooldown === true;
      if (skipUpdateCheck) {
        if (silent) return state;
        return setState({ status: "skipped", error: null, progress: null, publishedAt: null });
      }
      if (silent && (state.status === "downloading" || state.status === "downloaded")) {
        return state;
      }
      if (inFlightCheck) return inFlightCheck;
      if (respectCooldown && lastCheckAt > 0 && Date.now() - lastCheckAt < AUTO_CHECK_COOLDOWN_MS) {
        return state;
      }

      const prevState = state;
      currentCheckSilent = silent;
      inFlightCheck = (async () => {
        if (!isPackaged) {
          return checkViaGithubApi({ silent });
        }
        if (!silent) {
          setState({ status: "checking", error: null, progress: null, publishedAt: null });
        }
        try {
          const updater = await getAutoUpdater();
          await updater.checkForUpdates();
          return state;
        } catch (err) {
          // Only fall back when the release lacks native updater manifest YAML;
          // signature, TLS, or checksum errors must fail closed.
          if (isMissingUpdateManifestError(err)) {
            return checkViaGithubApi({ silent });
          }
          if (silent) {
            logger?.warn?.("silent auto-update check failed", { err });
            return prevState;
          }
          return setState({
            status: "error",
            progress: null,
            publishedAt: null,
            error: err instanceof Error ? err.message : String(err || "Update check failed"),
          });
        }
      })().finally(() => {
        lastCheckAt = Date.now();
        currentCheckSilent = false;
        inFlightCheck = null;
      });
      return inFlightCheck;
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
      if (installMode === "auto-updater" && isPackaged) {
        try {
          const updater = await getAutoUpdater();
          await onBeforeInstall?.();
          await updater.quitAndInstall(false, true);
          return state.status !== "error";
        } catch (err) {
          onInstallAborted?.();
          setState({
            status: "error",
            error: err instanceof Error ? err.message : String(err || "Install failed"),
          });
          return false;
        }
      }
      if (downloadedFilePath && shell?.openPath) {
        // Re-verify SHA-256 right before opening the installer to close TOCTOU tampering.
        if (!downloadedFileSha256) {
          setState({ status: "error", error: "Missing expected SHA-256 digest for downloaded installer" });
          return false;
        }
        try {
          const verifiedHash = await computeFileSha256(downloadedFilePath);
          if (verifiedHash !== downloadedFileSha256) {
            setState({ status: "error", error: "Update installer checksum verification failed before install" });
            return false;
          }
        } catch (err) {
          setState({ status: "error", error: err instanceof Error ? err.message : "Failed to verify downloaded installer" });
          return false;
        }
        try {
          const openErr = await shell.openPath(downloadedFilePath);
          if (openErr) throw new Error(openErr);
          await onBeforeInstall?.();
          app.quit();
          return true;
        } catch (err) {
          onInstallAborted?.();
          setState({ status: "error", error: err instanceof Error ? err.message : String(err || "Install failed") });
          return false;
        }
      }
      return false;
    },
  };
}
