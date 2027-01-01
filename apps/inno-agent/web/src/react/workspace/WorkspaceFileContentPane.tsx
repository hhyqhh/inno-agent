import { Activity, lazy, memo, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Check, Pencil } from "lucide-react";
import { getDesktopBridge } from "../../platform/desktop-bridge.js";
import { useShallow } from "zustand/react/shallow";
import { getActivePreviewTab, hasUnsavedWorkspaceTextEdits, isStartTabKey, previewTabKey, useWorkspaceStore } from "../../stores/workspace-store.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import { WorkspaceStartPage } from "../WorkspaceStartPage.js";
import { RunButton } from "../terminal/RunButton.js";
import type { WorkspaceFileDetail } from "../../types/workspace.js";
import { Button, promptConfirm, pushNotice, WorkingLogo } from "../ui/index.js";
import { WorkspaceOpenWithMenu } from "../WorkspaceOpenWithMenu.js";
import { OfficeEditorLayer } from "../office/OfficeEditorLayer.js";
import { WorkspaceFileBar, WorkspaceFileBarLeadingContext, type WorkspaceFileBarLeadingEntry } from "../WorkspaceFileBar.js";
import type { WordEditorHandle } from "../office/WordEditor.js";
import { OfficeEditorSession, type OfficeSessionHandle } from "../office/OfficeEditorSession.js";
import { isEditable, langFromName } from "./workspace-file-utils.js";
import { CodeEditorPane, MarkdownEditorPane, Preview, StreamingPreviewPane } from "./WorkspacePreviewPanes.js";

const WordEditor = lazy(() => import("../office/WordEditor.js"));

export interface WordEditingSession {
	file: WorkspaceFileDetail;
	workspaceId: string | null;
}

const updateEditBuffer = (value: string) => useWorkspaceStore.getState().updateEditBuffer(value);

// Prepare at most one start page behind the empty pane or an Office layer.
// Hidden Activity postpones the tree, activity and thumbnail effects. Reset
// local filters and open dialogs when leaving, as a fresh mount would.
function StartPageSlot({ active, ...props }: { active: boolean; onToggleTree?: () => void; treeOpen: boolean }) {
	const [page, setPage] = useState({ active, key: 0 });
	if (active !== page.active) setPage({ active, key: active ? page.key : page.key + 1 });
	return (
		<Activity mode={active ? "visible" : "hidden"}>
			<WorkspaceStartPage key={page.key} {...props} />
		</Activity>
	);
}

export const FileContentPane = memo(function FileContentPane({
	onToggleSidebar,
	sidebarOpen,
	emptyWhenUnselected = false,
	wordEditing,
	onEditWord,
	officeEditingActive,
	onEditOffice,
}: {
	onToggleSidebar?: () => void;
	sidebarOpen: boolean;
	emptyWhenUnselected?: boolean;
	wordEditing: WordEditingSession | null;
	onEditWord(file: WorkspaceFileDetail, workspaceId: string | null): void;
	officeEditingActive: boolean;
	onEditOffice(file: WorkspaceFileDetail, workspaceId: string | null): void;
}) {
	const { t } = useTranslation();
	const state = useWorkspaceStore(
		useShallow((s) => {
			const activeTab = getActivePreviewTab(s);
			return {
				file: activeTab?.file ?? null,
				isLoadingFile: activeTab?.isLoading ?? false,
				isEditing: activeTab?.isEditing ?? false,
				editBuffer: activeTab?.editBuffer ?? "",
				isSaving: activeTab?.isSaving ?? false,
				error: (activeTab?.error ?? "") || s.error,
				streamingPreview: s.streamingPreview,
				activePreviewPath: s.activePreviewPath,
				hasUnsavedTextEdits: hasUnsavedWorkspaceTextEdits(s),
				fileWorkspaceId: activeTab?.workspaceId ?? null,
				workspaceId: s.activeWorkspaceId,
			};
		}),
	);
	const editorRootRef = useRef<HTMLDivElement>(null);
	const officeEditorPlugins = useSettingsStore(
		useShallow((s) => ({
			wordEnabled: s.settings?.plugins?.wordEditor?.enabled !== false,
			xlsxEnabled: s.settings?.plugins?.xlsxEditor?.enabled !== false,
			pptxEnabled: s.settings?.plugins?.pptxEditor?.enabled !== false,
		})),
	);

	const canEdit = state.file != null && isEditable(state.file.kind);
	// Leading slot ownership is managed by useWorkspaceFileBarLeading's mount/unmount
	// effect. Do not clear it in a parent effect keyed on activePreviewPath: React runs
	// child effects before parent effects, which would wipe a synchronously remounted
	// DocxPreview/PptxPreview mode menu when returning from the start page or another tab.
	const [previewLeading, setPreviewLeading] = useState<WorkspaceFileBarLeadingEntry>(null);

	const handleSaveTextFile = useCallback(async () => {
		const fileName = state.file?.name;
		const saved = await useWorkspaceStore.getState().saveFile();
		if (saved && fileName) {
			pushNotice({
				id: "workspace-file-saved",
				scope: "workspace",
				tone: "success",
				title: t("wordEditor.savedToast", "已保存 {{name}}", { name: fileName }),
			});
		}
	}, [state.file?.name, t]);

	const isTextDirty = state.isEditing && state.file != null && state.editBuffer !== (state.file.content ?? "");
	const isEditorActive = state.isEditing
		&& state.file != null
		&& !state.streamingPreview
		&& !isStartTabKey(state.activePreviewPath);

	useEffect(() => {
		if (!isEditorActive) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
				// Ignore hidden/backgrounded editors inside inert or aria-hidden surfaces.
				if (editorRootRef.current?.closest("[inert], [aria-hidden='true']")) return;
				event.preventDefault();
				void handleSaveTextFile();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [handleSaveTextFile, isEditorActive]);

	useEffect(() => {
		if (!state.hasUnsavedTextEdits) return;
		const onBeforeUnload = (event: BeforeUnloadEvent) => {
			event.preventDefault();
			event.returnValue = "";
		};
		window.addEventListener("beforeunload", onBeforeUnload);
		return () => window.removeEventListener("beforeunload", onBeforeUnload);
	}, [state.hasUnsavedTextEdits]);

	const handleCancelEditing = useCallback(async () => {
		if (isTextDirty) {
			const confirmed = await promptConfirm({
				message: t("workspace.discardUnsavedChanges", "当前文件有未保存的修改，确定放弃并返回预览吗？"),
				confirmLabel: t("common.confirm", "确定"),
				cancelLabel: t("common.cancel", "取消"),
				danger: true,
			});
			if (!confirmed) return;
		}
		useWorkspaceStore.getState().cancelEditing();
	}, [isTextDirty, t]);

	if (state.streamingPreview) {
		return <StreamingPreviewPane key={state.streamingPreview.id} preview={state.streamingPreview} onToggleSidebar={onToggleSidebar} sidebarOpen={sidebarOpen} />;
	}
	const start = isStartTabKey(state.activePreviewPath);
	const covered = Boolean(wordEditing || officeEditingActive);
	if (start || (emptyWhenUnselected && (covered || !state.activePreviewPath))) {
		return <StartPageSlot active={start} onToggleTree={onToggleSidebar} treeOpen={sidebarOpen} />;
	}
	if (covered) return null;

	if (state.isEditing && state.file) {
		const isMd = state.file.kind === "markdown";
		return (
			<div ref={editorRootRef} className="flex h-full flex-col">
				<WorkspaceFileBar
					name={state.file.name}
					path={state.file.path}
					onToggleSidebar={onToggleSidebar}
					sidebarOpen={sidebarOpen}
					leading={
						<Button
							size="xs"
							variant="ghost"
							shape="pill"
							aria-label={t("wordEditor.back", "返回预览")}
							disabled={state.isSaving}
							onClick={() => { void handleCancelEditing(); }}
						>
							<ArrowLeft size={14} />
							<span className="inno-filebar-action-label">{t("wordEditor.back", "返回预览")}</span>
						</Button>
					}
				>
					<Button
						size="xs"
						variant="primary"
						shape="pill"
						aria-label={t("common.save", "Save")}
						disabled={state.isSaving}
						onClick={() => void handleSaveTextFile()}
					>
						<Check size={13} />
						<span className="inno-filebar-action-label">{t("common.save", "Save")}</span>
					</Button>
				</WorkspaceFileBar>
				{state.error ? (
					<div
						role="alert"
						className="border-b border-[var(--inno-danger-border)] bg-[var(--inno-danger-bg)] px-4 py-2 text-xs text-[var(--inno-danger)]"
					>
						{state.error}
					</div>
				) : null}
				{/* Reusing CodeMirror across file tabs merges their undo histories.
				    Remount both editor kinds per path; drafts remain owned by the store. */}
				<div key={state.activePreviewPath} className="min-h-0 flex-1">
					{isMd ? (
						<MarkdownEditorPane value={state.editBuffer} onChange={updateEditBuffer} />
					) : (
						<CodeEditorPane value={state.editBuffer} onChange={updateEditBuffer} lang={langFromName(state.file.name)} />
					)}
				</div>
			</div>
		);
	}

	const defaultLeading = state.file?.kind === "pdf" ? (
		<span className="text-xs text-[var(--inno-text-subtle)]">{t("preview.pdfDocMeta", "PDF 文档")}</span>
	) : null;

	// Read-only view
	return (
		<div className="flex h-full flex-col">
			<WorkspaceFileBar
				name={state.file?.name ?? t("preview.noFile", "No file selected")}
				path={state.file?.path}
				leading={previewLeading?.node ?? defaultLeading}
				onToggleSidebar={onToggleSidebar}
				sidebarOpen={sidebarOpen}
			>
				{state.file && state.fileWorkspaceId === state.workspaceId ? <RunButton filePath={state.file.path} /> : null}
				{state.file ? <WorkspaceOpenWithMenu
					key={previewTabKey({ path: state.file.path, workspaceId: state.fileWorkspaceId })}
					path={state.file.path}
					workspaceId={state.fileWorkspaceId}
					disabled={state.isLoadingFile}
					allowDownload={!getDesktopBridge()?.openWorkspaceFile || !/\.docx?$/i.test(state.file.name)}
					onOpenPreview={getDesktopBridge()?.openWorkspaceFile ? undefined : () => {
						if (state.activePreviewPath) useWorkspaceStore.getState().activatePreview(state.activePreviewPath);
					}}
				/> : null}
				{state.file?.format === "docx" && officeEditorPlugins.wordEnabled ? <Button variant="primary" size="xs" shape="pill" className="inno-filebar-edit-pill border-transparent bg-inno-text px-3 text-inno-surface enabled:hover:bg-inno-text enabled:hover:text-inno-surface enabled:hover:opacity-[0.88]" aria-label={t("common.edit", "Edit")} title={t("common.edit", "Edit")} disabled={state.isLoadingFile} onClick={() => onEditWord(state.file!, state.fileWorkspaceId)}>
					<Pencil size={12} /><span className="inno-filebar-action-label">{t("common.edit", "Edit")}</span>
				</Button> : null}
				{(state.file?.format === "pptx" && officeEditorPlugins.pptxEnabled) || (state.file?.format === "xlsx" && officeEditorPlugins.xlsxEnabled) ? (
					<Button variant="primary" size="xs" shape="pill" className="inno-filebar-edit-pill border-transparent bg-inno-text px-3 text-inno-surface enabled:hover:bg-inno-text enabled:hover:text-inno-surface enabled:hover:opacity-[0.88]" aria-label={t("common.edit", "Edit")} title={t("common.edit", "Edit")} disabled={state.isLoadingFile} onClick={() => onEditOffice(state.file!, state.fileWorkspaceId)}>
						<Pencil size={12} /><span className="inno-filebar-action-label">{t("common.edit", "Edit")}</span>
					</Button>
				) : null}
				{canEdit && (
					<Button
						variant="primary"
						size="xs"
						shape="pill"
						className="inno-filebar-edit-pill border-transparent bg-inno-text px-3 text-inno-surface enabled:hover:bg-inno-text enabled:hover:text-inno-surface enabled:hover:opacity-[0.88]"
						onClick={() => useWorkspaceStore.getState().startEditing()}
					>
						<Pencil size={12} />
						<span className="inno-filebar-action-label">{t("common.edit", "Edit")}</span>
					</Button>
				)}
			</WorkspaceFileBar>
			{/* Inner previews (PDF/OOXML/Markdown/code/image) manage their own scrollbars;
			    keeping workspace-scroll here reserves an empty right-edge scrollbar gutter. */}
			<div className="min-h-0 flex-1 overflow-hidden">
				<WorkspaceFileBarLeadingContext.Provider value={setPreviewLeading}>
					{state.error ? <div className="p-4 text-sm text-[var(--inno-danger)]">{state.error}</div> : null}
					{!state.error && state.file ? <Preview file={state.file} isLoading={state.isLoadingFile} /> : null}
					{!state.error && !state.file ? <div className="flex h-full items-center justify-center text-sm text-[var(--inno-text-muted)]">{state.isLoadingFile ? <WorkingLogo className="w-[42px] h-8" /> : t("preview.noPreview", "Nothing to preview")}</div> : null}
				</WorkspaceFileBarLeadingContext.Provider>
			</div>
		</div>
	);
});

export const MountedWordEditorLayer = memo(function MountedWordEditorLayer({
	tabKey,
	session,
	active,
	loadingLabel,
	onRegisterRef,
	onCloseKey,
}: {
	tabKey: string;
	session: WordEditingSession;
	active: boolean;
	loadingLabel: string;
	onRegisterRef: (key: string, handle: WordEditorHandle | null) => void;
	onCloseKey: (key: string) => void;
}) {
	const handleRef = useCallback((handle: WordEditorHandle | null) => {
		onRegisterRef(tabKey, handle);
	}, [onRegisterRef, tabKey]);
	const handleClose = useCallback(() => {
		onCloseKey(tabKey);
	}, [onCloseKey, tabKey]);
	return (
		<OfficeEditorLayer active={active}>
			<Suspense fallback={<div role="status" className="flex flex-1 items-center justify-center gap-2 text-sm text-[var(--inno-text-muted)]"><WorkingLogo />{loadingLabel}</div>}>
				<WordEditor
					ref={handleRef}
					file={session.file}
					workspaceId={session.workspaceId}
					active={active}
					onClose={handleClose}
				/>
			</Suspense>
		</OfficeEditorLayer>
	);
});

export const MountedOfficeEditorLayer = memo(function MountedOfficeEditorLayer({
	tabKey,
	session,
	active,
	onRegisterRef,
	onCloseKey,
}: {
	tabKey: string;
	session: WordEditingSession;
	active: boolean;
	onRegisterRef: (key: string, handle: OfficeSessionHandle | null) => void;
	onCloseKey: (key: string) => void;
}) {
	const handleRef = useCallback((handle: OfficeSessionHandle | null) => {
		onRegisterRef(tabKey, handle);
	}, [onRegisterRef, tabKey]);
	const handleClose = useCallback(() => {
		onCloseKey(tabKey);
	}, [onCloseKey, tabKey]);
	return (
		<OfficeEditorSession
			ref={handleRef}
			file={session.file}
			workspaceId={session.workspaceId}
			active={active}
			onClose={handleClose}
		/>
	);
});
