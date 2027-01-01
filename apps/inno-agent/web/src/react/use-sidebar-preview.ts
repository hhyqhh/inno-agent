import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type RefObject } from "react";
import type { SidebarView } from "./sidebar/SidebarRail.js";

export const SIDEBAR_PREVIEW_OPEN_DELAY = 160;
export const SIDEBAR_PREVIEW_CLOSE_DELAY = 220;

/** Delayed open/close shared by the collapsed rail preview and its panel. */
export function useSidebarPreview(
	enabled: boolean,
	keepOpenForFocus: () => boolean,
	closeDelay = SIDEBAR_PREVIEW_CLOSE_DELAY,
	openDelay = SIDEBAR_PREVIEW_OPEN_DELAY,
) {
	const [previewOpen, setPreviewOpen] = useState(false);
	const openTimerRef = useRef<number | null>(null);
	const closeTimerRef = useRef<number | null>(null);
	const focusGuardRef = useRef(keepOpenForFocus);
	focusGuardRef.current = keepOpenForFocus;

	const cancelOpen = useCallback(() => {
		if (openTimerRef.current === null) return;
		window.clearTimeout(openTimerRef.current);
		openTimerRef.current = null;
	}, []);

	const cancelClose = useCallback(() => {
		if (closeTimerRef.current === null) return;
		window.clearTimeout(closeTimerRef.current);
		closeTimerRef.current = null;
	}, []);

	const closePreview = useCallback(() => {
		cancelOpen();
		cancelClose();
		setPreviewOpen(false);
	}, [cancelClose, cancelOpen]);

	const openPreview = useCallback(() => {
		if (!enabled) return;
		cancelOpen();
		cancelClose();
		setPreviewOpen(true);
	}, [cancelClose, cancelOpen, enabled]);

	const scheduleOpen = useCallback((delay = openDelay) => {
		if (!enabled) return;
		cancelClose();
		if (previewOpen) return;
		cancelOpen();
		if (delay <= 0) {
			setPreviewOpen(true);
			return;
		}
		openTimerRef.current = window.setTimeout(() => {
			openTimerRef.current = null;
			setPreviewOpen(true);
		}, delay);
	}, [cancelClose, cancelOpen, enabled, openDelay, previewOpen]);

	const scheduleClose = useCallback((force = false) => {
		cancelOpen();
		cancelClose();
		closeTimerRef.current = window.setTimeout(() => {
			closeTimerRef.current = null;
			if (force || !focusGuardRef.current()) setPreviewOpen(false);
		}, closeDelay);
	}, [cancelClose, cancelOpen, closeDelay]);
	const scheduleFocusClose = useCallback(() => scheduleClose(), [scheduleClose]);
	const schedulePointerClose = useCallback(() => scheduleClose(true), [scheduleClose]);

	const handleKeyDown = useCallback((event: Pick<KeyboardEvent, "key" | "defaultPrevented" | "preventDefault">) => {
		if (event.key !== "Escape" || event.defaultPrevented || !previewOpen) return;
		event.preventDefault();
		closePreview();
	}, [closePreview, previewOpen]);

	useEffect(() => {
		if (!enabled) closePreview();
	}, [closePreview, enabled]);

	useEffect(() => () => {
		cancelOpen();
		cancelClose();
	}, [cancelClose, cancelOpen]);

	return { previewOpen, openPreview, scheduleOpen, cancelOpen, closePreview, cancelClose, scheduleClose: scheduleFocusClose, schedulePointerClose, handleKeyDown };
}

/** Keep the last floating view painted while its panel is already inert.
 * A pinned panel leaving the page has no floating view to fade out. */
export function usePreviewExit<T extends string>(
	panel: RefObject<HTMLElement | null>,
	visible: boolean,
	floating: boolean,
	view: T,
): T | null {
	const [lastPreview, setLastPreview] = useState<T | null>(null);
	const current = floating ? view : null;
	if (visible && current !== lastPreview) setLastPreview(current);
	const exiting = !visible && floating && lastPreview !== null;
	useLayoutEffect(() => {
		if (!exiting) return;
		// Follow the actual transition, including interrupted enters and reduced motion.
		const fade = panel.current?.getAnimations?.().find((animation) =>
			typeof CSSTransition !== "undefined"
				&& animation instanceof CSSTransition
				&& animation.transitionProperty === "opacity",
		);
		if (!fade) {
			setLastPreview(null);
			return;
		}
		let cancelled = false;
		const finish = () => { if (!cancelled) setLastPreview(null); };
		void fade.finished.then(finish, finish);
		return () => { cancelled = true; };
	}, [exiting, panel]);
	return exiting ? lastPreview : null;
}

export type PreviewSource = "chat" | "notebook";

function isKeyboardFocus(event: FocusEvent<HTMLElement>): boolean {
	const target = event.target;
	if (!(target instanceof HTMLElement)) return false;
	try { return target.matches(":focus-visible"); } catch { return false; }
}

/** Rail hover and keyboard-focus triggers for the two floating sidebar previews. */
export function useSidebarPreviewTriggers({
	preview, canPreviewChat, canPreviewNotebook, chatExiting, notebookExiting, previewView, resizingRef, onSource, setFilesOpened, setNotebookOpened,
}: {
	preview: ReturnType<typeof useSidebarPreview>;
	canPreviewChat: boolean;
	canPreviewNotebook: boolean;
	/** The panel is still fading out, so re-entering skips the hover delay. */
	chatExiting: boolean;
	notebookExiting: boolean;
	previewView: SidebarView;
	resizingRef: RefObject<boolean>;
	onSource: (source: PreviewSource) => void;
	setFilesOpened: (opened: boolean) => void;
	setNotebookOpened: (opened: boolean) => void;
}) {
	const { scheduleOpen, schedulePointerClose, openPreview } = preview;
	const openChat = useCallback(() => {
		if (!canPreviewChat) {
			if (!resizingRef.current) schedulePointerClose();
			return;
		}
		onSource("chat");
		if (previewView === "files") setFilesOpened(true);
		scheduleOpen(chatExiting ? 0 : undefined);
	}, [canPreviewChat, chatExiting, onSource, previewView, resizingRef, scheduleOpen, schedulePointerClose, setFilesOpened]);
	const openChatForFocus = useCallback((event: FocusEvent<HTMLElement>) => {
		if (!isKeyboardFocus(event) || !canPreviewChat) return;
		onSource("chat");
		openPreview();
	}, [canPreviewChat, onSource, openPreview]);
	const openNotebook = useCallback(() => {
		if (!canPreviewNotebook) {
			if (!resizingRef.current) schedulePointerClose();
			return;
		}
		setNotebookOpened(true);
		onSource("notebook");
		scheduleOpen(notebookExiting ? 0 : undefined);
	}, [canPreviewNotebook, notebookExiting, onSource, resizingRef, scheduleOpen, schedulePointerClose, setNotebookOpened]);
	const openNotebookForFocus = useCallback((event: FocusEvent<HTMLElement>) => {
		if (!isKeyboardFocus(event) || !canPreviewNotebook) return;
		setNotebookOpened(true);
		onSource("notebook");
		openPreview();
	}, [canPreviewNotebook, onSource, openPreview, setNotebookOpened]);
	return { openChat, openChatForFocus, openNotebook, openNotebookForFocus };
}
