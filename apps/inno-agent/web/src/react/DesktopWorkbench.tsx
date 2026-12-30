import { memo, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useAppStore, type WorkspaceMode } from "../stores/app-store.js";
import { getEffectiveWorkspaceWidth } from "../stores/app-layout.js";
import { WORKSPACE_CONVERSATION_TAB } from "../stores/workspace-store.js";
import { getTabTriggerId } from "./ui/index.js";
import { subscribeLiveLayoutResizeEnd } from "./hooks.js";
import { WORKSPACE_PREVIEW_TABS_ID } from "./WorkspacePreviewTabs.js";

interface DesktopWorkbenchProps {
	mode: WorkspaceMode;
	workspaceWidth?: number;
	chatContent: ReactNode;
	workspaceContent?: ReactNode;
	conversationActive?: boolean;
}

function computeReservedWidth(chatMode: Exclude<WorkspaceMode, "full">, full: boolean, chatExpanded: boolean, workspaceWidth: number): number {
	return chatMode === "collapsed" || (full && chatExpanded) ? 0 : Math.max(0, getEffectiveWorkspaceWidth(workspaceWidth, chatMode));
}

export const DesktopWorkbench = memo(function DesktopWorkbench({ mode, workspaceWidth, chatContent, workspaceContent, conversationActive = false }: DesktopWorkbenchProps) {
	const [chatMode, setChatMode] = useState<Exclude<WorkspaceMode, "full">>(mode === "full" ? "half" : mode);
	if (mode !== "full" && mode !== chatMode) setChatMode(mode);
	const full = mode === "full";
	const [chatExpanded, setChatExpanded] = useState(full && conversationActive);
	if (full && conversationActive && !chatExpanded) setChatExpanded(true);
	if (!full && chatExpanded) setChatExpanded(false);
	const workbenchRef = useRef<HTMLDivElement | null>(null);
	// The old flex layout squeezed/reflowed every chat frame while maximizing.
	// Retain the split width so the preview covers intact content, like sidebar clipping.
	const reservedWidth = computeReservedWidth(chatMode, full, chatExpanded, workspaceWidth ?? useAppStore.getState().workspaceWidth);
	useEffect(() => {
		if (workspaceWidth !== undefined) return;
		let prev = computeReservedWidth(chatMode, full, chatExpanded, useAppStore.getState().workspaceWidth);
		let deferred = false;
		const flushReservedWidth = () => {
			if (!deferred) return;
			deferred = false;
			workbenchRef.current?.style.setProperty("--inno-chat-reserved-width", `${prev}px`);
		};
		const unsubStore = useAppStore.subscribe((state) => {
			const next = computeReservedWidth(chatMode, full, chatExpanded, state.workspaceWidth);
			if (next === prev) return;
			prev = next;
			const workbench = workbenchRef.current;
			// During live window-edge resize in split mode, layout.css reads the
			// non-inheriting --inno-workspace-live-width directly on .inno-desktop-chat-content;
			// defer updating inherited --inno-chat-reserved-width until release.
			if (
				!full
				&& chatMode !== "collapsed"
				&& document.body.hasAttribute("data-window-layout-resizing")
				&& !document.body.classList.contains("workspace-resizing")
				&& workbench?.closest(".app-layout--desktop")
			) {
				deferred = true;
				return;
			}
			deferred = false;
			workbench?.style.setProperty("--inno-chat-reserved-width", `${next}px`);
		});
		const unsubResizeEnd = subscribeLiveLayoutResizeEnd(flushReservedWidth);
		return () => { unsubStore(); unsubResizeEnd(); };
	}, [chatExpanded, chatMode, full, workspaceWidth]);
	const showConversation = full && conversationActive;
	const chatHidden = full && !showConversation;
	return (
		<div ref={workbenchRef} className={`inno-desktop-workbench${showConversation ? " is-conversation-active" : ""}`} style={{ "--inno-chat-reserved-width": `${reservedWidth}px` } as CSSProperties}>
			<main id="workspace-conversation-panel" role={showConversation ? "tabpanel" : undefined} aria-labelledby={showConversation ? getTabTriggerId(WORKSPACE_PREVIEW_TABS_ID, WORKSPACE_CONVERSATION_TAB) : undefined} className="inno-desktop-chat-content" tabIndex={showConversation ? 0 : undefined} aria-hidden={chatHidden || undefined} inert={chatHidden}>
				{chatContent}
			</main>
			{workspaceContent}
		</div>
	);
});
