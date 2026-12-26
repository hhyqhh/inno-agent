import { create } from "zustand";
import { saveThemeSettings } from "../api/settings.js";
import { getDesktopBridge } from "../platform/desktop-bridge.js";

export type ThemeId = "light" | "dark";
export type ThemePreference = ThemeId | "system";
export const THEME_IDS: ThemeId[] = ["light", "dark"];
const STORAGE_KEY = "inno.theme";

/** Preview swatch colors for the theme picker UI. */
export const THEME_PREVIEW_COLORS: Record<ThemeId, string> = {
	light: "#f8fafd",
	dark: "#171717",
};

/** Retired and unknown theme preferences keep the existing light fallback. */
export function normalizeThemeId(value: string | null | undefined): ThemePreference {
	return value === "dark" || value === "system" ? value : "light";
}

const systemTheme = typeof window !== "undefined" ? window.matchMedia?.("(prefers-color-scheme: dark)") : undefined;
function resolveTheme(preference: ThemePreference): ThemeId {
	return preference === "system" ? (systemTheme?.matches ? "dark" : "light") : preference;
}

function applyThemeToDOM(id: ThemeId): void {
	if (typeof document === "undefined") return;
	const html = document.documentElement;
	html.setAttribute("data-theme", id);
	html.classList.toggle("dark", id === "dark");
	html.style.colorScheme = id;
}

export interface ThemeState {
	// Keep the saved preference separate from the effective two-color theme:
	// editors/terminals still receive light or dark, never a third palette.
	preference: ThemePreference;
	current: ThemeId;
	isSaving: boolean;
	apply: (id: string) => void;
	refreshSystemTheme: () => void;
	save: (id: ThemePreference) => Promise<void>;
	isDark: (id?: ThemeId) => boolean;
}

const initialPreference = normalizeThemeId(
	typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null,
);

export const useThemeStore = create<ThemeState>()((set, get) => {
	const applyResolved = (id: ThemeId): void => {
		applyThemeToDOM(id);
		set({ current: id });
	};

	return {
		preference: initialPreference,
		current: resolveTheme(initialPreference),
		isSaving: false,

		/** One owner applies the preference to web content and native chrome. */
		apply(id: string): void {
			const next = normalizeThemeId(id);
			if (typeof localStorage !== "undefined") {
				localStorage.setItem(STORAGE_KEY, next);
			}
			const resolved = resolveTheme(next);
			applyThemeToDOM(resolved);
			set({ preference: next, current: resolved });
			// macOS otherwise keeps its system-dark frame around a light renderer.
			// Returning to system can change matchMedia only after the native override
			// is removed; use the IPC result for the initial resolved appearance too.
			void getDesktopBridge()?.setThemePreference?.(next).then((nativeResolved) => {
				if (get().preference === next && (nativeResolved === "light" || nativeResolved === "dark")) {
					applyResolved(nativeResolved);
				}
			}).catch(() => undefined);
		},

		refreshSystemTheme(): void {
			if (get().preference === "system") {
				applyResolved(resolveTheme("system"));
			}
		},

		/** Apply + persist through the existing theme settings endpoint. */
		async save(id: ThemePreference): Promise<void> {
			get().apply(id);
			set({ isSaving: true });
			try {
				await saveThemeSettings(id);
			} catch {
				// best-effort — localStorage is the real source of truth
			} finally {
				set({ isSaving: false });
			}
		},

		isDark(id?: ThemeId): boolean {
			return (id ?? get().current) === "dark";
		},
	};
});

systemTheme?.addEventListener("change", () => useThemeStore.getState().refreshSystemTheme());
// The main and search windows share one preference without separate writers.
if (typeof window !== "undefined") {
	window.addEventListener("storage", (event) => {
		if (event.key === STORAGE_KEY) useThemeStore.getState().apply(event.newValue ?? "light");
	});
}
// Apply before first React render, including native window appearance.
useThemeStore.getState().apply(useThemeStore.getState().preference);
