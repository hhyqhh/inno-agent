import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
	getWorkspaceTree: vi.fn(),
	getWorkspaceActivity: vi.fn(),
	getWorkspaceFile: vi.fn(),
	createWorkspaceItem: vi.fn(),
	renameWorkspaceItem: vi.fn(),
	deleteWorkspaceItem: vi.fn(),
	moveWorkspaceItem: vi.fn(),
	uploadWorkspaceFiles: vi.fn(),
	saveWorkspaceFile: vi.fn(),
	uploadWorkspaceSkill: vi.fn(),
	inlineWorkspaceHtml: vi.fn(),
}));

vi.mock("../api/workspace.js", () => api);

import {
	createWorkspaceStore,
	getActivePreviewTab,
	isStartTab,
	isStartTabKey,
	previewTabKey,
	useWorkspaceStore,
} from "./workspace-store.js";
import type { WorkspaceFileDetail, WorkspaceTree } from "../types/workspace.js";

function fileDetail(path: string, content: string): WorkspaceFileDetail {
	return {
		path,
		name: path.split("/").pop() || path,
		kind: "text",
		mimeType: "text/plain",
		size: content.length,
		updatedAt: "2026-01-01T00:00:00.000Z",
		content,
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: Error) => void;
	const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
	return { promise, resolve, reject };
}

const TREE: WorkspaceTree = {
	name: "Project", path: "", root: "project", type: "directory",
	children: [
		{ name: "a.ts", path: "a.ts", type: "file" },
		{ name: "b.md", path: "b.md", type: "file" },
		{ name: "docs", path: "docs", type: "directory", children: [] },
	],
};

const activeTab = (store = useWorkspaceStore) => getActivePreviewTab(store.getState());

describe("workspace preview tabs", () => {
	beforeEach(async () => {
		vi.clearAllMocks();
		useWorkspaceStore.getState().clearWordEditCloseGuard();
		useWorkspaceStore.getState().closeAllPreviews();
		useWorkspaceStore.setState({ activeWorkspaceId: "reset", recentFiles: [] });
		api.getWorkspaceTree.mockResolvedValue(TREE);
		api.getWorkspaceActivity.mockResolvedValue({ files: [], trackingIncomplete: false });
		api.getWorkspaceFile.mockImplementation(async (path: string) => fileDetail(path, `content of ${path}`));
		api.saveWorkspaceFile.mockResolvedValue({ path: "", saved: true, size: 0, updatedAt: "2026-01-02T00:00:00.000Z", contentHash: "d".repeat(64) });
		await useWorkspaceStore.getState().setActiveWorkspace(null);
	});

	afterEach(() => {
		vi.resetAllMocks();
	});

	it("never opens a same-named file in a workspace selected while creation was pending", async () => {
		const store = createWorkspaceStore();
		const pending = deferred<void>();
		api.createWorkspaceItem.mockReturnValueOnce(pending.promise);
		await store.getState().setActiveWorkspace("one");
		const creating = store.getState().createItem("", "report.md", "file");
		await store.getState().setActiveWorkspace("two");
		pending.resolve();
		await creating;
		expect(api.createWorkspaceItem).toHaveBeenCalledWith("report.md", "file", "one");
		expect(api.getWorkspaceFile).not.toHaveBeenCalled();
		expect(store.getState().previewTabs).toEqual([]);
	});

	it("propagates a failed creation so callers cannot announce success", async () => {
		api.createWorkspaceItem.mockRejectedValueOnce(new Error("already exists"));
		await expect(useWorkspaceStore.getState().createItem("", "docs", "directory")).rejects.toThrow("already exists");
		expect(useWorkspaceStore.getState().isMutating).toBe(false);
	});

	it("does not implicitly open a file when the tree loads", () => {
		expect(useWorkspaceStore.getState().previewTabs).toEqual([]);
		expect(useWorkspaceStore.getState().activePreviewPath).toBeNull();
	});
	it("keeps file drafts while visiting chat and selects preview for explicit file or start opens", async () => {
		await useWorkspaceStore.getState().selectFile("a.ts");
		useWorkspaceStore.getState().startEditing();
		useWorkspaceStore.getState().updateEditBuffer("draft");
		useWorkspaceStore.getState().setActiveSurface("conversation");
		expect(activeTab()?.editBuffer).toBe("draft");
		expect(useWorkspaceStore.getState().activePreviewPath).toBe("a.ts");
		useWorkspaceStore.getState().activatePreview("a.ts");
		expect(useWorkspaceStore.getState().activeSurface).toBe("preview");
		useWorkspaceStore.getState().setActiveSurface("conversation");
		useWorkspaceStore.getState().openStartPage();
		expect(useWorkspaceStore.getState().activeSurface).toBe("preview");
		expect(useWorkspaceStore.getState().previewTabs[0].editBuffer).toBe("draft");
	});
	it("does not steal focus from the conversation when a pending preview finishes loading", async () => {
		const pending = deferred<WorkspaceFileDetail>();
		api.getWorkspaceFile.mockReturnValueOnce(pending.promise);
		const opening = useWorkspaceStore.getState().selectFile("a.ts");
		useWorkspaceStore.getState().setActiveSurface("conversation");
		pending.resolve(fileDetail("a.ts", "loaded"));
		await opening;
		expect(useWorkspaceStore.getState().activeSurface).toBe("conversation");
		expect(activeTab()?.file?.content).toBe("loaded");
	});
	it("keeps a single start page separate from files and retains drafts", async () => {
		await useWorkspaceStore.getState().selectFile("a.ts");
		useWorkspaceStore.getState().startEditing();
		useWorkspaceStore.getState().updateEditBuffer("draft");
		useWorkspaceStore.getState().openStartPage();
		useWorkspaceStore.getState().openStartPage();
		expect(useWorkspaceStore.getState().previewTabs.filter((tab) => !isStartTab(tab)).map((tab) => tab.path)).toEqual(["a.ts"]);
		expect(useWorkspaceStore.getState().previewTabs.filter(isStartTab)).toHaveLength(1);
		expect(activeTab()?.file ?? null).toBeNull();
		useWorkspaceStore.getState().activatePreview("a.ts");
		expect(activeTab()?.editBuffer).toBe("draft");
		expect(api.getWorkspaceFile).toHaveBeenCalledTimes(1);
	});
	it("opens a fresh start page per plus click while openStartPage reuses", () => {
		useWorkspaceStore.getState().newStartPage();
		useWorkspaceStore.getState().newStartPage();
		expect(useWorkspaceStore.getState().previewTabs.filter(isStartTab)).toHaveLength(2);
		expect(useWorkspaceStore.getState().previewTabs[0].path).not.toBe(useWorkspaceStore.getState().previewTabs[1].path);
		expect(isStartTabKey(useWorkspaceStore.getState().activePreviewPath)).toBe(true);
		useWorkspaceStore.getState().openStartPage();
		expect(useWorkspaceStore.getState().previewTabs.filter(isStartTab)).toHaveLength(2);
	});
	it("navigates the active start tab in place when a file is opened from a start page", async () => {
		await useWorkspaceStore.getState().selectFile("a.ts");
		useWorkspaceStore.getState().startEditing();
		useWorkspaceStore.getState().updateEditBuffer("draft");
		useWorkspaceStore.getState().openStartPage();
		await useWorkspaceStore.getState().selectFile("b.md", undefined, null, { replaceStartTab: true });
		expect(useWorkspaceStore.getState().previewTabs.map((tab) => tab.path)).toEqual(["a.ts", "b.md"]);
		expect(useWorkspaceStore.getState().activePreviewPath).toBe("b.md");
		expect(activeTab()?.file?.content).toBe("content of b.md");
		expect(useWorkspaceStore.getState().previewTabs[0].editBuffer).toBe("draft");
	});
	it("retires the start page and reuses the open tab when the file is already open", async () => {
		await useWorkspaceStore.getState().selectFile("a.ts");
		useWorkspaceStore.getState().openStartPage();
		await useWorkspaceStore.getState().selectFile("a.ts", undefined, null, { replaceStartTab: true });
		expect(useWorkspaceStore.getState().previewTabs).toHaveLength(1);
		expect(useWorkspaceStore.getState().activePreviewPath).toBe("a.ts");
		expect(useWorkspaceStore.getState().previewTabs.filter(isStartTab)).toHaveLength(0);
	});
	it("records successful opens once per file, scoped to the owning workspace", async () => {
		await useWorkspaceStore.getState().selectFile("a.ts");
		await useWorkspaceStore.getState().selectFile("b.md");
		useWorkspaceStore.getState().activatePreview("a.ts");
		expect(useWorkspaceStore.getState().recentFiles.map((file) => file.path)).toEqual(["a.ts", "b.md"]);
		api.getWorkspaceFile.mockRejectedValueOnce(new Error("missing"));
		await useWorkspaceStore.getState().selectFile("missing.txt");
		expect(useWorkspaceStore.getState().recentFiles).toHaveLength(2);
		await useWorkspaceStore.getState().setActiveWorkspace("other");
		await useWorkspaceStore.getState().selectFile("a.ts");
		expect(useWorkspaceStore.getState().recentFiles.map((file) => file.workspaceId)).toEqual(["other", null, null]);
	});
	it("clears the previous workspace's tree before loading another start page", async () => {
		const pending = deferred<WorkspaceTree>(); api.getWorkspaceTree.mockReturnValueOnce(pending.promise);
		const load = useWorkspaceStore.getState().setActiveWorkspace("other");
		expect(useWorkspaceStore.getState().tree).toBeNull();
		pending.resolve(TREE); await load;
	});

	it("opens one tab per file and reuses the tab on repeat selection", async () => {
		await useWorkspaceStore.getState().selectFile("a.ts");
		await useWorkspaceStore.getState().selectFile("b.md");
		await useWorkspaceStore.getState().selectFile("a.ts");
		expect(useWorkspaceStore.getState().previewTabs.map((tab) => tab.path)).toEqual(["a.ts", "b.md"]);
		expect(useWorkspaceStore.getState().activePreviewPath).toBe("a.ts");
		expect(api.getWorkspaceFile).toHaveBeenCalledTimes(3);
		expect(useWorkspaceStore.getState().previewTabs[0].file?.content).toBe("content of a.ts");
		expect(useWorkspaceStore.getState().previewTabs[1].file?.content).toBe("content of b.md");
	});

	it("reloads an existing tab after an external file update without duplicating it", async () => {
		await useWorkspaceStore.getState().selectFile("a.ts");
		api.getWorkspaceFile.mockResolvedValueOnce(fileDetail("a.ts", "updated by agent"));
		await useWorkspaceStore.getState().loadTree();
		await useWorkspaceStore.getState().selectFile("a.ts");
		expect(useWorkspaceStore.getState().previewTabs).toHaveLength(1);
		expect(activeTab()?.file?.content).toBe("updated by agent");
	});

	it("does not replace an editing tab's content or draft when the file is reopened", async () => {
		await useWorkspaceStore.getState().selectFile("a.ts");
		useWorkspaceStore.getState().startEditing();
		useWorkspaceStore.getState().updateEditBuffer("unsaved draft");
		await useWorkspaceStore.getState().selectFile("b.md");
		await useWorkspaceStore.getState().selectFile("a.ts");
		expect(activeTab()?.file?.content).toBe("content of a.ts");
		expect(activeTab()?.editBuffer).toBe("unsaved draft");
		expect(activeTab()?.isEditing).toBe(true);
		expect(api.getWorkspaceFile).toHaveBeenCalledTimes(2);
	});

	it("does not let an earlier load overwrite a newer file-open response", async () => {
		const oldRead = deferred<WorkspaceFileDetail>();
		api.getWorkspaceFile.mockReturnValueOnce(oldRead.promise);
		const loading = useWorkspaceStore.getState().selectFile("a.ts");
		api.getWorkspaceFile.mockResolvedValueOnce(fileDetail("a.ts", "latest content"));
		await useWorkspaceStore.getState().selectFile("a.ts");
		oldRead.resolve(fileDetail("a.ts", "old content"));
		await loading;
		expect(useWorkspaceStore.getState().previewTabs).toHaveLength(1);
		expect(activeTab()?.file?.content).toBe("latest content");
		expect(activeTab()?.isLoading).toBe(false);
	});

	it("keeps per-tab edit drafts across tab switches", async () => {
		await useWorkspaceStore.getState().selectFile("a.ts");
		useWorkspaceStore.getState().startEditing();
		useWorkspaceStore.getState().updateEditBuffer("draft a");
		await useWorkspaceStore.getState().selectFile("b.md");
		useWorkspaceStore.getState().startEditing();
		useWorkspaceStore.getState().updateEditBuffer("draft b");
		useWorkspaceStore.getState().activatePreview("a.ts");
		expect(activeTab()?.editBuffer).toBe("draft a");
		expect(activeTab()?.isEditing).toBe(true);
		useWorkspaceStore.getState().activatePreview("b.md");
		expect(activeTab()?.editBuffer).toBe("draft b");
	});

	it("closing a tab activates its neighbour and closing the last clears the selection", async () => {
		await useWorkspaceStore.getState().selectFile("a.ts");
		await useWorkspaceStore.getState().selectFile("b.md");
		await useWorkspaceStore.getState().selectFile("c.ts");
		useWorkspaceStore.getState().closePreview("c.ts");
		expect(useWorkspaceStore.getState().activePreviewPath).toBe("b.md");
		useWorkspaceStore.getState().closePreview("b.md");
		expect(useWorkspaceStore.getState().activePreviewPath).toBe("a.ts");
		useWorkspaceStore.getState().closePreview("a.ts");
		expect(useWorkspaceStore.getState().activePreviewPath).toBeNull();
		expect(useWorkspaceStore.getState().previewTabs).toEqual([]);
	});

	it("closeOtherPreviews keeps only the anchor tab and reactivates it when active was closed", async () => {
		await useWorkspaceStore.getState().selectFile("a.ts");
		await useWorkspaceStore.getState().selectFile("b.md");
		await useWorkspaceStore.getState().selectFile("docs/c.ts");
		useWorkspaceStore.getState().activatePreview("b.md");
		useWorkspaceStore.getState().closeOtherPreviews("a.ts");
		expect(useWorkspaceStore.getState().previewTabs.map((tab) => tab.path)).toEqual(["a.ts"]);
		expect(useWorkspaceStore.getState().activePreviewPath).toBe("a.ts");
	});

	it("closePreviewsToRight drops later tabs but keeps the active tab when it survives", async () => {
		await useWorkspaceStore.getState().selectFile("a.ts");
		await useWorkspaceStore.getState().selectFile("b.md");
		await useWorkspaceStore.getState().selectFile("docs/c.ts");
		useWorkspaceStore.getState().activatePreview("a.ts");
		useWorkspaceStore.getState().closePreviewsToRight("b.md");
		expect(useWorkspaceStore.getState().previewTabs.map((tab) => tab.path)).toEqual(["a.ts", "b.md"]);
		expect(useWorkspaceStore.getState().activePreviewPath).toBe("a.ts");
		await useWorkspaceStore.getState().selectFile("docs/c.ts");
		useWorkspaceStore.getState().activatePreview("docs/c.ts");
		useWorkspaceStore.getState().closePreviewsToRight("b.md");
		expect(useWorkspaceStore.getState().previewTabs.map((tab) => tab.path)).toEqual(["a.ts", "b.md"]);
		expect(useWorkspaceStore.getState().activePreviewPath).toBe("b.md");
	});

	it("closeAllPreviews clears every tab and the active selection", async () => {
		await useWorkspaceStore.getState().selectFile("a.ts");
		await useWorkspaceStore.getState().selectFile("b.md");
		useWorkspaceStore.getState().closeAllPreviews();
		expect(useWorkspaceStore.getState().previewTabs).toEqual([]);
		expect(useWorkspaceStore.getState().activePreviewPath).toBeNull();
	});

	it("wordEditCloseGuard vetoes closing the protected tab and survives bulk closes", async () => {
		await useWorkspaceStore.getState().selectFile("a.ts");
		await useWorkspaceStore.getState().selectFile("b.md");
		await useWorkspaceStore.getState().selectFile("docs/c.ts");
		const guarded = previewTabKey({ path: "b.md", workspaceId: null });
		useWorkspaceStore.getState().setWordEditCloseGuard((tabKey) => tabKey === guarded);
		try {
			useWorkspaceStore.getState().closePreview(guarded);
			expect(useWorkspaceStore.getState().previewTabs.map((tab) => tab.path)).toEqual(["a.ts", "b.md", "docs/c.ts"]);
			useWorkspaceStore.getState().closeOtherPreviews("docs/c.ts");
			expect(useWorkspaceStore.getState().previewTabs.map((tab) => tab.path)).toEqual(["b.md", "docs/c.ts"]);
			useWorkspaceStore.getState().closeAllPreviews();
			expect(useWorkspaceStore.getState().previewTabs.map((tab) => tab.path)).toEqual(["b.md"]);
			expect(useWorkspaceStore.getState().activePreviewPath).toBe(guarded);
		} finally {
			useWorkspaceStore.getState().clearWordEditCloseGuard();
		}
		useWorkspaceStore.getState().closePreview(guarded);
		expect(useWorkspaceStore.getState().previewTabs).toEqual([]);
	});

	it("follows renames in open tabs, including the active path", async () => {
		await useWorkspaceStore.getState().selectFile("docs/a.ts");
		api.renameWorkspaceItem.mockResolvedValue({});
		await useWorkspaceStore.getState().renameItem("docs/a.ts", "b.ts");
		expect(api.renameWorkspaceItem).toHaveBeenCalledWith("docs/a.ts", "docs/b.ts", undefined);
		expect(useWorkspaceStore.getState().previewTabs[0].path).toBe("docs/b.ts");
		expect(useWorkspaceStore.getState().previewTabs[0].name).toBe("b.ts");
		expect(useWorkspaceStore.getState().activePreviewPath).toBe("docs/b.ts");
	});

	it("closes tabs under a deleted directory", async () => {
		await useWorkspaceStore.getState().selectFile("docs/a.ts");
		await useWorkspaceStore.getState().selectFile("b.md");
		api.deleteWorkspaceItem.mockResolvedValue({ deleted: true, path: "docs" });
		await useWorkspaceStore.getState().deleteItem("docs");
		expect(useWorkspaceStore.getState().previewTabs.map((tab) => tab.path)).toEqual(["b.md"]);
		expect(useWorkspaceStore.getState().activePreviewPath).toBe("b.md");
	});

	it("retains tabs and drafts across workspaces and saves to the tab's owner", async () => {
		await useWorkspaceStore.getState().selectFile("a.ts");
		useWorkspaceStore.getState().startEditing();
		useWorkspaceStore.getState().updateEditBuffer("original workspace draft");
		await useWorkspaceStore.getState().setActiveWorkspace("ws-2");
		expect(useWorkspaceStore.getState().previewTabs).toHaveLength(1);
		expect(activeTab()?.editBuffer).toBe("original workspace draft");
		await useWorkspaceStore.getState().selectFile("a.ts");
		expect(useWorkspaceStore.getState().previewTabs).toHaveLength(2);
		expect(activeTab()?.workspaceId ?? null).toBe("ws-2");
		useWorkspaceStore.getState().startEditing();
		useWorkspaceStore.getState().updateEditBuffer("second workspace draft");
		await useWorkspaceStore.getState().setActiveWorkspace("ws-3");
		await useWorkspaceStore.getState().saveFile();
		expect(api.saveWorkspaceFile).toHaveBeenCalledWith("a.ts", "second workspace draft", "ws-2", { expectedUpdatedAt: "2026-01-01T00:00:00.000Z" });
		useWorkspaceStore.getState().activatePreview("a.ts");
		expect(activeTab()?.editBuffer).toBe("original workspace draft");
		useWorkspaceStore.getState().closePreview(previewTabKey({ path: "a.ts", workspaceId: "ws-2" }));
		expect(useWorkspaceStore.getState().previewTabs).toHaveLength(1);
		expect(activeTab()?.editBuffer).toBe("original workspace draft");
	});

	it("opens another workspace's file without changing the current file tree", async () => {
		await useWorkspaceStore.getState().selectFile("a.ts", undefined, "other");
		expect(api.getWorkspaceFile).toHaveBeenCalledWith("a.ts", "other");
		expect(useWorkspaceStore.getState().activeWorkspaceId).toBeNull();
		expect(activeTab()?.workspaceId ?? null).toBe("other");
		expect(useWorkspaceStore.getState().recentFiles[0].workspaceId).toBe("other");
	});

	it.each(["rename", "move", "delete"] as const)("keeps %s scoped to its original workspace across navigation", async (operation) => {
		await useWorkspaceStore.getState().selectFile("a.ts");
		await useWorkspaceStore.getState().selectFile("a.ts", undefined, "other");
		useWorkspaceStore.getState().startEditing();
		useWorkspaceStore.getState().updateEditBuffer("foreign draft");
		const pending = deferred<object>();
		const mutation = operation === "rename" ? api.renameWorkspaceItem : operation === "move" ? api.moveWorkspaceItem : api.deleteWorkspaceItem;
		mutation.mockReturnValueOnce(pending.promise);
		const changing = operation === "rename"
			? useWorkspaceStore.getState().renameItem("a.ts", "b.ts")
			: operation === "move"
				? useWorkspaceStore.getState().moveItem("a.ts", "docs")
				: useWorkspaceStore.getState().deleteItem("a.ts");
		await useWorkspaceStore.getState().setActiveWorkspace("other");
		pending.resolve({}); await changing;
		expect(activeTab()?.file?.path).toBe("a.ts");
		expect(activeTab()?.workspaceId ?? null).toBe("other");
		expect(activeTab()?.editBuffer).toBe("foreign draft");
		expect(useWorkspaceStore.getState().previewTabs.filter((tab) => tab.workspaceId === "other")).toHaveLength(1);
		expect(useWorkspaceStore.getState().previewTabs.find((tab) => !tab.workspaceId)?.path).toBe(operation === "delete" ? undefined : operation === "rename" ? "b.ts" : "docs/a.ts");
		expect(useWorkspaceStore.getState().recentFiles.find((file) => file.workspaceId === "other")?.path).toBe("a.ts");
	});

	it("finishes an owning tab's pending load after navigating without replacing the new selection", async () => {
		const pending = deferred<WorkspaceFileDetail>();
		api.getWorkspaceFile.mockReturnValueOnce(pending.promise);
		const opening = useWorkspaceStore.getState().selectFile("a.ts");
		await useWorkspaceStore.getState().setActiveWorkspace("other");
		await useWorkspaceStore.getState().selectFile("a.ts");
		pending.resolve(fileDetail("a.ts", "first workspace")); await opening;
		expect(activeTab()?.workspaceId ?? null).toBe("other");
		expect(activeTab()?.file?.content).toBe("content of a.ts");
		useWorkspaceStore.getState().activatePreview("a.ts");
		expect(activeTab()?.file?.content).toBe("first workspace");
	});

	it("persists successful open history and ignores malformed stored data", async () => {
		const storage = new Map<string, string>();
		vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) });
		await useWorkspaceStore.getState().selectFile("a.ts", undefined, "other");
		expect(createWorkspaceStore().getState().recentFiles).toMatchObject([{ path: "a.ts", workspaceId: "other" }]);
		storage.set("inno.recentWorkspaceFiles", '[{"path":"../secret","name":"secret","workspaceId":"other","openedAt":1}]');
		expect(createWorkspaceStore().getState().recentFiles).toEqual([]);
		storage.set("inno.recentWorkspaceFiles", "invalid json");
		expect(createWorkspaceStore().getState().recentFiles).toEqual([]);
		vi.unstubAllGlobals();
	});

	it("ignores old workspace activity responses after navigation", async () => {
		const pending = deferred<{ files: { path: string; lastSeenAt: string }[]; trackingIncomplete: boolean }>();
		api.getWorkspaceActivity.mockReturnValueOnce(pending.promise);
		const loading = useWorkspaceStore.getState().loadActivity();
		await useWorkspaceStore.getState().setActiveWorkspace("other");
		pending.resolve({ files: [{ path: "old.md", lastSeenAt: "2026-10-25" }], trackingIncomplete: false });
		await loading;
		expect(useWorkspaceStore.getState().activity.files).toEqual([]);
	});

	it("does not save an inactive text buffer as an empty file", async () => {
		await useWorkspaceStore.getState().selectFile("a.ts");
		expect(await useWorkspaceStore.getState().saveFile()).toBe(false);
		expect(api.saveWorkspaceFile).not.toHaveBeenCalled();
	});

	it("creates a note only in the original workspace and leaves a newly selected tab alone", async () => {
		await useWorkspaceStore.getState().setActiveWorkspace("one");
		const write = deferred<unknown>();
		api.saveWorkspaceFile.mockReturnValueOnce(write.promise);
		const saving = useWorkspaceStore.getState().createTextFile("note.md", "answer");
		await useWorkspaceStore.getState().setActiveWorkspace("two");
		await useWorkspaceStore.getState().selectFile("a.ts");
		write.resolve({ saved: true });
		await saving;
		expect(api.saveWorkspaceFile).toHaveBeenCalledWith("note.md", "answer", "one", { createOnly: true });
		expect(activeTab()?.file?.path).toBe("a.ts");
	});

	it("propagates a note name collision and keeps the old editor intact", async () => {
		await useWorkspaceStore.getState().selectFile("a.ts");
		useWorkspaceStore.getState().startEditing();
		useWorkspaceStore.getState().updateEditBuffer("unsaved");
		api.saveWorkspaceFile.mockRejectedValueOnce(new Error("File already exists"));
		await expect(useWorkspaceStore.getState().createTextFile("a.ts", "answer")).rejects.toThrow("File already exists");
		expect(activeTab()).toMatchObject({ isEditing: true, editBuffer: "unsaved" });
	});

	it("uses the original text hash and retains the edited buffer on a conflict", async () => {
		const contentHash = "a".repeat(64);
		api.getWorkspaceFile.mockResolvedValueOnce({ ...fileDetail("a.ts", "original"), contentHash });
		await useWorkspaceStore.getState().selectFile("a.ts");
		useWorkspaceStore.getState().startEditing();
		useWorkspaceStore.getState().updateEditBuffer("draft");
		api.saveWorkspaceFile.mockRejectedValueOnce(new Error("File changed"));
		expect(await useWorkspaceStore.getState().saveFile()).toBe(false);
		expect(api.saveWorkspaceFile).toHaveBeenCalledWith("a.ts", "draft", undefined, { expectedContentHash: contentHash });
		expect(activeTab()).toMatchObject({ isEditing: true, editBuffer: "draft", isSaving: false, error: "File changed" });
	});

	it("keeps the saved hash when the draft and external file both change before readback", async () => {
		const contentHash = "b".repeat(64);
		await useWorkspaceStore.getState().selectFile("a.ts");
		useWorkspaceStore.getState().startEditing();
		useWorkspaceStore.getState().updateEditBuffer("first");
		api.saveWorkspaceFile.mockResolvedValueOnce({ saved: true, size: 5, updatedAt: "saved", contentHash });
		api.getWorkspaceFile.mockResolvedValueOnce({ ...fileDetail("a.ts", "external"), contentHash: "c".repeat(64) });
		const saving = useWorkspaceStore.getState().saveFile();
		useWorkspaceStore.getState().updateEditBuffer("second");
		await saving;
		expect(activeTab()).toMatchObject({ isEditing: true, editBuffer: "second", file: { contentHash, content: "first" } });
	});

	it("keeps a save owned by its tab when the user switches away mid-save", async () => {
		await useWorkspaceStore.getState().selectFile("a.ts");
		await useWorkspaceStore.getState().selectFile("b.md");
		useWorkspaceStore.getState().activatePreview("a.ts");
		useWorkspaceStore.getState().startEditing();
		useWorkspaceStore.getState().updateEditBuffer("new a");
		let resolveSave!: (value: { path: string; saved: boolean; size: number; updatedAt: string }) => void;
		api.saveWorkspaceFile.mockReturnValue(new Promise((resolve) => { resolveSave = resolve; }));
		const saving = useWorkspaceStore.getState().saveFile();
		// The active tab changes while the save request is still in flight.
		useWorkspaceStore.getState().activatePreview("b.md");
		api.getWorkspaceFile.mockImplementation(async (path: string) => fileDetail(path, `saved ${path}`));
		resolveSave({ path: "a.ts", saved: true, size: 5, updatedAt: "2026-01-01T00:00:00.000Z" });
		await saving;
		const tabA = useWorkspaceStore.getState().previewTabs[0];
		expect(tabA.file?.content).toBe("saved a.ts");
		expect(tabA.isEditing).toBe(false);
		expect(tabA.editBuffer).toBe("");
		const tabB = useWorkspaceStore.getState().previewTabs[1];
		expect(tabB.file?.content).toBe("content of b.md");
		expect(tabB.isEditing).toBe(false);
	});

	it("reports load errors on the tab without dropping it", async () => {
		api.getWorkspaceFile.mockRejectedValueOnce(new Error("boom"));
		await useWorkspaceStore.getState().selectFile("a.ts");
		expect(useWorkspaceStore.getState().previewTabs).toHaveLength(1);
		expect(useWorkspaceStore.getState().previewTabs[0].error).toBe("boom");
		expect(useWorkspaceStore.getState().previewTabs[0].isLoading).toBe(false);
	});

	it.each(["rename", "move"] as const)("ignores stale save readback after a %s and saves the retained draft at its new path", async (operation) => {
		await useWorkspaceStore.getState().selectFile("a.ts");
		useWorkspaceStore.getState().startEditing();
		useWorkspaceStore.getState().updateEditBuffer("saved draft");
		const readback = deferred<WorkspaceFileDetail>();
		api.getWorkspaceFile.mockReturnValueOnce(readback.promise);
		const saving = useWorkspaceStore.getState().saveFile();
		await vi.waitFor(() => expect(api.getWorkspaceFile).toHaveBeenCalledTimes(2));
		const newPath = operation === "rename" ? "renamed.ts" : "docs/a.ts";
		if (operation === "rename") await useWorkspaceStore.getState().renameItem("a.ts", "renamed.ts");
		else await useWorkspaceStore.getState().moveItem("a.ts", "docs");
		readback.resolve(fileDetail("a.ts", "stale save response"));
		await saving;
		expect(useWorkspaceStore.getState().activePreviewPath).toBe(newPath);
		expect(activeTab()?.file?.path).toBe(newPath);
		expect(activeTab()?.editBuffer).toBe("saved draft");
		expect(activeTab()?.isEditing).toBe(true);
		expect(activeTab()?.isSaving).toBe(false);
		await useWorkspaceStore.getState().saveFile();
		expect(api.saveWorkspaceFile).toHaveBeenLastCalledWith(newPath, "saved draft", undefined, { expectedContentHash: "d".repeat(64) });
	});

	it("does not read the old path when a rename completes while the save request is pending", async () => {
		await useWorkspaceStore.getState().selectFile("a.ts");
		useWorkspaceStore.getState().startEditing();
		useWorkspaceStore.getState().updateEditBuffer("draft");
		const write = deferred<unknown>();
		api.saveWorkspaceFile.mockReturnValueOnce(write.promise);
		const saving = useWorkspaceStore.getState().saveFile();
		await useWorkspaceStore.getState().renameItem("a.ts", "renamed.ts");
		write.resolve({ saved: true });
		await saving;
		expect(api.getWorkspaceFile).toHaveBeenCalledTimes(1);
		expect(activeTab()?.file?.path).toBe("renamed.ts");
		expect(activeTab()?.editBuffer).toBe("draft");
		expect(activeTab()?.isSaving).toBe(false);
	});

	it("does not attach an old path's readback error to a renamed tab", async () => {
		await useWorkspaceStore.getState().selectFile("a.ts");
		useWorkspaceStore.getState().startEditing();
		useWorkspaceStore.getState().updateEditBuffer("draft");
		const readback = deferred<WorkspaceFileDetail>();
		api.getWorkspaceFile.mockReturnValueOnce(readback.promise);
		const saving = useWorkspaceStore.getState().saveFile();
		await vi.waitFor(() => expect(api.getWorkspaceFile).toHaveBeenCalledTimes(2));
		await useWorkspaceStore.getState().renameItem("a.ts", "renamed.ts");
		readback.reject(new Error("File not found"));
		await saving;
		expect(activeTab()?.error ?? "").toBe("");
		expect(activeTab()?.file?.path).toBe("renamed.ts");
		expect(activeTab()?.editBuffer).toBe("draft");
		expect(activeTab()?.isSaving).toBe(false);
	});

	it("replaces a streaming preview once a real file is selected", async () => {
		useWorkspaceStore.getState().startStreamingPreview({ id: "s1", title: "Generated", content: "..." });
		useWorkspaceStore.getState().updateStreamingPreview("s1", { content: "more" });
		useWorkspaceStore.getState().finishStreamingPreview("s1");
		expect(useWorkspaceStore.getState().streamingPreview?.status).toBe("done");
		await useWorkspaceStore.getState().selectFile("a.ts");
		expect(useWorkspaceStore.getState().streamingPreview).toBeNull();
		expect(useWorkspaceStore.getState().activePreviewPath).toBe("a.ts");
	});

	it("guards rename, move and delete before mutating a dirty Office file", async () => {
		const store = createWorkspaceStore();
		store.setState({ activeWorkspaceId: "owner" });
		api.getWorkspaceFile.mockResolvedValue(fileDetail("folder/a.xlsx", ""));
		await store.getState().selectFile("folder/a.xlsx");
		const guard = vi.fn().mockReturnValue(true);
		store.getState().setWordEditCloseGuard(guard);
		api.renameWorkspaceItem.mockClear(); api.moveWorkspaceItem.mockClear(); api.deleteWorkspaceItem.mockClear();
		await store.getState().renameItem("folder/a.xlsx", "b.xlsx");
		await store.getState().moveItem("folder", "elsewhere");
		await store.getState().deleteItem("folder");
		expect(api.renameWorkspaceItem).not.toHaveBeenCalled();
		expect(api.moveWorkspaceItem).not.toHaveBeenCalled();
		expect(api.deleteWorkspaceItem).not.toHaveBeenCalled();
		expect(guard).toHaveBeenCalledTimes(3);
	});

	it("clears preview error when canceling editing", async () => {
		const store = createWorkspaceStore();
		store.setState({ activeWorkspaceId: "owner" });
		api.getWorkspaceFile.mockResolvedValue(fileDetail("a.ts", "hello"));
		await store.getState().selectFile("a.ts");
		store.getState().startEditing();
		api.saveWorkspaceFile.mockRejectedValueOnce(new Error("disk full"));
		await store.getState().saveFile();
		expect(activeTab(store)?.error).toBe("disk full");

		store.getState().cancelEditing();
		expect(activeTab(store)?.isEditing).toBe(false);
		expect(activeTab(store)?.error).toBe("");
	});

	it("removes closed preview keys from tabOrder on batch close operations", async () => {
		const store = createWorkspaceStore();
		await store.getState().selectFile("a.ts");
		await store.getState().selectFile("b.md");
		await store.getState().selectFile("docs/c.ts");
		const keyA = previewTabKey({ path: "a.ts" });
		const keyB = previewTabKey({ path: "b.md" });
		const keyC = previewTabKey({ path: "docs/c.ts" });
		// Seed unified tabOrder with a BTW tab placed after the three previews.
		expect(store.getState().syncTabOrder([keyA, keyB, keyC, "btw:tab-1"])).toEqual([
			keyA,
			keyB,
			keyC,
			"btw:tab-1",
		]);

		store.getState().closePreviewsToRight(keyA);
		// Reopening b.md must append after btw:tab-1 rather than reviving stale slot #2.
		await store.getState().selectFile("b.md");
		expect(store.getState().syncTabOrder([keyA, keyB, "btw:tab-1"])).toEqual([keyA, "btw:tab-1", keyB]);

		store.getState().closeOtherPreviews(keyB);
		await store.getState().selectFile("a.ts");
		expect(store.getState().syncTabOrder([keyA, keyB, "btw:tab-1"])).toEqual(["btw:tab-1", keyB, keyA]);

		store.getState().closeAllPreviews();
		await store.getState().selectFile("a.ts");
		expect(store.getState().syncTabOrder([keyA, "btw:tab-1"])).toEqual(["btw:tab-1", keyA]);
	});
});
