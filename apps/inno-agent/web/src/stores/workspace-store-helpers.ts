import type { RecentWorkspaceFile } from "./workspace-store.js";
import {
	readStoredWorkspacePins,
	relocatePinEntries,
	removePinEntries,
	workspacePinBucketKey,
	writeStoredWorkspacePins,
} from "./workspace-pins.js";

export const RECENT_FILES_KEY = "inno.recentWorkspaceFiles";

const privateSkillLabelsByWorkspace = new Map<string, Map<string, string>>();
const transientComposerSkillLabels = new Map<string, string>();
const privateSkillsListeners = new Set<() => void>();

/** Subscribe to workspace private-skill metadata updates triggered by the sidebar browser. */
export function subscribeWorkspacePrivateSkillsChanged(listener: () => void): () => void {
	privateSkillsListeners.add(listener);
	return () => {
		privateSkillsListeners.delete(listener);
	};
}

/** Cache workspace private skill display names so SmartInput bubbles can show custom labels. */
export function setWorkspacePrivateSkillLabels(
	workspaceId: string | null,
	skills: Array<{ key: string; displayName?: string }>,
): void {
	const bucket = workspacePinBucketKey(workspaceId);
	const next = new Map<string, string>();
	for (const skill of skills) {
		const trimmed = skill.displayName?.trim();
		if (trimmed && trimmed !== skill.key) next.set(skill.key, trimmed);
	}
	const prev = privateSkillLabelsByWorkspace.get(bucket);
	const changed = !prev
		|| prev.size !== next.size
		|| [...next.entries()].some(([k, v]) => prev.get(k) !== v);
	privateSkillLabelsByWorkspace.set(bucket, next);
	if (changed) {
		for (const listener of privateSkillsListeners) listener();
	}
}

/** Remember a label for a skill clicked from an independently switched workspace sidebar. */
export function rememberComposerSkillLabel(key: string, displayName: string | undefined): void {
	const trimmed = displayName?.trim();
	if (trimmed && trimmed !== key) transientComposerSkillLabels.set(key, trimmed);
	else transientComposerSkillLabels.delete(key);
}

/** Drop a transient skill label once the corresponding skill is removed on workspace switch. */
export function clearTransientComposerSkillLabel(key: string): void {
	transientComposerSkillLabels.delete(key);
}

export function getWorkspacePrivateSkillLabel(workspaceId: string | null, key: string): string | undefined {
	const bucket = workspacePinBucketKey(workspaceId);
	return privateSkillLabelsByWorkspace.get(bucket)?.get(key) ?? transientComposerSkillLabels.get(key);
}

export function isValidRecentFile(file: unknown): file is RecentWorkspaceFile {
	if (!file || typeof file !== "object") return false;
	const f = file as Record<string, unknown>;
	return (f.workspaceId === null || typeof f.workspaceId === "string")
		&& typeof f.path === "string"
		&& f.path.length > 0
		&& !f.path.startsWith("/")
		&& !/^[A-Za-z]:/.test(f.path)
		&& !f.path.split(/[\\/]/).includes("..")
		&& typeof f.name === "string"
		&& typeof f.openedAt === "number"
		&& Number.isFinite(f.openedAt);
}

export function readRecentFiles(): RecentWorkspaceFile[] {
	try {
		const stored: unknown = typeof localStorage === "undefined" ? [] : JSON.parse(localStorage.getItem(RECENT_FILES_KEY) || "[]");
		return Array.isArray(stored) ? stored.filter(isValidRecentFile).slice(0, 40) : [];
	} catch {
		return [];
	}
}

export function languageFromPath(path: string): string {
	const lower = path.toLowerCase();
	if (lower.endsWith(".ts") || lower.endsWith(".tsx")) return "typescript";
	if (lower.endsWith(".js") || lower.endsWith(".jsx") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) return "javascript";
	if (lower.endsWith(".py")) return "python";
	if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "markdown";
	if (lower.endsWith(".html") || lower.endsWith(".htm")) return "html";
	if (lower.endsWith(".css") || lower.endsWith(".scss") || lower.endsWith(".less")) return "css";
	if (lower.endsWith(".json") || lower.endsWith(".jsonl")) return "json";
	if (lower.endsWith(".yaml") || lower.endsWith(".yml")) return "yaml";
	if (lower.endsWith(".sql")) return "sql";
	if (lower.endsWith(".sh") || lower.endsWith(".bash") || lower.endsWith(".zsh")) return "bash";
	return "plaintext";
}

type PinSliceGet = () => { pinnedKeysByWorkspace: Record<string, string[]> };
type PinSliceSet = (fn: (s: { pinnedKeysByWorkspace: Record<string, string[]> }) => { pinnedKeysByWorkspace: Record<string, string[]> }) => void;

export function createWorkspacePinHelpers(get: PinSliceGet, set: PinSliceSet) {
	const save = (workspaceId: string | null, next: string[]) => {
		const bucket = workspacePinBucketKey(workspaceId);
		writeStoredWorkspacePins(workspaceId, next);
		set((s) => ({ pinnedKeysByWorkspace: { ...s.pinnedKeysByWorkspace, [bucket]: next } }));
	};
	return {
		relocate: (oldPath: string, newPath: string, workspaceId: string | null) => {
			const bucket = workspacePinBucketKey(workspaceId);
			const current = get().pinnedKeysByWorkspace[bucket] ?? readStoredWorkspacePins(workspaceId);
			const { next, changed } = relocatePinEntries(current, oldPath, newPath);
			if (changed || !(bucket in get().pinnedKeysByWorkspace)) save(workspaceId, next);
		},
		remove: (path: string, workspaceId: string | null) => {
			const bucket = workspacePinBucketKey(workspaceId);
			const current = get().pinnedKeysByWorkspace[bucket] ?? readStoredWorkspacePins(workspaceId);
			const next = removePinEntries(current, path);
			if (next.length !== current.length) save(workspaceId, next);
		},
		ensureLoaded: (workspaceId: string | null) => {
			const bucket = workspacePinBucketKey(workspaceId);
			const existing = get().pinnedKeysByWorkspace[bucket];
			if (existing) return existing;
			const loaded = readStoredWorkspacePins(workspaceId);
			set((s) => ({ pinnedKeysByWorkspace: { ...s.pinnedKeysByWorkspace, [bucket]: loaded } }));
			return loaded;
		},
		toggle: (workspaceId: string | null, path: string) => {
			const bucket = workspacePinBucketKey(workspaceId);
			const current = get().pinnedKeysByWorkspace[bucket] ?? readStoredWorkspacePins(workspaceId);
			const pinKey = `file:${path}`;
			const already = current.includes(pinKey);
			save(workspaceId, already ? current.filter((entry) => entry !== pinKey) : [pinKey, ...current]);
			return !already;
		},
	};
}
