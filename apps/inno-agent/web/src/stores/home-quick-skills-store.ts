import { create } from "zustand";
import { saveHomeQuickSkills, syncHomeQuickSkillsMap } from "../api/settings.js";

export const TEMP_WORKSPACE_QUICK_SKILLS_KEY = "__temp__";
export const MAX_HOME_QUICK_SKILLS = 4;

const STORAGE_KEY = "inno.homeQuickSkills.v1";
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function resolveHomeQuickSkillsKey(
	workspace: { id?: string | null; isTemp?: boolean } | null | undefined,
): string {
	if (!workspace || workspace.isTemp || !workspace.id?.trim()) {
		return TEMP_WORKSPACE_QUICK_SKILLS_KEY;
	}
	return workspace.id.trim();
}

function sanitizeSkillList(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of raw) {
		if (typeof item !== "string") continue;
		const trimmed = item.trim();
		if (!trimmed || seen.has(trimmed)) continue;
		seen.add(trimmed);
		out.push(trimmed);
		if (out.length >= MAX_HOME_QUICK_SKILLS) break;
	}
	return out;
}

function sanitizeQuickSkillsMap(raw: unknown): Record<string, string[]> {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const out: Record<string, string[]> = {};
	let count = 0;
	for (const [rawKey, rawValue] of Object.entries(raw as Record<string, unknown>)) {
		const key = rawKey.trim();
		if (!key || UNSAFE_KEYS.has(key) || !Array.isArray(rawValue)) continue;
		out[key] = sanitizeSkillList(rawValue);
		count += 1;
		if (count >= 200) break;
	}
	return out;
}

function readLocal(): Record<string, string[]> {
	try {
		if (typeof window === "undefined") return {};
		return sanitizeQuickSkillsMap(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}"));
	} catch {
		return {};
	}
}

function writeLocal(map: Record<string, string[]>): boolean {
	try {
		if (typeof window === "undefined") return true;
		window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
		return true;
	} catch {
		return false;
	}
}

export interface HomeQuickSkillsState {
	/** Map of workspace key (`workspaceId` or `"__temp__"`) -> ordered skill names (0..4). Missing key means auto recommendations. */
	byWorkspace: Record<string, string[]>;
	hydrate: (serverMap: unknown) => void;
	setForWorkspace: (workspaceKey: string, skills: string[]) => boolean;
	resetForWorkspace: (workspaceKey: string) => boolean;
}

export const useHomeQuickSkillsStore = create<HomeQuickSkillsState>()((set, get) => ({
	byWorkspace: readLocal(),

	/** Sync from backend settings on startup; migrate existing localStorage entries if backend is empty. */
	hydrate(serverMap: unknown) {
		const normalized = sanitizeQuickSkillsMap(serverMap);
		if (Object.keys(normalized).length > 0) {
			writeLocal(normalized);
			set({ byWorkspace: normalized });
		} else if (Object.keys(get().byWorkspace).length > 0) {
			void syncHomeQuickSkillsMap(get().byWorkspace).catch(() => {});
		}
	},

	setForWorkspace(workspaceKey: string, skills: string[]): boolean {
		const key = workspaceKey.trim();
		if (!key || UNSAFE_KEYS.has(key)) return false;
		const normalized = sanitizeSkillList(skills);
		const next = { ...get().byWorkspace, [key]: normalized };
		const savedLocally = writeLocal(next);
		set({ byWorkspace: next });
		void saveHomeQuickSkills(key, normalized).catch(() => {});
		return savedLocally;
	},

	resetForWorkspace(workspaceKey: string): boolean {
		const key = workspaceKey.trim();
		if (!key || UNSAFE_KEYS.has(key)) return false;
		const next = { ...get().byWorkspace };
		delete next[key];
		const savedLocally = writeLocal(next);
		set({ byWorkspace: next });
		void saveHomeQuickSkills(key, null).catch(() => {});
		return savedLocally;
	},
}));

if (typeof window !== "undefined") {
	window.addEventListener("storage", (event) => {
		if (event.key === STORAGE_KEY || event.key === null) {
			useHomeQuickSkillsStore.setState({ byWorkspace: readLocal() });
		}
	});
}
