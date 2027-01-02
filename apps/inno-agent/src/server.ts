// Register source-map-support so that compiled JS stack traces and
// pino-caller call sites map back to the original TS source locations.
import "source-map-support/register.js";

import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { readConfiguredServerHost } from "./config.js";
import { killSharedUnoSidecarSync } from "./office/uno-sidecar.js";
import { stopWordPreviews } from "./office/word-preview.js";
import { applyRuntimeEnvironment, isEagerBootEnabled, isUnauthenticatedNonLoopbackAllowed, parseRuntimeArgs, resolveRuntimePaths, resolveServerHost } from "./runtime.js";
import { createServerApp } from "./server-app.js";
import { installFetchLogger } from "./utils/fetch-logger.js";
import { logger, sanitizeHomePath } from "./logger.js";
import { createGracefulShutdownHandler, installProcessFallbacks } from "./utils/process-fallback.js";
import { acquireRuntimeOwnerLease } from "./utils/runtime-owner-lease.js";

// bodyTimeout: 15 min safety net for LLM provider requests.
// headersTimeout: keep undici's 300s default so a hung provider cannot stall forever.
setGlobalDispatcher(new EnvHttpProxyAgent({ bodyTimeout: 900_000, headersTimeout: 300_000 }));
installFetchLogger();

const parsed = parseRuntimeArgs(process.argv.slice(2));
const paths = resolveRuntimePaths(parsed.options);
// Defer LibreOffice PATH scanning until after the HTTP server is listening so
// cold startup is not blocked by walking every directory in PATH.
await applyRuntimeEnvironment(paths);

// Acquire an exclusive long-lived owner lease for `dataDir` before opening
// StateDb, CronScheduler, or WorkerPoolExecutor so two server instances on
// different ports cannot corrupt the same data directory.
let ownerLease: Awaited<ReturnType<typeof acquireRuntimeOwnerLease>>;
try {
	ownerLease = await acquireRuntimeOwnerLease(paths.dataDir);
} catch (err) {
	logger.error(
		{ err, dataDir: sanitizeHomePath(paths.dataDir) },
		"Refusing to start: failed to acquire runtime owner lease",
	);
	process.exit(1);
}

// Port and host are resolved before lazy bootstrap (`--host > INNO_HOST > server.host > 127.0.0.1`).
const port = parsed.options.port
	?? (process.env.INNO_PORT ? Number.parseInt(process.env.INNO_PORT, 10) : undefined)
	?? 3000;
const host = resolveServerHost(
	parsed.options,
	parsed.options.host || process.env.INNO_HOST?.trim() ? undefined : readConfiguredServerHost(paths.configPath),
);
const apiToken = process.env.INNO_API_TOKEN?.trim() || undefined;
const desktopGrantSecret = process.env.INNO_DESKTOP_GRANT_SECRET?.trim() || undefined;
const bootNonce = process.env.INNO_DESKTOP_BOOT_NONCE?.trim() || undefined;
// Strip control-plane secrets from Master's process.env immediately after reading
// so no child process (Agent Worker, LibreOffice/UNO, Python, MCP, bash, PTY)
// can inherit them via environment inheritance.
delete process.env.INNO_API_TOKEN;
delete process.env.INNO_DESKTOP_GRANT_SECRET;
delete process.env.INNO_DESKTOP_BOOT_NONCE;
const allowUnauthenticatedNonLoopback = isUnauthenticatedNonLoopbackAllowed();
const eagerBoot = isEagerBootEnabled(parsed.options);

const app = createServerApp({
	paths,
	host,
	port,
	sandbox: parsed.options.sandbox,
	eagerBoot,
	apiToken,
	desktopGrantSecret,
	bootNonce,
	allowUnauthenticatedNonLoopback,
});

installProcessFallbacks({
	onFatal: () => {
		clearParentWatchdog();
		killSharedUnoSidecarSync();
		try { app.cleanupSync(); } catch { /* best effort */ }
		try { ownerLease.releaseSync(); } catch { /* best effort */ }
		try { app.server.close(); } catch { /* best effort */ }
		try { app.wss.close(); } catch { /* best effort */ }
	},
});

// Layered shutdown time budgets (Desktop: 1.5s + 2.2s = 3.7s < Electron 4.5s;
// Non-desktop/Docker: 4.0s + 3.5s = 7.5s < 10s). Inner worker shutdown grace
// (1.2s / 2.0s) stays strictly below exitDeadlineMs so workers are reaped and
// pending JSON writes finish before Master forces exit.
const isDesktopShutdown = process.env.INNO_DESKTOP === "1";
const serverCloseTimeoutMs = isDesktopShutdown ? 1_500 : 4_000;
const exitDeadlineMs = isDesktopShutdown ? 2_200 : 3_500;

const gracefulShutdown = createGracefulShutdownHandler({
	server: app.server,
	wss: app.wss,
	exitTimeoutMs: serverCloseTimeoutMs,
	cleanup: () => {
		clearParentWatchdog();
		app.cleanupSync();
	},
	exit: (code) => {
		const deadline = setTimeout(() => process.exit(code), exitDeadlineMs);
		deadline.unref();
		void app.cleanupAsync()
			.finally(() => ownerLease.release())
			.finally(() => process.exit(code));
	},
});

// Desktop Electron spawns server.js detached so force-kill can reap the whole
// process group. Watch INNO_PARENT_PID so an abrupt parent crash/SIGKILL cannot
// leave an orphan backend running CronScheduler against the shared dataDir.
const parentPidRaw = isDesktopShutdown ? Number.parseInt(process.env.INNO_PARENT_PID ?? "", 10) : Number.NaN;
const parentPid = Number.isInteger(parentPidRaw) && parentPidRaw > 0 ? parentPidRaw : null;
let parentWatchTimer: ReturnType<typeof setInterval> | null = null;
function clearParentWatchdog(): void {
	if (parentWatchTimer !== null) {
		clearInterval(parentWatchTimer);
		parentWatchTimer = null;
	}
}
function isParentProcessGone(pid: number): boolean {
	if (process.platform !== "win32" && process.ppid !== pid) return true;
	try {
		process.kill(pid, 0);
		return false;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "ESRCH";
	}
}
if (parentPid !== null) {
	parentWatchTimer = setInterval(() => {
		if (!isParentProcessGone(parentPid)) return;
		clearParentWatchdog();
		logger.warn({ parentPid, ppid: process.ppid }, "Parent desktop process exited; shutting down backend");
		gracefulShutdown();
	}, 2_000);
	parentWatchTimer.unref();
}

if (isDesktopShutdown && process.env.INNO_STDIN_SHUTDOWN === "1") {
	let stdinBuf = "";
	const onStdinData = (chunk: Buffer | string) => {
		stdinBuf = `${stdinBuf}${chunk.toString()}`.slice(-64);
		if (/(?:^|\r?\n)shutdown(?:\r?\n|$)/.test(stdinBuf)) {
			clearParentWatchdog();
			gracefulShutdown();
		}
	};
	const onStdinEnd = () => {
		clearParentWatchdog();
		gracefulShutdown();
	};
	process.stdin.on("data", onStdinData);
	process.stdin.once("end", onStdinEnd);
	process.stdin.on("error", () => {});
	process.stdin.resume();
	(process.stdin as NodeJS.ReadStream & { unref?: () => void }).unref?.();
}

process.once("exit", () => {
	clearParentWatchdog();
	killSharedUnoSidecarSync();
	stopWordPreviews();
	ownerLease.releaseSync();
});
process.on("SIGTERM", gracefulShutdown);
process.on("SIGINT", gracefulShutdown);

await app.listen();
