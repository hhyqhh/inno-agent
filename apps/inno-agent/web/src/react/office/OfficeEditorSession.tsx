import { forwardRef, lazy, memo, Suspense, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { ArrowLeft, Check, Copy, Download, MoreHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../api/client.js";
import { saveWorkspaceFileBinary, triggerDownload, workspaceFileUrl } from "../../api/workspace.js";
import { useWorkspaceStore, previewTabKey } from "../../stores/workspace-store.js";
import { reconcileWorkspaceAfterTabRemoved } from "../../stores/workspace-surface.js";
import type { WorkspaceFileDetail } from "../../types/workspace.js";
import { OfficeEditorLayer } from "./OfficeEditorLayer.js";
import { WorkspaceFileBar } from "../WorkspaceFileBar.js";
import {
	hasOpenModalDialog,
	Button,
	ConfirmCard,
	Dialog,
	DropdownMenu,
	DropdownMenuActionItem,
	DropdownMenuContent,
	DropdownMenuTrigger,
	IconButton,
	PromptButton,
	pushNotice,
	Spinner,
	WorkingLogo,
} from "../ui/index.js";
import { hashOfficeBytes, type OfficeEditorHandle } from "./office-editor-handle.js";

const PptxEditor = lazy(() => import("./PptxEditor.js"));
const XlsxEditor = lazy(() => import("./XlsxEditor.js"));

export interface OfficeSessionHandle { requestCloseTab(): boolean }

export const OfficeEditorSession = memo(forwardRef<OfficeSessionHandle, {
    file: WorkspaceFileDetail; workspaceId: string | null; active: boolean; onClose(): void;
}>(function OfficeEditorSession({ file, workspaceId, active, onClose }, ref) {
    const { t } = useTranslation();
    const editor = useRef<OfficeEditorHandle>(null);
    const revision = useRef(0);
    const savedRevision = useRef(0);
    const busy = useRef(false);
    const sourceContentHash = useRef<string | null>(null);
    const [ready, setReady] = useState(false);
    const [saving, setSaving] = useState(false);
    const [dirty, setDirty] = useState(false);
    const [justSaved, setJustSaved] = useState(false);
    const [copyPath, setCopyPath] = useState("");
    const [downloadPath, setDownloadPath] = useState("");
    const [error, setError] = useState("");
    const [leave, setLeave] = useState<"tab" | "preview" | null>(null);
    const justSavedTimer = useRef<number | null>(null);
    const key = previewTabKey({ path: file.path, workspaceId });
    const markDirty = useCallback(() => {
        revision.current++;
        setDirty(true);
        setDownloadPath("");
        setJustSaved(false);
    }, []);

    useEffect(() => () => {
        if (justSavedTimer.current !== null) window.clearTimeout(justSavedTimer.current);
    }, []);

    const save = useCallback(async (asCopy = false) => {
        if (busy.current || !editor.current || !ready) return false;
        // PPTist re-synthesizes PPTX via pptxgenjs on export; avoid overwriting
        // the original presentation when no edits have been made.
        if (!asCopy && file.format === "pptx" && revision.current === savedRevision.current) return true;
        busy.current = true;
        setSaving(true);
        setError("");
        const exportingRevision = revision.current;
        try {
            // The engine fetches fresh bytes even when the preview still holds
            // metadata from before a previous save. Version the imported bytes.
            const [bytes, expectedContentHash] = await Promise.all([
                editor.current.exportBytes(),
                asCopy ? undefined : sourceContentHash.current ?? hashOfficeBytes(editor.current.getSourceBytes()),
            ]);
            const extension = /\.[^.\/]+$/.exec(file.path)?.[0] ?? "";
            const stem = file.path.slice(0, file.path.length - extension.length);
            // Copies get readable names; exclusive creation resolves collisions
            // without ever overwriting an existing document.
            let result;
            for (let number = 1; ; number++) {
                const destination = asCopy ? `${stem} - ${t("officeEditor.copyName")}${number > 1 ? ` (${number})` : ""}${extension}` : file.path;
                try {
                    result = await saveWorkspaceFileBinary(destination, bytes, workspaceId ?? undefined, asCopy ? { createOnly: true } : { confirmOverwrite: true, backupOriginal: false, expectedContentHash });
                    break;
                } catch (err) {
                    if (!(asCopy && number < 1000 && err instanceof ApiError && err.data?.code === "FILE_EXISTS")) throw err;
                }
            }
            // A backup can be downloaded immediately, but only an overwrite
            // advances the original's version for saving and closing.
            if (asCopy) {
                setCopyPath(result.path);
            } else {
                sourceContentHash.current = result.contentHash ?? await hashOfficeBytes(bytes);
                savedRevision.current = exportingRevision;
                setCopyPath("");
            }
            setDownloadPath(revision.current === exportingRevision ? result.path : "");
            const clean = revision.current === savedRevision.current;
            setDirty(!clean);
            setJustSaved(true);
            if (justSavedTimer.current !== null) window.clearTimeout(justSavedTimer.current);
            justSavedTimer.current = window.setTimeout(() => { setJustSaved(false); justSavedTimer.current = null; }, 1600);
            const savedFileName = result.path.split("/").pop() || file.name;
            pushNotice({
                id: "workspace-file-saved",
                scope: "workspace",
                tone: "success",
                title: asCopy
                    ? t("wordEditor.copySavedToast", "已另存备份 {{name}}", { name: savedFileName })
                    : t("wordEditor.savedToast", "已保存 {{name}}", { name: savedFileName }),
            });
            if (useWorkspaceStore.getState().activeWorkspaceId === workspaceId) void useWorkspaceStore.getState().loadTree();
            return clean;
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
            return false;
        } finally { busy.current = false; setSaving(false); }
    }, [file.path, file.format, workspaceId, ready, t]);

    const requestLeave = useCallback((target: "tab" | "preview") => {
        if (busy.current) return true;
        // Refs cover edits and close clicks in the same React batch, as well
        // as pending saves which must not be unmounted halfway through.
        if (busy.current || revision.current !== savedRevision.current) { setLeave(target); return true; }
        if (target === "preview") onClose();
        return false;
    }, [onClose]);
    useImperativeHandle(ref, () => ({ requestCloseTab: () => requestLeave("tab") }), [requestLeave]);

    const finishLeave = async (saveFirst: boolean) => {
        if (busy.current) return;
        if (saveFirst && !(await save())) return;
        const target = leave;
        // A completed confirmation authorizes exactly this tab to close.
        savedRevision.current = revision.current;
        setLeave(null);
        if (target === "tab") {
            useWorkspaceStore.getState().closePreview(key);
            reconcileWorkspaceAfterTabRemoved();
        }
        onClose();
    };
    useEffect(() => {
        const beforeUnload = (event: BeforeUnloadEvent) => {
            if (busy.current || revision.current !== savedRevision.current) { event.preventDefault(); event.returnValue = ""; }
        };
        const shortcut = (event: KeyboardEvent) => {
            if (event.defaultPrevented || event.isComposing || hasOpenModalDialog()) return;
            if (active && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
                event.preventDefault(); void save();
            }
        };
        window.addEventListener("beforeunload", beforeUnload);
        window.addEventListener("keydown", shortcut);
        return () => { window.removeEventListener("beforeunload", beforeUnload); window.removeEventListener("keydown", shortcut); };
    }, [active, save]);

    return <>
        <OfficeEditorLayer active={active}>
            <WorkspaceFileBar
                name={file.name}
                path={file.path}
                leading={
                    <>
                        <Button variant="ghost" size="xs" shape="pill" aria-label={t("wordEditor.back")} title={t("wordEditor.back")} disabled={saving} onClick={() => requestLeave("preview")}>
                            <ArrowLeft size={14} /><span className="inno-filebar-action-label">{t("wordEditor.back")}</span>
                        </Button>
                        <span className="inno-filebar-divider h-3.5 w-px shrink-0 bg-inno-border-strong" aria-hidden="true" />
                        <span role="status" className={`inno-word-save-state inline-flex shrink-0 items-center gap-1.5 text-xs font-medium ${dirty && !saving ? "is-dirty text-inno-warning" : "text-inno-text-subtle"}`}>
                            {saving ? (
                                <><Spinner size={13} />{t("wordEditor.saving")}</>
                            ) : dirty ? (
                                <><span className="inno-word-save-dot h-1.5 w-1.5 shrink-0 rounded-full bg-inno-warning" aria-hidden="true" />{t("wordEditor.unsaved")}</>
                            ) : downloadPath ? (
                                t(copyPath ? "officeEditor.copySaved" : "wordEditor.saved")
                            ) : null}
                        </span>
                    </>
                }
            >
                <Button
                    variant={dirty ? "primary" : "secondary"}
                    size="xs"
                    shape="pill"
                    className={`inno-filebar-save-pill${justSaved && !dirty ? " is-saved border-transparent bg-[color-mix(in_srgb,var(--inno-success)_13%,transparent)] text-inno-success" : ""}`}
                    aria-label={t("wordEditor.save")}
                    disabled={!ready || saving || (file.format === "pptx" && !dirty)}
                    onClick={() => void save()}
                >
                    {saving ? <Spinner size={13} /> : <Check size={13} />}
                    <span className="inno-filebar-action-label">{t("wordEditor.save")}</span>
                </Button>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <IconButton size="xs" shape="pill" aria-label={t("wordEditor.moreActions", "更多操作")} title={t("wordEditor.moreActions", "更多操作")} disabled={!ready || saving}>
                            <MoreHorizontal size={15} />
                        </IconButton>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                        <DropdownMenuActionItem
                            icon={<Copy size={14} />}
                            label={t("officeEditor.saveCopy")}
                            disabled={!ready || saving}
                            onSelect={() => void save(true)}
                        />
                        <DropdownMenuActionItem
                            icon={<Download size={14} />}
                            label={t("wordEditor.downloadCopy")}
                            disabled={!downloadPath || saving}
                            onSelect={() => triggerDownload(workspaceFileUrl(downloadPath, workspaceId ?? undefined, true))}
                        />
                    </DropdownMenuContent>
                </DropdownMenu>
            </WorkspaceFileBar>
            {copyPath ? <div role="note" className="border-b border-[var(--inno-border)] px-3 py-2 text-xs text-[var(--inno-text-muted)]">{t("officeEditor.copyPath")} {copyPath}</div> : null}
            {error && !leave ? <div role="alert" className="px-3 py-2 text-xs text-[var(--inno-danger)]">{error}</div> : null}
            <Suspense fallback={<div role="status" className="flex flex-1 items-center justify-center gap-2 text-sm text-[var(--inno-text-muted)]"><WorkingLogo />{t("preview.loadingFile")}</div>}>
                {file.format === "pptx" ? <PptxEditor ref={editor} onSaveRequest={() => void save()} file={file} onReadyChange={setReady} onInteract={markDirty} /> : <XlsxEditor ref={editor} file={file} onReadyChange={setReady} onInteract={markDirty} />}
            </Suspense>
        </OfficeEditorLayer>
        {leave ? (
            <Dialog scoped label={t("wordEditor.closeTitle")} className="inno-word-confirm-dialog p-0" onClose={() => { if (!saving) setLeave(null); }}>
                <ConfirmCard
                    className="inno-word-confirm-card w-[min(480px,calc(100%-32px))]"
                    title={t("wordEditor.closeTitle")}
                    description={t("wordEditor.closeMessage")}
                    actions={
                        <>
                            <PromptButton variant="ghost-danger" className="mr-auto" disabled={saving} onClick={() => void finishLeave(false)}>{t("wordEditor.discard")}</PromptButton>
                            <PromptButton variant="secondary" disabled={saving} onClick={() => setLeave(null)}>{t("wordEditor.continueEditing")}</PromptButton>
                            <PromptButton variant="primary" disabled={!ready || saving} onClick={() => void finishLeave(true)}>{t("wordEditor.saveAndClose")}</PromptButton>
                        </>
                    }
                >
                    {/* A scoped modal makes the pane inert: save failures must be visible here. */}
                    {error ? <p role="alert" className="text-sm text-[var(--inno-danger)]">{error}</p> : null}
                </ConfirmCard>
            </Dialog>
        ) : null}
    </>;
}));
