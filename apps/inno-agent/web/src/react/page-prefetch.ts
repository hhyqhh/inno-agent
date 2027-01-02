import type { AppPage } from "../stores/app-store.js";
import { useJobsStore } from "../stores/jobs-store.js";
import { useLearnerStore } from "../stores/learner-store.js";
import { useNotebookStore } from "../stores/notebook-store.js";
import { usePluginsStore } from "../stores/plugins-store.js";
import { useSkillsStore } from "../stores/skills-store.js";

export type FeaturePageId = Exclude<AppPage, "chat">;
type PreloadableModuleId = FeaturePageId | "settings" | "search";

const MODULE_LOADERS: Record<PreloadableModuleId, () => Promise<unknown>> = {
	notebook: () => Promise.all([import("./Notebook.js"), import("./notebook/NotebookSidebar.js")]),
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
function preloadModuleChunk(id: PreloadableModuleId): Promise<unknown> | undefined {
	if (preloadedModules.has(id)) return;
	preloadedModules.add(id);
	return MODULE_LOADERS[id]().catch(() => {
		// Allow a future attempt to retry if the transient chunk fetch failed.
		preloadedModules.delete(id);
	});
}

/**
 * Warm both the JS chunk and the backing store for a feature page when the user
 * hovers or focuses its navigation trigger.
 */
export function prefetchPage(page: FeaturePageId): void {
	void preloadModuleChunk(page);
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

	const targets = Object.keys(MODULE_LOADERS) as PreloadableModuleId[];
	let cancelled = false;
	let idleHandle: number | null = null;
	let timerHandle: number | null = null;

	const win = window as Window & {
		requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
		cancelIdleCallback?: (id: number) => void;
	};

	function scheduleNext() {
		if (cancelled) return;
		// Hover/focus may have warmed a later page while the previous import
		// was in flight. Only queue pages that still need work.
		while (targets.length && preloadedModules.has(targets[0]!)) targets.shift();
		if (!targets.length) {
			cancel();
			return;
		}
		if (typeof win.requestIdleCallback === "function") {
			idleHandle = win.requestIdleCallback(run, { timeout: 2000 });
		} else {
			timerHandle = window.setTimeout(run, 400);
		}
	}

	async function run() {
		if (cancelled) return;
		idleHandle = null;
		timerHandle = null;
		// Import also evaluates the module. Wait for it to finish before asking
		// for a new idle slot so large chunks cannot all land in the same frame.
		await preloadModuleChunk(targets.shift()!);
		scheduleNext();
	}

	function cancel() {
		if (cancelled) return;
		cancelled = true;
		idlePreloadScheduled = false;
		if (idleHandle !== null && typeof win.cancelIdleCallback === "function") {
			win.cancelIdleCallback(idleHandle);
		}
		if (timerHandle !== null) {
			window.clearTimeout(timerHandle);
		}
	}

	scheduleNext();
	return cancel;
}
