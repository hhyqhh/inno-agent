import type { AppPage } from "../stores/app-store.js";
import { pluginsStore } from "../stores/plugins-store.js";
import { skillsStore } from "../stores/skills-store.js";

export type FeaturePageId = Exclude<AppPage, "chat">;
export type PreloadableModuleId = FeaturePageId | "settings" | "search";

const MODULE_LOADERS: Record<PreloadableModuleId, () => Promise<unknown>> = {
	skills: () => import("./SkillsPanel.js"),
	plugins: () => import("./PluginsPanel.js"),
	settings: () => import("./settings/SettingsOverlay.js"),
	search: () => import("./SearchPanel.js"),
};

const preloadedModules = new Set<PreloadableModuleId>();
let idlePreloadScheduled = false;

export function preloadModuleChunk(id: PreloadableModuleId): void {
	if (preloadedModules.has(id)) return;
	preloadedModules.add(id);
	void MODULE_LOADERS[id]().catch(() => {
		preloadedModules.delete(id);
	});
}

export function prefetchPage(page: FeaturePageId): void {
	preloadModuleChunk(page);
	switch (page) {
		case "skills":
			if (!skillsStore.hasLoaded && !skillsStore.isLoading) {
				void skillsStore.load();
			}
			break;
		case "plugins":
			if (!pluginsStore.hasLoaded && !pluginsStore.isLoading) {
				void pluginsStore.load();
			}
			break;
	}
}

export function scheduleIdlePagePreload(): () => void {
	if (idlePreloadScheduled || typeof window === "undefined") return () => {};
	idlePreloadScheduled = true;

	const targets: PreloadableModuleId[] = [
		"skills",
		"plugins",
		"settings",
		"search",
	];
	let cancelled = false;
	let idleHandle: number | null = null;
	let timerHandle: number | null = null;

	const run = () => {
		if (cancelled) return;
		for (const id of targets) {
			preloadModuleChunk(id);
		}
	};

	const win = window as Window & {
		requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
		cancelIdleCallback?: (id: number) => void;
	};

	if (typeof win.requestIdleCallback === "function") {
		idleHandle = win.requestIdleCallback(run, { timeout: 2000 });
	} else {
		timerHandle = window.setTimeout(run, 400);
	}

	return () => {
		cancelled = true;
		if (idleHandle !== null && typeof win.cancelIdleCallback === "function") {
			win.cancelIdleCallback(idleHandle);
		}
		if (timerHandle !== null) {
			window.clearTimeout(timerHandle);
		}
	};
}
