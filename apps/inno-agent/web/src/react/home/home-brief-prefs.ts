export const HOME_BRIEF_DISPLAY_MODE_STORAGE_KEY = "inno.homeBriefDisplayMode";
export const HOME_BRIEF_COLLAPSED_STORAGE_KEY = "inno.homeBriefCollapsed";
export const HOME_BRIEF_DISPLAY_MODE_CHANGED_EVENT = "inno:home-brief-display-mode-changed";

export type HomeBriefDisplayMode = "collapsed" | "expanded" | "remember" | "hidden";

export function isHomeBriefDisplayMode(value: unknown): value is HomeBriefDisplayMode {
	return value === "collapsed" || value === "expanded" || value === "remember" || value === "hidden";
}

export function readHomeBriefDisplayMode(): HomeBriefDisplayMode {
	try {
		if (typeof window === "undefined") return "collapsed";
		const saved = window.localStorage.getItem(HOME_BRIEF_DISPLAY_MODE_STORAGE_KEY);
		return isHomeBriefDisplayMode(saved) ? saved : "collapsed";
	} catch {
		return "collapsed";
	}
}

export function writeHomeBriefDisplayMode(mode: HomeBriefDisplayMode): void {
	if (typeof window === "undefined") return;
	try {
		window.localStorage.setItem(HOME_BRIEF_DISPLAY_MODE_STORAGE_KEY, mode);
	} catch {
		// Keep the in-memory choice when storage is unavailable.
	}
	window.dispatchEvent(new CustomEvent<HomeBriefDisplayMode>(HOME_BRIEF_DISPLAY_MODE_CHANGED_EVENT, { detail: mode }));
}

export function readHomeBriefCollapsed(): boolean {
	try {
		// Default to collapsed until the user explicitly expands and stores "0".
		return typeof window === "undefined" || window.localStorage.getItem(HOME_BRIEF_COLLAPSED_STORAGE_KEY) !== "0";
	} catch {
		return true;
	}
}

export function writeHomeBriefCollapsed(collapsed: boolean): void {
	if (typeof window === "undefined") return;
	try {
		window.localStorage.setItem(HOME_BRIEF_COLLAPSED_STORAGE_KEY, collapsed ? "1" : "0");
	} catch {
		// Preference stays in memory when storage is unavailable.
	}
}

export function resolveInitialBriefCollapsed(mode: HomeBriefDisplayMode): boolean {
	if (mode === "expanded") return false;
	if (mode === "remember") return readHomeBriefCollapsed();
	return true;
}
