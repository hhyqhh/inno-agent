import type { RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { TreeApi } from "react-arborist";
import {
	AlertTriangle,
	AppWindow,
	Download,
	FilePlus,
	FolderPlus,
	MessageSquareText,
	Paperclip,
	Pencil,
	Pin,
	PinOff,
	Save,
	Trash2,
	Upload,
} from "lucide-react";
import { workspaceFileUrl, workspaceFolderZipUrl, triggerDownload } from "../../api/workspace.js";
import type { ArboristNode } from "../../types/workspace.js";
import { ConfirmCard, ContextMenu, type ContextMenuItem, Dialog, PromptButton, Spinner } from "../ui/index.js";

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
	onAttachFile,
	onOpenSourceSession,
	onTogglePin,
	isPinned = false,
	sourceSessionId,
	onUploadFiles,
}: {
	state: CtxMenuState;
	onClose: () => void;
	treeRef: RefObject<TreeApi<ArboristNode> | null>;
	onOpenFile: (path: string, workspaceId: string | null) => void;
	onAttachFile?: (path: string) => void;
	onOpenSourceSession?: (sessionId: string) => void;
	onTogglePin?: (path: string) => void;
	isPinned?: boolean;
	sourceSessionId?: string;
	onUploadFiles?: () => void;
}) {
	const { t } = useTranslation();
	const workspaceId = state.workspaceId ?? undefined;
	const fileActions: ContextMenuItem[] = state.isDir ? [] : [
		{ icon: <AppWindow size={14} />, label: t("preview.openInPreview", "在文件预览中打开"), onSelect: () => onOpenFile(state.nodePath, state.workspaceId) },
		...(onAttachFile ? [{ icon: <Paperclip size={14} />, label: t("files.addToChat", "添加到对话"), onSelect: () => onAttachFile(state.nodePath) }] : []),
		...(sourceSessionId && onOpenSourceSession ? [{ icon: <MessageSquareText size={14} />, label: t("files.sourceConversation", "来源对话"), onSelect: () => onOpenSourceSession(sourceSessionId) }] : []),
		...(onTogglePin ? [{
			icon: isPinned ? <PinOff size={14} /> : <Pin size={14} />,
			label: isPinned ? t("workspaceStart.unpinFile", "取消置顶") : t("files.pinToStartPage", "置顶到起始页"),
			onSelect: () => onTogglePin(state.nodePath),
		}] : []),
		{ icon: <Download size={14} />, label: t("preview.downloadCopy", "下载副本"), onSelect: () => triggerDownload(workspaceFileUrl(state.nodePath, workspaceId, true)) },
	];
	const items: ContextMenuItem[] = state.isRoot
		? [
			{ icon: <FilePlus size={14} />, label: t("files.newFile", "New File"), onSelect: () => { treeRef.current?.create({ parentId: null, type: "leaf" }); } },
			{ icon: <FolderPlus size={14} />, label: t("files.newFolder", "New Folder"), onSelect: () => { treeRef.current?.create({ parentId: null, type: "internal" }); } },
			...(onUploadFiles ? [{ icon: <Upload size={14} />, label: t("files.uploadFiles", "上传文件"), onSelect: onUploadFiles }] : []),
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

export function WordLeaveConfirmDialog({
	saving,
	onContinue,
	onDiscard,
	onSaveAndClose,
}: {
	saving: boolean;
	onContinue: () => void;
	onDiscard: () => void;
	onSaveAndClose: () => void;
}) {
	const { t } = useTranslation();
	return (
		<Dialog scoped label={t("wordEditor.closeTitle")} className="inno-word-confirm-dialog p-0" onClose={() => { if (!saving) onContinue(); }}>
			<ConfirmCard
				className="inno-word-confirm-card w-[min(480px,calc(100%-32px))]"
				icon={<AlertTriangle size={20} className="shrink-0 text-[var(--inno-warning,var(--inno-accent))]" />}
				title={t("wordEditor.closeTitle")}
				description={t("wordEditor.closeMessage")}
				actions={
					<>
						<PromptButton variant="secondary" disabled={saving} onClick={onContinue}>
							{t("wordEditor.continueEditing")}
						</PromptButton>
						<PromptButton variant="secondary" disabled={saving} onClick={onDiscard}>
							{t("wordEditor.discard")}
						</PromptButton>
						<PromptButton variant="primary" disabled={saving} onClick={onSaveAndClose}>
							{saving ? <Spinner size={14} /> : <Save size={14} />}
							{t("wordEditor.saveAndClose")}
						</PromptButton>
					</>
				}
			/>
		</Dialog>
	);
}
