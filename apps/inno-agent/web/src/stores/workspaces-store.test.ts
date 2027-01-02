import { expect, it, vi } from "vitest";
import { deleteWorkspace, listWorkspaces, updateWorkspace } from "../api/workspaces.js";
import { useWorkspaceStore } from "./workspace-store.js";
import { useWorkspacesStore } from "./workspaces-store.js";

vi.mock("../api/workspaces.js", () => ({
	deleteWorkspace: vi.fn(),
	listWorkspaces: vi.fn(),
	updateWorkspace: vi.fn(),
}));

it("keeps list metadata when saving a workspace configuration", async () => {
	useWorkspacesStore.setState(useWorkspacesStore.getInitialState(), true);
	const workspace = {
		id: "lesson-plan",
		name: "Lesson plan",
		relPath: "lesson-plan",
		createdAt: "2026-11-28T00:00:00Z",
		updatedAt: "2026-11-28T00:00:00Z",
		isTemp: false,
	};
	const listMetadata = { sessionIds: ["lesson.jsonl"], privateSkillNames: ["make-rubric"] };
	const changes = { name: "Math lesson plan", skillNames: [] };
	const saved = { ...workspace, ...changes, updatedAt: "2026-11-28T01:00:00Z" };
	vi.mocked(listWorkspaces).mockResolvedValue([{ ...workspace, ...listMetadata, skillNames: ["lesson"] }]);
	vi.mocked(updateWorkspace).mockResolvedValue(saved);

	await useWorkspacesStore.getState().load();
	await useWorkspacesStore.getState().update(workspace.id, changes);

	expect(updateWorkspace).toHaveBeenCalledWith(workspace.id, changes);
	expect(useWorkspacesStore.getState().getById(workspace.id)).toEqual({ ...saved, ...listMetadata });
});

it("falls back activeWorkspaceId to the temporary workspace when removing the active workspace", async () => {
	useWorkspacesStore.setState(useWorkspacesStore.getInitialState(), true);
	const setActiveWorkspace = vi.fn(async () => undefined);
	useWorkspaceStore.setState({ activeWorkspaceId: "workspace-a58920be", setActiveWorkspace });
	vi.mocked(listWorkspaces).mockResolvedValue([
		{
			id: "tmp",
			name: "临时工作区",
			relPath: ".tmp",
			createdAt: "2026-11-28T00:00:00Z",
			updatedAt: "2026-11-28T00:00:00Z",
			isTemp: true,
		},
		{
			id: "workspace-a58920be",
			name: "旧工作区",
			relPath: "workspace-a58920be",
			createdAt: "2026-11-28T00:00:00Z",
			updatedAt: "2026-11-28T00:00:00Z",
			isTemp: false,
		},
	]);
	vi.mocked(deleteWorkspace).mockResolvedValue({ id: "workspace-a58920be", deleted: true, removedFiles: false });

	await useWorkspacesStore.getState().load();
	await useWorkspacesStore.getState().remove("workspace-a58920be");

	expect(deleteWorkspace).toHaveBeenCalledWith("workspace-a58920be", false);
	expect(setActiveWorkspace).toHaveBeenCalledWith("tmp");
});
