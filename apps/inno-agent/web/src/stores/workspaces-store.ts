import { create } from "zustand";
import {
	createWorkspace,
	deleteWorkspace,
	importWorkspaceZip,
	listWorkspaces,
	updateWorkspace,
	updateWorkspaceLocation,
	type WorkspaceConfiguration,
	type CreateWorkspaceInput,
	type UpdateWorkspaceLocationInput,
	type WorkspaceMeta,
	type WorkspaceMigrationResult,
} from "../api/workspaces.js";
import { useWorkspaceStore } from "./workspace-store.js";

export interface WorkspacesState {
	workspaces: WorkspaceMeta[];
	isLoading: boolean;
	hasLoaded: boolean;
	error: string;
	getNonTemp: () => WorkspaceMeta[];
	getById: (id: string) => WorkspaceMeta | undefined;
	load: () => Promise<void>;
	create: (input: CreateWorkspaceInput) => Promise<WorkspaceMeta>;
	importFromZip: (file: File) => Promise<WorkspaceMeta>;
	rename: (id: string, name: string) => Promise<void>;
	update: (id: string, configuration: WorkspaceConfiguration & { name?: string }) => Promise<WorkspaceMeta>;
	updateLocation: (
		id: string,
		input: UpdateWorkspaceLocationInput,
	) => Promise<{ workspace: WorkspaceMeta; migration?: WorkspaceMigrationResult }>;
	remove: (id: string, removeFiles?: boolean) => Promise<void>;
}

export const useWorkspacesStore = create<WorkspacesState>()((set, get) => ({
	workspaces: [],
	isLoading: false,
	hasLoaded: false,
	error: "",

	getNonTemp(): WorkspaceMeta[] {
		return get().workspaces.filter((w) => !w.isTemp);
	},

	getById(id: string): WorkspaceMeta | undefined {
		return get().workspaces.find((w) => w.id === id);
	},

	async load(): Promise<void> {
		set({ isLoading: true, error: "" });
		try {
			const workspaces = await listWorkspaces();
			set({ workspaces });
		} catch (err) {
			set({ error: err instanceof Error ? err.message : "Failed to load workspaces" });
		} finally {
			set({ isLoading: false, hasLoaded: true });
		}
	},

	async create(input: CreateWorkspaceInput): Promise<WorkspaceMeta> {
		const ws = await createWorkspace(input);
		set((state) => ({ workspaces: [...state.workspaces.filter((item) => item.id !== ws.id), ws] }));
		return ws;
	},

	async importFromZip(file: File): Promise<WorkspaceMeta> {
		const ws = await importWorkspaceZip(file);
		set((state) => ({ workspaces: [...state.workspaces, ws] }));
		return ws;
	},

	async rename(id: string, name: string): Promise<void> {
		await get().update(id, { name });
	},

	async update(id: string, configuration: WorkspaceConfiguration & { name?: string }): Promise<WorkspaceMeta> {
		const updated = await updateWorkspace(id, configuration);
		// PATCH returns registry metadata. Session IDs and private skills come from the list endpoint.
		set((state) => ({
			workspaces: state.workspaces.map((workspace) => (workspace.id === id ? { ...workspace, ...updated } : workspace)),
		}));
		return updated;
	},

	async updateLocation(
		id: string,
		input: UpdateWorkspaceLocationInput,
	): Promise<{ workspace: WorkspaceMeta; migration?: WorkspaceMigrationResult }> {
		const result = await updateWorkspaceLocation(id, input);
		set((state) => ({
			workspaces: state.workspaces.map((workspace) => (workspace.id === id ? { ...workspace, ...result.workspace } : workspace)),
		}));
		return result;
	},

	async remove(id: string, removeFiles = false): Promise<void> {
		await deleteWorkspace(id, removeFiles);
		set((state) => ({ workspaces: state.workspaces.filter((w) => w.id !== id) }));
		if (useWorkspaceStore.getState().activeWorkspaceId === id) {
			// Never leave the file panel pointing at a deleted workspace ID.
			const tempWorkspaceId = get().workspaces.find((w) => w.isTemp)?.id ?? null;
			void useWorkspaceStore.getState().setActiveWorkspace(tempWorkspaceId);
		}
	},
}));
