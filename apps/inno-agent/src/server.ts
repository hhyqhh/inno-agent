// Register source-map-support so that compiled JS stack traces and
// pino-caller call sites map back to the original TS source locations.
import "source-map-support/register.js";

import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { readConfiguredServerHost } from "./config.js";
import { stopWordPreviews } from "./office/word-preview.js";
import { applyRuntimeEnvironment, isEagerBootEnabled, parseRuntimeArgs, resolveRuntimePaths, resolveServerHost } from "./runtime.js";
import { createServerApp } from "./server-app.js";
import { installFetchLogger } from "./utils/fetch-logger.js";
import { createGracefulShutdownHandler, installProcessFallbacks } from "./utils/process-fallback.js";

// bodyTimeout: 15 min safety net for LLM provider requests.
// headersTimeout: keep undici's 300s default so a hung provider cannot stall forever.
setGlobalDispatcher(new EnvHttpProxyAgent({ bodyTimeout: 900_000, headersTimeout: 300_000 }));
installFetchLogger();

const parsed = parseRuntimeArgs(process.argv.slice(2));
const paths = resolveRuntimePaths(parsed.options);
// Defer LibreOffice PATH scanning until after the HTTP server is listening so
// cold startup is not blocked by walking every directory in PATH.
await applyRuntimeEnvironment(paths);

// Port and host are resolved before lazy bootstrap (`--host > INNOAGENT_BASE_HOST > server.host > 127.0.0.1`).
const port = parsed.options.port
	?? (process.env.INNOAGENT_BASE_PORT ? Number.parseInt(process.env.INNOAGENT_BASE_PORT, 10) : undefined)
	?? 3000;
const host = resolveServerHost(
	parsed.options,
	parsed.options.host || process.env.INNOAGENT_BASE_HOST?.trim() ? undefined : readConfiguredServerHost(paths.configPath),
);
const apiToken = process.env.INNOAGENT_BASE_API_TOKEN?.trim() || undefined;
const eagerBoot = isEagerBootEnabled(parsed.options);

const app = createServerApp({
	paths,
	host,
	port,
	sandbox: parsed.options.sandbox,
	eagerBoot,
	apiToken,
});

installProcessFallbacks({
	onFatal: () => {
		try { app.server.close(); } catch { /* best effort */ }
		try { app.wss.close(); } catch { /* best effort */ }
	},
});

// Layered shutdown time budgets (Desktop: 1.5s + 2.2s = 3.7s < Electron 4.5s;
// Non-desktop/Docker: 4.0s + 3.5s = 7.5s < 10s). Inner worker shutdown grace
// (1.2s / 2.0s) stays strictly below exitDeadlineMs so workers are reaped and
// pending JSON writes finish before Master forces exit.
const isDesktopShutdown = process.env.INNOAGENT_BASE_DESKTOP === "1";
const serverCloseTimeoutMs = isDesktopShutdown ? 1_500 : 4_000;
const exitDeadlineMs = isDesktopShutdown ? 2_200 : 3_500;

const gracefulShutdown = createGracefulShutdownHandler({
	server: app.server,
	wss: app.wss,
	exitTimeoutMs: serverCloseTimeoutMs,
	cleanup: () => {
		app.cleanupSync();
	},
	exit: (code) => {
		const deadline = setTimeout(() => process.exit(code), exitDeadlineMs);
		deadline.unref();
		void app.cleanupAsync().finally(() => process.exit(code));
	},
});

process.once("exit", stopWordPreviews);
process.on("SIGTERM", gracefulShutdown);
process.on("SIGINT", gracefulShutdown);

await app.listen();
