import { isAbsolute, relative, resolve } from "node:path";
import { getFileRevision, getFileRevisionAsync, hasPendingJsonWrite, readJson, readJsonAsync, scheduleJsonUpdate, updateJsonLockedAsync } from "../storage/file-store.js";
import { closeAllStateDbs, closeStateDb, getOpenStateDb, getOrOpenStateDbSync, openStateDb, stateDbPath } from "../storage/state-db.js";
import { isWithin, resolveContainedPathAsync } from "../utils/path-safety.js";
import { normalizeWorkspaceRelativePath, WORKSPACE_IGNORES } from "../utils/file-helpers.js";
import type { ChatAttachments } from "./attachments.js";
import { readSessionAttachmentsAsync } from "./attachments-store.js";
import { readSessionTracesAsync } from "./trace-store.js";

/**
 * The workspace activity sidecar deliberately stores metadata only.  It never
 * stores a file's contents, tool output, or prompt text.
 */
export type WorkspaceFileAccess = "read" | "write" | "read_write";
type ToolWorkspaceAccess = WorkspaceFileAccess | "unknown" | "none";

export interface WorkspaceFileActivity {
	sessionId: string;
	workspaceId: string;
	path: string;
	access: WorkspaceFileAccess;
	firstSeenAt: string;
	lastSeenAt: string;
}

interface WorkspaceActivitySession {
	files: WorkspaceFileActivity[];
	trackingIncomplete?: boolean;
}

type WorkspaceActivityMetadata = Record<string, WorkspaceActivitySession>;

interface ActivityCache {
	dataDir: string;
	revision: string;
	metadata: WorkspaceActivityMetadata;
}

let cache: ActivityCache | null = null;

export function workspaceActivityMetadataPath(dataDir: string): string {
	return `${dataDir}/sessions/workspace-activity.json`.replaceAll("\\", "/");
}

function readMetadata(dataDir: string): WorkspaceActivityMetadata {
	const path = workspaceActivityMetadataPath(dataDir);
	const diskRev = getFileRevision(path);
	if (!cache || cache.dataDir !== dataDir || (!hasPendingJsonWrite(path) && diskRev !== cache.revision)) {
		cache = { dataDir, revision: diskRev, metadata: readJson<WorkspaceActivityMetadata>(path, {}) };
	}
	return cache.metadata;
}

function mutateMetadata(
	dataDir: string,
	updater: (current: WorkspaceActivityMetadata) => WorkspaceActivityMetadata,
): void {
	const path = workspaceActivityMetadataPath(dataDir);
	const current = readMetadata(dataDir);
	const next = updater(current);
	cache = { dataDir, revision: cache?.revision ?? getFileRevision(path), metadata: next };
	void scheduleJsonUpdate<WorkspaceActivityMetadata>(
		path,
		{},
		(disk) => updater(disk),
		(merged) => {
			if (cache?.dataDir === dataDir) {
				cache = { dataDir, revision: getFileRevision(path), metadata: merged };
			}
		},
	);
}

export function resetWorkspaceActivityStoreForTests(dataDir?: string): void {
	cache = null;
	if (dataDir) {
		closeStateDb(dataDir);
	} else {
		closeAllStateDbs();
	}
}

/** Read-only projection of the existing activity owner, never a second registry.
 * A recorded write describes tool activity, not proof of successful generation.
 */
export async function listWorkspaceWriteActivity(dataDir: string, workspaceId: string): Promise<{
	files: Array<{ path: string; lastSeenAt: string; sessionId?: string }>;
	trackingIncomplete: boolean;
}> {
	const db = getOpenStateDb(dataDir) ?? getOrOpenStateDbSync(dataDir, { createIfMissing: false });
	if (db) {
		return db.listWorkspaceWriteActivity(workspaceId, 40);
	}
	const metadataPath = await resolveContainedPathAsync(dataDir, "sessions/workspace-activity.json");
	const diskRev = metadataPath ? await getFileRevisionAsync(metadataPath) : "missing";
	const useCache = cache?.dataDir === dataDir && (!metadataPath || hasPendingJsonWrite(metadataPath) || cache.revision === diskRev);
	const disk = useCache ? cache!.metadata : metadataPath ? await readJsonAsync<WorkspaceActivityMetadata>(metadataPath, {}) : {};
	// Prefer a live write if the owner mutated while the async read was pending.
	const metadata = (cache?.dataDir === dataDir && metadataPath && hasPendingJsonWrite(metadataPath))
		? cache.metadata
		: disk;
	if (!useCache && metadataPath && !hasPendingJsonWrite(metadataPath)) {
		cache = { dataDir, revision: diskRev, metadata };
	}
	const files = new Map<string, { path: string; lastSeenAt: string; sessionId?: string }>();
	let trackingIncomplete = false;
	for (const [sessionKey, session] of Object.entries(metadata)) {
		const entries = session.files?.filter((file) => file.workspaceId === workspaceId) ?? [];
		if (entries.length && session.trackingIncomplete) trackingIncomplete = true;
		for (const file of entries) {
			if ((file.access !== "write" && file.access !== "read_write") || !Number.isFinite(Date.parse(file.lastSeenAt))) continue;
			if (!file.path || file.path.startsWith("/") || /^[A-Za-z]:/.test(file.path) || file.path.split(/[\\/]/).includes("..")) continue;
			const previous = files.get(file.path);
			const sessionId = file.sessionId || sessionKey || undefined;
			if (!previous || Date.parse(file.lastSeenAt) > Date.parse(previous.lastSeenAt)) {
				files.set(file.path, { path: file.path, lastSeenAt: file.lastSeenAt, ...(sessionId ? { sessionId } : {}) });
			}
		}
	}
	return { files: [...files.values()].sort((a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt)).slice(0, 40), trackingIncomplete };
}

/** Remove metadata for a deleted session without touching any workspace file. */
export async function clearWorkspaceActivityAsync(dataDir: string, sessionId: string): Promise<void> {
	if (!sessionId) return;
	const db = getOpenStateDb(dataDir) ?? getOrOpenStateDbSync(dataDir, { createIfMissing: false });
	if (db) {
		db.clearWorkspaceActivity(sessionId);
		return;
	}
	const path = workspaceActivityMetadataPath(dataDir);
	if ((await getFileRevisionAsync(path)) === "missing" && !(cache?.dataDir === dataDir && sessionId in cache.metadata)) {
		return;
	}
	const saved = await updateJsonLockedAsync<WorkspaceActivityMetadata>(
		path,
		{},
		(disk) => {
			if (!(sessionId in disk)) return disk;
			const next = { ...disk };
			delete next[sessionId];
			return next;
		},
	);
	cache = { dataDir, revision: await getFileRevisionAsync(path), metadata: saved };
}

function normalizeRecordedPath(workspaceRoot: string, rawPath: string): string | null {
	const value = rawPath.trim().replace(/^[`"']|[`"']$/g, "");
	if (!value || value.length > 500 || value.includes("\0") || /^\w[\w+.-]*:\/\//i.test(value)) return null;

	let normalized: string;
	if (isAbsolute(value)) {
		const absolute = resolve(value);
		const root = resolve(workspaceRoot);
		if (!isWithin(root, absolute)) return null;
		normalized = relative(root, absolute).replaceAll("\\", "/");
	} else {
		normalized = normalizeWorkspaceRelativePath(value);
	}

	if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:\//.test(normalized)) return null;
	const parts = normalized.split("/");
	if (parts.some((part) => !part || part === "." || part === ".." || WORKSPACE_IGNORES.has(part))) return null;
	return normalized;
}

function mergeAccess(a: WorkspaceFileAccess, b: WorkspaceFileAccess): WorkspaceFileAccess {
	if (a === b) return a;
	return "read_write";
}

/** Record one or more known paths for a session turn. */
export function recordWorkspaceFileAccess(
	dataDir: string,
	input: {
		sessionId: string;
		workspaceId: string;
		workspaceRoot: string;
		paths: string[];
		access: WorkspaceFileAccess;
		seenAt?: string;
	},
): void {
	if (!input.sessionId || !input.workspaceId || input.paths.length === 0) return;
	const normalizedPaths: string[] = [];
	const seen = new Set<string>();
	for (const rawPath of input.paths) {
		const path = normalizeRecordedPath(input.workspaceRoot, rawPath);
		if (!path || seen.has(path)) continue;
		seen.add(path);
		normalizedPaths.push(path);
	}
	if (normalizedPaths.length === 0) return;
	const now = input.seenAt ?? new Date().toISOString();
	const db = getOpenStateDb(dataDir) ?? getOrOpenStateDbSync(dataDir, { createIfMissing: true });
	if (db) {
		db.upsertWorkspaceFileAccess({
			sessionId: input.sessionId,
			workspaceId: input.workspaceId,
			paths: normalizedPaths,
			access: input.access,
			seenAt: now,
		});
		return;
	}
	mutateMetadata(dataDir, (current) => {
		const prevSession = current[input.sessionId];
		const files = (prevSession?.files ?? []).map((item) => ({ ...item }));
		for (const path of normalizedPaths) {
			const existing = files.find((item) => item.workspaceId === input.workspaceId && item.path === path);
			if (existing) {
				existing.access = mergeAccess(existing.access, input.access);
				existing.lastSeenAt = now;
			} else {
				files.push({
					sessionId: input.sessionId,
					workspaceId: input.workspaceId,
					path,
					access: input.access,
					firstSeenAt: now,
					lastSeenAt: now,
				});
			}
		}
		return {
			...current,
			[input.sessionId]: {
				...(prevSession?.trackingIncomplete ? { trackingIncomplete: true } : {}),
				files,
			},
		};
	});
}

/** Mark that one or more historical accesses could not be classified safely. */
export function markWorkspaceTrackingIncomplete(dataDir: string, sessionId: string): void {
	if (!sessionId) return;
	const db = getOpenStateDb(dataDir) ?? getOrOpenStateDbSync(dataDir, { createIfMissing: true });
	if (db) {
		db.markWorkspaceTrackingIncomplete(sessionId);
		return;
	}
	const metadata = readMetadata(dataDir);
	if (metadata[sessionId]?.trackingIncomplete) return;
	mutateMetadata(dataDir, (current) => {
		const prevSession = current[sessionId] ?? { files: [] };
		if (prevSession.trackingIncomplete) return current;
		return {
			...current,
			[sessionId]: { ...prevSession, trackingIncomplete: true },
		};
	});
}

const PATH_KEYS = new Set([
	"path", "filePath", "file_path", "filename", "fileName", "mainFile", "main_file",
	"paths", "files", "filePaths", "file_paths",
	"targetPath", "target_path", "newPath", "new_path", "outputPath", "output_path",
	"sourcePath", "source_path", "oldPath", "old_path", "destination", "dest", "to",
	"inputPath", "input_path", "outputFile", "output_file",
]);

function isPathKey(key: string): boolean {
	return PATH_KEYS.has(key) || /(?:^|_)(?:path|file|filename|destination|source|target)(?:$|_)/i.test(key);
}

function collectExplicitPaths(value: unknown, keyHint: string, paths: string[], seen: WeakSet<object>, depth: number): void {
	if (depth > 7 || value == null) return;
	if (typeof value === "string") {
		if (isPathKey(keyHint)) paths.push(value);
		return;
	}
	if (typeof value !== "object") return;
	if (seen.has(value)) return;
	seen.add(value);
	if (Array.isArray(value)) {
		for (const item of value) collectExplicitPaths(item, keyHint, paths, seen, depth + 1);
		return;
	}
	for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
		collectExplicitPaths(child, key, paths, seen, depth + 1);
	}
}

function toolAccess(toolName: string): ToolWorkspaceAccess {
	const name = toolName.toLowerCase();
	if (["ask_user_question", "todo", "question", "permission", "skill", "compact"].includes(name)) return "none";
	if (/(^|[_-])(write|edit|patch|create|save|rename|move|delete|remove|upload)([_-]|$)/.test(name)
		|| name === "apply_patch" || name === "create_practice_lab") return "write";
	if (/(^|[_-])(read|open|cat|grep|find|glob|list|parse|ocr|search|stat|inspect)([_-]|$)/.test(name)) return "read";
	if (name === "bash" || name === "shell" || name === "exec" || name.includes("terminal")) return "unknown";
	return "unknown";
}

function extractToolActivity(toolName: string, args: unknown): {
	paths: string[];
	access: ToolWorkspaceAccess;
	incomplete: boolean;
} {
	let parsed = args;
	if (typeof args === "string") {
		try {
			parsed = JSON.parse(args);
		} catch {
			// Partial/indirect JSON is not a reliable path record. Never inspect
			// shell command text for paths.
			parsed = undefined;
		}
	}
	const paths: string[] = [];
	if (parsed !== undefined) collectExplicitPaths(parsed, "", paths, new WeakSet<object>(), 0);
	const access = toolAccess(toolName);
	return {
		paths,
		access,
		incomplete: access !== "none" && (access === "unknown" || (args !== undefined && args !== null && parsed === undefined)),
	};
}

/**
 * Record paths exposed directly in a tool call.  Bash/shell command strings
 * are intentionally not parsed: a command can mention a path without
 * actually reading it, and guessing here would make the migration list less
 * trustworthy.
 */
export function recordToolWorkspaceActivity(
	dataDir: string,
	input: {
		sessionId: string;
		workspaceId: string;
		workspaceRoot: string;
		toolName: string;
		args?: unknown;
		seenAt?: string;
	},
): void {
	const { paths, access, incomplete } = extractToolActivity(input.toolName, input.args);
	if (incomplete) markWorkspaceTrackingIncomplete(dataDir, input.sessionId);
	if (paths.length === 0 || access === "unknown" || access === "none") return;
	recordWorkspaceFileAccess(dataDir, {
		...input,
		paths,
		access,
	});
}

export function recordWorkspaceAttachmentActivity(
	dataDir: string,
	input: { sessionId: string; workspaceId: string; workspaceRoot: string; attachments: ChatAttachments; seenAt?: string },
): void {
	recordWorkspaceFileAccess(dataDir, {
		...input,
		paths: attachmentPaths(input.attachments),
		access: "read",
	});
}

function attachmentPaths(attachments: ChatAttachments): string[] {
	return [
		...attachments.loose.map((file) => file.path),
		...attachments.bindings.flatMap((binding) => binding.files.map((file) => file.path)),
	];
}

function addEphemeralActivity(
	map: Map<string, WorkspaceFileActivity>,
	entry: WorkspaceFileActivity,
): void {
	const key = `${entry.workspaceId}\0${entry.path}`;
	const current = map.get(key);
	if (!current) {
		map.set(key, { ...entry });
		return;
	}
	current.access = mergeAccess(current.access, entry.access);
	current.firstSeenAt = current.firstSeenAt < entry.firstSeenAt ? current.firstSeenAt : entry.firstSeenAt;
	current.lastSeenAt = current.lastSeenAt > entry.lastSeenAt ? current.lastSeenAt : entry.lastSeenAt;
}

async function readMetadataAsync(dataDir: string): Promise<WorkspaceActivityMetadata> {
	const path = workspaceActivityMetadataPath(dataDir);
	const diskRev = await getFileRevisionAsync(path);
	if (cache?.dataDir === dataDir && (hasPendingJsonWrite(path) || cache.revision === diskRev)) {
		return cache.metadata;
	}
	const loaded = await readJsonAsync<WorkspaceActivityMetadata>(path, {});
	if (!hasPendingJsonWrite(path)) {
		cache = { dataDir, revision: diskRev, metadata: loaded };
	}
	return cache?.dataDir === dataDir ? cache.metadata : loaded;
}

async function legacyTraceActivitiesAsync(
	dataDir: string,
	sessionId: string,
	workspaceId: string,
	workspaceRoot: string,
): Promise<{ files: WorkspaceFileActivity[]; incomplete: boolean; hasTrace: boolean }> {
	const entries = await readSessionTracesAsync(dataDir, sessionId);
	const map = new Map<string, WorkspaceFileActivity>();
	let incomplete = false;
	for (const entry of entries) {
		for (const envelope of entry.events ?? []) {
			const event = envelope.event ?? {};
			const type = typeof event.type === "string" ? event.type : "";
			if (type === "workspace_change") {
				const eventWorkspaceId = typeof event.workspaceId === "string" && event.workspaceId ? event.workspaceId : null;
				if (!eventWorkspaceId) {
					incomplete = true;
					continue;
				}
				if (eventWorkspaceId !== workspaceId) continue;
				if (event.truncated === true) incomplete = true;
				const changes = Array.isArray(event.changes) ? event.changes : [];
				for (const change of changes) {
					if (!change || typeof change !== "object" || typeof (change as Record<string, unknown>).path !== "string") {
						incomplete = true;
						continue;
					}
					const path = normalizeRecordedPath(workspaceRoot, (change as Record<string, string>).path);
					if (!path) {
						incomplete = true;
						continue;
					}
					addEphemeralActivity(map, {
						sessionId,
						workspaceId,
						path,
						access: "write",
						firstSeenAt: envelope.occurredAt ?? "",
						lastSeenAt: envelope.occurredAt ?? "",
					});
				}
				continue;
			}
			if (type !== "tool_start" && type !== "tool_call_start" && type !== "tool_call_end") continue;
			const eventWorkspaceId = typeof event.workspaceId === "string" && event.workspaceId ? event.workspaceId : null;
			if (!eventWorkspaceId) {
				// Tool traces without a persisted workspace binding are unsafe to
				// attribute after a session has been switched between workspaces.
				incomplete = true;
				continue;
			}
			if (eventWorkspaceId !== workspaceId) continue;
			// The assistant-side start event often has no arguments; the matching
			// end/execution event carries the usable path. Do not turn that normal
			// streaming shape into a false incomplete-tracking warning.
			if (type === "tool_call_start" && event.args === undefined) continue;
			const toolName = typeof event.toolName === "string" ? event.toolName : "";
			const { paths, access, incomplete: toolIncomplete } = extractToolActivity(toolName, event.args);
			if (access === "none") continue;
			if (access === "unknown") {
				incomplete = true;
				continue;
			}
			if (toolIncomplete) incomplete = true;
			if (paths.length === 0) {
				incomplete = true;
				continue;
			}
			for (const rawPath of paths) {
				const path = normalizeRecordedPath(workspaceRoot, rawPath);
				if (!path) {
					incomplete = true;
					continue;
				}
				addEphemeralActivity(map, {
					sessionId,
					workspaceId,
					path,
					access,
					firstSeenAt: envelope.occurredAt ?? "",
					lastSeenAt: envelope.occurredAt ?? "",
				});
			}
		}
	}
	return { files: [...map.values()], incomplete, hasTrace: entries.length > 0 };
}

async function legacyAttachmentActivitiesAsync(
	dataDir: string,
	sessionId: string,
	workspaceId: string,
	workspaceRoot: string,
): Promise<{ files: WorkspaceFileActivity[]; incomplete: boolean; hasAttachments: boolean }> {
	const entries = await readSessionAttachmentsAsync(dataDir, sessionId);
	const map = new Map<string, WorkspaceFileActivity>();
	let incomplete = false;
	for (const entry of entries) {
		if (typeof entry.workspaceId !== "string" || !entry.workspaceId) {
			incomplete = true;
			continue;
		}
		if (entry.workspaceId !== workspaceId) continue;
		const attachments = entry.attachments;
		if (!attachments) continue;
		const timestamp = typeof entry.timestamp === "number" ? entry.timestamp : typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
		const seenAt = Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : "";
		for (const rawPath of attachmentPaths(attachments)) {
			const path = normalizeRecordedPath(workspaceRoot, rawPath);
			if (!path) continue;
			addEphemeralActivity(map, { sessionId, workspaceId, path, access: "read", firstSeenAt: seenAt, lastSeenAt: seenAt });
		}
	}
	return { files: [...map.values()], incomplete, hasAttachments: entries.length > 0 };
}

/**
 * Non-blocking read of current and best-effort legacy activity for a session/workspace.
 * Legacy fallbacks report incomplete tracking because old traces did not persist
 * workspace bindings for every tool call.
 */
export async function getWorkspaceFileActivitiesAsync(
	dataDir: string,
	input: {
		sessionId: string;
		workspaceId: string;
		workspaceRoot: string;
		hasSessionHistory?: boolean;
	},
): Promise<{ files: WorkspaceFileActivity[]; trackingIncomplete: boolean }> {
	const map = new Map<string, WorkspaceFileActivity>();
	let db = getOpenStateDb(dataDir);
	if (!db && (await getFileRevisionAsync(stateDbPath(dataDir))) !== "missing") {
		db = await openStateDb(dataDir);
	}
	const current = db
		? db.getWorkspaceActivityForSession(input.sessionId) ?? undefined
		: (await readMetadataAsync(dataDir))[input.sessionId];
	const currentFiles = current?.files.filter((entry) => entry.workspaceId === input.workspaceId) ?? [];
	for (const entry of currentFiles) addEphemeralActivity(map, entry);
	const [legacyTrace, legacyAttachments] = await Promise.all([
		legacyTraceActivitiesAsync(dataDir, input.sessionId, input.workspaceId, input.workspaceRoot),
		legacyAttachmentActivitiesAsync(dataDir, input.sessionId, input.workspaceId, input.workspaceRoot),
	]);
	for (const entry of legacyTrace.files) addEphemeralActivity(map, entry);
	for (const entry of legacyAttachments.files) addEphemeralActivity(map, entry);
	const currentIncomplete = current?.trackingIncomplete === true;
	// New turns have both the trace and this sidecar.  Only treat trace or
	// attachment metadata as a legacy-only fallback when no current activity
	// record exists; otherwise every successfully tracked turn would be marked
	// incomplete merely because it also has a normal trace.
	const hasCurrentActivity = currentFiles.length > 0;
	const legacyOnly = !hasCurrentActivity && (legacyTrace.hasTrace || legacyAttachments.hasAttachments);
	const trackingIncomplete = currentIncomplete
		|| legacyTrace.incomplete
		|| legacyAttachments.incomplete
		|| legacyOnly
		|| (input.hasSessionHistory === true && !current && !legacyOnly);
	return { files: [...map.values()], trackingIncomplete };
}
