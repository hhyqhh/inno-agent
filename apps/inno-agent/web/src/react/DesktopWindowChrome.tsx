import { memo, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Maximize2, Minimize2, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, SquarePen } from "lucide-react";
import { IconButton, Tooltip } from "./ui/index.js";
import type { WorkspaceMode } from "../stores/app-store.js";

interface DesktopWindowChromeProps {
	showWorkspaceControl: boolean;
	showSidebarControl: boolean;
	showNewChatControl: boolean;
	showChatHeader: boolean;
	showPageDragHeader?: boolean;
	pageTitle?: string;
	pageTitleCount?: number;
	hasOpenConversation?: boolean;
	workbenchLayout: boolean;
	sidebarCollapsed: boolean;
	newChatLabel: string;
	sidebarExpandLabel: string;
	sidebarCollapseLabel: string;
	workspaceCollapsed: boolean;
	workspaceOpenLabel: string;
	workspaceCollapseLabel: string;
	backLabel: string;
	forwardLabel: string;
	canNavigateBack: boolean;
	canNavigateForward: boolean;
	btwControl?: ReactNode;
	terminalControl?: ReactNode;
	workspaceTabs?: ReactNode;
	workspaceMode?: WorkspaceMode;
	workspaceFullLabel?: string;
	workspaceRestoreLabel?: string;
	onWorkspaceModeChange?: (mode: WorkspaceMode) => void;
	onHeaderHostChange?: (host: HTMLDivElement | null) => void;
	onToggleSidebar: () => void;
	onNewChat: () => void;
	onNavigateBack: () => void;
	onNavigateForward: () => void;
	onToggleWorkspace: () => void;
}

/**
 * Renderer-owned desktop toolbar. macOS keeps its traffic lights in the
 * hidden native title bar; Windows keeps its standard native title bar above
 * this toolbar. The wide Web workbench uses the same toolbar and the narrow
 * drawer layout keeps its local chat header.
 */
export const DesktopWindowChrome = memo(function DesktopWindowChrome({
	showWorkspaceControl,
	showSidebarControl,
	showNewChatControl,
	showChatHeader,
	showPageDragHeader = false,
	pageTitle,
	pageTitleCount,
	hasOpenConversation = false,
	workbenchLayout,
	sidebarCollapsed,
	newChatLabel,
	sidebarExpandLabel,
	sidebarCollapseLabel,
	workspaceCollapsed,
	workspaceOpenLabel,
	workspaceCollapseLabel,
	backLabel,
	forwardLabel,
	canNavigateBack,
	canNavigateForward,
	btwControl,
	terminalControl,
	workspaceTabs,
	workspaceMode,
	workspaceFullLabel,
	workspaceRestoreLabel,
	onWorkspaceModeChange,
	onHeaderHostChange,
	onToggleSidebar,
	onNewChat,
	onNavigateBack,
	onNavigateForward,
	onToggleWorkspace,
}: DesktopWindowChromeProps) {
	const showSidebarToggle = workbenchLayout ? showSidebarControl : sidebarCollapsed;
	const isChatGrid = workbenchLayout && showChatHeader;
	const navControls = (
		<>
			{workbenchLayout ? (
				<>
					<Tooltip label={backLabel} side="bottom">
						<button type="button" className="inno-window-chrome-button" aria-label={backLabel} disabled={!canNavigateBack} onClick={onNavigateBack}>
							<ArrowLeft size={15} />
						</button>
					</Tooltip>
					<Tooltip label={forwardLabel} side="bottom">
						<button type="button" className="inno-window-chrome-button" aria-label={forwardLabel} disabled={!canNavigateForward} onClick={onNavigateForward}>
							<ArrowRight size={15} />
						</button>
					</Tooltip>
				</>
			) : null}
			{showSidebarToggle ? (
				<Tooltip label={sidebarCollapsed ? sidebarExpandLabel : sidebarCollapseLabel} side="bottom">
					<button
						type="button"
						className="inno-window-chrome-button"
						aria-label={sidebarCollapsed ? sidebarExpandLabel : sidebarCollapseLabel}
						aria-controls="session-sidebar"
						aria-expanded={!sidebarCollapsed}
						onClick={onToggleSidebar}
					>
						{sidebarCollapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
					</button>
				</Tooltip>
			) : null}
			{showNewChatControl ? (
				<Tooltip label={newChatLabel} side="bottom">
					<button type="button" className="inno-window-chrome-button" aria-label={newChatLabel} onClick={onNewChat}>
						<SquarePen size={15} />
					</button>
				</Tooltip>
			) : null}
		</>
	);
	const workspaceButton = (
		<Tooltip label={workspaceCollapsed ? workspaceOpenLabel : workspaceCollapseLabel} side="bottom">
			<button
				type="button"
				className="inno-window-chrome-button inno-window-chrome-workspace-button"
				aria-label={workspaceCollapsed ? workspaceOpenLabel : workspaceCollapseLabel}
				aria-expanded={!workspaceCollapsed}
				onClick={onToggleWorkspace}
			>
				{workspaceCollapsed ? <PanelRightOpen size={15} /> : <PanelRightClose size={15} />}
			</button>
		</Tooltip>
	);

	return (
		<div className={`inno-window-chrome${showNewChatControl ? " has-new-chat-control" : ""}${hasOpenConversation ? " has-conversation-tabs" : ""}${isChatGrid ? " inno-window-chrome--chat-grid" : ""}`} aria-label="窗口工具栏">
			{!isChatGrid && workbenchLayout && showPageDragHeader ? (
				<div className="inno-window-chrome-page-header" aria-hidden="true" />
			) : null}
			{workbenchLayout || showSidebarToggle ? (
				<div className="inno-window-chrome-bar">
					{navControls}
					{!isChatGrid && workbenchLayout && pageTitle ? (
						<span className="inno-window-chrome-page-title ml-2 inline-flex items-center gap-1.5 text-sm font-semibold leading-[var(--inno-window-chrome-control-size)] text-inno-text whitespace-nowrap [-webkit-app-region:drag]">
							<span>{pageTitle}</span>
							{pageTitleCount && pageTitleCount > 0 ? (
								<span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full border border-[var(--inno-border)] bg-[var(--inno-surface)] px-1.5 text-[length:var(--inno-font-size-micro)] font-medium leading-none tabular-nums text-[var(--inno-text-muted)]">
									{pageTitleCount}
								</span>
							) : null}
						</span>
					) : null}
				</div>
			) : null}
			{/* Keep the portal host mounted across workbench pages. Detaching its
			    ref schedules another synchronous App render before the first paint. */}
			{workbenchLayout ? (
				<div className="inno-window-chrome-chat-header" ref={onHeaderHostChange} hidden={!isChatGrid} inert={!isChatGrid} />
			) : null}
			{isChatGrid ? (
				<>
					<div className="inno-window-chrome-divider" aria-hidden="true" />
					{/* A sibling plate can sit below every moving control; painting it
					    on the tab track covered the earlier question/terminal buttons. */}
					<div className="inno-window-chrome-drag-plate" aria-hidden="true" />
					{showWorkspaceControl && workspaceMode ? (
						<div className="inno-window-chrome-preview-slot relative col-start-3 row-start-1 box-border flex h-full min-w-0 items-center pointer-events-none">
							{btwControl ? (
								<div className="inno-conversation-header-actions">
									{btwControl}
								</div>
							) : null}
							<div className="inno-window-chrome-preview-terminal">{terminalControl}</div>
							{/* The track is a plain box: its grid column tweens through CSS
							    on the sidebar grid's curve instead of Motion projection, which
							    previously pinned the visual at the old edge during rapid toggles. */}
							<div className="inno-window-chrome-preview-tabs">
								{/* A single moving track keeps the separator and tabs together
								    throughout maximize/restore, including the welcome screen. */}
								<div className="inno-window-chrome-preview-divider" aria-hidden="true" />
								<div className="inno-window-chrome-preview-tab-content" aria-hidden={workspaceCollapsed || undefined} inert={workspaceCollapsed || undefined}>
									{workspaceTabs}
								</div>
							</div>
							{/* Electron evaluates native drag regions independently of pointer
							    events. Keep this layer entirely off the tabs and clip its left
							    edge while the opening column is narrower than the controls. */}
							<div className="inno-window-chrome-preview-actions pointer-events-none absolute inset-y-0 right-0 z-[1] flex w-max max-w-full items-center justify-end gap-[var(--inno-window-chrome-action-gap)] overflow-clip pr-4 [-webkit-app-region:no-drag]">
								{!workspaceCollapsed ? (
									<IconButton
										size="xs"
										className="inno-window-chrome-preview-fullscreen [.app-layout[data-workspace-drag-collapsed]_&]:hidden w-[var(--inno-window-chrome-control-size)] min-h-[var(--inno-window-chrome-control-size)] shrink-0 basis-[var(--inno-window-chrome-control-size)] border-0 rounded-lg bg-transparent text-inno-text-subtle pointer-events-auto [-webkit-app-region:no-drag] enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text aria-[pressed=true]:bg-transparent aria-[pressed=true]:text-inno-text-subtle aria-[pressed=true]:enabled:hover:bg-inno-surface-muted aria-[pressed=true]:enabled:hover:text-inno-text"
										title={workspaceMode === "full" ? workspaceRestoreLabel ?? "Restore preview" : workspaceFullLabel ?? "Maximize preview"}
										aria-label={workspaceMode === "full" ? workspaceRestoreLabel ?? "Restore preview" : workspaceFullLabel ?? "Maximize preview"}
										aria-pressed={workspaceMode === "full"}
										onClick={() => onWorkspaceModeChange?.(workspaceMode === "full" ? "half" : "full")}
									>
										{workspaceMode === "full" ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
									</IconButton>
								) : null}
								{workspaceButton}
							</div>
						</div>
					) : null}
				</>
			) : (
				<>
					{btwControl ? (
						<div className="inno-window-chrome-right-actions absolute top-[var(--inno-window-chrome-control-top)] right-[calc(16px+var(--inno-window-chrome-control-size)+8px)] z-[1] flex items-center gap-2 pointer-events-auto">
							{btwControl}
						</div>
					) : null}
					{showWorkspaceControl ? workspaceButton : null}
				</>
			)}
		</div>
	);
});
