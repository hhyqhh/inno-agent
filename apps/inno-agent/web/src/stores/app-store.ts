import { create } from "zustand";
import {
	DESKTOP_SIDEBAR_CONTENT_WIDTH,
	fitPanelLayout,
	getEffectiveSidebarWidth,
	hasWorkbenchSidebar,
	resolveWorkspaceModeForViewport,
	WORKSPACE_DEFAULT_WIDTH,
	WORKSPACE_MIN_WIDTH,
	WORKSPACE_RESTORE_MAX_WIDTH,
	type WorkspaceMode,
} from "./app-layout.js";
import { syncNavigationHistory } from "./navigation-history.js";

/**
 * The right panel only hosts the artifact/file browser now — notebook,
 * profile, skills and jobs graduated to full pages in the workbench nav.
 * The type remains so legacy call sites keep compiling until Phase 11.
 */
export type RightPanelTab = "preview";
/** Top-level main-area pages (new IA): chat plus the workbench feature pages. */
export type AppPage = "chat" | "notebook" | "skills" | "plugins" | "learner" | "jobs";
export type { WorkspaceMode };
export type SettingsTab = "general" | "lab" | "models" | "memory" | "integrations" | "channels" | "mcp" | "about";

const VALID_PAGES: AppPage[] = ["chat", "notebook", "skills", "plugins", "learner", "jobs"];

/**
 * Legacy `?tab=` deep links that now resolve to full pages instead of right
 * panel tabs (page-based IA). `preview` stays a panel tab, `settings` opens
 * the settings overlay — both handled separately.
 */
const TAB_TO_PAGE: Record<string, AppPage> = {
	notebook: "notebook",
	wiki: "notebook",
	graph: "notebook",
	skills: "skills",
	plugins: "plugins",
	profile: "learner",
	jobs: "jobs",
};

/** Pure URL parsing for the initial page — exported for tests. */
export function pageFromSearch(search: string): AppPage {
	const params = new URLSearchParams(search);
	const page = params.get("page");
	if (page && (VALID_PAGES as string[]).includes(page)) return page as AppPage;
	const tab = params.get("tab");
	if (tab && TAB_TO_PAGE[tab]) return TAB_TO_PAGE[tab];
	return "chat";
}

function syncPageUrl(page: AppPage, mode: "push" | "replace" | "none"): void {
	if (mode === "none" || typeof window === "undefined") return;
	const nextUrl = new URL(window.location.href);
	if (page === "chat") nextUrl.searchParams.delete("page");
	else nextUrl.searchParams.set("page", page);
	// The ?tab= form is superseded by ?page= — drop it to keep URLs canonical.
	if (TAB_TO_PAGE[nextUrl.searchParams.get("tab") ?? ""]) nextUrl.searchParams.delete("tab");
	const current = new URL(window.location.href);
	if (nextUrl.href === current.href) return;
	syncNavigationHistory(nextUrl, mode);
}

function getInitialSidebarWidth(): number {
	try {
		const saved = typeof window !== "undefined" ? window.localStorage.getItem("inno.sidebarWidth") : null;
		return saved === null ? DESKTOP_SIDEBAR_CONTENT_WIDTH : getEffectiveSidebarWidth(Number(saved));
	} catch {
		return DESKTOP_SIDEBAR_CONTENT_WIDTH;
	}
}

// Versioned key retires legacy `inno.workspaceWidth` values polluted by old
// 640px auto-previews and drag-to-fullscreen max-width commits.
export const WORKSPACE_WIDTH_STORAGE_KEY = "inno.workspaceWidth.v2";

export function getInitialWorkspaceWidth(): number {
	if (typeof window === "undefined") return WORKSPACE_DEFAULT_WIDTH;
	try {
		const raw = window.localStorage.getItem(WORKSPACE_WIDTH_STORAGE_KEY);
		const saved = raw === null ? Number.NaN : Number(raw);
		return Number.isFinite(saved) && saved > 0
			? Math.max(WORKSPACE_MIN_WIDTH, Math.min(WORKSPACE_RESTORE_MAX_WIDTH, Math.round(saved)))
			: WORKSPACE_DEFAULT_WIDTH;
	} catch {
		return WORKSPACE_DEFAULT_WIDTH;
	}
}

function getInitialPage(): AppPage {
	if (typeof window === "undefined") return "chat";
	return pageFromSearch(window.location.search);
}

function getInitialSettingsOpen(): boolean {
	if (typeof window === "undefined") return false;
	return new URLSearchParams(window.location.search).get("tab") === "settings";
}

export type WidthPersistMode = boolean | "none";

export interface AppStoreState {
	page: AppPage;
	rightPanelTab: RightPanelTab;
	sidebarCollapsed: boolean;
	sidebarWidth: number;
	workspaceMode: WorkspaceMode;
	workspaceWidth: number;
	settingsOpen: boolean;
	activeSettingsTab: SettingsTab;
	setPage: (page: AppPage, historyMode?: "push" | "replace" | "none") => void;
	openSettings: (tab?: SettingsTab) => void;
	closeSettings: () => void;
	setSettingsTab: (tab: SettingsTab) => void;
	setRightPanelTab: (tab: RightPanelTab) => void;
	toggleSidebar: () => void;
	setSidebarWidth: (width: number, persist?: boolean) => void;
	setSidebarCollapsed: (collapsed: boolean, viewportWidth?: number) => void;
	setWorkspaceMode: (mode: WorkspaceMode, viewportWidth?: number) => void;
	setWorkspaceWidth: (width: number, viewportWidth?: number, persist?: WidthPersistMode) => void;
	toggleWorkspace: () => void;
}

export function createAppStore() {
	let sidebarWidthSaveTimer: ReturnType<typeof setTimeout> | null = null;
	let workspaceWidthSaveTimer: ReturnType<typeof setTimeout> | null = null;

	const persistWidthPreference = (
		storageKey: "inno.sidebarWidth" | typeof WORKSPACE_WIDTH_STORAGE_KEY,
		width: number,
		persist: boolean,
		getTimer: () => ReturnType<typeof setTimeout> | null,
		setTimer: (timer: ReturnType<typeof setTimeout> | null) => void,
	): void => {
		if (typeof window === "undefined") return;
		const existingTimer = getTimer();
		if (existingTimer !== null) {
			clearTimeout(existingTimer);
			setTimer(null);
		}
		const persistedWidth = String(width);
		const writeWidth = () => {
			try {
				window.localStorage.setItem(storageKey, persistedWidth);
			} catch {
				// Keep resizing usable when browser storage is unavailable.
			}
		};
		if (persist) {
			writeWidth();
		} else {
			// Resize previews pass persist=false so pointermove/resize frames never
			// perform synchronous localStorage writes on every animation frame.
			setTimer(setTimeout(() => {
				setTimer(null);
				writeWidth();
			}, 200));
		}
	};

	return create<AppStoreState>()((set, get) => ({
		page: getInitialPage(),
		rightPanelTab: "preview",
		sidebarCollapsed: false,
		sidebarWidth: getInitialSidebarWidth(),
		workspaceMode: "collapsed",
		workspaceWidth: getInitialWorkspaceWidth(),
		settingsOpen: getInitialSettingsOpen(),
		activeSettingsTab: "general",

		/**
		 * Switch the main-area page. Feature pages own the whole center column, so
		 * the right workspace panel only makes sense on the chat page — its mode is
		 * left untouched here and simply not rendered while a feature page is
		 * active (App.tsx), so returning to chat restores the previous layout.
		 */
		setPage: (page, historyMode = "push") => {
			const prev = get().page;
			if (prev === page && historyMode === "none") return;
			syncPageUrl(page, historyMode);
			if (prev !== page) set({ page });
		},

		openSettings: (tab = "general") => {
			set({ settingsOpen: true, activeSettingsTab: tab });
		},

		closeSettings: () => {
			if (!get().settingsOpen) return;
			set({ settingsOpen: false });
		},

		setSettingsTab: (tab) => {
			if (get().activeSettingsTab === tab) return;
			set({ activeSettingsTab: tab });
		},

		setRightPanelTab: (tab) => {
			if (get().rightPanelTab === tab) return;
			set({ rightPanelTab: tab });
		},

		toggleSidebar: () => {
			get().setSidebarCollapsed(!get().sidebarCollapsed);
		},

		setSidebarWidth: (width, persist = true) => {
			if (!Number.isFinite(width)) return;
			const nextWidth = getEffectiveSidebarWidth(width);
			const widthChanged = get().sidebarWidth !== nextWidth;
			// Flush when committing a drag (persist=true) at the same width as the last debounced preview.
			if (!widthChanged && (!persist || sidebarWidthSaveTimer === null)) return;
			if (widthChanged) set({ sidebarWidth: nextWidth });
			persistWidthPreference(
				"inno.sidebarWidth",
				nextWidth,
				persist,
				() => sidebarWidthSaveTimer,
				(timer) => {
					sidebarWidthSaveTimer = timer;
				},
			);
		},

		setSidebarCollapsed: (collapsed, viewportWidth) => {
			const state = get();
			let nextWorkspaceMode = state.workspaceMode;
			let nextWorkspaceWidth = state.workspaceWidth;
			if (!collapsed) {
				// Full mode occupies the chat surface but keeps the session sidebar as
				// the navigation anchor. Only a split layout needs a fit pass here.
				if (nextWorkspaceMode !== "full" && typeof window !== "undefined") {
					const effectiveViewportWidth = viewportWidth ?? window.innerWidth;
					const fitted = fitPanelLayout(
						effectiveViewportWidth,
						false,
						nextWorkspaceMode,
						state.workspaceWidth,
						hasWorkbenchSidebar(effectiveViewportWidth, Boolean(window.innoDesktop)),
						state.sidebarWidth,
					);
					if (fitted?.sidebarCollapsed === false) {
						nextWorkspaceMode = fitted.workspaceMode;
						nextWorkspaceWidth = fitted.workspaceWidth;
					} else if (nextWorkspaceMode !== "collapsed") {
						nextWorkspaceMode = "collapsed";
					}
				}
			}
			if (
				state.sidebarCollapsed === collapsed
				&& state.workspaceMode === nextWorkspaceMode
				&& state.workspaceWidth === nextWorkspaceWidth
			) return;
			set({
				sidebarCollapsed: collapsed,
				workspaceMode: nextWorkspaceMode,
				workspaceWidth: nextWorkspaceWidth,
			});
		},

		setWorkspaceMode: (mode, viewportWidth) => {
			const state = get();
			let nextSidebarCollapsed = state.sidebarCollapsed;
			let nextWorkspaceMode = mode;
			let nextWorkspaceWidth = state.workspaceWidth;
			if (typeof window !== "undefined") {
				const effectiveViewportWidth = viewportWidth ?? window.innerWidth;
				// Browser narrow screens use an overlay. Native windows keep the
				// fitted split or close it; shrinking the window is not a maximize action.
				nextWorkspaceMode = resolveWorkspaceModeForViewport(nextWorkspaceMode, effectiveViewportWidth, Boolean(window.innoDesktop));
				const fitted = fitPanelLayout(
					effectiveViewportWidth,
					nextSidebarCollapsed,
					nextWorkspaceMode,
					nextWorkspaceWidth,
					hasWorkbenchSidebar(effectiveViewportWidth, Boolean(window.innoDesktop)),
					state.sidebarWidth,
				);
				if (!fitted) return;
				nextSidebarCollapsed = fitted.sidebarCollapsed;
				nextWorkspaceMode = fitted.workspaceMode;
				nextWorkspaceWidth = fitted.workspaceWidth;
			}
			if (
				state.sidebarCollapsed === nextSidebarCollapsed
				&& state.workspaceMode === nextWorkspaceMode
				&& state.workspaceWidth === nextWorkspaceWidth
			) return;
			set({
				sidebarCollapsed: nextSidebarCollapsed,
				workspaceMode: nextWorkspaceMode,
				workspaceWidth: nextWorkspaceWidth,
			});
		},

		setWorkspaceWidth: (width, viewportWidth, persist = true) => {
			const state = get();
			let nextWorkspaceWidth = Math.max(240, Math.min(920, Math.round(width)));
			let nextSidebarCollapsed = state.sidebarCollapsed;
			let nextWorkspaceMode = state.workspaceMode;
			if (typeof window !== "undefined") {
				const effectiveViewportWidth = viewportWidth ?? window.innerWidth;
				const fitted = fitPanelLayout(
					effectiveViewportWidth,
					nextSidebarCollapsed,
					nextWorkspaceMode,
					nextWorkspaceWidth,
					hasWorkbenchSidebar(effectiveViewportWidth, Boolean(window.innoDesktop)),
					state.sidebarWidth,
				);
				if (fitted) {
					nextSidebarCollapsed = fitted.sidebarCollapsed;
					nextWorkspaceMode = fitted.workspaceMode;
					nextWorkspaceWidth = fitted.workspaceWidth;
				} else if (nextWorkspaceMode !== "collapsed" && nextWorkspaceMode !== "full") {
					nextWorkspaceMode = "collapsed";
				}
			}
			if (
				state.workspaceWidth === nextWorkspaceWidth
				&& state.sidebarCollapsed === nextSidebarCollapsed
				&& state.workspaceMode === nextWorkspaceMode
			) return;
			set({
				sidebarCollapsed: nextSidebarCollapsed,
				workspaceMode: nextWorkspaceMode,
				workspaceWidth: nextWorkspaceWidth,
			});
			if (persist !== "none") {
				persistWidthPreference(
					WORKSPACE_WIDTH_STORAGE_KEY,
					nextWorkspaceWidth,
					persist,
					() => workspaceWidthSaveTimer,
					(timer) => {
						workspaceWidthSaveTimer = timer;
					},
				);
			}
		},

		toggleWorkspace: () => {
			get().setWorkspaceMode(get().workspaceMode === "collapsed" ? "half" : "collapsed");
		},
	}));
}

export const useAppStore = createAppStore();
