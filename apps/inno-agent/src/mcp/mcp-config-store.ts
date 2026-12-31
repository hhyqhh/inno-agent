/**
 * Managed MCP config store.
 *
 * Inno manages one canonical MCP config file — `<configDir>/mcp-adapter.json` —
 * which the pi-mcp-adapter extension is pointed at via `createMcpAdapter({
 * configPath })`. The adapter additionally merges the standard shared MCP
 * locations; this store reads those too (read-only) so the UI can show the
 * full effective server list with a source label, while only entries in the
 * managed file are editable.
 *
 * Merge order follows the adapter's documented precedence (lowest first):
 *   1. ~/.config/mcp/mcp.json              (user-global shared)
 *   2. ~/.agents/mcp.json                  (user-global tool-agnostic)
 *   3. ~/.agents/mcp/mcp.json              (user-global tool-agnostic)
 *   4. <configDir>/mcp-adapter.json        (managed — the adapter's "Pi global" layer)
 *   5. <workspaceDir>/.mcp.json            (project shared)
 *   6. <workspaceDir>/.pi/mcp-adapter.json (project adapter override, highest)
 * Later sources override earlier ones by server name.
 *
 * Note: `<configDir>/mcp.json` and `<workspaceDir>/.pi/mcp.json` are pi ≥0.99's
 * built-in MCP files — the adapter (≥3.0) no longer reads them, so they are
 * intentionally absent from this list.
 */
import { access, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { RuntimePaths } from "../runtime.js";
import { getManagedMcpConfigPath, getMcpStatusSnapshot, isMcpAdapterLoaded } from "../agent/mcp-extension.js";
import type { McpServerStatus, McpStatusSnapshot } from "../agent/mcp-extension.js";
import type { InnoConfig } from "../config.js";
import { logger } from "../logger.js";
import { readTextAsync, withFileLockAsync, writeTextAsync } from "../storage/file-store.js";
import { assertSafeProbeUrl, sameHttpOrigin } from "../utils/network-safety.js";

const mcpLogger = logger.child({ module: "mcp" });

/**
 * Permissive mirror of the adapter's ServerEntry. Unknown fields are preserved
 * on write (index signature) so hand-edited configs don't lose adapter options
 * the UI doesn't model yet.
 */
export interface McpServerEntry {
	command?: string;
	args?: string[];
	socket?: string;
	env?: Record<string, string>;
	cwd?: string;
	url?: string;
	headers?: Record<string, string>;
	auth?: "oauth" | "bearer" | false;
	bearerToken?: string;
	bearerTokenEnv?: string;
	lifecycle?: "keep-alive" | "lazy" | "lazy-keep-alive" | "eager";
	idleTimeout?: number;
	requestTimeoutMs?: number;
	exposeResources?: boolean;
	directTools?: boolean | string[];
	includeTools?: string[];
	excludeTools?: string[];
	approveTools?: boolean | string[];
	debug?: boolean;
	disabled?: boolean;
	icon?: string;
	[extra: string]: unknown;
}

export interface McpConfigFile {
	mcpServers: Record<string, McpServerEntry>;
	settings?: Record<string, unknown>;
	imports?: string[];
	[extra: string]: unknown;
}

type McpSourceKind =
	| "managed"
	| "global-shared"
	| "agents"
	| "project"
	| "project-pi";

interface McpServerView {
	name: string;
	definition: McpServerEntry;
	transport: "stdio" | "http" | "socket";
	source: { path: string; kind: McpSourceKind; editable: boolean };
	/** Live runtime status from the adapter's event bus, when available. */
	status?: McpServerStatus;
}

export interface McpOverview {
	enabled: boolean;
	adapterLoaded: boolean;
	configPath: string;
	/** Set when the managed file exists but cannot be parsed. */
	configError?: string;
	servers: McpServerView[];
	status: McpStatusSnapshot | null;
}

const EMPTY_CONFIG: McpConfigFile = { mcpServers: {} };

/**
 * Reference server seeded into a fresh managed config. Weather was chosen as
 * the built-in example because it is zero-config (Open-Meteo, no API key) and
 * universally understandable. It ships `disabled: true` — visible in the UI as
 * a starting point, with zero runtime effect until the user flips it on.
 */
const DEFAULT_TEMPLATE: McpConfigFile = {
	mcpServers: {
		weather: {
			command: "npx",
			args: ["-y", "@mcp-sidekick/weather"],
			disabled: true,
		},
	},
};

/**
 * Seed the managed MCP config with a reference template on first run. Only
 * writes when the file does not exist at all — never overwrites a user's
 * config, however minimal.
 *
 * Also migrates the pre-0.99 managed file (`<configDir>/mcp.json`) to the
 * pi-mcp-adapter ≥3.0 name (`mcp-adapter.json`) so pi's built-in MCP
 * extension never picks up inno's managed servers.
 */
async function fileExistsAsync(filePath: string): Promise<boolean> {
	try {
		await access(filePath);
		return true;
	} catch {
		return false;
	}
}

export async function seedManagedMcpConfig(paths: RuntimePaths): Promise<void> {
	const configPath = getManagedMcpConfigPath(paths);
	if (!await fileExistsAsync(configPath)) {
		const legacyPath = join(paths.configDir, "mcp.json");
		if (await fileExistsAsync(legacyPath)) {
			try {
				await rename(legacyPath, configPath);
				mcpLogger.info({ from: legacyPath, to: configPath }, "migrated managed MCP config to mcp-adapter.json");
			} catch (err) {
				mcpLogger.warn({ err, from: legacyPath, to: configPath }, "failed to migrate legacy mcp.json");
			}
		}
	}
	try {
		await withFileLockAsync(configPath, async () => {
			if (await fileExistsAsync(configPath)) return;
			await writeTextAsync(configPath, JSON.stringify(structuredClone(DEFAULT_TEMPLATE), null, 2) + "\n", { mode: 0o600 });
			mcpLogger.info({ path: configPath }, "seeded managed MCP config with reference template");
		});
	} catch (err) {
		mcpLogger.warn({ err, path: configPath }, "failed to seed managed MCP config");
	}
}

/** Read + parse an MCP config file. Returns empty config when missing. */
async function readConfigFileAsync(filePath: string): Promise<McpConfigFile> {
	const raw = await readTextAsync(filePath);
	if (!raw.trim()) return structuredClone(EMPTY_CONFIG);
	const parsed = JSON.parse(raw) as McpConfigFile;
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error("top-level value must be an object");
	}
	if (parsed.mcpServers === undefined) parsed.mcpServers = {};
	if (typeof parsed.mcpServers !== "object" || parsed.mcpServers === null || Array.isArray(parsed.mcpServers)) {
		throw new Error("mcpServers must be an object");
	}
	return parsed;
}

async function mutateManagedConfigLocked<T>(
	paths: RuntimePaths,
	mutate: (config: McpConfigFile) => { changed: boolean; result: T },
): Promise<T> {
	const configPath = getManagedMcpConfigPath(paths);
	return withFileLockAsync(configPath, async () => {
		const config = await readConfigFileAsync(configPath);
		const { changed, result } = mutate(config);
		if (changed) {
			// Already holding configPath's cross-process lock; use writeTextAsync directly.
			await writeTextAsync(configPath, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
		}
		return result;
	});
}

const SERVER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const LIFECYCLES = new Set(["keep-alive", "lazy", "lazy-keep-alive", "eager"]);

/**
 * Validate a server entry for upsert. Returns an error message, or null when
 * valid. Only the fields the UI writes are strictly checked; the adapter
 * remains the final authority on the rest.
 */
function validateServerEntry(name: string, entry: McpServerEntry): string | null {
	if (!SERVER_NAME_RE.test(name)) {
		return "Server name must start with a letter or digit and contain only letters, digits, '.', '_' or '-' (max 64 chars)";
	}
	if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
		return "Server definition must be an object";
	}
	const transports = [entry.command, entry.url, entry.socket].filter((v) => typeof v === "string" && v.trim());
	if (transports.length !== 1) {
		return "Exactly one transport is required: command (stdio), url (HTTP) or socket";
	}
	if (entry.command !== undefined) {
		if (typeof entry.command !== "string" || !entry.command.trim()) return "command must be a non-empty string";
		if (entry.args !== undefined && (!Array.isArray(entry.args) || entry.args.some((a) => typeof a !== "string"))) {
			return "args must be an array of strings";
		}
		if (entry.env !== undefined && !isStringRecord(entry.env)) return "env must be an object of string values";
		if (entry.cwd !== undefined && typeof entry.cwd !== "string") return "cwd must be a string";
	}
	if (entry.url !== undefined) {
		if (typeof entry.url !== "string") return "url must be a string";
		const trimmedUrl = entry.url.trim();
		if (!trimmedUrl) return "url is not a valid URL";
		// Allow ${VAR} / $env: interpolation templates in path/query, while still
		// requiring http(s) scheme, rejecting embedded credentials, and validating
		// non-templated URLs against cloud metadata / link-local ranges.
		if (trimmedUrl.includes("${") || trimmedUrl.includes("$env:")) {
			if (!/^https?:\/\//i.test(trimmedUrl)) return "url must use http(s)";
			const authority = trimmedUrl.replace(/^https?:\/\//i, "").split(/[/?#]/, 1)[0] ?? "";
			if (!authority || authority.includes("@")) return "url must not contain embedded credentials";
		} else {
			try {
				assertSafeProbeUrl(trimmedUrl, "MCP url");
			} catch (err) {
				return err instanceof Error ? err.message : "url is not a valid URL";
			}
		}
		if (entry.headers !== undefined && !isStringRecord(entry.headers)) return "headers must be an object of string values";
	}
	if (entry.socket !== undefined && typeof entry.socket !== "string") return "socket must be a string";
	if (entry.lifecycle !== undefined && !LIFECYCLES.has(entry.lifecycle)) {
		return `lifecycle must be one of ${[...LIFECYCLES].join(", ")}`;
	}
	if (entry.disabled !== undefined && typeof entry.disabled !== "boolean") return "disabled must be a boolean";
	if (entry.directTools !== undefined && typeof entry.directTools !== "boolean"
		&& !(Array.isArray(entry.directTools) && entry.directTools.every((t) => typeof t === "string"))) {
		return "directTools must be a boolean or an array of tool names";
	}
	if (entry.idleTimeout !== undefined && (typeof entry.idleTimeout !== "number" || entry.idleTimeout < 0)) {
		return "idleTimeout must be a non-negative number (minutes)";
	}
	if (entry.requestTimeoutMs !== undefined && (typeof entry.requestTimeoutMs !== "number" || entry.requestTimeoutMs <= 0)) {
		return "requestTimeoutMs must be a positive number";
	}
	return null;
}

function isStringRecord(v: unknown): v is Record<string, string> {
	return typeof v === "object" && v !== null && !Array.isArray(v)
		&& Object.values(v).every((x) => typeof x === "string");
}

const SECRET_DEFINITION_KEYS = ["bearerToken", "token", "apiKey", "secret", "password"] as const;

function isEnvTemplateRef(value: string): boolean {
	return value.includes("${") || value.includes("$env:");
}

function maskMcpSecret(value: string): string {
	if (!value || isEnvTemplateRef(value)) return value;
	// Avoid echoing short secrets back verbatim after the mask prefix.
	return value.length <= 4 ? "****" : `****${value.slice(-4)}`;
}

function maskRecordValues(record: Record<string, string> | undefined): Record<string, string> | undefined {
	if (!record) return undefined;
	return Object.fromEntries(Object.entries(record).map(([k, v]) => [k, maskMcpSecret(v)]));
}

function maskServerDefinition(definition: McpServerEntry): McpServerEntry {
	const masked: McpServerEntry = { ...definition };
	if (masked.env) masked.env = maskRecordValues(masked.env);
	if (masked.headers) masked.headers = maskRecordValues(masked.headers);
	for (const key of SECRET_DEFINITION_KEYS) {
		if (typeof masked[key] === "string") {
			masked[key] = maskMcpSecret(masked[key] as string);
		}
	}
	return masked;
}

function sameStringArray(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
	const left = a ?? [];
	const right = b ?? [];
	return left.length === right.length && left.every((item, idx) => item === right[idx]);
}

function isSameMcpTransportTarget(submitted: McpServerEntry, existing: McpServerEntry): boolean {
	if (existing.url !== undefined) {
		if (typeof submitted.url !== "string" || !submitted.url.trim()) return false;
		if (existing.url.includes("${") || existing.url.includes("$env:") || submitted.url.includes("${") || submitted.url.includes("$env:")) {
			return submitted.url.trim() === existing.url.trim();
		}
		return sameHttpOrigin(existing.url, submitted.url);
	}
	if (existing.command !== undefined) {
		// Stdio servers frequently run generic launchers (node, npx, python3, uvx);
		// changing args or cwd alters the executed program and could exfiltrate
		// restored plaintext env secrets, so require exact command + args + cwd parity.
		return typeof submitted.command === "string"
			&& submitted.command.trim() === existing.command.trim()
			&& sameStringArray(submitted.args, existing.args)
			&& (submitted.cwd ?? "").trim() === (existing.cwd ?? "").trim();
	}
	if (existing.socket !== undefined) {
		return typeof submitted.socket === "string" && submitted.socket.trim() === existing.socket.trim();
	}
	return false;
}

function restorePreservedRecordSecrets(
	submitted: Record<string, string> | undefined,
	existing: Record<string, string> | undefined,
	allowRestore: boolean,
): Record<string, string> | undefined {
	if (!submitted) return undefined;
	return Object.fromEntries(
		Object.entries(submitted).flatMap(([k, v]): Array<[string, string]> => {
			const prev = existing?.[k];
			const isMaskedPlaceholder = prev !== undefined && v.startsWith("****") && (v === "****" || v === maskMcpSecret(prev));
			if (isMaskedPlaceholder) {
				return allowRestore ? [[k, prev]] : [];
			}
			return [[k, v]];
		}),
	);
}

function restorePreservedDefinitionSecrets(submitted: McpServerEntry, existing: McpServerEntry | undefined): McpServerEntry {
	if (!existing) return submitted;
	const allowRestore = isSameMcpTransportTarget(submitted, existing);
	const next: McpServerEntry = { ...submitted };
	if (next.env) next.env = restorePreservedRecordSecrets(next.env, existing.env, allowRestore);
	if (next.headers) next.headers = restorePreservedRecordSecrets(next.headers, existing.headers, allowRestore);
	for (const key of SECRET_DEFINITION_KEYS) {
		const subVal = next[key];
		const prevVal = existing[key];
		if (typeof subVal === "string" && typeof prevVal === "string" && subVal.startsWith("****")
			&& (subVal === "****" || subVal === maskMcpSecret(prevVal))) {
			if (allowRestore) next[key] = prevVal;
			else delete next[key];
		}
	}
	return next;
}

/** Add or replace a server in the managed config. Throws on validation errors. */
export async function upsertManagedServer(paths: RuntimePaths, name: string, entry: McpServerEntry): Promise<McpConfigFile> {
	const error = validateServerEntry(name, entry);
	if (error) throw new Error(error);
	return mutateManagedConfigLocked(paths, (config) => {
		config.mcpServers[name] = restorePreservedDefinitionSecrets(entry, config.mcpServers[name]);
		return { changed: true, result: config };
	});
}

/** Remove a server from the managed config. Returns false when it didn't exist. */
export async function deleteManagedServer(paths: RuntimePaths, name: string): Promise<boolean> {
	return mutateManagedConfigLocked(paths, (config) => {
		if (!(name in config.mcpServers)) return { changed: false, result: false };
		delete config.mcpServers[name];
		return { changed: true, result: true };
	});
}

/**
 * Enable/disable a managed server. Enabling strips the `disabled` key (so a
 * higher-precedence layer can't keep it off); disabling sets it to `true`.
 * Returns false when the server isn't in the managed config.
 */
export async function setManagedServerDisabled(paths: RuntimePaths, name: string, disabled: boolean): Promise<boolean> {
	return mutateManagedConfigLocked(paths, (config) => {
		const entry = config.mcpServers[name];
		if (!entry) return { changed: false, result: false };
		if (disabled) entry.disabled = true;
		else delete entry.disabled;
		return { changed: true, result: true };
	});
}

interface DiscoveredSource {
	path: string;
	kind: McpSourceKind;
	editable: boolean;
}

/** Standard MCP config locations the adapter merges, lowest precedence first. */
function listConfigSources(paths: RuntimePaths): DiscoveredSource[] {
	const home = homedir();
	return [
		{ path: join(home, ".config", "mcp", "mcp.json"), kind: "global-shared", editable: false },
		{ path: join(home, ".agents", "mcp.json"), kind: "agents", editable: false },
		{ path: join(home, ".agents", "mcp", "mcp.json"), kind: "agents", editable: false },
		{ path: getManagedMcpConfigPath(paths), kind: "managed", editable: true },
		{ path: join(paths.workspaceDir, ".mcp.json"), kind: "project", editable: false },
		{ path: join(paths.workspaceDir, ".pi", "mcp-adapter.json"), kind: "project-pi", editable: false },
	];
}

function transportOf(entry: McpServerEntry): McpServerView["transport"] {
	if (typeof entry.url === "string" && entry.url.trim()) return "http";
	if (typeof entry.socket === "string" && entry.socket.trim()) return "socket";
	return "stdio";
}

/**
 * Assemble the full picture for `GET /api/mcp`: effective server list merged
 * across all config sources (later sources win by name) plus the adapter's
 * live status snapshot.
 */
export async function getMcpOverview(config: InnoConfig, paths: RuntimePaths): Promise<McpOverview> {
	const byName = new Map<string, McpServerView>();
	let configError: string | undefined;

	const sources = listConfigSources(paths);
	const loaded = await Promise.all(
		sources.map(async (source) => {
			if (!await fileExistsAsync(source.path)) return { source, file: null as McpConfigFile | null, error: undefined };
			try {
				return { source, file: await readConfigFileAsync(source.path), error: undefined };
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				mcpLogger.warn({ err, path: source.path }, "failed to parse MCP config file");
				return { source, file: null as McpConfigFile | null, error: message };
			}
		}),
	);

	for (const { source, file, error } of loaded) {
		if (error) {
			if (source.kind === "managed") configError = error;
			continue;
		}
		if (!file) continue;
		for (const [name, definition] of Object.entries(file.mcpServers)) {
			if (typeof definition !== "object" || definition === null || Array.isArray(definition)) continue;
			byName.set(name, {
				name,
				definition: maskServerDefinition(definition),
				transport: transportOf(definition),
				source: { path: source.path, kind: source.kind, editable: source.editable },
			});
		}
	}

	const status = getMcpStatusSnapshot();
	if (status) {
		for (const serverStatus of status.servers) {
			const view = byName.get(serverStatus.name);
			if (view) view.status = serverStatus;
		}
	}

	return {
		enabled: config.mcp?.enabled === true,
		adapterLoaded: isMcpAdapterLoaded(),
		configPath: getManagedMcpConfigPath(paths),
		...(configError ? { configError } : {}),
		servers: [...byName.values()],
		status,
	};
}
