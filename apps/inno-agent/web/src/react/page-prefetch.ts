import type { AppPage } from "../stores/app-store.js";
import { jobsStore } from "../stores/jobs-store.js";
import { learnerStore } from "../stores/learner-store.js";
import { notebookStore } from "../stores/notebook-store.js";
import { pluginsStore } from "../stores/plugins-store.js";
import { skillsStore } from "../stores/skills-store.js";

export type FeaturePageId = Exclude<AppPage, "chat">;
export type PreloadableModuleId = FeaturePageId | "settings" | "search";

const MODULE_LOADERS: Record<PreloadableModuleId, () => Promise<unknown>> = {
	notebook: () => import("./Notebook.js"),
	skills: () => import("./SkillsPanel.js"),
	plugins: () => import("./PluginsPanel.js"),
	learner: () => import("./LearnerProfilePanel.js"),
	jobs: () => import("./JobsPanel.js"),
	settings: () => import("./settings/SettingsOverlay.js"),
	search: () => import("./SearchPanel.js"),
};

const preloadedModules = new Set<PreloadableModuleId>();
let idlePreloadScheduled = false;

/**
 * Trigger a best-effort dynamic import for a lazy page/overlay chunk so that
 * switching to it later does not pause on Suspense.
 */
export function preloadModuleChunk(id: PreloadableModuleId): void {
	if (preloadedModules.has(id)) return;
	preloadedModules.add(id);
	void MODULE_LOADERS[id]().catch(() => {
		// Allow a future attempt to retry if the transient chunk fetch failed.
		preloadedModules.delete(id);
	});
}

/**
 * Warm both the JS chunk and the backing store for a feature page when the user
 * hovers or focuses its navigation trigger.
 */
export function prefetchPage(page: FeaturePageId): void {
	preloadModuleChunk(page);
	switch (page) {
		case "notebook":
			if (!notebookStore.hasLoadedPages && !notebookStore.isLoadingPages) {
				void notebookStore.loadAll();
			}
			break;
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
		case "learner":
			if (!learnerStore.hasLoaded && !learnerStore.isLoading) {
				void learnerStore.load();
			}
			break;
		case "jobs":
			if (!jobsStore.hasLoaded && !jobsStore.isLoading) {
				void jobsStore.load();
			}
			break;
	}
}

/**
 * After cold-start first paint settles, warm lazy page chunks during browser
 * idle time without competing with initial chat/session loading.
 */
export function scheduleIdlePagePreload(): () => void {
	if (idlePreloadScheduled || typeof window === "undefined") return () => {};
	idlePreloadScheduled = true;

	const targets: PreloadableModuleId[] = [
		"notebook",
		"skills",
		"plugins",
		"learner",
		"jobs",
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
