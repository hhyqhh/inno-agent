import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface RuntimePaths {
	codeDir: string;
	configDir: string;
	configPath: string;
	dataDir: string;
	learnerDataDir: string;
	sessionDir: string;
	jobsDir: string;
	l2DataDir: string;
	l3DataDir: string;
	skillsDir: string;
	presetCacheDir: string;
	workspaceDir: string;
	webDistDir: string;
}

export const DEFAULT_SERVER_HOST = "127.0.0.1";

export interface RuntimeCliOptions {
	config?: string;
	configDir?: string;
	dataDir?: string;
	eager?: boolean;
	home?: string;
	host?: string;
	port?: number;
	sandbox?: boolean;
	skillsDir?: string;
	workspaceDir?: string;
}

export interface ParsedRuntimeArgs {
	options: RuntimeCliOptions;
	rest: string[];
}

const SOURCE_DIR = dirname(fileURLToPath(import.meta.url));

function packageRootFromCompiledSource(): string {
	return resolve(SOURCE_DIR, "..");
}

function invocationCwd(): string {
	return process.env.INIT_CWD && process.env.INIT_CWD.trim()
		? process.env.INIT_CWD
		: process.cwd();
}

function resolvePath(value: string | undefined, fallback: string): string {
	const raw = value && value.trim() ? value.trim() : fallback;
	return isAbsolute(raw) ? raw : resolve(invocationCwd(), raw);
}

function envPath(name: string): string | undefined {
	const value = process.env[name];
	return value && value.trim() ? value : undefined;
}

function parsePort(value: string | undefined): number | undefined {
	if (!value) return undefined;
	const port = Number.parseInt(value, 10);
	return Number.isFinite(port) && port > 0 ? port : undefined;
}

export function parseRuntimeArgs(args: string[]): ParsedRuntimeArgs {
	const options: RuntimeCliOptions = {};
	const rest: string[] = [];

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		const readValue = (name: string): string => {
			const inline = arg.startsWith(`${name}=`) ? arg.slice(name.length + 1) : undefined;
			if (inline !== undefined) return inline;
			const value = args[++i];
			if (!value) throw new Error(`Missing value for ${name}`);
			return value;
		};

		if (arg === "--config" || arg.startsWith("--config=")) {
			options.config = readValue("--config");
		} else if (arg === "--config-dir" || arg.startsWith("--config-dir=")) {
			options.configDir = readValue("--config-dir");
		} else if (arg === "--data" || arg === "--data-dir" || arg.startsWith("--data=") || arg.startsWith("--data-dir=")) {
			options.dataDir = readValue(arg.startsWith("--data-dir") ? "--data-dir" : "--data");
		} else if (arg === "--home" || arg.startsWith("--home=")) {
			options.home = readValue("--home");
		} else if (arg === "--skills" || arg === "--skills-dir" || arg.startsWith("--skills=") || arg.startsWith("--skills-dir=")) {
			options.skillsDir = readValue(arg.startsWith("--skills-dir") ? "--skills-dir" : "--skills");
		} else if (arg === "--workspace" || arg === "--workspace-dir" || arg.startsWith("--workspace=") || arg.startsWith("--workspace-dir=")) {
			options.workspaceDir = readValue(arg.startsWith("--workspace-dir") ? "--workspace-dir" : "--workspace");
		} else if (arg === "--host" || arg.startsWith("--host=")) {
			const host = readValue("--host").trim();
			if (!host) throw new Error(`Invalid host: ${arg}`);
			options.host = host;
		} else if (arg === "--port" || arg.startsWith("--port=")) {
			const port = parsePort(readValue("--port"));
			if (!port) throw new Error(`Invalid port: ${arg}`);
			options.port = port;
		} else if (arg === "--sandbox") {
			options.sandbox = true;
		} else if (arg === "--no-sandbox") {
			options.sandbox = false;
		} else if (arg === "--eager") {
			options.eager = true;
		} else if (arg === "--no-eager") {
			options.eager = false;
		} else {
			rest.push(arg);
		}
	}

	return { options, rest };
}

/**
 * Resolve the HTTP bind address with precedence:
 * `--host` CLI flag > `INNO_HOST` env var > `server.host` in `config.json` > `127.0.0.1`.
 */
export function resolveServerHost(
	options?: Pick<RuntimeCliOptions, "host">,
	configHost?: string,
	env: NodeJS.ProcessEnv = process.env,
): string {
	const cliHost = options?.host?.trim();
	if (cliHost) return cliHost;
	const envHost = env.INNO_HOST?.trim();
	if (envHost) return envHost;
	const fileHost = configHost?.trim();
	if (fileHost) return fileHost;
	return DEFAULT_SERVER_HOST;
}

/**
 * Resolve whether the HTTP server should bootstrap stores, channels, and the
 * cron scheduler immediately on listen rather than lazily on the first `/api/*`
 * request. CLI flags (`--eager` / `--no-eager`) override `INNO_EAGER_BOOT`.
 */
export function isEagerBootEnabled(
	options?: Pick<RuntimeCliOptions, "eager">,
	env: NodeJS.ProcessEnv = process.env,
): boolean {
	if (typeof options?.eager === "boolean") return options.eager;
	const raw = env.INNO_EAGER_BOOT?.trim().toLowerCase();
	return raw === "1" || raw === "true";
}

/**
 * Explicit opt-in escape hatch allowing non-loopback listens without
 * `INNO_API_TOKEN` (for example Docker containers mapped only to host loopback
 * behind an authenticated reverse proxy).
 */
export function isUnauthenticatedNonLoopbackAllowed(
	env: NodeJS.ProcessEnv = process.env,
): boolean {
	const raw = env.INNO_ALLOW_UNAUTHENTICATED_NON_LOOPBACK?.trim().toLowerCase();
	return raw === "1" || raw === "true";
}

export function resolveRuntimePaths(options: RuntimeCliOptions = {}): RuntimePaths {
	const codeDir = packageRootFromCompiledSource();
	const cwd = invocationCwd();
	const legacyConfigPath = join(cwd, ".inno", "config.json");
	const legacyDataDir = join(cwd, "data");
	const legacySkillsDir = join(cwd, ".inno", "skills");
	const defaultHome = existsSync(legacyConfigPath)
		? cwd
		: join(homedir(), ".inno-agent");

	const home = resolvePath(options.home ?? envPath("INNO_HOME"), defaultHome);
	const configDir = resolvePath(options.configDir ?? envPath("INNO_CONFIG_DIR"), existsSync(legacyConfigPath) ? join(cwd, ".inno") : join(home, "config"));
	const configPath = resolvePath(options.config ?? envPath("INNO_CONFIG_FILE"), join(configDir, "config.json"));
	const dataDir = resolvePath(options.dataDir ?? envPath("INNO_DATA_DIR"), existsSync(legacyDataDir) ? legacyDataDir : join(home, "data"));
	const skillsDir = resolvePath(options.skillsDir ?? envPath("INNO_SKILLS_DIR"), existsSync(legacySkillsDir) ? legacySkillsDir : join(home, "skills"));
	const workspaceDir = resolvePath(options.workspaceDir ?? envPath("INNO_WORKSPACE_DIR"), cwd);

	return {
		codeDir,
		configDir,
		configPath,
		dataDir,
		learnerDataDir: join(dataDir, "learner"),
		sessionDir: join(dataDir, "sessions"),
		jobsDir: join(dataDir, "jobs"),
		l2DataDir: join(dataDir, "l2"),
		l3DataDir: join(dataDir, "l3"),
		skillsDir,
		presetCacheDir: join(dataDir, "preset-cache"),
		workspaceDir,
		webDistDir: join(codeDir, "web", "dist"),
	};
}

export interface ApplyRuntimeEnvironmentOptions {
	/**
	 * Optional async startup hook (e.g. prepending LibreOffice to PATH) injected
	 * by entrypoints so `runtime.ts` stays free of reverse edges into `office/`.
	 */
	prepareEnvironment?: () => Promise<unknown>;
}

export async function applyRuntimeEnvironment(
	paths: RuntimePaths,
	options?: ApplyRuntimeEnvironmentOptions,
): Promise<void> {
	process.env.INNO_CONFIG_DIR = paths.configDir;
	process.env.INNO_CONFIG_FILE = paths.configPath;
	process.env.INNO_DATA_DIR = paths.dataDir;
	process.env.INNO_SKILLS_DIR = paths.skillsDir;
	process.env.INNO_WORKSPACE_DIR = paths.workspaceDir;
	process.env.PI_CODING_AGENT_SESSION_DIR = paths.sessionDir;
	// Redirect PI agent dir so pi-sandbox reads sandbox.json from configDir
	process.env.PI_CODING_AGENT_DIR = paths.configDir;
	// Await the injected environment hook before any consumer snapshots PATH.
	if (options?.prepareEnvironment) {
		await options.prepareEnvironment().catch(() => undefined);
	}
}
