import { useTranslation } from "react-i18next";
import {
	Download,
	Ellipsis,
	Eye,
	EyeOff,
	FilePlus,
	FolderInput,
	FolderOpen,
	FolderPlus,
	ListChecks,
	Plus,
	RefreshCw,
	Sparkles,
	Upload,
} from "lucide-react";
import { triggerDownload, workspaceFolderZipUrl } from "../../api/workspace.js";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
	IconButton,
	Tooltip,
} from "../ui/index.js";

export function SplitPaneTreeToolbarActions({
	busy,
	isLoadingTree,
	multiSelectMode,
	canOpenFolder,
	onOpenFolder,
	onToggleMultiSelect,
	onUploadSkill,
	onRefresh,
}: {
	busy: boolean;
	isLoadingTree: boolean;
	multiSelectMode: boolean;
	canOpenFolder: boolean;
	onOpenFolder: () => void;
	onToggleMultiSelect: () => void;
	onUploadSkill: () => void;
	onRefresh: () => void;
}) {
	const { t } = useTranslation();
	return (
		<>
			{canOpenFolder ? (
				<IconButton variant="ghost" size="xs" disabled={busy} title={t("workspace.openFolderInManager", "Open folder in file manager")} aria-label={t("workspace.openFolderInManager", "Open folder in file manager")} onClick={onOpenFolder}>
					<FolderOpen size={14} />
				</IconButton>
			) : null}
			<IconButton variant="ghost" size="xs" disabled={busy} title={multiSelectMode ? t("files.exitMultiSelect", "Exit multi-select") : t("files.multiSelect", "Select multiple files")} aria-label={multiSelectMode ? t("files.exitMultiSelect", "Exit multi-select") : t("files.multiSelect", "Select multiple files")} aria-pressed={multiSelectMode} onClick={onToggleMultiSelect}>
				<ListChecks size={14} />
			</IconButton>
			<IconButton size="xs" disabled={busy} aria-label={t("files.uploadSkill", "Upload skill package (.zip/.md) to .skills")} title={t("files.uploadSkill", "Upload skill package (.zip/.md) to .skills")} onClick={onUploadSkill}>
				<Sparkles size={14} />
			</IconButton>
			<IconButton size="xs" disabled={busy} aria-label={t("preview.refresh", "Refresh")} title={t("preview.refresh", "Refresh")} onClick={onRefresh}>
				<RefreshCw size={14} className={isLoadingTree ? "animate-spin" : undefined} />
			</IconButton>
		</>
	);
}

export function SidebarFilesHeaderActions({
	busy,
	isLoadingTree,
	showSystemDirs,
	canOpenFolder,
	workspaceId,
	onNewFile,
	onNewFolder,
	onUploadFiles,
	onImportSkill,
	onOpenFolder,
	onToggleSystemDirs,
	onRefresh,
}: {
	busy: boolean;
	isLoadingTree: boolean;
	showSystemDirs: boolean;
	canOpenFolder: boolean;
	workspaceId: string | null;
	onNewFile: () => void;
	onNewFolder: () => void;
	onUploadFiles: () => void;
	onImportSkill: () => void;
	onOpenFolder: () => void;
	onToggleSystemDirs: () => void;
	onRefresh: () => void;
}) {
	const { t } = useTranslation();

	return (
		<>
			{canOpenFolder ? (
				<Tooltip label={t("workspace.openFolderInManager", "Open folder in file manager")}>
					<IconButton
						variant="ghost"
						size="xs"
						shape="pill"
						disabled={busy}
						aria-label={t("workspace.openFolderInManager", "Open folder in file manager")}
						onClick={onOpenFolder}
					>
						<FolderOpen size={15} />
					</IconButton>
				</Tooltip>
			) : null}

			<Tooltip label={t("files.uploadFiles", "上传文件")}>
				<IconButton
					variant="ghost"
					size="xs"
					shape="pill"
					disabled={busy}
					aria-label={t("files.uploadFiles", "上传文件")}
					onClick={onUploadFiles}
				>
					<Upload size={15} />
				</IconButton>
			</Tooltip>

			<Tooltip label={t("preview.refresh", "Refresh")}>
				<IconButton
					variant="ghost"
					size="xs"
					shape="pill"
					disabled={busy}
					aria-label={t("preview.refresh", "Refresh")}
					onClick={onRefresh}
				>
					<RefreshCw size={15} className={isLoadingTree ? "animate-spin" : undefined} />
				</IconButton>
			</Tooltip>

			<DropdownMenu>
				<Tooltip label={t("files.createOrUpload", "新建或上传")}>
					<DropdownMenuTrigger asChild>
						<IconButton
							variant="ghost"
							size="xs"
							shape="pill"
							disabled={busy}
							aria-label={t("files.createOrUpload", "新建或上传")}
						>
							<Plus size={15} />
						</IconButton>
					</DropdownMenuTrigger>
				</Tooltip>
				<DropdownMenuContent align="end" sideOffset={4} className="min-w-[168px]">
					<DropdownMenuItem onSelect={onNewFile}>
						<FilePlus size={14} aria-hidden="true" />
						<span>{t("files.newFile", "New File")}</span>
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={onNewFolder}>
						<FolderPlus size={14} aria-hidden="true" />
						<span>{t("files.newFolder", "New Folder")}</span>
					</DropdownMenuItem>
					<DropdownMenuSeparator />
					<DropdownMenuItem onSelect={onImportSkill}>
						<FolderInput size={14} aria-hidden="true" />
						<span>{t("files.privateSkills.importAction", "导入私有技能")}</span>
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>

			<DropdownMenu>
				<Tooltip label={t("files.moreActions", "更多文件操作")}>
					<DropdownMenuTrigger asChild>
						<IconButton
							variant="ghost"
							size="xs"
							shape="pill"
							aria-label={t("files.moreActions", "更多文件操作")}
						>
							<Ellipsis size={15} />
						</IconButton>
					</DropdownMenuTrigger>
				</Tooltip>
				<DropdownMenuContent align="end" sideOffset={4} className="min-w-[180px]">
					<DropdownMenuItem onSelect={onToggleSystemDirs}>
						{showSystemDirs ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
						<span>
							{showSystemDirs
								? t("files.hideSystemDirs", "隐藏系统目录")
								: t("files.showSystemDirs", "显示系统目录")}
						</span>
					</DropdownMenuItem>
					<DropdownMenuItem
						disabled={busy}
						onSelect={() => triggerDownload(workspaceFolderZipUrl("", workspaceId ?? undefined))}
					>
						<Download size={14} aria-hidden="true" />
						<span>{t("files.downloadFolder", "Download as ZIP")}</span>
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
		</>
	);
}
