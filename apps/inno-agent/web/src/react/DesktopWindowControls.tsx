import { memo } from "react";
import { Terminal as TerminalIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { useAppStore } from "../stores/app-store.js";
import { useSessionsStore } from "../stores/sessions-store.js";
import { useTerminalStore } from "../stores/terminal-store.js";
import { useWorkspaceStore } from "../stores/workspace-store.js";
import { BtwHeaderControl } from "./chat/BtwHeaderControl.js";
import { Tooltip } from "./ui/index.js";

// Self-subscribing terminal toggle so terminal/surface updates do not re-render MainApp.
export const DesktopTerminalControl = memo(function DesktopTerminalControl() {
	const { t } = useTranslation();
	const terminalUi = useTerminalStore(useShallow((s) => ({ drawerOpen: s.drawerOpen, dockedCount: s.dockedTabs.length })));
	const surface = useWorkspaceStore((s) => s.activeSurface);
	const workspaceOpen = useAppStore((s) => s.workspaceMode !== "collapsed");
	const open = terminalUi.drawerOpen || (workspaceOpen && surface === "terminal" && terminalUi.dockedCount > 0);
	const label = t(open ? "terminal.collapse" : "terminal.expand");
	const onToggle = () => {
		const terminal = useTerminalStore.getState();
		if (useAppStore.getState().workspaceMode === "collapsed") {
			if (terminal.drawerOpen) terminal.setOpen(false);
			else terminal.openInDrawer();
		} else {
			terminal.openInWorkspace();
			useWorkspaceStore.getState().setActiveSurface("terminal");
		}
	};
	return (
		<Tooltip label={label} side="bottom">
			<button type="button" className={`inno-window-chrome-button inno-window-chrome-terminal-button ${open ? "is-active" : ""}`} aria-label={label ?? ""} aria-pressed={open} onClick={onToggle}>
				<TerminalIcon size={15} strokeWidth={1.8} />
			</button>
		</Tooltip>
	);
});

// Self-subscribing "ask on the side" trigger so session changes do not re-render MainApp.
export const DesktopBtwControl = memo(function DesktopBtwControl() {
	const session = useSessionsStore(
		useShallow((s) => ({
			currentSessionId: s.currentSessionId,
			isWelcome: s.isWelcomeView(),
		})),
	);
	if (session.isWelcome || !session.currentSessionId) return null;
	return <BtwHeaderControl sessionId={session.currentSessionId} />;
});
