import type zhCN from "../i18n/locales/zh-CN.json";
import type { FileApplications } from "../../../src/shared/desktop-files.js";
import type { SearchResult } from "../../../src/shared/search.js";
import type { AppUpdateState } from "./settings.js";

export type CloseDialogCopy = {
	title: string;
	message: string;
	detail: string;
	buttons: {
		hide: string;
		quit: string;
		cancel: string;
	};
	remember: string;
};

export type DesktopMenuCopy = typeof zhCN.desktop.menu;
export type DesktopMenuAction = "newChat" | "openWorkspace" | "sidebar" | "workspace" | "terminal";

/**
 * Single source of truth for the Electron preload bridge (`window.innoDesktop`),
 * shared by both the main Web app and `apps/showcase`.
 */
export type PickWorkspaceDirectoryResult =
	| { canceled: true }
	| { canceled: false; path: string; grantToken: string }
	| { canceled: false; error: string };

export type DesktopBridge = {
	setDesktopMenuCopy?(copy: DesktopMenuCopy): void;
	openDesktopMenu?(id: "file" | "edit" | "view" | "window", x: number, y: number): void;
	executeDesktopMenuCommand?(action: string): void;
	onDesktopMenuAction?(callback: (action: DesktopMenuAction) => void): () => void;
	resizeWindow?(action: "start" | "update" | "end" | "cancel", edge?: "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw"): void;
	setThemePreference?(preference: "light" | "dark" | "system"): Promise<"light" | "dark" | null>;
	setCloseDialogCopy(copy: CloseDialogCopy): void;
	expandWindowWidth(side: "left" | "right", additionalWidth: number): Promise<boolean>;
	getWindowWidthCapacity(side: "left" | "right"): Promise<number>;
	isFullScreen?(): Promise<boolean>;
	onFullScreenChange?(callback: (isFullScreen: boolean) => void): () => void;
	openLocalFile(file: File): Promise<boolean>;
	openWorkspaceFile?(path: string, workspaceId: string | null, applicationId?: string): Promise<boolean>;
	getWorkspaceFileApplications?(path: string, workspaceId: string | null): Promise<FileApplications | null>;
	revealWorkspaceFile?(path: string, workspaceId: string | null): Promise<boolean>;
	getWorkspaceFileThumbnail?(path: string, workspaceId: string | null, size?: { width: number; height: number }): Promise<string | null>;
	pickWorkspaceDirectory?(options?: { defaultPath?: string }): Promise<PickWorkspaceDirectoryResult>;
	openWorkspaceFolder?(workspaceId: string): Promise<boolean>;
	openSearchWindow(theme: "light" | "dark"): Promise<boolean>;
	closeSearchWindow(): void;
	openSearchResult(result: SearchResult): void;
	onSearchNavigation(callback: (result: SearchResult) => void): () => void;
	onCloseRequest?(callback: () => void): () => void;
	respondCloseRequest?(action: "hide" | "quit" | "cancel", remember: boolean): Promise<void> | void;
	notifyStartupReady?(): void;
	onStartupReveal?(callback: () => void): () => void;
	getUpdateState?(): Promise<AppUpdateState | null>;
	checkForUpdates?(options?: { skipUpdateCheck?: boolean; silent?: boolean; respectCooldown?: boolean }): Promise<AppUpdateState | null>;
	downloadUpdate?(): Promise<AppUpdateState | null>;
	installUpdate?(): Promise<boolean>;
	onUpdateState?(callback: (state: AppUpdateState) => void): () => void;
};

declare global {
	interface Window {
		innoDesktop?: DesktopBridge;
	}
}
