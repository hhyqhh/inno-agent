/**
 * Managed default for @gotgenes/pi-permission-system's config file.
 *
 * The plugin reads its global config from
 * `$PI_CODING_AGENT_DIR/extensions/pi-permission-system/config.json`, which
 * runtime.ts points at inno's configDir. Project-level overrides live at
 * `<workspace>/.pi/extensions/pi-permission-system/config.json` (the plugin
 * merges global → project, most-restrictive-wins).
 *
 * The integration policy encoded here:
 *
 * 1. `"*": "allow"` fallback. Inno is a learning agent whose own seven tool
 *    groups (learner/L2/L3/scheduler/practice/document/OCR) are the product,
 *    not a threat; the plugin's least-privilege default (`ask` on everything)
 *    would bury a learner under approval cards. Restrictions are carved out
 *    explicitly below.
 * 2. `bash` is the one surface that asks by default, with a read-only allow
 *    list (inspection commands) and a hard-deny list (destructive/privilege
 *    escalation). Web approvals are answered by the `inno-web` authorizer
 *    link (see permission-bridge.ts), which the chain only activates because
 *    it is named in `authorizerChain`.
 * 3. `path` is allow-with-sensitive-denies, and `external_directory` is fully
 *    allowed. Both surfaces are on the plugin's bounded-delegation exclusion
 *    list: a chain link's `allow` there is downgraded to `defer`, so in a
 *    headless server session an `ask` on them could never be approved from
 *    the web UI (it would fall through to the headless terminal deny). Asking
 *    would produce cards that cannot be meaningfully approved, so the managed
 *    default never generates asks on those surfaces. OS-level confinement
 *    remains pi-sandbox's job; inno's workspace-path-guard bounds the agent's
 *    own file tools.
 * 4. Computer-use side effects ask. pi-computer-use (desktop app only) splits
 *    into passive observation tools (find_roots / observe_ui / search_ui /
 *    expand_ui / inspect_ui / read_text / wait_for — inherit the `"*" allow`)
 *    and side-effect tools (`act_ui`, `launch_browser`, `navigate_browser`,
 *    `evaluate_browser`) which are `ask` here, so every click / keystroke /
 *    navigation / in-page JS evaluation gets an approval card. Existing
 *    installs keep their current file (ensurePermissionSystemConfigAsync never
 *    overwrites); the rules land on first run or the next mode switch.
 * 5. `codemode` stays off by default (`plugins.codemode.enabled`). When opted
 *    in, Inno's `codemode-guard.ts` enforces a fail-closed read-only allowlist
 *    by default (`plugins.codemode.readOnly !== false`), so read-only scripts
 *    need no extra `ask` prompt here. If a user explicitly opts into
 *    `readOnly: false`, nested `bash`, `path`, and computer-use calls still run
 *    through `ctx.executeTool()` and remain governed by this policy's ask/deny
 *    rules.
 *
 * Managed templates are reconciled on boot. User edits are preserved
 * except by an explicit mode switch from the settings UI
 * (writePermissionPolicyConfigAsync), which regenerates the file from the
 * template for the chosen PermissionPolicyMode.
 */

import { existsSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PermissionPolicyMode } from "../config.js";
import { logger } from "../logger.js";
import { InvalidJsonError, getFileRevisionAsync, readJsonStrictAsync, readTextAsync, withFileLockAsync, writeJsonAsync, writeTextAsync } from "../storage/file-store.js";

/**
 * Resolve a file inside an installed package to an absolute path, walking up
 * from the given module so it works from both `src/` (tsx) and compiled
 * `dist/`. Needed for packages whose exports map blocks the subpath we must
 * load through jiti (jiti enforces exports for package specifiers; absolute
 * file paths bypass that).
 */
export function resolvePluginFile(fromModuleUrl: string, packageName: string, entryRelPath: string): string {
	let dir = dirname(fileURLToPath(fromModuleUrl));
	for (;;) {
		const candidate = join(dir, "node_modules", packageName, entryRelPath);
		if (existsSync(candidate)) return candidate;
		const parent = dirname(dir);
		if (parent === dir) throw new Error(`Cannot resolve ${packageName}/${entryRelPath} from ${fromModuleUrl}`);
		dir = parent;
	}
}

export const PERMISSION_SYSTEM_CONFIG_RELATIVE_PATH = join(
	"extensions",
	"pi-permission-system",
	"config.json",
);

/** Name of the authorizer chain link registered by inno-extension.ts. Must
 *  match the `authorizerChain` entry in the managed default below. */
export const INNO_WEB_AUTHORIZER_NAME = "inno-web";

const GIT_METADATA_DENY = {
	action: "deny",
	reason: "Git metadata can execute repository-controlled commands; ask the learner to edit it directly.",
} as const;
export const GIT_METADATA_PATTERNS = ["**/.git", "**/.git/**", "**/.gitmodules", "**/.gitattributes"] as const;

function buildGitMetadataDenies(): Record<(typeof GIT_METADATA_PATTERNS)[number], typeof GIT_METADATA_DENY> {
	return {
		"**/.git": GIT_METADATA_DENY,
		"**/.git/**": GIT_METADATA_DENY,
		"**/.gitmodules": GIT_METADATA_DENY,
		"**/.gitattributes": GIT_METADATA_DENY,
	};
}

/** Marker written next to the policy file once the Git hardening migration
 *  has run, so a later deliberate user edit is not reverted on every boot. */
const GIT_HARDENING_MARKER = ".inno-git-hardening-v1";
/** Marker written once secret-bearing runtime config path denies are migrated. */
const SECRET_PATHS_HARDENING_MARKER = ".inno-secret-paths-hardening-v2";

const SECRET_CONFIG_PATH_DENIES = {
	"**/web-search.json": { action: "deny", reason: "web-search.json contains search provider API keys." },
	"**/pi-literature-review/config.json": { action: "deny", reason: "pi-literature-review config.json contains API keys." },
	"**/models.json": { action: "deny", reason: "models.json may contain model provider API keys." },
} as const;

const MANAGED_DEFAULT = {
	authorizerChain: [INNO_WEB_AUTHORIZER_NAME],
	permission: {
		"*": "allow",
		bash: {
			"*": "ask",
			// Read-only inspection: auto-allow.
			ls: "allow",
			"ls *": "allow",
			pwd: "allow",
			"cat *": "allow",
			"head *": "allow",
			"tail *": "allow",
			"echo *": "allow",
			"which *": "allow",
			"file *": "allow",
			"wc *": "allow",
			"df *": "allow",
			"du *": "allow",
			"date": "allow",
			"uname *": "allow",
			// Git inspection is NOT read-only: repository config can execute
			// commands through fsmonitor, external diff drivers and hooks.
			// Every git invocation therefore falls through to the bash wildcard.
			// Destructive / privilege escalation: hard deny (no card).
			"sudo *": "deny",
			"rm -rf /": { action: "deny", reason: "Refusing to delete the filesystem root." },
			"rm -rf ~": { action: "deny", reason: "Refusing to delete the home directory." },
			"rm -rf ~/*": { action: "deny", reason: "Refusing to delete the home directory." },
			"mkfs *": "deny",
			"dd *": "deny",
			"shutdown *": "deny",
			"reboot *": "deny",
		},
		path: {
			"*": "allow",
			"*.env": { action: "deny", reason: ".env files may contain credentials; ask the learner to handle them directly." },
			"*.env.*": { action: "deny", reason: ".env files may contain credentials; ask the learner to handle them directly." },
			// Protect Inno Agent's own secret-bearing runtime configuration files
			// (LLM API keys, channel appSecrets, MCP tokens) from unprompted reads.
			"**/config/config.json": { action: "deny", reason: "Inno Agent config.json contains API keys and channel secrets." },
			"**/.inno-agent/config/*": { action: "deny", reason: "Inno Agent runtime config files contain secrets." },
			"**/mcp-adapter.json": { action: "deny", reason: "MCP configuration may contain server credentials and tokens." },
			"**/auth.json": { action: "deny", reason: "auth.json contains authentication tokens." },
			...SECRET_CONFIG_PATH_DENIES,
			// Host credential and shell history files (aligned with minimax-code fs-permission.ts).
			"~/.ssh/*": "deny",
			"~/.aws/*": "deny",
			"~/.kube/*": "deny",
			"~/.docker/*": "deny",
			"~/.gnupg/*": "deny",
			"~/.netrc": "deny",
			"~/.git-credentials": "deny",
			"~/.pgpass": "deny",
			"~/.pypirc": "deny",
			"~/.bash_history": "deny",
			"~/.zsh_history": "deny",
			"*.pem": "deny",
			"*.key": "deny",
		},
		// Git metadata is write-protected in every mode (deny survives auto and
		// yolo). `path_write` rather than `path`: reading .git stays possible,
		// and the plugin gives an explicit directional entry the final say over
		// any bare `path` allow. `edit` and bash path tokens consult both
		// directions most-restrictive, so they are covered too.
		path_write: buildGitMetadataDenies(),
		// Computer use (pi-computer-use, desktop app only): passively reading
		// the screen inherits the "*" allow; acting on it does not. Every
		// click, keystroke, drag, browser launch/navigation, or in-page JS
		// evaluation gets an approval card.
		act_ui: "ask",
		launch_browser: "ask",
		navigate_browser: "ask",
		evaluate_browser: "ask",
		// See module docstring §3: asks on this surface can never be approved
		// by a chain link (bounded-delegation downgrade), so the managed default
		// does not generate them.
		external_directory: "allow",
	},
};

export type ManagedPermissionPolicy = typeof MANAGED_DEFAULT;

/**
 * Build the managed policy for a mode.
 * - "default": asks on unlisted bash commands and computer-use side effects.
 * - "auto": flips bash's wildcard to allow (the read-only allowlist becomes
 *   redundant but harmless; the deny entries still win over "*") while keeping
 *   computer-use side effects on ask.
 * - "yolo": flips every managed ask surface (bash wildcard + computer-use side
 *   effects) to allow. `@gotgenes/pi-permission-system` retired the file-level
 *   `yoloMode` key, so we express full access explicitly in policy rules (and
 *   the `inno-web` authorizer auto-allows any synthetic asks in yolo mode).
 * All modes share the same hard-deny floor.
 */
export function buildPermissionPolicy(mode: PermissionPolicyMode): ManagedPermissionPolicy {
	if (mode === "auto") {
		return {
			...MANAGED_DEFAULT,
			permission: {
				...MANAGED_DEFAULT.permission,
				bash: { ...MANAGED_DEFAULT.permission.bash, "*": "allow" },
			},
		};
	}
	if (mode === "yolo") {
		return {
			...MANAGED_DEFAULT,
			permission: {
				...MANAGED_DEFAULT.permission,
				bash: { ...MANAGED_DEFAULT.permission.bash, "*": "allow" },
				act_ui: "allow",
				launch_browser: "allow",
				navigate_browser: "allow",
				evaluate_browser: "allow",
			},
		};
	}
	return MANAGED_DEFAULT;
}

/** The settings UI explicitly replaces custom rules. Preserve their exact bytes until config commits. */
export async function writePermissionPolicyConfigAsync(configDir: string, mode: PermissionPolicyMode): Promise<() => Promise<void>> {
	const path = join(configDir, PERMISSION_SYSTEM_CONFIG_RELATIVE_PATH);
	const prior = await readTextAsync(path);
	await writeJsonAsync(path, buildPermissionPolicy(mode));
	return () => prior
		? withFileLockAsync(path, () => writeTextAsync(path, prior))
		: writeJsonAsync(path, MANAGED_DEFAULT);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function ruleAction(value: unknown): unknown {
	return isRecord(value) ? value.action : value;
}

/**
 * One-time security migration for policy files written by releases <= 0.8.1.
 * Those shipped `git status` / `git diff *` / `git log *` / `git show *` as
 * auto-allowed "read-only" commands and left Git metadata writable, which
 * together let a prompt-injected agent run arbitrary commands without an
 * approval card (repository config executes on `git status` / `git diff`).
 *
 * Removes every auto-allowed `git ...` bash rule and adds the Git metadata
 * write denies; everything else in the file is preserved. Returns true when
 * the policy object was changed.
 */
function hardenPermissionPolicyAgainstGitExecution(policy: Record<string, unknown>): boolean {
	let changed = false;
	if (!isRecord(policy.permission)) {
		policy.permission = {};
		changed = true;
	}
	const permission = policy.permission as Record<string, unknown>;

	if (isRecord(permission.bash)) {
		for (const [pattern, value] of Object.entries(permission.bash)) {
			if (/^git(?:\s|$)/.test(pattern.trim()) && ruleAction(value) === "allow") {
				delete permission.bash[pattern];
				changed = true;
			}
		}
	}

	// A scalar `path_write` (e.g. "allow") becomes its catch-all entry.
	const existing = permission.path_write;
	const pathWrite: Record<string, unknown> = isRecord(existing)
		? existing
		: typeof existing === "string"
			? { "*": existing }
			: {};
	if (pathWrite !== existing) changed = true;
	for (const pattern of GIT_METADATA_PATTERNS) {
		if (ruleAction(pathWrite[pattern]) !== "deny") {
			pathWrite[pattern] = GIT_METADATA_DENY;
			changed = true;
		}
	}
	permission.path_write = pathWrite;
	return changed;
}

function hardenPermissionPolicyAgainstSecretConfigReads(policy: Record<string, unknown>): boolean {
	let changed = false;
	if (!isRecord(policy.permission)) {
		policy.permission = {};
		changed = true;
	}
	const permission = policy.permission as Record<string, unknown>;
	const existing = permission.path;
	const pathRules: Record<string, unknown> = isRecord(existing)
		? existing
		: typeof existing === "string"
			? { "*": existing }
			: {};
	if (pathRules !== existing) changed = true;
	for (const [pattern, rule] of Object.entries(SECRET_CONFIG_PATH_DENIES)) {
		if (ruleAction(pathRules[pattern]) !== "deny") {
			pathRules[pattern] = rule;
			changed = true;
		}
	}
	permission.path = pathRules;
	return changed;
}

function managedMode(policy: unknown): PermissionPolicyMode | undefined {
	return (["default", "auto", "yolo"] as const).find((mode) => isDeepStrictEqual(policy, buildPermissionPolicy(mode)));
}

/** A worker may start between the policy and primary config commits. Reject a mixed snapshot. */
export async function assertManagedPermissionModeAsync(configDir: string, mode: PermissionPolicyMode): Promise<void> {
	const path = join(configDir, PERMISSION_SYSTEM_CONFIG_RELATIVE_PATH);
	const policy = await readJsonStrictAsync<unknown>(path, undefined);
	if (!isRecord(policy)) throw new Error("Permission policy missing or invalid");
	const actual = managedMode(policy);
	if (actual && actual !== mode) throw new Error("Permission policy and runtime mode differ");
}

/** Reconcile interrupted mode changes only for exact managed templates. Preserve custom rules. */
export async function ensurePermissionSystemConfigAsync(configDir: string, mode?: PermissionPolicyMode): Promise<void> {
	const path = join(configDir, PERMISSION_SYSTEM_CONFIG_RELATIVE_PATH);
	const dir = dirname(path);
	const gitMarker = join(dir, GIT_HARDENING_MARKER);
	const secretMarker = join(dir, SECRET_PATHS_HARDENING_MARKER);
	let policy: unknown;
	try {
		policy = await readJsonStrictAsync<unknown>(path, undefined);
	} catch (err) {
		// Hand-edited JSONC and corrupt files must survive for recovery. The Worker
		// independently refuses unreadable policy before registering any authorizer.
		logger.warn("Permission policy unreadable, leaving it untouched");
		if (err instanceof InvalidJsonError) return;
		throw err;
	}
	const actual = managedMode(policy);
	if (policy === undefined || (mode && actual && mode !== actual)) {
		await writeJsonAsync(path, buildPermissionPolicy(mode ?? "default"));
	} else if (!isRecord(policy)) {
		throw new Error("Invalid permission policy");
	}
	const [git, secret] = await Promise.all([getFileRevisionAsync(gitMarker), getFileRevisionAsync(secretMarker)]);
	if (git !== "missing" && secret !== "missing") return;
	if (!actual && isRecord(policy)) {
		const gitChanged = git === "missing" && hardenPermissionPolicyAgainstGitExecution(policy);
		const secretChanged = secret === "missing" && hardenPermissionPolicyAgainstSecretConfigReads(policy);
		if (gitChanged || secretChanged) await writeJsonAsync(path, policy);
	}
	if (git === "missing") await writeTextAsync(gitMarker, "");
	if (secret === "missing") await writeTextAsync(secretMarker, "");
}
