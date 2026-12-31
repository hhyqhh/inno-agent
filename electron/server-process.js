import { spawn as defaultSpawn, spawnSync as defaultSpawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer as createNetServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { redactDesktopText } from "./logger.js";

export const DEFAULT_SERVER_PORT = 3000;
export const SERVER_READY_POLL_MS = 50;
const SERVER_READY_TIMEOUT_MS = 30_000;
const SERVER_QUIT_FORCE_KILL_MS = 4_500;

/**
 * Probe a port using the same loopback bind (`127.0.0.1`) as the HTTP server.
 * The probe is closed before returning; the server child receives the selected
 * port and owns the real listener.
 */
function probePort(port) {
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
  spawnSyncImpl = defaultSpawnSync,
  fetchImpl = (...args) => fetch(...args),
  selectPortImpl = () => selectServerPort(defaultPort),
  pollIntervalMs = SERVER_READY_POLL_MS,
  readyTimeoutMs = SERVER_READY_TIMEOUT_MS,
  forceKillTimeoutMs = SERVER_QUIT_FORCE_KILL_MS,
  maxAutoRestarts = 3,
  restartWindowMs = 60_000,
  restartBackoffBaseMs = 1_000,
  envTarget = process.env,
  execPath = process.execPath,
  resourcesPath = process.resourcesPath,
  workspaceDir = join(homedir(), "Documents"),
  platform = process.platform,
}) {
  let serverProcess = null;
  let serverPort = defaultPort;
  let serverReady = false;
  // Per-launch loopback API token: protects the local HTTP/WS server against
  // cross-process / malicious-tab loopback requests on the same host.
  const apiToken = typeof envTarget.INNO_API_TOKEN === "string" && envTarget.INNO_API_TOKEN.trim().length > 0
    ? envTarget.INNO_API_TOKEN.trim()
    : randomBytes(32).toString("hex");
  // Main-process-only secret used to authorize directories selected via native
  // Electron dialog.showOpenDialog; never exposed to renderer code.
  const desktopGrantSecret = randomBytes(32).toString("hex");
  // Per-launch handshake nonce echoed only on authenticated /health responses so
  // Electron never attaches to an unrelated process squatting on the chosen port.
  const bootNonce = randomBytes(16).toString("hex");
  let poll = null;
  let pollInFlight = false;
  let activeHealthController = null;
  let activeHealthTimer = null;
  let startupKillTimer = null;
  let restartTimer = null;
  let quitServerWaitDone = false;
  const recentCrashTimestamps = [];

  function clearRestartTimer() {
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
  }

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

  function forceKillProcessTree(proc) {
    if (!proc || proc.exitCode !== null) return;
    if (typeof proc.pid === "number" && proc.pid > 0) {
      if (platform === "win32") {
        try {
          // Run synchronously with a bounded timeout so `app.quit()` cannot exit
          // before `taskkill /T /F` actually reaps the backend & worker process tree.
          const res = spawnSyncImpl("taskkill", ["/T", "/F", "/PID", String(proc.pid)], {
            stdio: "ignore",
            windowsHide: true,
            timeout: 2_000,
          });
          if (!res?.error && res?.status === 0) return;
        } catch {
          // Fall back to direct SIGKILL below.
        }
      } else {
        try {
          // Child is spawned as a process-group leader (`detached: true`), so
          // negative PID kills the backend along with its worker-pool / PTY children.
          process.kill(-proc.pid, "SIGKILL");
          return;
        } catch {
          // Fall back to direct kill if the process group already exited or wasn't detached.
        }
      }
    }
    try {
      proc.kill("SIGKILL");
    } catch { /* process already exited */ }
  }

  function requestGracefulStop(proc) {
    let sentViaStdin = false;
    if (proc.stdin && !proc.stdin.destroyed && proc.stdin.writable) {
      try {
        proc.stdin.end("shutdown\n");
        sentViaStdin = true;
      } catch {
        // Fall back to proc.kill() below.
      }
    }
    // On Windows proc.kill() terminates abruptly without running SIGTERM
    // handlers; rely on INNO_STDIN_SHUTDOWN when writable, with forceKillTimer
    // escalating to `taskkill /T /F` if the backend hangs.
    if (platform === "win32" && sentViaStdin) return true;
    try {
      if (!proc.killed) proc.kill();
      return true;
    } catch {
      return sentViaStdin;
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
      const output = redactDesktopText(serverOutput.trim());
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

    // Build an isolated child env instead of mutating caller's envTarget in place.
    const childEnv = {
      ...envTarget,
      INNO_HOME: innoHome,
      INNO_CONFIG_DIR: configDir,
      INNO_CONFIG_FILE: configPath,
      INNO_DATA_DIR: join(innoHome, "data"),
      INNO_SKILLS_DIR: join(innoHome, "skills"),
      INNO_WORKSPACE_DIR: workspaceDir,
      INNO_PORT: String(serverPort),
      INNO_API_TOKEN: apiToken,
      INNO_DESKTOP_GRANT_SECRET: desktopGrantSecret,
      INNO_DESKTOP_BOOT_NONCE: bootNonce,
      ELECTRON_RUN_AS_NODE: "1",
      INNO_DESKTOP: "1",
      // Let the detached backend self-terminate if Electron crashes or is SIGKILLed.
      INNO_PARENT_PID: String(process.pid),
      // Gate stdin-based graceful shutdown explicitly (primarily for Windows where
      // proc.kill() skips Node signal handlers) so ignore-stdin callers stay unaffected.
      INNO_STDIN_SHUTDOWN: "1",
      INNO_EAGER_BOOT: "1",
      ...(envTarget.INNO_MAX_WORKERS ? { INNO_MAX_WORKERS: envTarget.INNO_MAX_WORKERS } : {}),
      INNO_WARM_WORKERS: envTarget.INNO_WARM_WORKERS ?? "1",
      ...(app.isPackaged ? { INNO_BUNDLED_TOOLS_DIR: resourcesPath } : {}),
    };

    const proc = spawnImpl(execPath, [serverScript, "--server", "--host", "127.0.0.1", "--port", String(serverPort)], {
      // INNO_DESKTOP marks the desktop (Electron) runtime: gates desktop-only
      // capabilities like computer-use (see plugins.computerUse in config.ts).
      // INNO_EAGER_BOOT ensures tray/background launches start cron jobs and
      // Feishu/WeChat channels immediately without waiting for the first UI request.
      env: childEnv,
      // On POSIX, spawn in its own process group so force-kill can reap the
      // entire worker-pool / PTY subtree via process.kill(-pid, "SIGKILL").
      ...(platform !== "win32" ? { detached: true } : {}),
      stdio: ["pipe", "pipe", "pipe"],
    });
    serverProcess = proc;
    proc.stdin?.on?.("error", () => {});

    proc.stdout?.on("data", (d) => {
      appendServerOutput(d);
      console.log("[server]", redactDesktopText(d.toString()));
    });
    proc.stderr?.on("data", (d) => {
      appendServerOutput(d);
      console.error("[server]", redactDesktopText(d.toString()));
    });

    proc.on("error", (error) => {
      appendServerOutput(error.stack || error.message);
      reportFailure(`无法启动后端进程：${error.message}`);
    });

    proc.on("exit", (code, signal) => {
      const wasReady = serverReady;
      serverReady = false;
      if (serverProcess === proc) {
        serverProcess = null;
      }
      if (isQuitting() || quitServerWaitDone) return;
      if (wasReady && maxAutoRestarts > 0) {
        const now = Date.now();
        while (recentCrashTimestamps.length > 0 && now - recentCrashTimestamps[0] > restartWindowMs) {
          recentCrashTimestamps.shift();
        }
        if (recentCrashTimestamps.length < maxAutoRestarts) {
          recentCrashTimestamps.push(now);
          const attempt = recentCrashTimestamps.length;
          const delayMs = restartBackoffBaseMs * 2 ** (attempt - 1);
          console.warn(
            `[server] backend exited unexpectedly (code=${code}, signal=${signal}); scheduling auto-restart ${attempt}/${maxAutoRestarts} in ${delayMs}ms`,
          );
          clearRestartTimer();
          restartTimer = setTimeout(() => {
            restartTimer = null;
            if (!isQuitting() && !quitServerWaitDone) {
              void start(onReady);
            }
          }, delayMs);
          restartTimer.unref?.();
          return;
        }
      }
      if (code !== 0 && code !== null) {
        reportFailure(`服务器进程以代码 ${code} 退出。`);
      } else if (signal) {
        reportFailure(`服务器进程被信号 ${signal} 终止。`);
      } else if (!wasReady) {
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
        if (proc) requestGracefulStop(proc);
        if (proc && proc.exitCode === null) {
          clearStartupKillTimer();
          startupKillTimer = setTimeout(() => {
            startupKillTimer = null;
            forceKillProcessTree(proc);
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
        const r = await fetchImpl(`http://127.0.0.1:${serverPort}/health`, {
          headers: { Authorization: `Bearer ${apiToken}` },
          signal: controller.signal,
        });
        if (r.ok) {
          let nonceVerified = true;
          if (typeof r.json === "function") {
            const payload = await r.json().catch(() => null);
            nonceVerified = Boolean(payload && payload.bootNonce === bootNonce);
          }
          if (nonceVerified) {
            clearPoll();
            clearStartupKillTimer();
            serverReady = true;
            onReady?.();
            return;
          }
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
    clearRestartTimer();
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
      forceKillProcessTree(proc);
      finishQuit();
    }, forceKillTimeoutMs);
    forceKillTimer.unref?.();

    proc.once("exit", finishQuit);
    if (!requestGracefulStop(proc)) {
      finishQuit();
    }
    return true;
  }

  /**
   * Gracefully stop the backend server and wait until it exits (or force-kill
   * at `forceKillTimeoutMs`). Marks `quitServerWaitDone` so a subsequent
   * `before-quit` (e.g. from `autoUpdater.quitAndInstall`) will not call
   * `event.preventDefault()`.
   */
  function stop() {
    clearPoll();
    clearStartupKillTimer();
    clearRestartTimer();
    const proc = serverProcess;
    if (!proc || proc.exitCode !== null) {
      quitServerWaitDone = true;
      return Promise.resolve();
    }
    quitServerWaitDone = true;
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(forceKillTimer);
        resolve();
      };
      const forceKillTimer = setTimeout(() => {
        forceKillProcessTree(proc);
        done();
      }, forceKillTimeoutMs);
      forceKillTimer.unref?.();

      proc.once("exit", done);
      if (!requestGracefulStop(proc)) {
        done();
      }
    });
  }

  return {
    getPort: () => serverPort,
    getApiToken: () => apiToken,
    getDesktopGrantSecret: () => desktopGrantSecret,
    isReady: () => serverReady,
    getProcess: () => serverProcess,
    start,
    stop,
    handleBeforeQuit,
  };
}
