/** Inline DOCX editing with EigenPal's browser engine. The original OOXML
 * package stays in the engine; the host owns workspace persistence and guards. */
import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Check, Download, MoreHorizontal, Save } from "lucide-react";
import { apiRawFetch } from "../../api/client.js";
import { saveWorkspaceFileBinary } from "../../api/workspace.js";
import { DocxEditor, type DocxEditorRef } from "@docx-editor.dev/react";
import type { DocumentChange, EditorFontError } from "@docx-editor.dev/core/contracts/editor";
import { defineFontResolver, type FontResolver } from "@docx-editor.dev/core/editor";
import zhCN from "@docx-editor.dev/i18n/zh-CN";
import "@docx-editor.dev/core/styles/editor.css";
import { watchWordSlide } from "./word-slide.js";
import { waitForWorkspaceSlide } from "./workspace-slide.js";
import { loadWordEditorFonts } from "./word-editor-fonts.js";
import { hashOfficeBytes } from "./office-editor-handle.js";
import type { WorkspaceFileDetail } from "../../types/workspace.js";
import { useThemeStore } from "../../stores/theme-store.js";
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
import { WorkspaceFileBar } from "../WorkspaceFileBar.js";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

// Installed CJK collections (e.g. SimSun: 18 MB) exceed the engine's
// default 16 MB shaping limit. Match our bounded local-font reader so layout
// measures the same admitted face that the browser paints.
const FONT_SHAPING = { maxFontBytes: 64 * 1024 * 1024 } as const;
// The engine's default 50% floor clips a page in the narrow desktop split.
const WORD_FIT = { type: "fit", fit: "pageWidth", minZoom: 0.1, maxZoom: 1 } as const;

export interface WordEditorHandle {
	isDirty(): boolean;
	save(): Promise<boolean>;
}

interface WordEditorProps {
	file: WorkspaceFileDetail;
	workspaceId: string | null;
	/**
	 * False while the owning tab sits in the background: the session stays
	 * mounted to keep its draft, but must not react to global shortcuts.
	 */
	active?: boolean;
	onClose: () => void;
}

/** Inline DOCX editor for the workspace preview pane; the pane owns the chrome. */
const WordEditor = memo(forwardRef<WordEditorHandle, WordEditorProps>(function WordEditor({ file, workspaceId, active = true, onClose }: WordEditorProps, ref) {
	const { t, i18n } = useTranslation();
	const theme = useThemeStore((s) => s.current);
	const stageRef = useRef<HTMLDivElement>(null);
	const editorRef = useRef<DocxEditorRef | null>(null);
	const [documentBytes, setDocumentBytes] = useState<Uint8Array>();
	const [fonts, setFonts] = useState<FontResolver>();
	const [fontWarning, setFontWarning] = useState(false);
	const [fontFailureCode, setFontFailureCode] = useState<string>();
	const [fontFailureDetail, setFontFailureDetail] = useState<string>();
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState("");
	const [attempt, setAttempt] = useState(0);
	const [ready, setReady] = useState(false);
	const [saving, setSaving] = useState(false);
	const [dirty, setDirty] = useState(false);
	const [justSaved, setJustSaved] = useState(false);
	const [savedAt, setSavedAt] = useState<Date | null>(null);
	const [confirmClose, setConfirmClose] = useState(false);
	const dirtyRef = useRef(false);
	const saveBusy = useRef<Promise<boolean> | null>(null);
	const justSavedTimer = useRef<number | null>(null);
	const editVersion = useRef(0);
	const sourceVersion = useRef<{ expectedContentHash: string } | { expectedUpdatedAt: string } | null>(null);

	useEffect(() => () => {
		if (justSavedTimer.current !== null) window.clearTimeout(justSavedTimer.current);
	}, []);

	const markDirty = useCallback((change: DocumentChange) => {
		// The engine reports loads separately. No timer and no whole-document
		// serialization belongs on the keystroke path.
		if (change.source) return;
		editVersion.current += 1;
		if (!dirtyRef.current) {
			dirtyRef.current = true;
			setDirty(true);
		}
	}, []);

	useEffect(() => {
		const controller = new AbortController();
		sourceVersion.current = null;
		setError(""); setLoading(true); setReady(false); setDocumentBytes(undefined);
		setDirty(false); dirtyRef.current = false; editVersion.current = 0; setSavedAt(null);
		setFontWarning(false);
		setFontFailureCode(undefined);
		setFontFailureDetail(undefined);
		void (async () => {
			try {
				if (!file.url) throw new Error(t("officeEditor.docUrlMissing", "文档地址缺失"));
				const [res, loadedFonts] = await Promise.all([
					apiRawFetch(file.url, { signal: controller.signal }),
					loadWordEditorFonts(),
				]);
				if (!res.ok) throw new Error(`${t("officeEditor.docLoadFailed", "文档加载失败")} (${res.status})`);
				const imported = new Uint8Array(await res.arrayBuffer());
				if (controller.signal.aborted) return;
				// Freeze the exact import before giving the engine access to its bytes.
				// Non-secure browser origins lack Web Crypto and use the server's mtime check.
				const baseline = globalThis.crypto?.subtle
					? { expectedContentHash: await hashOfficeBytes(imported) }
					: { expectedUpdatedAt: file.updatedAt };
				if (controller.signal.aborted) return;
				sourceVersion.current = baseline;
				// Resolving the last face hands control to synchronous document layout.
				// Keep the resolver branded and stable for this editor session.
				const resolver = defineFontResolver(async (request) => {
					const result = await loadedFonts.configuration(request);
					if (!controller.signal.aborted) await waitForWorkspaceSlide(stageRef.current);
					return result;
				});
				setFonts(() => resolver);
				setFontWarning(loadedFonts.degraded);
				// Stable input bytes keep selection and undo history across host
				// status updates, theme changes and background-tab switches.
				setDocumentBytes(imported);
			} catch (err) {
				if (!controller.signal.aborted) {
					setError(err instanceof Error ? err.message : String(err));
					setLoading(false);
				}
			}
		})();
		return () => controller.abort();
	}, [file.url, attempt]);

	useEffect(() => {
		if (!active || !ready || !stageRef.current) return;
		const editor = editorRef.current?.getEditor();
		if (editor) return watchWordSlide(stageRef.current, editor);
	}, [active, ready]);

	const onReady = useCallback(() => { setReady(true); setLoading(false); }, []);
	const onFontError = useCallback((fontError: EditorFontError) => {
		// Missing faces can be reported before the asynchronous resolver finishes.
		// The engine's live font notice owns those; don't latch a stale host warning.
		if (fontError.code !== "missing" && fontError.code !== "missingFont") {
			setFontFailureCode(fontError.code);
			setFontFailureDetail(fontError.message);
			setFontWarning(true);
		}
	}, []);

	const save = useCallback((): Promise<boolean> => {
		if (saveBusy.current) return saveBusy.current;
		const baseline = sourceVersion.current;
		if (!editorRef.current || !ready || !baseline) return Promise.resolve(false);
		const editor = editorRef.current;
		const version = editVersion.current;
		setSaving(true);
		const operation = (async () => {
			try {
				const bytes = await editor.save();
				if (!bytes) throw new Error(t("officeEditor.noDocToSave", "没有可保存的文档内容"));
				const result = await saveWorkspaceFileBinary(file.path, bytes, workspaceId ?? undefined, baseline);
				if (!result.saved) throw new Error(t("common.saveFailed", "保存失败"));
				if (sourceVersion.current !== baseline) return false;
				sourceVersion.current = result.contentHash
					? { expectedContentHash: result.contentHash }
					: { expectedUpdatedAt: result.updatedAt };
				// A late save acknowledgement covers only the serialized revision.
				// Edits made while saving must still block save-and-close.
				const clean = editVersion.current === version;
				dirtyRef.current = !clean;
				setDirty(!clean);
				setSavedAt(new Date());
				setError("");
				if (!clean) return false;
				setJustSaved(true);
				if (justSavedTimer.current !== null) window.clearTimeout(justSavedTimer.current);
				justSavedTimer.current = window.setTimeout(() => { setJustSaved(false); justSavedTimer.current = null; }, 1600);
				pushNotice({
					id: "workspace-file-saved",
					scope: "workspace",
					tone: "success",
					title: t("wordEditor.savedToast", "已保存 {{name}}", { name: file.name }),
				});
				return clean;
			} catch (err) {
				setError(err instanceof Error ? err.message : t("common.saveFailed", "保存失败"));
				return false;
			} finally {
				setSaving(false);
				saveBusy.current = null;
			}
		})();
		saveBusy.current = operation;
		return operation;
	}, [file.path, workspaceId, ready]);

	// The tab-close guard in WorkspaceBrowser checks dirtiness and triggers the
	// save flow without cycling through this component's own confirm dialog.
	useImperativeHandle(ref, () => ({ isDirty: () => dirtyRef.current, save }), [save]);

	useEffect(() => {
		if (!active) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.isComposing || hasOpenModalDialog()) return;
			if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
				event.preventDefault(); event.stopPropagation(); void save();
			}
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [active, save]);

	useEffect(() => {
		if (!dirty && !saving) return;
		const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
		window.addEventListener("beforeunload", guard);
		return () => window.removeEventListener("beforeunload", guard);
	}, [dirty, saving]);

	const requestClose = () => { if (!saving) { if (dirty) setConfirmClose(true); else onClose(); } };
	const download = async () => {
		try {
			const bytes = await editorRef.current?.save();
			if (!bytes) throw new Error(t("officeEditor.noDocToExport", "没有可导出的文档内容"));
			const url = URL.createObjectURL(new Blob([bytes], { type: DOCX_MIME }));
			const anchor = document.createElement("a");
			anchor.href = url;
			anchor.download = file.name;
			anchor.click();
			setTimeout(() => URL.revokeObjectURL(url), 1000);
		} catch (err) {
			setError(err instanceof Error ? err.message : t("officeEditor.exportFailed", "导出失败"));
		}
	};
	const savedTime = savedAt ? savedAt.toLocaleTimeString(i18n.language, { hour: "2-digit", minute: "2-digit" }) : "";

	return <section className="inno-word-editor relative flex h-full min-h-0 flex-col overflow-hidden bg-inno-workspace font-[inherit] text-inno-text" data-color-mode={theme}>
			<WorkspaceFileBar
				name={file.name}
				path={file.path}
				leading={
					<>
						<Button variant="ghost" size="xs" shape="pill" aria-label={t("wordEditor.back")} title={t("wordEditor.back")} disabled={saving} onClick={requestClose}>
							<ArrowLeft size={14} /><span className="inno-filebar-action-label">{t("wordEditor.back")}</span>
						</Button>
						<span className="inno-filebar-divider h-3.5 w-px shrink-0 bg-inno-border-strong" aria-hidden="true" />
						<span role="status" className={`inno-word-save-state inline-flex shrink-0 items-center gap-1.5 text-xs font-medium ${dirty && !saving ? "is-dirty text-inno-warning" : "text-inno-text-subtle"}`}>
							{saving ? (
								<><Spinner size={13} />{t("wordEditor.saving")}</>
							) : dirty ? (
								<><span className="inno-word-save-dot h-1.5 w-1.5 shrink-0 rounded-full bg-inno-warning" aria-hidden="true" />{t("wordEditor.unsaved")}</>
							) : ready ? (
								savedTime ? t("wordEditor.lastSaved", { time: savedTime }) : t("wordEditor.saved")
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
					title={t("wordEditor.saveShortcut")}
					disabled={!ready || saving}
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
							icon={<Download size={14} />}
							label={t("wordEditor.downloadCopy")}
							disabled={!ready || saving}
							onSelect={() => void download()}
						/>
					</DropdownMenuContent>
				</DropdownMenu>
			</WorkspaceFileBar>
			{error ? <div role="alert" className="inno-word-notice flex shrink-0 items-center justify-between gap-3 border-b border-inno-border bg-inno-surface-muted px-5 py-2 text-sm text-inno-text-muted"><span>{error}</span>{!documentBytes ? <Button size="xs" shape="pill" onClick={() => setAttempt((value) => value + 1)}>{t("wordEditor.retry")}</Button> : null}</div> : null}
			{fontWarning ? <div role="status" className="inno-word-notice flex shrink-0 items-center justify-between gap-3 border-b border-inno-border bg-inno-surface-muted px-5 py-2 text-sm text-inno-text-muted" data-font-error-code={fontFailureCode} data-font-error-detail={fontFailureDetail}>{t("wordEditor.fontWarning")}</div> : null}
			<div ref={stageRef} className="inno-word-stage relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" aria-busy={loading}>
			{/* Loading must overlay the engine: a flex sibling consumed half the
			    pane while onReady was pending and pushed its toolbar downward. */}
			{documentBytes ? <DocxEditor
				ref={editorRef}
				className="inno-word-docx"
				document={documentBytes}
				fonts={fonts}
				fontShaping={FONT_SHAPING}
				zoomMode={WORD_FIT}
				mode="edit"
				colorMode={theme}
				i18n={i18n.language.startsWith("zh") ? zhCN : undefined}
				locale={i18n.language}
				menu={false}
				onReady={onReady}
				onChange={markDirty}
				onFontError={onFontError}
			/> : null}
			{loading && !error ? <div role="status" className="inno-word-loading absolute inset-0 z-[51] flex items-center justify-center gap-2 bg-inno-workspace text-sm text-inno-text-muted"><WorkingLogo />{t("wordEditor.loading")}</div> : null}
			</div>
			{confirmClose ? (
				<Dialog scoped label={t("wordEditor.closeTitle")} className="inno-word-confirm-dialog p-0" onClose={() => setConfirmClose(false)}>
					<ConfirmCard
						className="inno-word-confirm-card w-[min(480px,calc(100%-32px))]"
						title={t("wordEditor.closeTitle")}
						description={t("wordEditor.closeMessage")}
						actions={
							<>
								<PromptButton variant="ghost-danger" className="mr-auto" disabled={saving} onClick={onClose}>
									{t("wordEditor.discard")}
								</PromptButton>
								<PromptButton variant="secondary" disabled={saving} onClick={() => setConfirmClose(false)}>
									{t("wordEditor.continueEditing")}
								</PromptButton>
								<PromptButton
									variant="primary"
									disabled={saving}
									onClick={() => { void save().then((clean) => { if (clean) onClose(); else setConfirmClose(false); }); }}
								>
									{saving ? <Spinner size={14} /> : <Save size={14} />}
									{t("wordEditor.saveAndClose")}
								</PromptButton>
							</>
						}
					/>
				</Dialog>
			) : null}
		</section>;
}));

export default WordEditor;
