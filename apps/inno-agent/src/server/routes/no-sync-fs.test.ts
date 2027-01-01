import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROUTES_DIR = resolve(import.meta.dirname);
const SERVER_DIR = resolve(import.meta.dirname, "..");
const SRC_DIR = resolve(import.meta.dirname, "../..");

/**
 * Static regression guard enforcing AGENTS.md's request-path I/O rule:
 * HTTP route handlers and request-path helpers must not call blocking
 * synchronous filesystem or child-process APIs.
 */
const BANNED_SYNC_APIS = [
	"readFileSync",
	"writeFileSync",
	"appendFileSync",
	"copyFileSync",
	"rmSync",
	"unlinkSync",
	"renameSync",
	"mkdirSync",
	"readdirSync",
	"statSync",
	"lstatSync",
	"realpathSync",
	"existsSync",
	"safeJoinReal",
	"canonicalContainmentRoot",
	"spawnSync",
	"execFileSync",
	"execSync",
];

const BANNED_PATTERN = new RegExp(`\\b(${BANNED_SYNC_APIS.join("|")})\\s*\\(`, "g");

function stripComments(source: string): string {
	return source
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

describe("request-path sync I/O guard", () => {
	const routeFiles = readdirSync(ROUTES_DIR)
		.filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
		.map((name) => join(ROUTES_DIR, name));

	const checkedFiles = [
		...routeFiles,
		join(SERVER_DIR, "http-app.ts"),
		join(SERVER_DIR, "config-store.ts"),
		join(SERVER_DIR, "http-helpers.ts"),
		join(SERVER_DIR, "hono-helpers.ts"),
		join(SERVER_DIR, "sse.ts"),
		join(SERVER_DIR, "chat-turn-hooks.ts"),
		join(SERVER_DIR, "static-serve.ts"),
		join(SERVER_DIR, "skill-display-copy.ts"),
		join(SERVER_DIR, "skill-registry.ts"),
		join(SERVER_DIR, "workspace-switch.ts"),
		join(SERVER_DIR, "attachments.ts"),
		join(SERVER_DIR, "attachments-store.ts"),
		join(SERVER_DIR, "trace-store.ts"),
		join(SERVER_DIR, "session-metadata-store.ts"),
		join(SERVER_DIR, "sessions-helpers.ts"),
		join(SERVER_DIR, "archive-importer.ts"),
		join(SERVER_DIR, "btw-store.ts"),
		join(SERVER_DIR, "workspace-activity-store.ts"),
		join(SRC_DIR, "channels", "personal-dispatcher.ts"),
		join(SRC_DIR, "content-source", "bundle-source.ts"),
		join(SRC_DIR, "mcp", "mcp-config-store.ts"),
		join(SRC_DIR, "presets", "preset-store.ts"),
		join(SRC_DIR, "workspace", "workspace-registry.ts"),
		join(SRC_DIR, "workspace", "workspace-registry-helpers.ts"),
	];

	const BANNED_SYNC_CONFIG_HELPERS = [
		"loadConfig",
		"getConfigFileRevision",
		"writePermissionPolicyConfig",
		"getWebAccessSettingsView",
		"updateWebAccessSettings",
		"getSmartCompactSettingsView",
		"updateSmartCompactPreset",
	];
	const BANNED_SYNC_HELPER_PATTERN = new RegExp(`\\b(${BANNED_SYNC_CONFIG_HELPERS.join("|")})\\b`, "g");

	const BANNED_SYNC_ROUTE_STORE_CALLS = [
		"readJson",
		"writeJson",
		"getFileRevision",
		"readSessionArchiveMetadata",
		"readAttachmentsMetadata",
		"mergeSessionAttachments",
		"clearSessionAttachments",
		"readTraceMetadata",
		"mergeSessionTraces",
		"clearSessionTraces",
		"readBtwState",
		"writeBtwState",
		"clearSessionBtw",
		"recordAgentCommandIfPresent",
		"recordSessionAgentCommand",
		"clearSessionAgentCommands",
		"clearWorkspaceActivity",
		"getWorkspaceFileActivities",
		"loadedSkillsForTrace",
		"instantiatePreset",
		"ensureBootstrapped",
		"ensureChannelWorkspace",
		"ensurePresetWorkspace",
		"migrateUnboundSessions",
		"createWorkspace",
		"updateWorkspace",
		"deleteWorkspace",
		"listWorkspaces",
		"getWorkspace",
		"resolveWorkspaceDir",
		"getSessionWorkspaceId",
		"isSessionBound",
		"bindSession",
		"unbindSession",
		"touchWorkspace",
	];
	const BANNED_SYNC_ROUTE_CALL_PATTERN = new RegExp(`\\b(${BANNED_SYNC_ROUTE_STORE_CALLS.join("|")})\\s*\\(`, "g");

	it("forbids synchronous FS and child-process calls in all route handlers and request helpers", () => {
		const violations: string[] = [];
		for (const filePath of checkedFiles) {
			const cleaned = stripComments(readFileSync(filePath, "utf-8"));
			const matches = [...cleaned.matchAll(BANNED_PATTERN)].map((m) => m[1]);
			if (matches.length > 0) {
				violations.push(`${filePath}: ${[...new Set(matches)].join(", ")}`);
			}
		}
		expect(violations).toEqual([]);
	});

	it("forbids importing synchronous config helpers in HTTP route handlers", () => {
		const violations: string[] = [];
		for (const filePath of [...routeFiles, join(SERVER_DIR, "config-store.ts")]) {
			const cleaned = stripComments(readFileSync(filePath, "utf-8"));
			const matches = [...cleaned.matchAll(BANNED_SYNC_HELPER_PATTERN)].map((m) => m[1]);
			if (matches.length > 0) {
				violations.push(`${filePath}: ${[...new Set(matches)].join(", ")}`);
			}
		}
		expect(violations).toEqual([]);
	});

	it("forbids synchronous store/file-store helpers in HTTP route handlers", () => {
		const violations: string[] = [];
		for (const filePath of routeFiles) {
			const cleaned = stripComments(readFileSync(filePath, "utf-8"));
			const matches = [...cleaned.matchAll(BANNED_SYNC_ROUTE_CALL_PATTERN)].map((m) => m[1]);
			if (matches.length > 0) {
				violations.push(`${filePath}: ${[...new Set(matches)].join(", ")}`);
			}
		}
		expect(violations).toEqual([]);
	});
});
