import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { loadJobs, loadNotebook } = vi.hoisted(() => ({ loadJobs: vi.fn(), loadNotebook: vi.fn() }));
vi.mock("../stores/jobs-store.js", () => ({ useJobsStore: { getState: () => ({ load: loadJobs }) } }));
vi.mock("../stores/notebook-store.js", () => ({ useNotebookStore: { getState: () => ({ loadAll: loadNotebook }) } }));
vi.mock("../stores/learner-store.js", () => ({ useLearnerStore: {} }));
vi.mock("../stores/plugins-store.js", () => ({ usePluginsStore: {} }));
vi.mock("../stores/skills-store.js", () => ({ useSkillsStore: {} }));

const modules = [
	"./Notebook.js", "./notebook/NotebookSidebar.js", "./SkillsPanel.js", "./PluginsPanel.js", "./LearnerProfilePanel.js",
	"./JobsPanel.js", "./settings/SettingsOverlay.js", "./SearchPanel.js",
];
const expectedIdleSteps = [
	["./Notebook.js", "./notebook/NotebookSidebar.js"],
	["./SkillsPanel.js"],
	["./PluginsPanel.js"],
	["./LearnerProfilePanel.js"],
	["./JobsPanel.js"],
	["./settings/SettingsOverlay.js"],
	["./SearchPanel.js"],
];
const loaded: string[] = [];

function mockWindow(withIdle = true) {
	let nextHandle = 0;
	const pending = new Map<number, () => void>();
	const schedule = (callback: () => void) => {
		pending.set(++nextHandle, callback);
		return nextHandle;
	};
	const cancel = (handle: number) => pending.delete(handle);
	const win = {
		requestIdleCallback: withIdle ? vi.fn(schedule) : undefined,
		cancelIdleCallback: withIdle ? vi.fn(cancel) : undefined,
		setTimeout: vi.fn(schedule),
		clearTimeout: vi.fn(cancel),
	};
	vi.stubGlobal("window", win);
	return {
		...win,
		pending,
		runNext() {
			expect(pending.size).toBe(1);
			const [handle, run] = pending.entries().next().value!;
			pending.delete(handle);
			run();
		},
	};
}

describe("idle page preloading", () => {
	beforeEach(() => {
		vi.resetModules();
		loaded.length = 0;
		for (const path of modules) {
			vi.doMock(path, () => {
				loaded.push(path);
				return {};
			});
		}
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		for (const path of modules) vi.doUnmock(path);
		vi.clearAllMocks();
	});

	it("starts at most one lazy chunk per idle callback and never loads backing data speculatively", async () => {
		const win = mockWindow();
		const { scheduleIdlePagePreload } = await import("./page-prefetch.js");
		scheduleIdlePagePreload();
		scheduleIdlePagePreload();
		const expectedLoaded: string[] = [];
		for (const step of expectedIdleSteps) {
			win.runNext();
			await vi.dynamicImportSettled();
			expectedLoaded.push(...step);
			expect(loaded).toEqual(expectedLoaded);
		}
		expect(win.pending.size).toBe(0);
		expect(loadNotebook).not.toHaveBeenCalled();
		expect(loadJobs).not.toHaveBeenCalled();
	});

	it("waits for a slow import but lets hover or focus prefetch a different page immediately", async () => {
		const win = mockWindow();
		const notebook = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		const jobs = Promise.withResolvers<void>();
		vi.doMock("./Notebook.js", async () => {
			started.resolve();
			await notebook.promise;
			return {};
		});
		vi.doMock("./JobsPanel.js", () => {
			jobs.resolve();
			return {};
		});
		const { prefetchPage, scheduleIdlePagePreload } = await import("./page-prefetch.js");
		const cancel = scheduleIdlePagePreload();
		win.runNext();
		await started.promise;
		expect(win.pending.size).toBe(0);
		prefetchPage("jobs");
		expect(loadJobs).toHaveBeenCalledOnce();
		await jobs.promise;
		cancel();
		notebook.resolve();
		await vi.dynamicImportSettled();
		expect(loaded).toEqual(["./notebook/NotebookSidebar.js"]);
		expect(win.pending.size).toBe(0);
		scheduleIdlePagePreload();
		win.runNext();
		await vi.dynamicImportSettled();
		expect(loaded).toEqual(["./notebook/NotebookSidebar.js", "./SkillsPanel.js"]);
	});

	it.each([true, false])("releases a cancelled schedule for later remount (idle callback available: %s)", async (withIdle) => {
		const win = mockWindow(withIdle);
		const { scheduleIdlePagePreload } = await import("./page-prefetch.js");
		const cancel = scheduleIdlePagePreload();
		cancel();
		expect(win.pending.size).toBe(0);
		expect(withIdle ? win.cancelIdleCallback : win.clearTimeout).toHaveBeenCalledOnce();
		const stop = scheduleIdlePagePreload();
		cancel();
		win.runNext();
		await vi.dynamicImportSettled();
		expect(loaded).toEqual(["./Notebook.js", "./notebook/NotebookSidebar.js"]);
		stop();
		expect(win.pending.size).toBe(0);
	});

	it("continues after a failed chunk and permits an explicit retry", async () => {
		const win = mockWindow();
		vi.doMock("./Notebook.js", () => { throw new Error("temporary load failure"); });
		const { prefetchPage, scheduleIdlePagePreload } = await import("./page-prefetch.js");
		const cancel = scheduleIdlePagePreload();
		win.runNext();
		await vi.dynamicImportSettled();
		win.runNext();
		await vi.dynamicImportSettled();
		expect(loaded).toEqual(["./notebook/NotebookSidebar.js", "./SkillsPanel.js"]);
		vi.doMock("./Notebook.js", () => {
			loaded.push("./Notebook.js");
			return {};
		});
		prefetchPage("notebook");
		await vi.dynamicImportSettled();
		expect(loadNotebook).toHaveBeenCalledOnce();
		expect(loaded).toEqual(["./notebook/NotebookSidebar.js", "./SkillsPanel.js", "./Notebook.js"]);
		cancel();
	});
});
