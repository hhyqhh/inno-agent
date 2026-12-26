import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SidebarIcon } from "./SidebarIcon.js";
import { Check } from "lucide-react";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import { useWorkspacesStore } from "../../stores/workspaces-store.js";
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
			<PopoverContent align="end" side="bottom" sideOffset={4} className="inno-sidebar-project-create-popover">
				<form
					className="inno-workspace-create-form"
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
					<div className="inno-workspace-menu-heading">{t("sidebar.newProject")}</div>
					<div className="inno-workspace-create-row">
						<Input
							size="sm"
							autoFocus
							value={projectName}
							placeholder={t("sidebar.newProjectPlaceholder")}
							aria-label={t("sidebar.newProjectPlaceholder")}
							className="inno-workspace-search-input"
							onChange={(event) => setProjectName(event.target.value)}
						/>
						<button
							type="submit"
							className="inno-workspace-create-submit"
							disabled={!projectName.trim() || creating}
							aria-label={t("sidebar.newProject")}
						>
							{creating ? <Spinner size={14} /> : <Check size={14} />}
						</button>
					</div>
					{error ? <div className="inno-sidebar-project-create-error" role="alert">{error}</div> : null}
					<button
						type="button"
						className="inno-workspace-menu-back"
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

export interface SidebarDialogsProps {
	configuringWorkspace: WorkspaceMeta | null;
	workspaces: WorkspaceMeta[];
	onCloseConfigure: () => void;
}

export function SidebarDialogs({
	configuringWorkspace,
	workspaces,
	onCloseConfigure,
}: SidebarDialogsProps) {
	if (!configuringWorkspace) return null;
	return (
		<WorkspaceConfigurationDialog
			workspace={configuringWorkspace}
			workspaces={workspaces}
			onClose={onCloseConfigure}
			onSaved={onCloseConfigure}
		/>
	);
}
