import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspaceStore, previewTabKey } from "../../stores/workspace-store.js";
import { reconcileWorkspaceAfterTabRemoved } from "../../stores/workspace-surface.js";
import type { WorkspaceFileDetail } from "../../types/workspace.js";
import type { WordEditorHandle } from "../office/WordEditor.js";
import type { OfficeSessionHandle } from "../office/OfficeEditorSession.js";
import type { WordEditingSession } from "./WorkspaceFileContentPane.js";

export function useWorkspaceEditorSessions({
	isSidebar,
	activePreviewPath,
}: {
	isSidebar: boolean;
	activePreviewPath: string | null;
}) {
	// Width changes unmount FileContentPane. Own the editor sessions here so
	// resizing cannot discard an active document draft, and keep each file/
	// workspace owner fixed. Every open document gets its own mounted editor
	// instance keyed by tab key, so parallel drafts, undo histories and edit
	// positions survive tab switches. Editors render inline in the preview pane.
	const [wordSessions, setWordSessions] = useState<WordEditingSession[]>([]);
	const wordSessionsRef = useRef<WordEditingSession[]>([]);
	const wordEditorRefs = useRef(new Map<string, WordEditorHandle>());
	// Closing a session's tab while it holds unsaved work routes through this
	// confirmation instead of losing the draft. Switching tabs never closes a
	// session, so tab activation alone never triggers it.
	const [wordLeaveConfirm, setWordLeaveConfirm] = useState<null | { tabKey: string; name: string }>(null);
	const [wordSaving, setWordSaving] = useState(false);
	// One mounted session per tab retains independent Office drafts.
	const [officeSessions, setOfficeSessions] = useState<WordEditingSession[]>([]);
	const officeEditorRefs = useRef(new Map<string, OfficeSessionHandle>());

	const registerWordEditorRef = useCallback((key: string, handle: WordEditorHandle | null) => {
		if (handle) wordEditorRefs.current.set(key, handle);
		else wordEditorRefs.current.delete(key);
	}, []);
	const registerOfficeEditorRef = useCallback((key: string, handle: OfficeSessionHandle | null) => {
		if (handle) officeEditorRefs.current.set(key, handle);
		else officeEditorRefs.current.delete(key);
	}, []);

	const hasWordSessions = wordSessions.length > 0;

	// Each editor is visible only while its own tab is active; switching tabs
	// keeps every session mounted (hidden, inert) so drafts survive round trips.
	const activeWordSession = wordSessions.find((session) => previewTabKey({ path: session.file.path, workspaceId: session.workspaceId }) === activePreviewPath) ?? null;

	// Every session mutation goes through these helpers so the ref mirror and
	// the state stay in lockstep; the close guard reads the synchronous mirror.
	const openWordSession = useCallback((session: WordEditingSession) => {
		const key = previewTabKey({ path: session.file.path, workspaceId: session.workspaceId });
		if (wordSessionsRef.current.some((current) => previewTabKey({ path: current.file.path, workspaceId: current.workspaceId }) === key)) return;
		wordSessionsRef.current = [...wordSessionsRef.current, session];
		setWordSessions(wordSessionsRef.current);
	}, []);
	const closeWordSession = useCallback((key: string) => {
		const session = wordSessionsRef.current.find((current) => previewTabKey({ path: current.file.path, workspaceId: current.workspaceId }) === key);
		if (!session) return;
		wordSessionsRef.current = wordSessionsRef.current.filter((current) => current !== session);
		setWordSessions(wordSessionsRef.current);
		return session;
	}, []);

	const openEditWord = useCallback((file: WorkspaceFileDetail, workspaceId: string | null) => {
		const key = previewTabKey({ path: file.path, workspaceId });
		// Reopening a file reuses its running session and tab; a new document
		// joins the existing sessions without touching their drafts.
		openWordSession({ file, workspaceId });
		if (useWorkspaceStore.getState().activePreviewPath !== key) useWorkspaceStore.getState().activatePreview(key);
	}, [openWordSession]);

	const closeWordEditor = useCallback((key: string) => {
		const session = closeWordSession(key);
		if (!session) return;
		void useWorkspaceStore.getState().selectFile(session.file.path, () => true, session.workspaceId);
	}, [closeWordSession]);

	// A clean session's tab can close without the guard (dirty closes are
	// vetoed). When a tab disappears, end its session so the hidden editor
	// does not linger for a file the user already closed.
	useEffect(() => {
		if (!hasWordSessions) return;
		const endOrphanedSessions = () => {
			let changed = false;
			const previewTabs = useWorkspaceStore.getState().previewTabs;
			wordSessionsRef.current = wordSessionsRef.current.filter((session) => {
				const orphaned = !previewTabs.some((tab) => previewTabKey(tab) === previewTabKey({ path: session.file.path, workspaceId: session.workspaceId }));
				changed = changed || orphaned;
				return !orphaned;
			});
			if (changed) setWordSessions(wordSessionsRef.current);
		};
		endOrphanedSessions();
		return useWorkspaceStore.subscribe(endOrphanedSessions);
	}, [hasWordSessions]);

	const finishWordLeave = useCallback(async (mode: "discard" | "save", tabKey: string) => {
		if (mode === "save") {
			setWordSaving(true);
			let clean = false;
			try { clean = (await wordEditorRefs.current.get(tabKey)?.save()) ?? false; } finally { setWordSaving(false); }
			if (!clean) { setWordLeaveConfirm(null); return; }
		}
		// The session must leave the mirror before the close so the guard
		// re-runs against a session that no longer exists and lets it through.
		closeWordSession(tabKey);
		setWordLeaveConfirm(null);
		useWorkspaceStore.getState().closePreview(tabKey);
		// Closing the last file tab collapses the workspace instead of opening a start page.
		reconcileWorkspaceAfterTabRemoved();
	}, [closeWordSession]);

	const startOfficeEdit = useCallback((file: WorkspaceFileDetail, workspaceId: string | null) => {
		const key = previewTabKey({ path: file.path, workspaceId });
		setOfficeSessions((sessions) => sessions.some((session) => previewTabKey({ path: session.file.path, workspaceId: session.workspaceId }) === key)
			? sessions : [...sessions, { file, workspaceId }]);
	}, []);
	const closeOfficeEditor = useCallback((key: string) => {
		setOfficeSessions((sessions) => sessions.filter((session) => previewTabKey({ path: session.file.path, workspaceId: session.workspaceId }) !== key));
	}, []);

	// One guard for the whole close family (closePreview/closeOther/toRight/all/
	// deleteItem). A dirty session vetoes its own tab and raises the shared
	// confirmation; clean sessions may close, and the unmount watcher ends them.
	// The office (pptx/xlsx) edit session joins the same veto path.
	useEffect(() => {
		// Only the preview pane owns Word/Office editor sessions; a mounted sidebar
		// instance must never overwrite or clear the shared close guard.
		if (isSidebar) return;
		const guard = (tabKey: string) => {
			const session = wordSessionsRef.current.find((current) => previewTabKey({ path: current.file.path, workspaceId: current.workspaceId }) === tabKey);
			if (session && wordEditorRefs.current.get(tabKey)?.isDirty()) {
				setWordLeaveConfirm({ tabKey, name: session.file.name });
				return true;
			}
			if (officeEditorRefs.current.get(tabKey)?.requestCloseTab()) return true;
			return false;
		};
		useWorkspaceStore.getState().setWordEditCloseGuard(guard);
		return () => {
			useWorkspaceStore.getState().clearWordEditCloseGuard(guard);
		};
	}, [isSidebar]);

	useEffect(() => {
		const endOrphanedOffice = () => {
			const previewTabs = useWorkspaceStore.getState().previewTabs;
			setOfficeSessions((sessions) => {
				const retained = sessions.filter((session) => previewTabs.some((tab) => previewTabKey(tab) === previewTabKey({ path: session.file.path, workspaceId: session.workspaceId })));
				return retained.length === sessions.length ? sessions : retained;
			});
		};
		return useWorkspaceStore.subscribe(endOrphanedOffice);
	}, []);

	return {
		wordSessions,
		activeWordSession,
		wordLeaveConfirm,
		setWordLeaveConfirm,
		wordSaving,
		officeSessions,
		registerWordEditorRef,
		registerOfficeEditorRef,
		openEditWord,
		closeWordEditor,
		finishWordLeave,
		startOfficeEdit,
		closeOfficeEditor,
	};
}
