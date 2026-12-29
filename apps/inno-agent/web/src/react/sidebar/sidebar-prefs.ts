import type { SessionChannel, SessionMeta } from "../../api/sessions.js";
import { saveSidebarState } from "../../api/settings.js";

export const SIDEBAR_STATE_HYDRATED_EVENT = "inno:sidebar-state-hydrated";
export const SIDEBAR_ROW_MODE_CHANGED_EVENT = "inno:sidebar-row-mode-changed";

/**
 * Sidebar persistence keys, localStorage readers, formatting helpers, and
 * shared data types extracted from `SessionSidebar.tsx`.
 */

export const WORKSPACE_SORT_STORAGE_KEY = "inno.sidebarWorkspaceSort";
export const WORKSPACE_CUSTOM_ORDER_STORAGE_KEY = "inno.sidebarWorkspaceCustomOrder";
export const PINNED_SESSIONS_STORAGE_KEY = "inno.sidebarPinnedSessions";
export const PINNED_WORKSPACES_STORAGE_KEY = "inno.sidebarPinnedWorkspaces";
export const SIDEBAR_ROW_MODE_STORAGE_KEY = "inno.sidebarRowMode";
export const SIDEBAR_LIST_MODE_STORAGE_KEY = "inno.sidebarListMode";
export const SIDEBAR_COLLAPSED_GROUPS_STORAGE_KEY = "inno.sidebarCollapsedGroups";
export const SIDEBAR_COLLAPSED_SECTIONS_STORAGE_KEY = "inno.sidebarCollapsedSections";
export const SESSIONS_PAGE_SIZE = 5;

export interface SidebarCollapsedSections {
	pinned: boolean;
	projects: boolean;
	recent: boolean;
}

export type WorkspaceSort = "recent" | "oldest" | "nameAsc" | "nameDesc" | "custom";
export type SidebarRowMode = "single" | "double";
export type SidebarListMode = "workspaces" | "sessions";
export type SessionLiveStatus = "running" | "completed" | "incomplete" | "queued" | "waiting_answer" | "pending_takeover" | "draft";

export interface SessionWorkspaceBadge {
	name: string;
	isTemp: boolean;
}

export interface WsGroup {
	id: string;
	name: string;
	section: "recent" | "projects" | "channels" | "archived";
	/** Latest visible conversation activity; 0 means the workspace has no visible conversations. */
	activityAt: number;
	/** Whether rename/delete actions are offered (false for temp + archived bucket). */
	manageable: boolean;
	/** Whether the group participates in automatic and custom workspace ordering. */
	sortable: boolean;
	/** Whether a new chat can be started directly in this workspace (false for synthetic groups). */
	canCreate: boolean;
	sessions: SessionMeta[];
}

export function readSidebarRowMode(): SidebarRowMode {
	try {
		return typeof window !== "undefined" && window.localStorage.getItem(SIDEBAR_ROW_MODE_STORAGE_KEY) === "single" ? "single" : "double";
	} catch {
		return "double";
	}
}

export function writeSidebarRowMode(mode: SidebarRowMode): void {
	if (typeof window === "undefined") return;
	try {
		window.localStorage.setItem(SIDEBAR_ROW_MODE_STORAGE_KEY, mode);
	} catch {
		// Keep the in-memory choice when storage is unavailable.
	}
	window.dispatchEvent(new CustomEvent<SidebarRowMode>(SIDEBAR_ROW_MODE_CHANGED_EVENT, { detail: mode }));
}

export function readSidebarListMode(): SidebarListMode {
	if (typeof window === "undefined") return "workspaces";
	try {
		return window.localStorage.getItem(SIDEBAR_LIST_MODE_STORAGE_KEY) === "sessions" ? "sessions" : "workspaces";
	} catch {
		return "workspaces";
	}
}

export function escapeAttrValue(value: string): string {
	if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
		return CSS.escape(value);
	}
	return value.replace(/["\\]/g, "\\$&");
}

export function readWorkspaceSort(): WorkspaceSort {
	if (typeof window === "undefined") return "recent";
	const saved = window.localStorage.getItem(WORKSPACE_SORT_STORAGE_KEY);
	return saved === "oldest" || saved === "nameAsc" || saved === "nameDesc" || saved === "custom"
		? saved
		: "recent";
}

export function readWorkspaceCustomOrder(): string[] {
	if (typeof window === "undefined") return [];
	try {
		const saved = JSON.parse(window.localStorage.getItem(WORKSPACE_CUSTOM_ORDER_STORAGE_KEY) ?? "[]");
		return Array.isArray(saved) ? [...new Set(saved.filter((id): id is string => typeof id === "string"))] : [];
	} catch {
		return [];
	}
}

export function readPinnedSessionIds(): Set<string> {
	if (typeof window === "undefined") return new Set();
	try {
		const saved = JSON.parse(window.localStorage.getItem(PINNED_SESSIONS_STORAGE_KEY) ?? "[]");
		return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : []);
	} catch {
		return new Set();
	}
}

export function readPinnedWorkspaceIds(): string[] {
	if (typeof window === "undefined") return [];
	try {
		const saved = JSON.parse(window.localStorage.getItem(PINNED_WORKSPACES_STORAGE_KEY) ?? "[]");
		return Array.isArray(saved)
			? [...new Set(saved.filter((id): id is string => typeof id === "string"))]
			: [];
	} catch {
		return [];
	}
}

export function readCollapsedGroups(): Set<string> | null {
	if (typeof window === "undefined") return null;
	try {
		const raw = window.localStorage.getItem(SIDEBAR_COLLAPSED_GROUPS_STORAGE_KEY);
		if (raw === null) return null;
		const saved = JSON.parse(raw);
		return Array.isArray(saved)
			? new Set(saved.filter((id): id is string => typeof id === "string"))
			: null;
	} catch {
		return null;
	}
}

export function writeCollapsedGroups(ids: Set<string>, syncRemote = true): void {
	if (typeof window === "undefined") return;
	const list = [...ids];
	try {
		window.localStorage.setItem(SIDEBAR_COLLAPSED_GROUPS_STORAGE_KEY, JSON.stringify(list));
	} catch {
		// Ignore storage quota / privacy mode errors.
	}
	if (syncRemote) void saveSidebarState({ collapsedGroups: list }).catch(() => {});
}

export function readCollapsedSections(): SidebarCollapsedSections {
	const fallback: SidebarCollapsedSections = { pinned: false, projects: false, recent: false };
	if (typeof window === "undefined") return fallback;
	try {
		const raw = window.localStorage.getItem(SIDEBAR_COLLAPSED_SECTIONS_STORAGE_KEY);
		if (raw === null) return fallback;
		const saved = JSON.parse(raw);
		if (!saved || typeof saved !== "object") return fallback;
		return {
			pinned: saved.pinned === true,
			projects: saved.projects === true,
			recent: saved.recent === true,
		};
	} catch {
		return fallback;
	}
}

export function writeCollapsedSections(sections: SidebarCollapsedSections, syncRemote = true): void {
	if (typeof window === "undefined") return;
	try {
		window.localStorage.setItem(SIDEBAR_COLLAPSED_SECTIONS_STORAGE_KEY, JSON.stringify(sections));
	} catch {
		// Ignore storage quota / privacy mode errors.
	}
	if (syncRemote) void saveSidebarState({ collapsedSections: sections }).catch(() => {});
}

/** Sync sidebar collapse state from backend settings on startup; migrate local cache if backend has none. */
export function hydrateSidebarState(serverState: {
	collapsedGroups?: string[];
	collapsedSections?: SidebarCollapsedSections;
} | undefined): void {
	if (typeof window === "undefined") return;
	let changed = false;
	if (Array.isArray(serverState?.collapsedGroups)) {
		writeCollapsedGroups(new Set(serverState.collapsedGroups), false);
		changed = true;
	} else {
		const localGroups = readCollapsedGroups();
		if (localGroups !== null) void saveSidebarState({ collapsedGroups: [...localGroups] }).catch(() => {});
	}
	if (serverState?.collapsedSections) {
		writeCollapsedSections(serverState.collapsedSections, false);
		changed = true;
	} else if (window.localStorage.getItem(SIDEBAR_COLLAPSED_SECTIONS_STORAGE_KEY) !== null) {
		void saveSidebarState({ collapsedSections: readCollapsedSections() }).catch(() => {});
	}
	if (changed) {
		window.dispatchEvent(new CustomEvent(SIDEBAR_STATE_HYDRATED_EVENT));
	}
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export function formatTime(
	iso: string,
	t?: import("i18next").TFunction | ((key: string, options?: Record<string, unknown>) => string),
	nowMs = Date.now(),
): string {
	try {
		const date = new Date(iso);
		const timestamp = date.getTime();
		if (Number.isNaN(timestamp)) return iso;
		const now = new Date(nowMs);
		if (date.toDateString() === now.toDateString()) {
			return date.toLocaleString("zh-CN", { hour: "2-digit", minute: "2-digit" });
		}
		const diffMs = Math.max(0, nowMs - timestamp);
		if (diffMs < MINUTE_MS) {
			return t ? t("sidebar.timeJustNow") : "刚刚";
		}
		if (diffMs < HOUR_MS) {
			const count = Math.floor(diffMs / MINUTE_MS);
			return t ? t("sidebar.timeMinutesAgo", { count }) : `${count}分钟前`;
		}
		if (diffMs < DAY_MS) {
			const count = Math.floor(diffMs / HOUR_MS);
			return t ? t("sidebar.timeHoursAgo", { count }) : `${count}小时前`;
		}
		const count = Math.floor(diffMs / DAY_MS);
		return t ? t("sidebar.timeDaysAgo", { count }) : `${count}天前`;
	} catch {
		return iso;
	}
}

export function formatFullTime(iso: string, locale = "zh-CN"): string {
	try {
		const date = new Date(iso);
		if (Number.isNaN(date.getTime())) return iso;
		return date.toLocaleString(locale, {
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
		});
	} catch {
		return iso;
	}
}

export function channelLabel(channel: SessionChannel, t: (key: string) => string): string {
	const labels: Record<string, string> = {
		cli: "CLI",
		web: "Web",
		feishu: "Feishu",
		qq: "QQ",
		wechat: "WeChat",
		unknown: "?",
	};
	return channel === "scheduler" ? t("sidebar.channelScheduler") : labels[channel] ?? channel;
}

export function menuPosition(element: HTMLElement): { x: number; y: number } {
	const rect = element.getBoundingClientRect();
	return { x: rect.left, y: rect.bottom };
}
