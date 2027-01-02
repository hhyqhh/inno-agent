import type { WorkspaceActivity, WorkspaceFileDetail, WorkspaceTree } from "../types/workspace.js";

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

export interface FilePreviewState {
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

export const WORKSPACE_START_TAB = "/__inno_start__";
export const WORKSPACE_CONVERSATION_TAB = "/__inno_conversation__";
const WORKSPACE_BTW_TAB_PREFIX = "/__inno_btw__/";
export function btwTabKey(tabId: string): string { return `${WORKSPACE_BTW_TAB_PREFIX}${tabId}`; }
export function isBtwTabKey(key: string): boolean { return key.startsWith(WORKSPACE_BTW_TAB_PREFIX); }
export function btwTabIdFromKey(key: string): string { return key.slice(WORKSPACE_BTW_TAB_PREFIX.length); }
const WORKSPACE_TERMINAL_TAB_PREFIX = "/__inno_terminal__/";
export function terminalTabKey(tabId: string): string { return `${WORKSPACE_TERMINAL_TAB_PREFIX}${tabId}`; }
export function isTerminalTabKey(key: string): boolean { return key.startsWith(WORKSPACE_TERMINAL_TAB_PREFIX); }
export function terminalTabIdFromKey(key: string): string { return key.slice(WORKSPACE_TERMINAL_TAB_PREFIX.length); }
const WORKSPACE_SUBAGENT_TAB_PREFIX = "/__inno_subagent__/";
export function subagentTabKey(runId: string, childId?: string, index?: number, sessionId?: string): string {
	const r = (sessionId ? "s/" + encodeURIComponent(sessionId) + "/" : "") + encodeURIComponent(runId);
	if (childId) return `${WORKSPACE_SUBAGENT_TAB_PREFIX}${r}/c/${encodeURIComponent(childId)}`;
	if (index !== undefined) return `${WORKSPACE_SUBAGENT_TAB_PREFIX}${r}/i/${index}`;
	return `${WORKSPACE_SUBAGENT_TAB_PREFIX}${r}`;
}
export function isSubagentTabKey(key: string): boolean { return key.startsWith(WORKSPACE_SUBAGENT_TAB_PREFIX); }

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

export type WorkspaceSurface = "conversation" | "preview" | "btw" | "terminal" | "subagent";
export type WordEditCloseGuard = (tabKey: string) => boolean;

export const emptyFilePreview = (): FilePreviewState => ({
	file: null,
	isLoading: false,
	isEditing: false,
	editBuffer: "",
	isSaving: false,
	error: "",
	requestId: 0,
});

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
	recentFiles: RecentWorkspaceFile[];
	pinnedKeysByWorkspace: Record<string, string[]>;
	activity: WorkspaceActivity;
	activityError: string;
	activePreviewPath: string | null;
	activeSurface: WorkspaceSurface;
	isLoadingTree: boolean;
	isMutating: boolean;
	error: string;
	streamingPreview: StreamingWorkspacePreview | null;
	activeWorkspaceId: string | null;

	setActiveSurface: (surface: WorkspaceSurface) => void;
	setWordEditCloseGuard: (guard: WordEditCloseGuard | null) => void;
	clearWordEditCloseGuard: (guard?: WordEditCloseGuard) => void;
	syncTabOrder: (liveKeys: readonly string[]) => string[];
	openStartPage: () => void;
	newStartPage: () => void;
	hydrateRecentFiles: (serverFiles: unknown) => void;
	ensurePinsLoaded: (workspaceId: string | null) => string[];
	togglePinnedFile: (workspaceId: string | null, path: string) => boolean;
	renamePinnedFile: (workspaceId: string | null, oldPath: string, newPath: string) => void;
	activatePreview: (path: string) => void;
	closePreview: (path: string) => void;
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
	createTextFile: (path: string, content: string) => Promise<void>;
	renameItem: (oldPath: string, newName: string) => Promise<void>;
	deleteItem: (path: string) => Promise<void>;
	moveItem: (sourcePath: string, targetDir: string) => Promise<void>;
	uploadFiles: (parentPath: string, fileList: FileList | File[]) => Promise<void>;
	uploadSkillPackage: (file: File) => Promise<void>;
}
