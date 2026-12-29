import { apiFetch } from "./client.js";
import type { SkillLibraryItem } from "../types/skills.js";

export type WorkspaceSkillScope = "all" | "selected";

export const WORKSPACE_ICONS = [
	"spark",
	"orbit",
	"book",
	"leaf",
	"bloom",
	"bolt",
	"wave",
	"cube",
	"classic-calc",
	"classic-spark",
	"classic-plan",
	"classic-lab",
	"classic-read",
	"classic-note",
	"classic-folder",
] as const;

export type WorkspaceIconId = (typeof WORKSPACE_ICONS)[number];

export interface WorkspaceConfiguration {
	icon?: WorkspaceIconId;
	purpose?: string;
	skillNames?: string[];
	skillScope?: WorkspaceSkillScope;
	linkedWorkspaceIds?: string[];
}

export interface WorkspaceMeta extends WorkspaceConfiguration {
	id: string;
	name: string;
	relPath: string;
	/** Present when this workspace is bound directly to a user-authorized local directory. */
	externalPath?: string;
	createdAt: string;
	updatedAt: string;
	isTemp: boolean;
	sessionIds?: string[];
	/** Read-only private skills installed under `<workspace>/.skills`. */
	privateSkillNames?: string[];
}

export interface WorkspaceLocationInfo {
	id: string;
	absolutePath: string;
	isExternal: boolean;
	hasFiles: boolean;
}

export interface WorkspaceMigrationResult {
	copied: number;
	skippedConflicts: string[];
	failed: number;
}

export type WorkspaceFileAccess = "read" | "write" | "read_write";

export interface WorkspaceSwitchFile {
	path: string;
	access: WorkspaceFileAccess;
	exists: boolean;
	selectable: boolean;
}

export interface WorkspaceSwitchPreview {
	sourceWorkspace: WorkspaceMeta;
	targetWorkspace: WorkspaceMeta;
	files: WorkspaceSwitchFile[];
	trackingIncomplete: boolean;
}

export type WorkspaceSwitchFileAction = "move" | "copy" | "none";

export type WorkspaceSwitchFileStatus = "moved" | "copied" | "conflict" | "missing" | "failed";

export interface WorkspaceSwitchFileResult {
	path: string;
	access: WorkspaceFileAccess;
	action: Exclude<WorkspaceSwitchFileAction, "none">;
	status: WorkspaceSwitchFileStatus;
	error?: string;
	copied?: boolean;
}

export interface WorkspaceSwitchResult {
	switched: boolean;
	sessionId: string;
	sourceWorkspace: WorkspaceMeta;
	targetWorkspace: WorkspaceMeta;
	files: WorkspaceSwitchFileResult[];
	statistics: {
		success: number;
		conflicts: number;
		failures: number;
		missing: number;
		selected: number;
	};
	trackingIncomplete: boolean;
}

export interface CreateWorkspaceInput extends WorkspaceConfiguration {
	name?: string;
	isTemp?: boolean;
	externalPath?: string;
	grantToken?: string;
	copyFromExternal?: boolean;
}

export interface UpdateWorkspaceLocationInput {
	externalPath: string | null;
	grantToken?: string;
	migrateFiles?: boolean;
	copyFromExternal?: boolean;
}

export async function listWorkspaces(): Promise<WorkspaceMeta[]> {
	return apiFetch<WorkspaceMeta[]>("/api/workspaces");
}

export async function createWorkspace(input: CreateWorkspaceInput): Promise<WorkspaceMeta> {
	return apiFetch<WorkspaceMeta>("/api/workspaces", {
		method: "POST",
		body: JSON.stringify(input),
	});
}

/** Import a workspace from a .zip archive (e.g. an exported preset workspace bundle). */
export async function importWorkspaceZip(file: File, name?: string): Promise<WorkspaceMeta> {
	const params = new URLSearchParams({ fileName: file.name });
	if (name) params.set("name", name);
	return apiFetch<WorkspaceMeta>(`/api/workspaces/import?${params.toString()}`, {
		method: "POST",
		headers: { "Content-Type": "application/octet-stream" },
		body: file,
	});
}

export async function updateWorkspace(id: string, input: WorkspaceConfiguration & { name?: string }): Promise<WorkspaceMeta> {
	return apiFetch<WorkspaceMeta>(`/api/workspaces/${encodeURIComponent(id)}`, {
		method: "PATCH",
		body: JSON.stringify(input),
	});
}

export async function getWorkspaceLocation(id: string): Promise<WorkspaceLocationInfo> {
	return apiFetch<WorkspaceLocationInfo>(`/api/workspaces/${encodeURIComponent(id)}/location`);
}

export async function updateWorkspaceLocation(
	id: string,
	input: UpdateWorkspaceLocationInput,
): Promise<{ workspace: WorkspaceMeta; migration?: WorkspaceMigrationResult }> {
	return apiFetch<{ workspace: WorkspaceMeta; migration?: WorkspaceMigrationResult }>(
		`/api/workspaces/${encodeURIComponent(id)}/location`,
		{
			method: "PATCH",
			body: JSON.stringify(input),
		},
	);
}

export async function generateWorkspaceDraft(description: string, workspaceId?: string, signal?: AbortSignal): Promise<Pick<Required<WorkspaceConfiguration>, "purpose" | "skillNames" | "linkedWorkspaceIds"> & {
	name: string;
	librarySkills?: SkillLibraryItem[];
	alternativeSkills?: SkillLibraryItem[];
}> {
	return apiFetch("/api/workspaces/draft", { method: "POST", body: JSON.stringify({ description, workspaceId }), signal });
}

export async function deleteWorkspace(id: string, removeFiles = false): Promise<{ id: string; deleted: boolean; removedFiles: boolean }> {
	const q = removeFiles ? "?removeFiles=1" : "";
	return apiFetch(`/api/workspaces/${encodeURIComponent(id)}${q}`, {
		method: "DELETE",
	});
}

export async function getSessionWorkspace(sessionId: string): Promise<{ sessionId: string; workspaceId: string; workspace: WorkspaceMeta | null }> {
	return apiFetch(`/api/sessions/${encodeURIComponent(sessionId)}/workspace`);
}

export async function getWorkspaceSwitchPreview(sessionId: string, targetWorkspaceId: string): Promise<WorkspaceSwitchPreview> {
	return apiFetch<WorkspaceSwitchPreview>(
		`/api/sessions/${encodeURIComponent(sessionId)}/workspace/switch-preview?targetWorkspaceId=${encodeURIComponent(targetWorkspaceId)}`,
	);
}

export async function switchSessionWorkspace(
	sessionId: string,
	input: { targetWorkspaceId: string; fileActions: Record<string, WorkspaceSwitchFileAction> },
): Promise<WorkspaceSwitchResult> {
	return apiFetch<WorkspaceSwitchResult>(`/api/sessions/${encodeURIComponent(sessionId)}/workspace/switch`, {
		method: "POST",
		body: JSON.stringify(input),
	});
}
