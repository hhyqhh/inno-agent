import { create } from "zustand";
import { saveRecentFiles } from "../api/settings.js";
import {
	getWorkspaceFile,
	getWorkspaceTree,
	getWorkspaceActivity,
	createWorkspaceItem,
	renameWorkspaceItem,
	deleteWorkspaceItem,
	moveWorkspaceItem,
	uploadWorkspaceFiles,
	saveWorkspaceFile,
	uploadWorkspaceSkill,
	inlineWorkspaceHtml,
} from "../api/workspace.js";
import type { WorkspaceActivity, WorkspaceFileDetail, WorkspaceTree } from "../types/workspace.js";
import { DEFAULT_UPLOAD_MAX_BYTES, getOversizedFiles, UploadLimitError } from "../utils/upload-limits.js";

export interface StreamingWorkspacePreview {
	id: string;
	title: string;
	path?: string;
	language: string;
	content: string;
	status: "streaming" | "done" | "error";
	stage?: string;
	source: "assistant" | "tool";
	createdAt: number;
	updatedAt: number;
}

interface FilePreviewState {
	file: WorkspaceFileDetail | null;
	isLoading: boolean;
	isEditing: boolean;
	editBuffer: string;
	isSaving: boolean;
	error: string;
	requestId: number;
}

export interface WorkspacePreviewTab extends FilePreviewState {
	path: string;
	name: string;
	/** File ownership survives navigation; undefined denotes the default workspace. */
	workspaceId?: string | null;
}

export function previewTabKey(tab: Pick<WorkspacePreviewTab, "path" | "workspaceId">): string {
	if (isStartTabKey(tab.path)) return tab.path;
	return !tab.workspaceId ? tab.path : JSON.stringify([tab.workspaceId, tab.path]);
}

// Workspace file paths are relative; this absolute key cannot collide with one.
// It is also the prefix of every start-tab key: the tab strip's "+" mints a new
// key (`<prefix>#<n>`) per click so multiple start pages can coexist.
export const WORKSPACE_START_TAB = "/__inno_start__";
export const WORKSPACE_CONVERSATION_TAB = "/__inno_conversation__";
export const WORKSPACE_BTW_TAB_PREFIX = "/__inno_btw__/";
export function btwTabKey(tabId: string): string { return `${WORKSPACE_BTW_TAB_PREFIX}${tabId}`; }
export function isBtwTabKey(key: string): boolean { return key.startsWith(WORKSPACE_BTW_TAB_PREFIX); }
export function btwTabIdFromKey(key: string): string { return key.slice(WORKSPACE_BTW_TAB_PREFIX.length); }
export const WORKSPACE_TERMINAL_TAB_PREFIX = "/__inno_terminal__/";
export function terminalTabKey(tabId: string): string { return `${WORKSPACE_TERMINAL_TAB_PREFIX}${tabId}`; }
export function isTerminalTabKey(key: string): boolean { return key.startsWith(WORKSPACE_TERMINAL_TAB_PREFIX); }
export function terminalTabIdFromKey(key: string): string { return key.slice(WORKSPACE_TERMINAL_TAB_PREFIX.length); }

export function isStartTabKey(key: string | null | undefined): boolean {
	return typeof key === "string" && key.startsWith(WORKSPACE_START_TAB);
}

export function isStartTab(tab: Pick<WorkspacePreviewTab, "path">): boolean {
	return isStartTabKey(tab.path);
}

export interface RecentWorkspaceFile {
	workspaceId: string | null;
	path: string;
	name: string;
	openedAt: number;
}

export type WorkspaceSurface = "conversation" | "preview" | "btw" | "terminal";
export type WordEditCloseGuard = (tabKey: string) => boolean;

const emptyFilePreview = (): FilePreviewState => ({
	file: null,
	isLoading: false,
	isEditing: false,
	editBuffer: "",
	isSaving: false,
	error: "",
	requestId: 0,
});
const RECENT_FILES_KEY = "inno.recentWorkspaceFiles";

function readRecentFiles(): RecentWorkspaceFile[] {
	try {
		const stored: unknown = typeof localStorage === "undefined" ? [] : JSON.parse(localStorage.getItem(RECENT_FILES_KEY) || "[]");
		if (!Array.isArray(stored)) return [];
		return stored.filter((file): file is RecentWorkspaceFile => file && (file.workspaceId === null || typeof file.workspaceId === "string")
			&& typeof file.path === "string" && file.path.length > 0 && !file.path.startsWith("/") && !/^[A-Za-z]:/.test(file.path) && !file.path.split(/[\\/]/).includes("..")
			&& typeof file.name === "string" && typeof file.openedAt === "number" && Number.isFinite(file.openedAt)).slice(0, 40);
	} catch { return []; }
}

export function getActivePreviewTab(
	state: Pick<WorkspaceStoreState, "previewTabs" | "activePreviewPath">,
): WorkspacePreviewTab | null {
	if (!state.activePreviewPath) return null;
	return state.previewTabs.find((tab) => previewTabKey(tab) === state.activePreviewPath) ?? null;
}

export function hasUnsavedWorkspaceTextEdits(
	state: Pick<WorkspaceStoreState, "previewTabs">,
): boolean {
	return state.previewTabs.some((tab) => tab.isEditing && tab.file != null && tab.editBuffer !== (tab.file.content ?? ""));
}

export interface WorkspaceStoreState {
	tree: WorkspaceTree | null;
	previewTabs: WorkspacePreviewTab[];
	/** Persist only bounded open-history metadata; drafts remain owned by tabs. */
	recentFiles: RecentWorkspaceFile[];
	activity: WorkspaceActivity;
	activityError: string;
	/** Opaque tab key (workspace + relative path), not a filesystem path. */
	activePreviewPath: string | null;
	/** Fullscreen surface selection; file tabs continue owning their drafts. */
	activeSurface: WorkspaceSurface;
	isLoadingTree: boolean;
	isMutating: boolean;
	error: string;
	streamingPreview: StreamingWorkspacePreview | null;
	/** The workspace currently shown in the panel. null → server default. */
	activeWorkspaceId: string | null;

	setActiveSurface: (surface: WorkspaceSurface) => void;
	setWordEditCloseGuard: (guard: WordEditCloseGuard | null) => void;
	clearWordEditCloseGuard: (guard?: WordEditCloseGuard) => void;
	syncTabOrder: (liveKeys: readonly string[]) => string[];
	openStartPage: () => void;
	newStartPage: () => void;
	hydrateRecentFiles: (serverFiles: unknown) => void;
	activatePreview: (path: string) => void;
	closePreview: (path: string, options?: { skipDirtyConfirm?: boolean }) => void;
	closeOtherPreviews: (path: string) => void;
	closePreviewsToRight: (path: string) => void;
	closeAllPreviews: () => void;
	setActiveWorkspace: (workspaceId: string | null) => Promise<void>;
	loadActivity: () => Promise<void>;
	loadTree: (isCurrent?: () => boolean) => Promise<void>;
	selectFile: (
		path: string,
		isCurrent?: () => boolean,
		ownerWorkspaceId?: string | null,
		options?: { replaceStartTab?: boolean },
	) => Promise<void>;
	startStreamingPreview: (input: {
		id: string;
		title: string;
		path?: string;
		language?: string;
		content?: string;
		stage?: string;
		source?: StreamingWorkspacePreview["source"];
	}) => void;
	updateStreamingPreview: (
		id: string,
		patch: Partial<Pick<StreamingWorkspacePreview, "title" | "path" | "language" | "content" | "status" | "stage">>,
	) => void;
	finishStreamingPreview: (id: string, status?: "done" | "error") => void;
	clearStreamingPreview: (id?: string) => void;
	openAsText: () => Promise<void>;
	startEditing: () => void;
	updateEditBuffer: (value: string) => void;
	cancelEditing: () => void;
	isTabTextDirty: (path?: string) => boolean;
	hasUnsavedTextEdits: () => boolean;
	saveFile: () => Promise<boolean>;
	createItem: (parentPath: string, name: string, type: "file" | "directory") => Promise<void>;
	renameItem: (oldPath: string, newName: string) => Promise<void>;
	deleteItem: (path: string) => Promise<void>;
	moveItem: (sourcePath: string, targetDir: string) => Promise<void>;
	uploadFiles: (parentPath: string, fileList: FileList | File[]) => Promise<void>;
	uploadSkillPackage: (file: File) => Promise<void>;
}

export function createWorkspaceStore() {
	let tabOrder: string[] = [];
	let wordEditCloseGuard: WordEditCloseGuard | null = null;
	let treeRequestId = 0;
	let fileRequestId = 0;
	let activityRequestId = 0;
	let startTabSeq = 0;

	const persistRecentFiles = (recentFiles: RecentWorkspaceFile[], syncRemote = true): void => {
		try {
			if (typeof localStorage !== "undefined") {
				localStorage.setItem(RECENT_FILES_KEY, JSON.stringify(recentFiles));
			}
		} catch {
			/* History is optional when storage is unavailable/full. */
		}
		if (syncRemote) void saveRecentFiles(recentFiles).catch(() => {});
	};

	const replaceTabOrderKey = (oldKey: string, newKey: string): void => {
		if (oldKey === newKey) return;
		const oldIndex = tabOrder.indexOf(oldKey);
		if (oldIndex < 0) {
			if (!tabOrder.includes(newKey)) tabOrder = [...tabOrder, newKey];
			return;
		}
		const next = tabOrder.filter((key) => key !== newKey);
		const targetIndex = next.indexOf(oldKey);
		if (targetIndex >= 0) next[targetIndex] = newKey;
		else next.push(newKey);
		tabOrder = next;
	};

	const removeTabOrderKeys = (keys: ReadonlySet<string>): void => {
		if (!keys.size || !tabOrder.length) return;
		const next = tabOrder.filter((key) => !keys.has(key));
		if (next.length !== tabOrder.length) tabOrder = next;
	};

	return create<WorkspaceStoreState>()((set, get) => {
		const wsId = (): string | undefined => get().activeWorkspaceId ?? undefined;

		const rememberFile = (path: string, name: string, workspaceId: string | null): void => {
			const nextRecent = [
				{ workspaceId, path, name, openedAt: Date.now() },
				...get().recentFiles.filter((item) => item.workspaceId !== workspaceId || item.path !== path),
			].slice(0, 40);
			set({ recentFiles: nextRecent });
			persistRecentFiles(nextRecent);
		};

		const updateTabByKey = (
			tabKey: string,
			updater: (tab: WorkspacePreviewTab) => WorkspacePreviewTab,
		): void => {
			const tabs = get().previewTabs;
			const index = tabs.findIndex((tab) => previewTabKey(tab) === tabKey);
			if (index < 0) return;
			const current = tabs[index];
			const updated = updater(current);
			if (updated === current) return;
			const nextTabs = [...tabs];
			nextTabs[index] = updated;
			set({ previewTabs: nextTabs });
		};

		const guardFileMutation = (path: string, workspaceId: string | null): boolean => {
			// Relocating a tab changes its key and unmounts its Office engine.
			// Ask the draft owner before the filesystem mutation, while both the
			// original file and the mounted engine still exist.
			return get().previewTabs.some((tab) =>
				(tab.workspaceId ?? null) === workspaceId
				&& (tab.path === path || tab.path.startsWith(`${path}/`))
				&& !!wordEditCloseGuard?.(previewTabKey(tab)),
			);
		};

		const relocatePreviews = (oldPath: string, newPath: string, workspaceId: string | null): void => {
			const state = get();
			const nextRecent = state.recentFiles.map((item) => {
				if (item.workspaceId !== workspaceId || (item.path !== oldPath && !item.path.startsWith(`${oldPath}/`))) return item;
				const path = newPath + item.path.slice(oldPath.length);
				return { ...item, path, name: path.split("/").pop() || path };
			});
			persistRecentFiles(nextRecent);

			let nextActivePreviewPath = state.activePreviewPath;
			const nextTabs = state.previewTabs.map((tab) => {
				if ((tab.workspaceId ?? null) !== workspaceId) return tab;
				if (tab.path !== oldPath && !tab.path.startsWith(`${oldPath}/`)) return tab;
				const nextPath = newPath + tab.path.slice(oldPath.length);
				const oldKey = previewTabKey(tab);
				const nextKey = previewTabKey({ ...tab, path: nextPath });
				if (nextActivePreviewPath === oldKey) nextActivePreviewPath = nextKey;
				replaceTabOrderKey(oldKey, nextKey);
				const nextName = nextPath.split("/").pop() || nextPath;
				return {
					...tab,
					path: nextPath,
					name: nextName,
					file: tab.file ? { ...tab.file, path: nextPath, name: nextName } : tab.file,
					requestId: ++fileRequestId,
					isLoading: false,
					isSaving: false,
				};
			});
			set({
				recentFiles: nextRecent,
				previewTabs: nextTabs,
				activePreviewPath: nextActivePreviewPath,
			});
		};

		const activatePreview = (path: string): void => {
			const tab = get().previewTabs.find((item) => previewTabKey(item) === path);
			if (!tab) return;
			set({
				activeSurface: "preview",
				activePreviewPath: path,
				streamingPreview: null,
			});
			const file = tab.file;
			if (file) rememberFile(file.path, file.name, tab.workspaceId ?? null);
		};

		const newStartPage = (): void => {
			const key = `${WORKSPACE_START_TAB}#${++startTabSeq}`;
			const nextTab: WorkspacePreviewTab = { ...emptyFilePreview(), path: key, name: "" };
			// Always append to the far right instead of inserting next to an older
			// start tab, so "+" never jumps to the left of files, btw, or terminals.
			if (!tabOrder.includes(key)) tabOrder = [...tabOrder, key];
			set((state) => ({
				previewTabs: [...state.previewTabs, nextTab],
				activeSurface: "preview",
				activePreviewPath: key,
				streamingPreview: null,
			}));
		};

		const openStartPage = (): void => {
			const startTabs = get().previewTabs.filter(isStartTab);
			if (startTabs.length) {
				// Panel-open entries reuse the most recent start page; duplicates come
				// only from the tab strip's "+" via newStartPage().
				get().activatePreview(previewTabKey(startTabs[startTabs.length - 1]));
				return;
			}
			get().newStartPage();
		};

		const loadTree = async (isCurrent: () => boolean = () => true): Promise<void> => {
			const requestId = ++treeRequestId;
			const workspaceId = wsId();
			set({ isLoadingTree: true, error: "" });
			try {
				const tree = await getWorkspaceTree(workspaceId);
				if (requestId !== treeRequestId || workspaceId !== wsId() || !isCurrent()) return;
				set({ tree });
				// Loading file management must not implicitly open the first file.
			} catch (err) {
				if (requestId !== treeRequestId || workspaceId !== wsId() || !isCurrent()) return;
				set({
					error: err instanceof Error ? err.message : "Failed to load workspace",
					tree: null,
				});
			} finally {
				if (requestId === treeRequestId && workspaceId === wsId() && isCurrent()) {
					set({ isLoadingTree: false });
				}
			}
		};

		const isTabTextDirty = (path?: string): boolean => {
			const state = get();
			const tab = path
				? state.previewTabs.find((item) => previewTabKey(item) === path)
				: getActivePreviewTab(state);
			if (!tab || !tab.isEditing || !tab.file) return false;
			return tab.editBuffer !== (tab.file.content ?? "");
		};

		const closePreview = (path: string, options?: { skipDirtyConfirm?: boolean }): void => {
			if (wordEditCloseGuard?.(path)) return;
			if (
				!options?.skipDirtyConfirm
				&& isTabTextDirty(path)
				&& typeof window !== "undefined"
				&& typeof window.confirm === "function"
				&& !window.confirm("当前文件有未保存的修改，确定关闭该标签页吗？")
			) {
				return;
			}
			const state = get();
			const index = state.previewTabs.findIndex((tab) => previewTabKey(tab) === path);
			if (index < 0) return;
			const nextTabs = state.previewTabs.filter((tab) => previewTabKey(tab) !== path);
			removeTabOrderKeys(new Set([path]));
			let nextActive = state.activePreviewPath;
			if (nextActive === path) {
				const next = nextTabs[Math.min(index, nextTabs.length - 1)];
				nextActive = next ? previewTabKey(next) : null;
			}
			set({ previewTabs: nextTabs, activePreviewPath: nextActive });
		};

		const selectFile = async (
			path: string,
			isCurrent: () => boolean = () => true,
			ownerWorkspaceId: string | null = get().activeWorkspaceId,
			options?: { replaceStartTab?: boolean },
		): Promise<void> => {
			if (!isCurrent()) return;
			if (isStartTabKey(path)) {
				get().openStartPage();
				return;
			}
			const workspaceId = ownerWorkspaceId ?? undefined;
			const key = previewTabKey({ path, workspaceId });
			let nextTabs = get().previewTabs;
			let tab: WorkspacePreviewTab | undefined;

			if (options?.replaceStartTab) {
				// Opening a file from a start page navigates that tab in place
				// (browser-style). If the file already has a tab, switch to it and
				// retire the start page: tab keys are unique per file+workspace, so
				// duplicate file tabs are not representable.
				const activeKey = get().activePreviewPath;
				const startIndex = nextTabs.findIndex((item) => isStartTab(item) && previewTabKey(item) === activeKey);
				if (startIndex >= 0) {
					const startTab = nextTabs[startIndex];
					const startKey = previewTabKey(startTab);
					const existing = nextTabs.find((item) => previewTabKey(item) === key);
					if (existing) {
						nextTabs = nextTabs.filter((item) => item !== startTab);
						removeTabOrderKeys(new Set([startKey]));
						tab = existing;
					} else {
						const replaced: WorkspacePreviewTab = {
							...startTab,
							path,
							name: path.split("/").pop() || path,
							workspaceId: ownerWorkspaceId,
						};
						nextTabs = [...nextTabs];
						nextTabs[startIndex] = replaced;
						replaceTabOrderKey(startKey, key);
						tab = replaced;
					}
				}
			}

			if (!tab) tab = nextTabs.find((item) => previewTabKey(item) === key);
			if (!tab) {
				tab = { ...emptyFilePreview(), path, workspaceId: ownerWorkspaceId, name: path.split("/").pop() || path };
				nextTabs = [...nextTabs, tab];
				if (!tabOrder.includes(key)) tabOrder = [...tabOrder, key];
			}

			// File-open events also follow agent writes: an existing tab is not proof
			// its cached content is current. Revalidate previews, but retain local edits.
			if (tab.isEditing || tab.isSaving) {
				set({
					previewTabs: nextTabs,
					activeSurface: "preview",
					activePreviewPath: key,
					streamingPreview: null,
					error: "",
				});
				rememberFile(tab.path, tab.name, ownerWorkspaceId);
				return;
			}

			const requestId = ++fileRequestId;
			nextTabs = nextTabs.map((item) =>
				previewTabKey(item) === key
					? { ...item, requestId, isLoading: true, error: "" }
					: item,
			);
			set({
				previewTabs: nextTabs,
				activeSurface: "preview",
				activePreviewPath: key,
				streamingPreview: null,
				error: "",
			});

			const findValidTab = () =>
				get().previewTabs.find((item) => previewTabKey(item) === key && item.requestId === requestId);
			const valid = () => Boolean(findValidTab()) && isCurrent();

			try {
				const file = await getWorkspaceFile(path, workspaceId);
				if (!valid()) return;
				if (file && file.kind === "html" && file.content) {
					file.content = await inlineWorkspaceHtml(file.content, file.path, workspaceId);
					if (!valid()) return;
				}
				updateTabByKey(key, (current) => (current.requestId === requestId ? { ...current, file } : current));
				if (file) rememberFile(file.path, file.name, ownerWorkspaceId);
			} catch (err) {
				if (!valid()) return;
				const message = err instanceof Error ? err.message : "Failed to load file";
				updateTabByKey(key, (current) => (current.requestId === requestId ? { ...current, error: message } : current));
			} finally {
				updateTabByKey(key, (current) => (current.requestId === requestId ? { ...current, isLoading: false } : current));
			}
		};

		return {
			tree: null,
			previewTabs: [],
			recentFiles: readRecentFiles(),
			activity: { files: [], trackingIncomplete: false },
			activityError: "",
			activePreviewPath: null,
			activeSurface: "preview",
			isLoadingTree: false,
			isMutating: false,
			error: "",
			streamingPreview: null,
			activeWorkspaceId: null,

			setActiveSurface: (surface) => {
				if (get().activeSurface === surface) return;
				set({ activeSurface: surface });
			},

			setWordEditCloseGuard: (guard) => {
				wordEditCloseGuard = guard;
			},

			clearWordEditCloseGuard: (guard) => {
				if (guard === undefined || wordEditCloseGuard === guard) {
					wordEditCloseGuard = null;
				}
			},

			/** Reconcile unified tabOrder against currently open tab keys without emitting. */
			syncTabOrder: (liveKeys) => {
				const liveSet = new Set(liveKeys);
				const seen = new Set<string>();
				const next: string[] = [];
				for (const key of tabOrder) {
					if (liveSet.has(key) && !seen.has(key)) {
						seen.add(key);
						next.push(key);
					}
				}
				for (const key of liveKeys) {
					if (!seen.has(key)) {
						seen.add(key);
						next.push(key);
					}
				}
				if (next.length !== tabOrder.length || next.some((key, index) => key !== tabOrder[index])) {
					tabOrder = next;
				}
				return tabOrder;
			},

			openStartPage,
			newStartPage,

			hydrateRecentFiles: (serverFiles) => {
				if (!Array.isArray(serverFiles) || serverFiles.length === 0) {
					const existing = get().recentFiles;
					if (existing.length > 0) void saveRecentFiles(existing).catch(() => {});
					return;
				}
				const valid = serverFiles.filter((file): file is RecentWorkspaceFile => Boolean(file)
					&& (file.workspaceId === null || typeof file.workspaceId === "string")
					&& typeof file.path === "string" && file.path.length > 0 && !file.path.startsWith("/") && !/^[A-Za-z]:/.test(file.path) && !file.path.split(/[\\/]/).includes("..")
					&& typeof file.name === "string" && typeof file.openedAt === "number" && Number.isFinite(file.openedAt)).slice(0, 40);
				if (valid.length > 0) {
					set({ recentFiles: valid });
					persistRecentFiles(valid, false);
				}
			},

			activatePreview,
			closePreview,

			closeOtherPreviews: (path) => {
				const state = get();
				if (!state.previewTabs.some((tab) => previewTabKey(tab) === path)) return;
				// Guarded tabs survive the bulk close; only unvetoed tabs are removed.
				const nextTabs = state.previewTabs.filter(
					(tab) => previewTabKey(tab) === path || !!wordEditCloseGuard?.(previewTabKey(tab)),
				);
				const nextActive = nextTabs.some((tab) => previewTabKey(tab) === state.activePreviewPath)
					? state.activePreviewPath
					: path;
				set({ previewTabs: nextTabs, activePreviewPath: nextActive });
			},

			closePreviewsToRight: (path) => {
				const state = get();
				const index = state.previewTabs.findIndex((tab) => previewTabKey(tab) === path);
				if (index < 0 || index === state.previewTabs.length - 1) return;
				// Tabs up to `path` are never touched; later tabs close unless vetoed.
				const nextTabs = state.previewTabs.filter(
					(tab, position) => position <= index || !!wordEditCloseGuard?.(previewTabKey(tab)),
				);
				const nextActive = nextTabs.some((tab) => previewTabKey(tab) === state.activePreviewPath)
					? state.activePreviewPath
					: path;
				set({ previewTabs: nextTabs, activePreviewPath: nextActive });
			},

			closeAllPreviews: () => {
				const state = get();
				if (!state.previewTabs.length) return;
				const nextTabs = state.previewTabs.filter((tab) => !!wordEditCloseGuard?.(previewTabKey(tab)));
				const nextActive = nextTabs.some((tab) => previewTabKey(tab) === state.activePreviewPath)
					? state.activePreviewPath
					: (nextTabs[nextTabs.length - 1] ? previewTabKey(nextTabs[nextTabs.length - 1]) : null);
				set({
					previewTabs: nextTabs,
					activePreviewPath: nextActive,
					activeSurface: "preview",
				});
			},

			setActiveWorkspace: async (workspaceId) => {
				if (get().activeWorkspaceId === workspaceId) return;
				treeRequestId++;
				activityRequestId++;
				// Do not display the previous workspace's files on the start page while loading.
				// Navigation changes the file tree, not tab ownership or local edits.
				set({
					activeWorkspaceId: workspaceId,
					tree: null,
					activity: { files: [], trackingIncomplete: false },
					activityError: "",
					streamingPreview: null,
					isLoadingTree: false,
				});
				await get().loadTree();
			},

			loadActivity: async () => {
				const requestId = ++activityRequestId;
				const workspaceId = wsId();
				try {
					const activity = await getWorkspaceActivity(workspaceId);
					if (requestId === activityRequestId && workspaceId === wsId()) {
						set({ activity, activityError: "" });
					}
				} catch {
					if (requestId === activityRequestId) {
						set({ activityError: "activity" });
					}
				}
			},

			loadTree,
			selectFile,

			startStreamingPreview: (input) => {
				const now = Date.now();
				set({
					activeSurface: "preview",
					streamingPreview: {
						id: input.id,
						title: input.title,
						path: input.path,
						language: input.language ?? languageFromPath(input.path ?? input.title),
						content: input.content ?? "",
						status: "streaming",
						stage: input.stage,
						source: input.source ?? "assistant",
						createdAt: now,
						updatedAt: now,
					},
				});
			},

			updateStreamingPreview: (id, patch) => {
				const current = get().streamingPreview;
				if (!current || current.id !== id) return;
				const keys = ["title", "path", "language", "content", "status", "stage"] as const;
				if (!keys.some((key) => key in patch && patch[key] !== current[key])) return;
				set({
					streamingPreview: {
						...current,
						...patch,
						updatedAt: Date.now(),
					},
				});
			},

			finishStreamingPreview: (id, status = "done") => {
				const current = get().streamingPreview;
				if (!current || current.id !== id || current.status === status) return;
				set({
					streamingPreview: {
						...current,
						status,
						updatedAt: Date.now(),
					},
				});
			},

			clearStreamingPreview: (id) => {
				const current = get().streamingPreview;
				if (id && current?.id !== id) return;
				if (current === null) return;
				set({ streamingPreview: null });
			},

			openAsText: async () => {
				const state = get();
				const target = getActivePreviewTab(state);
				if (!target || !target.file) return;
				const tabKey = previewTabKey(target);
				const path = target.file.path;
				const workspaceId = target.workspaceId ?? undefined;
				const requestId = ++fileRequestId;
				updateTabByKey(tabKey, (tab) => ({ ...tab, requestId, isLoading: true, error: "" }));
				try {
					const file = await getWorkspaceFile(path, workspaceId, true);
					updateTabByKey(tabKey, (tab) => (tab.requestId === requestId ? { ...tab, file } : tab));
				} catch (err) {
					const message = err instanceof Error ? err.message : "Failed to load file as text";
					updateTabByKey(tabKey, (tab) => (tab.requestId === requestId ? { ...tab, error: message } : tab));
				} finally {
					updateTabByKey(tabKey, (tab) => (tab.requestId === requestId ? { ...tab, isLoading: false } : tab));
				}
			},

			startEditing: () => {
				const target = getActivePreviewTab(get());
				if (!target?.file || target.file.content == null) return;
				const content = target.file.content;
				updateTabByKey(previewTabKey(target), (tab) => ({ ...tab, isEditing: true, editBuffer: content }));
			},

			updateEditBuffer: (value) => {
				const target = getActivePreviewTab(get());
				if (!target) return;
				updateTabByKey(previewTabKey(target), (tab) => ({ ...tab, editBuffer: value }));
			},

			cancelEditing: () => {
				const target = getActivePreviewTab(get());
				if (!target) return;
				updateTabByKey(previewTabKey(target), (tab) => ({ ...tab, isEditing: false, editBuffer: "", error: "" }));
			},

			isTabTextDirty,

			hasUnsavedTextEdits: () => hasUnsavedWorkspaceTextEdits(get()),

			saveFile: async () => {
				const target = getActivePreviewTab(get());
				if (!target?.file || target.isSaving) return false;
				const tabKey = previewTabKey(target);
				const path = target.file.path;
				const workspaceId = target.workspaceId ?? undefined;
				const content = target.editBuffer;
				const requestId = target.requestId;
				// Rename/move invalidates the tab's request generation. An old save's
				// readback must not restore its old path or discard the relocated draft.
				const valid = () => get().previewTabs.some((tab) => previewTabKey(tab) === tabKey && tab.requestId === requestId);
				updateTabByKey(tabKey, (tab) => ({ ...tab, isSaving: true, error: "" }));
				try {
					// Capture the owning tab before awaiting: switching tabs during save
					// must never write the response or clear the draft of another file.
					await saveWorkspaceFile(path, content, workspaceId);
					if (!valid()) return true;
					const file = await getWorkspaceFile(path, workspaceId);
					if (!valid()) return true;
					updateTabByKey(tabKey, (tab) => {
						if (tab.requestId !== requestId) return tab;
						return {
							...tab,
							file,
							...(tab.editBuffer === content ? { isEditing: false, editBuffer: "" } : {}),
						};
					});
					return true;
				} catch (err) {
					if (valid()) {
						const message = err instanceof Error ? err.message : "Failed to save file";
						updateTabByKey(tabKey, (tab) => (tab.requestId === requestId ? { ...tab, error: message } : tab));
					}
					return false;
				} finally {
					updateTabByKey(tabKey, (tab) => (tab.requestId === requestId ? { ...tab, isSaving: false } : tab));
				}
			},

			createItem: async (parentPath, name, type) => {
				set({ isMutating: true });
				try {
					const itemPath = parentPath ? `${parentPath}/${name}` : name;
					await createWorkspaceItem(itemPath, type, wsId());
					await get().loadTree();
					if (type === "file") await get().selectFile(itemPath);
				} catch (err) {
					set({ error: err instanceof Error ? err.message : "Failed to create item" });
				} finally {
					set({ isMutating: false });
				}
			},

			renameItem: async (oldPath, newName) => {
				// Navigation may change while a mutation is pending; update only its owner.
				const workspaceId = get().activeWorkspaceId;
				if (guardFileMutation(oldPath, workspaceId)) return;
				const parts = oldPath.split("/");
				parts[parts.length - 1] = newName;
				const newPath = parts.join("/");
				set({ isMutating: true });
				try {
					await renameWorkspaceItem(oldPath, newPath, workspaceId ?? undefined);
					relocatePreviews(oldPath, newPath, workspaceId);
					await get().loadTree();
				} catch (err) {
					set({ error: err instanceof Error ? err.message : "Failed to rename" });
				} finally {
					set({ isMutating: false });
				}
			},

			deleteItem: async (path) => {
				const workspaceId = get().activeWorkspaceId;
				if (guardFileMutation(path, workspaceId)) return;
				set({ isMutating: true });
				try {
					await deleteWorkspaceItem(path, workspaceId ?? undefined);
					const nextRecent = get().recentFiles.filter(
						(item) => item.workspaceId !== workspaceId || (item.path !== path && !item.path.startsWith(`${path}/`)),
					);
					set({ recentFiles: nextRecent });
					persistRecentFiles(nextRecent);
					for (const tab of [...get().previewTabs]) {
						if ((tab.workspaceId ?? null) === workspaceId && (tab.path === path || tab.path.startsWith(`${path}/`))) {
							get().closePreview(previewTabKey(tab));
						}
					}
					await get().loadTree();
				} catch (err) {
					set({ error: err instanceof Error ? err.message : "Failed to delete" });
				} finally {
					set({ isMutating: false });
				}
			},

			moveItem: async (sourcePath, targetDir) => {
				const workspaceId = get().activeWorkspaceId;
				if (guardFileMutation(sourcePath, workspaceId)) return;
				set({ isMutating: true });
				try {
					await moveWorkspaceItem(sourcePath, targetDir, workspaceId ?? undefined);
					relocatePreviews(sourcePath, [targetDir, sourcePath.split("/").pop()].filter(Boolean).join("/"), workspaceId);
					await get().loadTree();
				} catch (err) {
					set({ error: err instanceof Error ? err.message : "Failed to move" });
				} finally {
					set({ isMutating: false });
				}
			},

			uploadFiles: async (parentPath, fileList) => {
				const files = Array.from(fileList);
				const oversized = getOversizedFiles(files);
				if (oversized.length > 0) {
					set({ isMutating: false, error: new UploadLimitError(oversized[0].name).message });
					return;
				}
				set({ isMutating: true });
				try {
					const items = files.map((file) => ({
						path: parentPath ? `${parentPath}/${file.name}` : file.name,
						file,
					}));
					await uploadWorkspaceFiles(items, wsId());
					await get().loadTree();
				} catch (err) {
					set({ error: err instanceof Error ? err.message : "Failed to upload" });
				} finally {
					set({ isMutating: false });
				}
			},

			uploadSkillPackage: async (file) => {
				if (file.size > DEFAULT_UPLOAD_MAX_BYTES) {
					set({ isMutating: false, error: new UploadLimitError(file.name).message });
					return;
				}
				set({ isMutating: true, error: "" });
				try {
					await uploadWorkspaceSkill(file.name, file, wsId());
					await get().loadTree();
				} catch (err) {
					set({ error: err instanceof Error ? err.message : "Failed to install skill" });
				} finally {
					set({ isMutating: false });
				}
			},
		};
	});
}

export const useWorkspaceStore = createWorkspaceStore();

function languageFromPath(path: string): string {
	const lower = path.toLowerCase();
	if (lower.endsWith(".ts") || lower.endsWith(".tsx")) return "typescript";
	if (lower.endsWith(".js") || lower.endsWith(".jsx") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) return "javascript";
	if (lower.endsWith(".py")) return "python";
	if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "markdown";
	if (lower.endsWith(".html") || lower.endsWith(".htm")) return "html";
	if (lower.endsWith(".css") || lower.endsWith(".scss") || lower.endsWith(".less")) return "css";
	if (lower.endsWith(".json") || lower.endsWith(".jsonl")) return "json";
	if (lower.endsWith(".yaml") || lower.endsWith(".yml")) return "yaml";
	if (lower.endsWith(".sql")) return "sql";
	if (lower.endsWith(".sh") || lower.endsWith(".bash") || lower.endsWith(".zsh")) return "bash";
	return "plaintext";
}
