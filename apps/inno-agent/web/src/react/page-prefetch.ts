import type { AppPage } from "../stores/app-store.js";
import { useJobsStore } from "../stores/jobs-store.js";
import { useLearnerStore } from "../stores/learner-store.js";
import { useNotebookStore } from "../stores/notebook-store.js";
import { usePluginsStore } from "../stores/plugins-store.js";
import { useSkillsStore } from "../stores/skills-store.js";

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
		case "notebook": {
			const notebook = useNotebookStore.getState();
			if (!notebook.hasLoadedPages && !notebook.isLoadingPages) {
				void notebook.loadAll();
			}
			break;
		}
		case "skills": {
			const skills = useSkillsStore.getState();
			if (!skills.hasLoaded && !skills.isLoading) {
				void skills.load();
			}
			break;
		}
		case "plugins": {
			const plugins = usePluginsStore.getState();
			if (!plugins.hasLoaded && !plugins.isLoading) {
				void plugins.load();
			}
			break;
		}
		case "learner": {
			const learner = useLearnerStore.getState();
			if (!learner.hasLoaded && !learner.isLoading) {
				void learner.load();
			}
			break;
		}
		case "jobs": {
			const jobs = useJobsStore.getState();
			if (!jobs.hasLoaded && !jobs.isLoading) {
				void jobs.load();
			}
			break;
		}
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
