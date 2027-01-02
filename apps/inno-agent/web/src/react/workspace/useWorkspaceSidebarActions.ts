import { useCallback, type ChangeEvent } from "react";
import type { TFunction } from "i18next";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import { useAppStore } from "../../stores/app-store.js";
import { useChatStore } from "../../stores/chat-store.js";
import { useWorkspaceStore } from "../../stores/workspace-store.js";
import type { WorkspacePrivateSkill } from "../../types/workspace.js";
import { pushNotice } from "../ui/index.js";
import type { WorkspaceChoice } from "../WorkspaceSwitcher.js";
import type { PrivateSkillDialogState } from "./PrivateSkillDialogs.js";
import type { ArtifactFilter } from "./workspace-file-utils.js";

/** Stop before the next destructive operation if navigation changed the tree owner. */
export async function runWorkspaceBatch(
	workspaceId: string | null,
	paths: readonly string[],
	operation: (path: string) => Promise<void>,
): Promise<boolean> {
	for (const path of paths) {
		if (useWorkspaceStore.getState().activeWorkspaceId !== workspaceId) return false;
		await operation(path);
	}
	return useWorkspaceStore.getState().activeWorkspaceId === workspaceId;
}

export function useWorkspaceSidebarActions({
	t,
	activeWorkspaceId,
	wsList,
	selectedParentPath,
	setSearchQuery,
	setTypeFilter,
	setMultiSelectMode,
	setSelectedFileIds,
	setPrivateSkillDialog,
	setCtxMenuNull,
}: {
	t: TFunction;
	activeWorkspaceId: string | null;
	wsList: WorkspaceMeta[];
	selectedParentPath: () => string;
	setSearchQuery: (value: string) => void;
	setTypeFilter: (filter: ArtifactFilter) => void;
	setMultiSelectMode: (enabled: boolean) => void;
	setSelectedFileIds: (ids: string[]) => void;
	setPrivateSkillDialog: (dialog: PrivateSkillDialogState | null) => void;
	setCtxMenuNull: () => void;
}) {
	const handleSelectWorkspace = useCallback((choice: WorkspaceChoice) => {
		if (choice.kind === "new") return;
		const nextId = choice.kind === "temp"
			? (wsList.find((w) => w.isTemp)?.id ?? null)
			: choice.workspaceId;
		setSearchQuery("");
		setTypeFilter("all");
		setMultiSelectMode(false);
		setSelectedFileIds([]);
		setPrivateSkillDialog(null);
		setCtxMenuNull();
		void useWorkspaceStore.getState().setActiveWorkspace(nextId);
	}, [setCtxMenuNull, setMultiSelectMode, setPrivateSkillDialog, setSearchQuery, setSelectedFileIds, setTypeFilter, wsList]);

	const handleAttachFilesToChat = useCallback((paths: string[]) => {
		const unique = [...new Set(paths.filter(Boolean))];
		if (unique.length === 0) return;
		useChatStore.getState().setPendingComposerFiles(unique);
		useAppStore.getState().setPage("chat");
		pushNotice({
			id: "files-added-to-chat",
			tone: "neutral",
			title: t("files.addedToChatNotice", { count: unique.length, defaultValue: `已添加 ${unique.length} 个文件到对话` }),
			duration: 1800,
		});
	}, [t]);

	const handleUsePrivateSkill = useCallback((skill: WorkspacePrivateSkill) => {
		setPrivateSkillDialog(null);
		useChatStore.getState().setPendingComposerSkill({
			key: skill.key,
			...(skill.displayName && skill.displayName !== skill.key ? { displayName: skill.displayName } : {}),
		});
		useAppStore.getState().setPage("chat");
	}, [setPrivateSkillDialog]);

	const handleTogglePin = useCallback((path: string) => {
		const pinned = useWorkspaceStore.getState().togglePinnedFile(activeWorkspaceId, path);
		pushNotice({
			id: "start-pin",
			scope: "workspace",
			tone: "neutral",
			title: pinned
				? t("workspaceStart.pinnedNotice", { name: path.split("/").pop() ?? path, defaultValue: "已置顶到起始页" })
				: t("workspaceStart.unpinnedNotice", { name: path.split("/").pop() ?? path, defaultValue: "已取消置顶" }),
			duration: 2000,
		});
	}, [activeWorkspaceId, t]);

	const handleFileUploadChange = useCallback((e: ChangeEvent<HTMLInputElement>) => {
		const files = e.target.files ? Array.from(e.target.files) : [];
		e.target.value = "";
		if (files.length > 0) void useWorkspaceStore.getState().uploadFiles(selectedParentPath(), files);
	}, [selectedParentPath]);

	return {
		handleSelectWorkspace,
		handleAttachFilesToChat,
		handleUsePrivateSkill,
		handleTogglePin,
		handleFileUploadChange,
	};
}
