import { spawn as defaultSpawn } from "node:child_process";
import { createServer as createNetServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_SERVER_PORT = 3000;
export const SERVER_READY_POLL_MS = 50;
export const SERVER_READY_TIMEOUT_MS = 30_000;
export const SERVER_QUIT_FORCE_KILL_MS = 4_500;

/**
 * Probe a port using the same loopback bind (`127.0.0.1`) as the HTTP server.
 * The probe is closed before returning; the server child receives the selected
 * port and owns the real listener.
 */
export function probePort(port) {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(port, "127.0.0.1", () => {
      const address = probe.address();
      const selectedPort = address && typeof address === "object" ? address.port : port;
      probe.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(selectedPort);
      });
    });
  });
}

/**
 * Keep the conventional port when possible, but let the desktop app coexist
 * with a separately started dev server, Docker container, or another Inno
 * instance. Without this negotiation the child exits with EADDRINUSE while
 * the renderer may accidentally attach to the other process on port 3000.
 */
export async function selectServerPort(defaultPort = DEFAULT_SERVER_PORT, probe = probePort) {
  try {
    return await probe(defaultPort);
  } catch (error) {
    if (error?.code !== "EADDRINUSE") throw error;
    const fallbackPort = await probe(0);
    console.warn(`[server] port ${defaultPort} is busy; using port ${fallbackPort}`);
    return fallbackPort;
  }
}

/**
 * Manages the Electron-spawned backend server child process: port selection,
 * /health readiness polling, failure reporting, and bounded graceful shutdown.
 */
export function createServerProcessManager({
  app,
  dialog,
  serverScript,
  innoHome,
  configDir,
  configPath,
  isQuitting,
  onFailureBeforeDialog,
  defaultPort = DEFAULT_SERVER_PORT,
  spawnImpl = defaultSpawn,
  fetchImpl = (...args) => fetch(...args),
  selectPortImpl = () => selectServerPort(defaultPort),
  pollIntervalMs = SERVER_READY_POLL_MS,
  readyTimeoutMs = SERVER_READY_TIMEOUT_MS,
  forceKillTimeoutMs = SERVER_QUIT_FORCE_KILL_MS,
  envTarget = process.env,
  execPath = process.execPath,
  resourcesPath = process.resourcesPath,
  workspaceDir = join(homedir(), "Documents"),
}) {
  let serverProcess = null;
  let serverPort = defaultPort;
  let serverReady = false;
  let poll = null;
  let pollInFlight = false;
  let activeHealthController = null;
  let activeHealthTimer = null;
  let startupKillTimer = null;
  let quitServerWaitDone = false;

  function clearPoll() {
    if (poll) {
      clearInterval(poll);
      poll = null;
    }
    if (activeHealthTimer) {
      clearTimeout(activeHealthTimer);
      activeHealthTimer = null;
    }
    if (activeHealthController) {
      activeHealthController.abort();
      activeHealthController = null;
    }
    pollInFlight = false;
  }

  function clearStartupKillTimer() {
    if (startupKillTimer) {
      clearTimeout(startupKillTimer);
      startupKillTimer = null;
    }
  }

  async function start(onReady) {
    let serverOutput = "";
    let failureReported = false;
    clearPoll();

    const appendServerOutput = (chunk) => {
      serverOutput = `${serverOutput}${chunk.toString()}`.slice(-8000);
    };
    const reportFailure = (message) => {
      if (failureReported || isQuitting()) return;
      failureReported = true;
      clearPoll();
      onFailureBeforeDialog?.();
      const output = serverOutput.trim();
      const detail = output
        ? `${message}\n\n后端输出：\n${output}\n\n日志目录：${join(innoHome, "data", "log")}`
        : `${message}\n\n日志目录：${join(innoHome, "data", "log")}`;
      dialog.showErrorBox("Inno Agent 服务启动失败", detail);
    };

    try {
      serverPort = await selectPortImpl();
    } catch (error) {
      reportFailure(`无法为后端服务分配端口：${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (isQuitting()) return;

    envTarget.INNO_HOME = innoHome;
    envTarget.INNO_CONFIG_DIR = configDir;
    envTarget.INNO_CONFIG_FILE = configPath;
    envTarget.INNO_DATA_DIR = join(innoHome, "data");
    envTarget.INNO_SKILLS_DIR = join(innoHome, "skills");
    envTarget.INNO_WORKSPACE_DIR = workspaceDir;
    envTarget.INNO_PORT = String(serverPort);

    serverProcess = spawnImpl(execPath, [serverScript, "--server", "--host", "127.0.0.1", "--port", String(serverPort)], {
      // INNO_DESKTOP marks the desktop (Electron) runtime: gates desktop-only
      // capabilities like computer-use (see plugins.computerUse in config.ts).
      // INNO_EAGER_BOOT ensures tray/background launches start cron jobs and
      // Feishu/WeChat channels immediately without waiting for the first UI request.
      env: {
        ...envTarget,
        ELECTRON_RUN_AS_NODE: "1",
        INNO_DESKTOP: "1",
        INNO_EAGER_BOOT: "1",
        // Enable multi-process worker-pool concurrency by default on desktop
        // while keeping conservative memory bounds (overridable via env).
        INNO_EXECUTION_MODE: envTarget.INNO_EXECUTION_MODE ?? "worker-pool",
        ...(envTarget.INNO_MAX_WORKERS ? { INNO_MAX_WORKERS: envTarget.INNO_MAX_WORKERS } : {}),
        INNO_WARM_WORKERS: envTarget.INNO_WARM_WORKERS ?? "1",
        ...(app.isPackaged ? { INNO_BUNDLED_TOOLS_DIR: resourcesPath } : {}),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    serverProcess.stdout?.on("data", (d) => {
      appendServerOutput(d);
      console.log("[server]", d.toString());
    });
    serverProcess.stderr?.on("data", (d) => {
      appendServerOutput(d);
      console.error("[server]", d.toString());
    });

    serverProcess.on("error", (error) => {
      appendServerOutput(error.stack || error.message);
      reportFailure(`无法启动后端进程：${error.message}`);
    });

    serverProcess.on("exit", (code, signal) => {
      if (isQuitting()) return;
      if (code !== 0 && code !== null) {
        reportFailure(`服务器进程以代码 ${code} 退出。`);
      } else if (signal) {
        reportFailure(`服务器进程被信号 ${signal} 终止。`);
      } else if (!serverReady) {
        reportFailure("服务器进程在就绪前意外退出。");
      }
    });

    // Poll /health on 127.0.0.1 (matching --host 127.0.0.1) with an in-flight
    // guard and per-probe timeout so IPv6 ::1 lookup stalls cannot queue polls.
    let elapsed = 0;
    const probeTimeoutMs = Math.max(200, Math.min(2_000, pollIntervalMs * 2));
    poll = setInterval(async () => {
      if (isQuitting()) {
        clearPoll();
        return;
      }
      elapsed += pollIntervalMs;
      if (elapsed >= readyTimeoutMs) {
        const proc = serverProcess;
        try {
          proc?.kill();
        } catch { /* ignore kill errors */ }
        if (proc && proc.exitCode === null) {
          clearStartupKillTimer();
          startupKillTimer = setTimeout(() => {
            startupKillTimer = null;
            try {
              if (proc.exitCode === null) proc.kill("SIGKILL");
            } catch { /* already exited */ }
          }, forceKillTimeoutMs);
          startupKillTimer.unref?.();
        }
        reportFailure("后端服务在 30 秒内未能就绪。");
        return;
      }
      if (pollInFlight) return;

      pollInFlight = true;
      const controller = new AbortController();
      activeHealthController = controller;
      const timer = setTimeout(() => controller.abort(), probeTimeoutMs);
      timer.unref?.();
      activeHealthTimer = timer;
      try {
        const r = await fetchImpl(`http://127.0.0.1:${serverPort}/health`, { signal: controller.signal });
        if (r.ok) {
          clearPoll();
          clearStartupKillTimer();
          serverReady = true;
          onReady?.();
          return;
        }
      } catch { /* not ready yet */ }
      finally {
        clearTimeout(timer);
        if (activeHealthTimer === timer) activeHealthTimer = null;
        if (activeHealthController === controller) activeHealthController = null;
        pollInFlight = false;
      }
    }, pollIntervalMs);
  }

  /**
   * Handle Electron's `before-quit` event: stop readiness polling immediately
   * and delay exit briefly so the backend can finish graceful shutdown before
   * falling back to SIGKILL.
   */
  function handleBeforeQuit(event) {
    // Clear the /health poll timer unconditionally so quitting during startup
    // cannot leave an orphan interval running past app shutdown.
    clearPoll();
    clearStartupKillTimer();
    const proc = serverProcess;
    if (!proc || proc.exitCode !== null || quitServerWaitDone) return false;

    event?.preventDefault?.();
    quitServerWaitDone = true;
    let settled = false;
    const finishQuit = () => {
      if (settled) return;
      settled = true;
      clearTimeout(forceKillTimer);
      // Use app.quit() rather than app.exit(0) so Electron emits will-quit/quit
      // and autoUpdater.autoInstallOnAppQuit / quitAndInstall() can still run.
      if (typeof app.quit === "function") app.quit();
      else if (typeof app.exit === "function") app.exit(0);
    };
    const forceKillTimer = setTimeout(() => {
      try {
        if (proc.exitCode === null) proc.kill("SIGKILL");
      } catch { /* process already exited */ }
      finishQuit();
    }, forceKillTimeoutMs);
    forceKillTimer.unref?.();

    proc.once("exit", finishQuit);
    try {
      if (!proc.killed) proc.kill();
    } catch {
      finishQuit();
    }
    return true;
  }

  return {
    getPort: () => serverPort,
    isReady: () => serverReady,
    getProcess: () => serverProcess,
    start,
    handleBeforeQuit,
  };
}
