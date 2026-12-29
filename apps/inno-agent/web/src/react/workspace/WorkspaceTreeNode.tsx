import { createContext, memo, useContext, useRef } from "react";
import type { NodeRendererProps, TreeApi } from "react-arborist";
import { ChevronRight, Ellipsis, File, FileSpreadsheet, FileText, FileType, Folder, FolderOpen, Globe, Presentation } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useWorkspaceStore } from "../../stores/workspace-store.js";
import { WORKSPACE_PREVIEW_DEFAULT_WIDTH } from "../../stores/app-layout.js";
import { useAppStore } from "../../stores/app-store.js";
import type { ArboristNode, WorkspaceFileKind } from "../../types/workspace.js";
import { extensionOf, kindFromName } from "../chat/smart-input/kinds.js";
import { buildDragFilePanel, hiddenDragImage } from "../chat/smart-input/drag-utils.js";
import { FileName } from "../FileName.js";
import { FileTypeIcon } from "../FileTypeIcon.js";
import { IconButton, Input, Tooltip } from "../ui/index.js";
import { getLongPressHandlers } from "../ui/long-press.js";
import { isCodeFile } from "./start-page-utils.js";
import { countFilesRecursive, formatSize, isCsvName, isSystemTreeNode } from "./workspace-file-utils.js";

export type PreviewFileHandler = (minimumWidth: number) => void | Promise<void>;

export const TREE_PANE_WIDTH = 260;
export const PREVIEW_MIN_WIDTH = 150;
export const WORKSPACE_BROWSER_GAP = 12;
export const WORKSPACE_BROWSER_PADDING = 12;
// The browser uses `p-3` and `gap-3` in split mode. Include those tracks
// when deciding whether the file tree can share space with the preview.
export const CONTENT_REVEAL_WIDTH = TREE_PANE_WIDTH
	+ PREVIEW_MIN_WIDTH
	+ WORKSPACE_BROWSER_GAP
	+ WORKSPACE_BROWSER_PADDING * 2;
export const DEFAULT_PREVIEW_PANEL_WIDTH = WORKSPACE_PREVIEW_DEFAULT_WIDTH;

export function SidebarFolderArt({ open, muted = false }: { open: boolean; muted?: boolean }) {
	const color = muted
		? "var(--inno-text-subtle)"
		: open
			? "color-mix(in srgb, var(--inno-accent) 68%, var(--inno-brand-1))"
			: "color-mix(in srgb, var(--inno-brand-1) 72%, var(--inno-surface))";
	return (
		<svg width="24" height="22" viewBox="0 0 24 21" aria-hidden="true" className="shrink-0" style={{ color }}>
			<path fill="currentColor" d="M1 4q0-2 2-2h6l3 3h9q2 0 2 2v10q0 2-2 2H3q-2 0-2-2Z" />
			<path fill="white" opacity=".45" d="M1 8Q1 6.5 3 6.5H21Q23 6.5 23 8V9H1Z" />
			<path fill="currentColor" opacity=".82" d="M1 8H23V17Q23 19 21 19H3Q1 19 1 17Z" />
		</svg>
	);
}

export function nodeIcon(name: string, isDir: boolean, isOpen: boolean) {
	if (isDir) return isOpen ? <FolderOpen size={14} /> : <Folder size={14} />;
	const lower = name.toLowerCase();
	if (lower.endsWith(".md")) return <FileText size={14} />;
	if (lower.endsWith(".pdf")) return <FileType size={14} />;
	if (lower.endsWith(".html") || lower.endsWith(".htm")) return <Globe size={14} />;
	if (lower.endsWith(".pptx")) return <Presentation size={14} />;
	if (lower.endsWith(".xlsx")) return <FileSpreadsheet size={14} />;
	if (lower.endsWith(".doc") || lower.endsWith(".docx")) return <FileText size={14} />;
	return <File size={14} />;
}

export function artifactIcon(name: string, kind?: WorkspaceFileKind) {
	const lower = name.toLowerCase();
	if (kind === "image") return <FileType size={17} />;
	if (lower.endsWith(".pptx")) return <Presentation size={17} />;
	if (lower.endsWith(".xlsx") || isCsvName(lower)) return <FileSpreadsheet size={17} />;
	if (lower.endsWith(".pdf")) return <FileType size={17} />;
	if (lower.endsWith(".html") || lower.endsWith(".htm")) return <Globe size={17} />;
	if (lower.endsWith(".docx") || lower.endsWith(".md") || lower.endsWith(".markdown")) return <FileText size={17} />;
	return <File size={17} />;
}

export interface WorkspaceDragItem {
	name: string;
	path: string;
	source: "workspace";
}

export interface WorkspaceMultiSelectState {
	enabled: boolean;
	selectedIds: ReadonlySet<string>;
	selectedFiles: ReadonlyArray<WorkspaceDragItem>;
	toggleFile: (path: string) => void;
	addFile: (path: string) => void;
	exit: () => void;
}

export const WorkspaceMultiSelectContext = createContext<WorkspaceMultiSelectState>({
	enabled: false,
	selectedIds: new Set(),
	selectedFiles: [],
	toggleFile: () => undefined,
	addFile: () => undefined,
	exit: () => undefined,
});

export interface WorkspaceTreeNodeContextValue {
	isSidebar: boolean;
	onPreviewFile?: PreviewFileHandler;
	dirtyPaths?: ReadonlySet<string>;
	activeFilePath?: string | null;
}

export const WorkspaceTreeNodeContext = createContext<WorkspaceTreeNodeContextValue>({
	isSidebar: false,
});

export function collectSelectedWorkspaceFiles(nodes: ArboristNode[], selectedIds: ReadonlySet<string>, out: WorkspaceDragItem[] = []): WorkspaceDragItem[] {
	for (const node of nodes) {
		if (node.isLeaf && selectedIds.has(node.path)) {
			out.push({ name: node.name, path: node.path, source: "workspace" });
		}
		if (node.children) collectSelectedWorkspaceFiles(node.children, selectedIds, out);
	}
	return out;
}

/** Reveal a file nested below closed folders before applying arborist selection. */
export function revealAndSelectTreeFile(tree: TreeApi<ArboristNode> | null, path: string): void {
	if (!tree || !path) return;
	tree.openParents(path);

	const selectVisibleNode = () => {
		const node = tree.get(path);
		if (!node) return false;
		if (!node.isSelected) node.select();
		tree.scrollTo(path);
		return true;
	};

	// openParents updates the visible virtualized rows on the next render. Try
	// immediately for an already-visible file, then once more after that render.
	if (!selectVisibleNode()) window.requestAnimationFrame(selectVisibleNode);
}

function createWorkspaceDragImage(items: ReadonlyArray<WorkspaceDragItem>): HTMLElement {
	return buildDragFilePanel(items, true);
}

export const WorkspaceTreeNode = memo(function WorkspaceTreeNode({ node, style, dragHandle }: NodeRendererProps<ArboristNode>) {
	const { t } = useTranslation();
	const { isSidebar, onPreviewFile, dirtyPaths, activeFilePath } = useContext(WorkspaceTreeNodeContext);
	const rowRef = useRef<HTMLDivElement>(null);
	const isDir = !node.isLeaf;
	const isFileDragSource = node.isLeaf && !node.isEditing;
	const multiSelect = useContext(WorkspaceMultiSelectContext);
	const isActivePreview = isSidebar && !isDir && Boolean(activeFilePath) && activeFilePath === node.data.path;
	const selected = multiSelect.enabled
		? multiSelect.selectedIds.has(node.data.path)
		: isSidebar
			? isActivePreview
			: node.isSelected;
	const isDirty = !isDir && Boolean(dirtyPaths?.has(node.data.path));
	const isMutedSystem = isSidebar && isSystemTreeNode(node.data);
	const folderCount = isDir && isSidebar ? countFilesRecursive(node.data) : 0;

	const dispatchCtxMenu = (x: number, y: number, trigger?: HTMLElement) => {
		const ev = new CustomEvent("workspace-ctx", {
			detail: { x, y, node: node.data, trigger },
			bubbles: true,
		});
		rowRef.current?.dispatchEvent(ev);
	};

	return (
		<div
			// Files use the native file-binding drag source below, so attach react-arborist's
			// @dnd-kit dragHandle only on directories to keep file drags clean for composer drops.
			ref={(element) => {
				rowRef.current = element;
				if (!isFileDragSource) dragHandle?.(element);
			}}
			draggable={isFileDragSource}
			style={style}
			data-ws-path={node.data.path}
			data-selected={selected}
			className={isSidebar
				? `inno-sidebar-file-row group flex h-full cursor-pointer select-none items-center gap-1.5 rounded-lg px-1.5 text-[length:var(--inno-font-size-caption)] transition-[background-color,color] duration-[var(--inno-dur-ui)] ease-inno-out motion-reduce:transition-none ${
					isMutedSystem ? "text-inno-text-subtle" : isDir ? "font-medium text-inno-text" : "text-inno-text-muted"
				} hover:bg-inno-surface-muted hover:text-inno-text data-[selected=true]:bg-inno-sidebar-active data-[selected=true]:text-inno-text${isFileDragSource ? " inno-smart-ws-drag-row active:cursor-grabbing" : ""}`
				: `group flex items-center gap-1.5 rounded-md px-2 py-1 text-xs cursor-pointer select-none ${
					selected
						? "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]"
						: "text-[var(--inno-text-muted)] hover:bg-[var(--inno-surface-muted)] hover:text-[var(--inno-text)]"
				} ${isFileDragSource ? "inno-smart-ws-drag-row active:cursor-grabbing" : ""}`}
			onDragStart={(event) => {
				if (!isFileDragSource) return;
				event.stopPropagation();
				const item = { name: node.data.name, path: node.data.path, source: "workspace" as const };
				const items = multiSelect.enabled && multiSelect.selectedIds.has(node.data.path) && multiSelect.selectedFiles.length > 0
					? [...multiSelect.selectedFiles]
					: [item];
				const payload = items.length === 1 ? items[0] : { source: "workspace" as const, items };
				if (items.length > 1) event.currentTarget.dataset.multiDrag = "1";
				event.dataTransfer.setData("application/x-inno-file", JSON.stringify(payload));
				event.dataTransfer.setData("text/plain", `ws:${node.data.path}`);
				event.dataTransfer.effectAllowed = "copy";
				const dragImage = createWorkspaceDragImage(items);
				window.dispatchEvent(new CustomEvent("inno-smart-dragstart", { detail: { items } }));
				if (document.body.classList.contains("inno-smart-dragging")) {
					event.dataTransfer.setDragImage(hiddenDragImage(), 0, 0);
				} else {
					event.dataTransfer.setDragImage(dragImage, 6, dragImage.offsetHeight + 2);
				}
				window.setTimeout(() => dragImage.remove(), 0);
			}}
			onDragEnd={(event) => {
				if (!isFileDragSource) return;
				event.stopPropagation();
				if (event.currentTarget.dataset.multiDrag === "1") {
					delete event.currentTarget.dataset.multiDrag;
					multiSelect.exit?.();
				}
				window.dispatchEvent(new CustomEvent("inno-smart-dragend"));
			}}
			onClick={(e) => {
				e.stopPropagation();
				if (isDir) node.toggle();
				else {
					if (multiSelect.enabled) {
						multiSelect.toggleFile(node.data.path);
						return;
					}
					if (!isSidebar && node.isSelected) {
						node.deselect();
						if (onPreviewFile) {
							void onPreviewFile(DEFAULT_PREVIEW_PANEL_WIDTH);
							return;
						}
						return;
					}
					if (isSidebar) node.deselect();
					else node.select();
					useWorkspaceStore.getState().clearStreamingPreview();
					if (onPreviewFile) void onPreviewFile(DEFAULT_PREVIEW_PANEL_WIDTH);
					else {
						if (useAppStore.getState().workspaceWidth < CONTENT_REVEAL_WIDTH) {
							useAppStore.getState().setWorkspaceWidth(DEFAULT_PREVIEW_PANEL_WIDTH, undefined, "none");
						}
						if (useAppStore.getState().workspaceMode === "quarter") {
							useAppStore.getState().setWorkspaceMode("half");
						}
					}
					void useWorkspaceStore.getState().selectFile(node.data.path);
				}
			}}
			onContextMenu={(e) => {
				e.preventDefault();
				e.stopPropagation();
				if (!isDir && !selected) {
					if (multiSelect.enabled) multiSelect.addFile(node.data.path);
					else if (!isSidebar) node.select();
				}
				dispatchCtxMenu(e.clientX, e.clientY);
			}}
			{...getLongPressHandlers((x, y) => {
				if (!isDir && !selected) {
					if (multiSelect.enabled) multiSelect.addFile(node.data.path);
					else if (!isSidebar) node.select();
				}
				dispatchCtxMenu(x, y);
			})}
		>
			{isSidebar ? (
				// Share one fixed 15px leading slot between folder chevrons and
				// file checkboxes so toggling multi-select never shifts file icons
				// or filenames horizontally relative to sibling folders.
				<span className="inno-sidebar-file-leading inline-flex h-[15px] w-[15px] flex-[0_0_15px] items-center justify-center" aria-hidden={isDir || !multiSelect.enabled ? "true" : undefined}>
					{isDir ? (
						<ChevronRight size={12} className={`inno-sidebar-file-chevron flex-none text-inno-text-subtle transition-transform duration-[var(--inno-dur-ui)] ease-inno-out motion-reduce:transition-none${node.isOpen ? " is-open rotate-90" : ""}`} aria-hidden="true" />
					) : multiSelect.enabled ? (
						<span
							className="inno-ui-checkbox pointer-events-none"
							role="checkbox"
							aria-checked={selected}
							aria-label={node.data.name}
						/>
					) : null}
				</span>
			) : multiSelect.enabled && !isDir ? (
				<span
					className="inno-ui-checkbox pointer-events-none"
					role="checkbox"
					aria-checked={selected}
					aria-label={node.data.name}
				/>
			) : null}

			{isSidebar ? (
				<span className="inno-workspace-file-icon flex h-[28px] w-[26px] shrink-0 items-center justify-center">
					{isDir ? (
						<SidebarFolderArt open={node.isOpen} muted={isMutedSystem} />
					) : (
						<FileTypeIcon
							variant="badge"
							kind={kindFromName(node.data.name)}
							ext={extensionOf(node.data.name)}
							isCode={isCodeFile(node.data.name)}
							size={26}
						/>
					)}
				</span>
			) : (
				<span className="inno-workspace-file-icon flex h-4 w-4 shrink-0 items-center justify-center text-[var(--inno-text-subtle)]">
					{nodeIcon(node.data.name, isDir, node.isOpen)}
				</span>
			)}

			{node.isEditing ? (
				<Input
					size="sm"
					autoFocus
					className="min-w-0 flex-1 rounded border border-[var(--inno-border)] bg-[var(--inno-surface)] px-1 py-0.5 text-xs outline-none"
					defaultValue={node.data.name}
					onFocus={(e) => {
						const val = e.currentTarget.value;
						const dotIdx = node.isLeaf ? val.lastIndexOf(".") : -1;
						e.currentTarget.setSelectionRange(0, dotIdx > 0 ? dotIdx : val.length);
					}}
					onBlur={() => node.reset()}
					onKeyDown={(e) => {
						if (e.key === "Escape") node.reset();
						if (e.key === "Enter") node.submit(e.currentTarget.value);
					}}
				/>
			) : (
				<>
					<FileName name={node.data.name} className="min-w-0 flex-1" />
					{isSidebar ? (
						isDir ? (
							<span className="inno-sidebar-folder-count shrink-0 pr-0.5 text-[length:var(--inno-font-size-micro)] tabular-nums text-inno-text-subtle group-hover:hidden group-focus-within:hidden">
								{folderCount}
							</span>
						) : (
							<>
								{isDirty ? (
									<Tooltip label={t("files.unsavedDraft", "未保存草稿")}>
										<span
											className="inline-flex h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--inno-accent)] group-hover:hidden group-focus-within:hidden"
											aria-label={t("files.unsavedDraft", "未保存草稿")}
										/>
									</Tooltip>
								) : null}
								<span className="inno-sidebar-file-size flex-none text-[length:var(--inno-font-size-micro)] tabular-nums text-inno-text-subtle group-hover:hidden group-focus-within:hidden">
									{formatSize(node.data.size)}
								</span>
							</>
						)
					) : (
						node.isLeaf && <span className="text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-subtle)]">{formatSize(node.data.size)}</span>
					)}
					{isSidebar && !multiSelect.enabled ? (
						<IconButton
							size="compact"
							shape="pill"
							className="hidden shrink-0 text-inno-text-subtle group-hover:inline-flex group-focus-within:inline-flex [@media(pointer:coarse)]:inline-flex"
							aria-label={t("workspaceStart.moreFileActions", { name: node.data.name, defaultValue: `更多操作 · ${node.data.name}` })}
							onClick={(event) => {
								event.stopPropagation();
								const rect = event.currentTarget.getBoundingClientRect();
								dispatchCtxMenu(rect.right - 160, rect.bottom + 4, event.currentTarget);
							}}
						>
							<Ellipsis size={14} />
						</IconButton>
					) : null}
				</>
			)}
		</div>
	);
});
