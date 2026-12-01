import { useCallback, useEffect, useRef, useState } from "react";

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
