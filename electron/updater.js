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

/**
 * Unified desktop auto-updater controller.
 * - Packaged builds use `electron-updater` (GitHub Releases: hhyqhh/inno-agent)
 *   for in-app download + progress + quitAndInstall.
 * - Unpackaged dev builds fall back to GitHub Releases API for version detection
 *   with `canAutoInstall: false` so developers can verify release checks locally.
 * - Respects the developer `skipUpdateCheck` preference before touching the network.
 */
export function createDesktopUpdater({ app, onStateChange }) {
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
    canAutoInstall: isPackaged,
    isDev: !isPackaged,
  };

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
            const latestVersion = typeof info?.version === "string"
              ? info.version.replace(/^v/i, "")
              : state.latestVersion;
            setState({
              status: "downloaded",
              latestVersion,
              progress: 100,
              error: null,
            });
          });

          updater.on("error", (err) => {
            setState({
              status: "error",
              progress: null,
              error: err instanceof Error ? err.message : String(err || "Update error"),
            });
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
        return setState({
          status: "not-available",
          latestVersion: latestVersion || currentVersion,
          releaseUrl,
          releaseNotes,
          error: null,
        });
      }
      return setState({
        status: "available",
        latestVersion,
        releaseUrl,
        releaseNotes,
        error: null,
      });
    } catch (err) {
      return setState({
        status: "error",
        error: err instanceof Error ? err.message : "Network error",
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
      } catch (err) {
        return setState({
          status: "error",
          progress: null,
          error: err instanceof Error ? err.message : String(err || "Check failed"),
        });
      }
    },
    async downloadUpdate() {
      if (!isPackaged) return state;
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
    },
    async installUpdate() {
      if (!isPackaged || state.status !== "downloaded") return false;
      const updater = await getAutoUpdater();
      updater.quitAndInstall(false, true);
      return true;
    },
  };
}

export { DEFAULT_REPO, DEFAULT_RELEASES_URL };
