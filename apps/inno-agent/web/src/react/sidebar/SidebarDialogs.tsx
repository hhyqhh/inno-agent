import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SidebarIcon } from "./SidebarIcon.js";
import { Check } from "lucide-react";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import { useSessionsStore } from "../../stores/sessions-store.js";
import { useWorkspacesStore } from "../../stores/workspaces-store.js";
import { RenameDialog } from "../RenameDialog.js";
import { WorkspaceConfigurationDialog } from "../home/WorkspaceConfigurationDialog.js";
import {
	IconButton,
	Input,
	Popover,
	PopoverContent,
	PopoverTrigger,
	pushNotice,
	Spinner,
} from "../ui/index.js";

export interface ProjectCreatePopoverProps {
	disabled?: boolean;
}

/**
 * Self-contained "New workspace" popover so typing in the input only
 * re-renders this popover instead of the full SessionSidebar tree.
 */
export function ProjectCreatePopover({ disabled = false }: ProjectCreatePopoverProps) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const [projectName, setProjectName] = useState("");
	const [creating, setCreating] = useState(false);
	const [error, setError] = useState("");

	return (
		<Popover
			open={open}
			onOpenChange={(nextOpen) => {
				setOpen(nextOpen);
				if (nextOpen) setError("");
			}}
		>
			<PopoverTrigger asChild title={t("sidebar.newProject")}>
				<IconButton size="xs" aria-label={t("sidebar.newProject")} disabled={disabled}>
					<SidebarIcon name="createFolder" size={16} />
				</IconButton>
			</PopoverTrigger>
			<PopoverContent align="end" side="bottom" sideOffset={4} className="inno-sidebar-project-create-popover w-[240px] p-2">
				<form
					className="inno-workspace-create-form flex min-h-0 flex-col gap-2 overflow-y-auto px-0.5 pt-[3px] pb-px"
					onSubmit={(event) => {
						event.preventDefault();
						const name = projectName.trim();
						if (!name || creating) return;
						setCreating(true);
						setError("");
						void useWorkspacesStore.getState().create({ name, isTemp: false }).then((created) => {
							pushNotice({
								tone: "success",
								title: t("workspace.createdNotice", { name: created.name || name }),
							});
							setProjectName("");
							setOpen(false);
						}).catch((err: unknown) => {
							setError(err instanceof Error ? err.message : t("sidebar.createProjectFailed"));
						}).finally(() => setCreating(false));
					}}
				>
					<div className="inno-workspace-menu-heading px-1.5 text-inno-caption font-medium text-inno-text">{t("sidebar.newProject")}</div>
					<div className="inno-workspace-create-row flex items-center gap-1.5">
						<Input
							size="sm"
							autoFocus
							value={projectName}
							placeholder={t("sidebar.newProjectPlaceholder")}
							aria-label={t("sidebar.newProjectPlaceholder")}
							className="inno-workspace-search-input h-8 min-w-0 flex-1 px-[9px] text-xs focus:border-inno-border-strong focus:shadow-none"
							onChange={(event) => setProjectName(event.target.value)}
						/>
						<button
							type="submit"
							className="inno-workspace-create-submit inline-flex h-8 w-8 flex-none cursor-pointer items-center justify-center rounded-lg border-0 bg-inno-primary p-0 text-inno-primary-fg disabled:cursor-not-allowed disabled:bg-inno-surface-muted disabled:text-inno-text-subtle"
							disabled={!projectName.trim() || creating}
							aria-label={t("sidebar.newProject")}
						>
							{creating ? <Spinner size={14} /> : <Check size={14} />}
						</button>
					</div>
					{error ? <div className="inno-sidebar-project-create-error px-1.5 text-inno-micro text-inno-danger" role="alert">{error}</div> : null}
					<button
						type="button"
						className="inno-workspace-menu-back inline-flex w-fit cursor-pointer items-center gap-[5px] rounded-md border-0 bg-transparent px-1.5 py-0.5 text-inno-micro text-inno-text-subtle hover:bg-inno-surface-muted hover:text-inno-text"
						onClick={() => {
							setOpen(false);
							setProjectName("");
							setError("");
						}}
					>
						<span>{t("common.cancel")}</span>
					</button>
				</form>
			</PopoverContent>
		</Popover>
	);
}

export type SidebarRenameTarget =
	| { kind: "session"; id: string; name: string }
	| { kind: "workspace"; id: string; name: string };

export interface SidebarDialogsProps {
	configuringWorkspace: WorkspaceMeta | null;
	workspaces: WorkspaceMeta[];
	onCloseConfigure: () => void;
	renameTarget: SidebarRenameTarget | null;
	onCloseRename: () => void;
}

export function SidebarDialogs({
	configuringWorkspace,
	workspaces,
	onCloseConfigure,
	renameTarget,
	onCloseRename,
}: SidebarDialogsProps) {
	const { t } = useTranslation();
	return (
		<>
			{configuringWorkspace ? (
				<WorkspaceConfigurationDialog
					workspace={configuringWorkspace}
					workspaces={workspaces}
					onClose={onCloseConfigure}
					onSaved={onCloseConfigure}
				/>
			) : null}
			{renameTarget ? (
				<RenameDialog
					key={`${renameTarget.kind}:${renameTarget.id}`}
					title={renameTarget.kind === "session"
						? t("home.renameConversation", "重命名对话")
						: t("sidebar.renameWorkspace", "重命名工作区")}
					initialName={renameTarget.name}
					placeholder={renameTarget.kind === "session"
						? t("home.conversationNamePlaceholder", "对话名称")
						: t("sidebar.newProjectPlaceholder", "输入工作区名称")}
					failedTitle={t("home.renameFailed", "重命名失败")}
					onSubmit={(name) => (
						renameTarget.kind === "session"
							? useSessionsStore.getState().renameSession(renameTarget.id, name)
							: useWorkspacesStore.getState().rename(renameTarget.id, name)
					)}
					onClose={onCloseRename}
				/>
			) : null}
		</>
	);
}
