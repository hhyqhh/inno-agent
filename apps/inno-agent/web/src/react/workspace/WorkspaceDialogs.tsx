import type { RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { TreeApi } from "react-arborist";
import { AlertTriangle, AppWindow, Download, FilePlus, FolderPlus, Pencil, Trash2 } from "lucide-react";
import { workspaceFileUrl, workspaceFolderZipUrl, triggerDownload } from "../../api/workspace.js";
import type { ArboristNode } from "../../types/workspace.js";
import { ConfirmCard, ContextMenu, type ContextMenuItem, Dialog, PromptButton } from "../ui/index.js";

export interface CtxMenuState {
	x: number;
	y: number;
	nodePath: string;
	workspaceId: string | null;
	trigger?: HTMLElement;
	isDir: boolean;
	/** True when the menu was opened on empty tree space (create at root). */
	isRoot?: boolean;
}

export function WorkspaceContextMenu({
	state,
	onClose,
	treeRef,
	onOpenFile,
}: {
	state: CtxMenuState;
	onClose: () => void;
	treeRef: RefObject<TreeApi<ArboristNode> | null>;
	onOpenFile: (path: string, workspaceId: string | null) => void;
}) {
	const { t } = useTranslation();
	const workspaceId = state.workspaceId ?? undefined;
	const fileActions: ContextMenuItem[] = state.isDir ? [] : [
		{ icon: <AppWindow size={14} />, label: t("preview.openInPreview", "在文件预览中打开"), onSelect: () => onOpenFile(state.nodePath, state.workspaceId) },
		{ icon: <Download size={14} />, label: t("preview.downloadCopy", "下载副本"), onSelect: () => triggerDownload(workspaceFileUrl(state.nodePath, workspaceId, true)) },
	];
	const items: ContextMenuItem[] = state.isRoot
		? [
			{ icon: <FilePlus size={14} />, label: t("files.newFile", "New File"), onSelect: () => { treeRef.current?.create({ parentId: null, type: "leaf" }); } },
			{ icon: <FolderPlus size={14} />, label: t("files.newFolder", "New Folder"), onSelect: () => { treeRef.current?.create({ parentId: null, type: "internal" }); } },
			{ icon: <Download size={14} />, separatorBefore: true, label: t("files.downloadFolder", "Download as ZIP"), onSelect: () => { triggerDownload(workspaceFolderZipUrl("", workspaceId)); } },
		]
		: !treeRef.current ? fileActions : [
			...fileActions,
			...(state.isDir ? [
				{ icon: <FilePlus size={14} />, label: t("files.newFileHere", "New File Here"), onSelect: () => { const n = treeRef.current?.get(state.nodePath); n?.open(); treeRef.current?.create({ parentId: state.nodePath, type: "leaf" }); } },
				{ icon: <FolderPlus size={14} />, label: t("files.newFolderHere", "New Folder Here"), onSelect: () => { const n = treeRef.current?.get(state.nodePath); n?.open(); treeRef.current?.create({ parentId: state.nodePath, type: "internal" }); } },
			] : []),
			{ icon: <Pencil size={14} />, label: t("files.rename", "Rename"), onSelect: () => { const n = treeRef.current?.get(state.nodePath); n?.edit(); } },
			...(state.isDir
				? [{ icon: <Download size={14} />, label: t("files.downloadFolder", "Download as ZIP"), onSelect: () => { triggerDownload(workspaceFolderZipUrl(state.nodePath, workspaceId)); } }]
				: []),
			{ icon: <Trash2 size={14} />, separatorBefore: true, label: t("files.delete", "Delete"), danger: true, onSelect: () => { const n = treeRef.current?.get(state.nodePath); if (n) treeRef.current?.delete(n.id); } },
		];

	return <ContextMenu x={state.x} y={state.y} items={items} onClose={onClose} />;
}

// This confirm must render in the body top layer (shared Dialog), not as a
// fixed-position sibling in place: the desktop sidebar panel carries a
// `clip-path` for its collapse animation (app.css .inno-desktop-sidebar-panel),
// and Chromium clips the painting of fixed-position descendants while still
// sizing them against the viewport — the old in-place overlay painted only
// inside the sidebar box and the viewport-centered card outside it was cropped
// away entirely, leaving a gray panel with no visible dialog.
export function DeleteConfirm({ paths, onConfirm, onCancel }: { paths: string[]; onConfirm: () => void; onCancel: () => void }) {
	const { t } = useTranslation();
	const names = paths.map((p) => p.split("/").pop() || p);
	return (
		<Dialog label={t("files.confirmDelete", "Delete?")} className="inno-prompt-dialog" onClose={onCancel}>
			<ConfirmCard
				className="w-[min(400px,88vw)]"
				icon={<AlertTriangle size={20} className="shrink-0 text-[var(--inno-danger)]" />}
				title={t("files.confirmDelete", "Delete?")}
				description={names.length === 1 ? names[0] : t("files.selectedItemsCount", "{{count}} 个项目", { count: names.length })}
				actions={
					<>
						<PromptButton variant="secondary" onClick={onCancel}>
							{t("common.cancel", "Cancel")}
						</PromptButton>
						<PromptButton variant="danger" onClick={onConfirm}>
							{t("common.delete", "Delete")}
						</PromptButton>
					</>
				}
			/>
		</Dialog>
	);
}
