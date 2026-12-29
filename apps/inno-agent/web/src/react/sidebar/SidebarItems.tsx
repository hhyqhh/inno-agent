import { PanelDragHandle } from "../ui/PanelDrag.js";
import { getDesktopBridge, isDesktopApp } from "../../platform/desktop-bridge.js";
import { memo, useRef, useState, type FocusEvent, type ReactNode, type RefObject } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import {
	Archive,
	ArchiveRestore,
	ChevronDown,
	ChevronUp,
	Clapperboard,
	Download,
	FolderOpen,
	Pencil,
	Pin,
	PinOff,
	Plus,
	Settings as SettingsIcon,
	Sparkles,
	Trash2,
} from "lucide-react";
import type { SessionChannel, SessionMeta } from "../../api/sessions.js";
import { formatRestoredQuestionPreview } from "../../utils/questionnaire.js";
import { useHorizontalOverflow } from "../hooks.js";
import { SessionTitleOverflowText } from "./SessionTitleOverflowText.js";
import { SidebarIcon } from "./SidebarIcon.js";
import {
	ContextMenu,
	IconButton,
	Input,
	Spinner,
	Tooltip,
	type ContextMenuItem,
} from "../ui/index.js";
import { getLongPressHandlers } from "../ui/long-press.js";
import {
	channelLabel,
	formatFullTime,
	formatTime,
	menuPosition,
	type SessionLiveStatus,
	type SidebarRowMode,
	type SessionWorkspaceBadge,
	type WsGroup,
} from "./sidebar-prefs.js";

export function menuLabel(icon: ReactNode, label: string) {
	return (
		<span className="flex items-center gap-2">
			{icon}
			<span>{label}</span>
		</span>
	);
}

export interface DesktopSidebarPreviewProps {
	id?: string;
	label: string;
	panelRef: RefObject<HTMLElement | null>;
	isPreview: boolean;
	isImmediateDismiss: boolean;
	isCollapsing: boolean;
	isCollapseSettled: boolean;
	isExpanding?: boolean;
	visible: boolean;
	onCollapseTransitionEnd: (part: "panel" | "chatTrack") => void;
	onExpandAnimationEnd?: () => void;
	onPointerEnter: () => void;
	onPointerLeave: () => void;
	onFocusLeave: () => void;
	resizeHandle?: ReactNode;
	children: ReactNode;
}

export function DesktopSidebarPreview({
	id = "session-sidebar-panel",
	label,
	panelRef,
	isPreview,
	isImmediateDismiss,
	isCollapsing,
	isCollapseSettled,
	isExpanding = false,
	visible,
	onCollapseTransitionEnd,
	onExpandAnimationEnd,
	onPointerEnter,
	onPointerLeave,
	onFocusLeave,
	resizeHandle,
	children,
}: DesktopSidebarPreviewProps) {
	return (
		<section
			ref={panelRef}
			id={id}
			className={`inno-desktop-sidebar-panel${visible ? " is-visible" : ""}${isPreview ? " is-preview" : " is-pinned"}${isImmediateDismiss ? " is-immediate-dismiss" : ""}${isCollapsing ? " is-collapsing" : ""}${isCollapseSettled ? " is-collapse-settled" : ""}${isExpanding ? " is-expanding" : ""}`}
			aria-label={label}
			aria-hidden={!visible}
			inert={!visible}
			onAnimationEnd={(event) => {
				if (event.target !== event.currentTarget) return;
				if (event.animationName === "inno-sidebar-expand-reveal") onExpandAnimationEnd?.();
				if (event.animationName === "inno-sidebar-collapse-exit") onCollapseTransitionEnd("panel");
			}}
			onTransitionEnd={(event) => {
				if (event.target === event.currentTarget && event.propertyName === "clip-path") onCollapseTransitionEnd("panel");
			}}
			onPointerEnter={onPointerEnter}
			onPointerLeave={onPointerLeave}
			onFocusCapture={onPointerEnter}
			onBlurCapture={(event: FocusEvent<HTMLElement>) => {
				if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onFocusLeave();
			}}
		>
			<div className="inno-sidebar-scope flex h-full min-h-0 flex-col overflow-hidden bg-[var(--inno-sidebar-bg)]">
				{children}
			</div>
			{resizeHandle}
		</section>
	);
}

export function GroupHeader({
	group,
	collapsed,
	isPinned,
	onToggle,
	onNewChat,
	onTogglePin,
	editing,
	editingName,
	onStartEdit,
	onEditChange,
	onEditSave,
	onEditCancel,
	onConfigure,
	onDelete,
	reorderMode,
	isDraggingPinned = false,
	dragHandleRef,
	canMoveUp,
	canMoveDown,
	onMoveUp,
	onMoveDown,
}: {
	group: WsGroup;
	collapsed: boolean;
	isPinned: boolean;
	onToggle: () => void;
	onNewChat: () => void;
	onTogglePin: () => void;
	editing: boolean;
	editingName: string;
	onStartEdit: () => void;
	onEditChange: (v: string) => void;
	onEditSave: () => void;
	onEditCancel: () => void;
	onConfigure: () => void;
	onDelete: () => void;
	reorderMode: boolean;
	isDraggingPinned?: boolean;
	dragHandleRef?: (element: Element | null) => void;
	canMoveUp: boolean;
	canMoveDown: boolean;
	onMoveUp: () => void;
	onMoveDown: () => void;
}) {
	const { t } = useTranslation();
	const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
	const [hovered, setHovered] = useState(false);
	const moreButtonRef = useRef<HTMLButtonElement>(null);
	const menuItems: ContextMenuItem[] = [
		...(group.canCreate
			? [{ label: menuLabel(<Plus size={14} aria-hidden="true" />, t("sidebar.newChatInWorkspace")), onSelect: onNewChat }]
			: []),
		...(group.sortable
			? [{ label: menuLabel(isPinned ? <PinOff size={14} aria-hidden="true" /> : <Pin size={14} aria-hidden="true" />, t(isPinned ? "sidebar.unpinWorkspace" : "sidebar.pinWorkspace")), onSelect: onTogglePin }]
			: []),
		...(isPinned && canMoveUp
			? [{ label: menuLabel(<ChevronUp size={14} aria-hidden="true" />, t("sidebar.movePinnedWorkspaceUp")), onSelect: onMoveUp }]
			: []),
		...(isPinned && canMoveDown
			? [{ label: menuLabel(<ChevronDown size={14} aria-hidden="true" />, t("sidebar.movePinnedWorkspaceDown")), onSelect: onMoveDown }]
			: []),
		...(group.manageable && getDesktopBridge()?.openWorkspaceFolder
			? [{
				label: menuLabel(<FolderOpen size={14} aria-hidden="true" />, t("workspace.openFolder")),
				onSelect: () => { void getDesktopBridge()?.openWorkspaceFolder?.(group.id); },
			}]
			: []),
		...(group.manageable
			? [
				{ label: menuLabel(<SettingsIcon size={14} aria-hidden="true" />, t("home.editWorkspace")), onSelect: onConfigure },
				{ label: menuLabel(<Pencil size={14} aria-hidden="true" />, t("sidebar.renameWorkspace")), onSelect: onStartEdit },
				{ label: menuLabel(<Trash2 size={14} aria-hidden="true" />, t("sidebar.deleteWorkspace")), danger: true, onSelect: onDelete },
			]
			: []),
	];
	const compactGroup = group.section === "projects" || group.section === "channels" || group.section === "archived";
	const actionsFlow = hovered || reorderMode || isDraggingPinned;
	const actionLayout = compactGroup
		? `inno-sidebar-workspace-actions--compact${actionsFlow ? " inno-sidebar-workspace-actions--compact-flow" : ""}`
		: "absolute top-1/2 -translate-y-1/2";
	const actionVisibility = reorderMode || isDraggingPinned
		? "pointer-events-auto opacity-100"
		: "pointer-events-none opacity-0 group-hover/wsh:pointer-events-auto group-hover/wsh:opacity-100 [@media(hover:none),(pointer:coarse)]:pointer-events-auto [@media(hover:none),(pointer:coarse)]:opacity-100";
	return (
		<div
			data-workspace-id={group.id}
			data-menu-open={menu ? "true" : undefined}
			onContextMenu={(event) => {
				if (reorderMode || menuItems.length === 0) return;
				event.preventDefault();
				setMenu({ x: event.clientX, y: event.clientY });
			}}
			onMouseEnter={() => setHovered(true)}
			onMouseLeave={() => setHovered(false)}
			onFocusCapture={() => setHovered(true)}
			onBlurCapture={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHovered(false);
			}}
			className={`inno-sidebar-workspace-header group/wsh relative flex min-h-8 w-full items-center gap-1 rounded-lg pl-2 pr-1 [html[data-ui-scale=compact]_&]:h-7 [html[data-ui-scale=compact]_&]:min-h-7 ${compactGroup ? "inno-sidebar-workspace-header--compact h-8" : "py-2"} transition-opacity`}
		>
			<button
				data-panel-drag-activator={dragHandleRef ? true : undefined}
				className={`inno-sidebar-workspace-button group/wsb appearance-none self-stretch border-0 bg-transparent p-0 text-left flex min-w-0 flex-1 items-center gap-2 text-inno-caption font-medium text-inno-text-subtle transition-colors hover:text-inno-text [&>[data-sidebar-icon=arrow]]:hidden [&:is(:hover,:focus-visible)>svg:first-child]:hidden [&:is(:hover,:focus-visible)>[data-sidebar-icon=arrow]]:block aria-[expanded=false]:[&>[data-sidebar-icon=arrow]]:-rotate-90 ${dragHandleRef ? "cursor-grab active:cursor-grabbing" : ""}`}
				aria-label={group.name}
				aria-expanded={!collapsed}
				onClick={() => {
					if (reorderMode) return;
					onToggle();
				}}
			>
				<SidebarIcon name={collapsed ? "closed" : "open"} size={16} />
				<SidebarIcon name="arrow" size={16} />
				<div className="inno-sidebar-workspace-title-viewport flex min-w-0 flex-1 items-center gap-1.5">
					{editing ? (
						<Input
							size="sm"
							className="inno-sidebar-workspace-title min-w-0 flex-1 rounded border border-[var(--inno-border)] bg-[var(--inno-surface)] px-1 py-0.5 text-inno-caption font-normal leading-[18px] normal-case text-[var(--inno-text)] outline-none [html[data-ui-scale=compact]_&]:leading-[16px]"
							value={editingName}
							autoFocus
							onClick={(e) => { e.stopPropagation(); }}
							onChange={(e) => onEditChange(e.target.value)}
							onBlur={onEditSave}
							onKeyDown={(e) => {
								e.stopPropagation();
								if (e.key === "Enter") onEditSave();
								if (e.key === "Escape") onEditCancel();
							}}
						/>
					) : (
						<span
							className={`inno-sidebar-workspace-title block min-w-0 truncate text-inno-caption font-medium leading-[18px] text-inno-text-subtle transition-colors group-hover/wsb:text-inno-text group-focus-visible/wsb:text-inno-text [html[data-ui-scale=compact]_&]:leading-[16px]${group.section === "projects" && collapsed ? " inno-sidebar-workspace-title--collapsed" : ""}`}
						>
							{group.name}
						</span>
					)}
					{isPinned ? <SidebarIcon name="pin" size={12} /> : null}
				</div>
			</button>
			{/* Keep PanelDragHandle inside actions so pinned handles appear only on hover/drag and stay aligned on the right edge. */}
			<div className="inno-sidebar-workspace-trailing relative flex shrink-0 items-center">
				{!editing && group.sessions.length > 0 ? (
					<span className={`inno-sidebar-count flex-none min-w-[18px] pr-1 text-right text-inno-micro font-normal leading-[18px] tabular-nums text-inno-text-subtle [html[data-ui-scale=compact]_&]:leading-[16px]${actionsFlow ? " inno-sidebar-count--hidden hidden" : ""}`}>
						{group.sessions.length}
					</span>
				) : null}
				<div className={`inno-sidebar-workspace-actions ${actionLayout} z-10 flex shrink-0 items-center gap-0.5 transition-opacity ${actionVisibility}`}>
					{group.canCreate ? (
						<IconButton
							size="compact"
							className="inno-sidebar-workspace-action w-[26px] min-h-[26px] [html[data-ui-scale=compact]_&]:min-h-[26px]"
							aria-label={t("sidebar.newChatInWorkspace")}
							title={t("sidebar.newChatInWorkspace")}
							onClick={(event) => { event.stopPropagation(); onNewChat(); }}
						>
							<SidebarIcon name="addChat" />
						</IconButton>
					) : null}
					{menuItems.length > 0 ? (
						<IconButton
							ref={moreButtonRef}
							size="compact"
							className="inno-sidebar-workspace-action w-[26px] min-h-[26px] [html[data-ui-scale=compact]_&]:min-h-[26px]"
							aria-label={t("sidebar.workspaceActions")}
							aria-haspopup="menu"
							aria-expanded={Boolean(menu)}
							title={t("sidebar.workspaceActions")}
							onClick={(event) => {
								event.stopPropagation();
								const anchor = menuPosition(event.currentTarget);
								setMenu((prev) => (prev ? null : anchor));
							}}
						>
							<SidebarIcon name="more" />
						</IconButton>
					) : null}
					{reorderMode ? (
						<div className="relative z-[1] flex items-center gap-0.5">
							<IconButton
								size="compact"
								className="inno-sidebar-workspace-move text-inno-text-subtle enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text disabled:opacity-25"
								aria-label={t("sidebar.moveWorkspaceUp")}
								disabled={!canMoveUp}
								title={t("sidebar.moveWorkspaceUp")}
								onClick={(e) => { e.stopPropagation(); onMoveUp(); }}
							>
								<ChevronUp size={12} />
							</IconButton>
							<IconButton
								size="compact"
								className="inno-sidebar-workspace-move text-inno-text-subtle enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text disabled:opacity-25"
								aria-label={t("sidebar.moveWorkspaceDown")}
								disabled={!canMoveDown}
								title={t("sidebar.moveWorkspaceDown")}
								onClick={(e) => { e.stopPropagation(); onMoveDown(); }}
							>
								<ChevronDown size={12} />
							</IconButton>
						</div>
					) : null}
					{dragHandleRef ? <PanelDragHandle size="compact" ref={dragHandleRef} label={t("common.movePanel", { name: group.name })} /> : null}
				</div>
			</div>
			{menu ? (
				<ContextMenu x={menu.x} y={menu.y} items={menuItems} triggerRef={moreButtonRef} onClose={() => setMenu(null)} />
			) : null}
		</div>
	);
}

const statusKeys = {
	running: "sidebar.statusRunning",
	completed: "sidebar.statusCompleted",
	incomplete: "sidebar.statusIncomplete",
	waiting_answer: "sidebar.statusWaitingAnswer",
	queued: "sidebar.statusQueued",
	pending_takeover: "sidebar.statusPendingSend",
	draft: "sidebar.statusDraft",
} as const;

interface SessionIndicatorProps {
	channel: SessionChannel;
	status?: SessionLiveStatus;
	waitingRestored?: boolean;
	queueIndex?: number;
}

function statusLabel(status: SessionLiveStatus, queueIndex: number | undefined, t: TFunction, waitingRestored = false) {
	if (status === "waiting_answer" && waitingRestored) return t("sidebar.statusWaitingAnswerInterrupted");
	return status === "queued" && queueIndex ? t("sidebar.statusQueuedPos", { pos: queueIndex }) : t(statusKeys[status]);
}

function SessionIndicator({ channel, status, waitingRestored, queueIndex }: SessionIndicatorProps) {
	const { t } = useTranslation();
	const name = status ?? channel;
	if (name === "web") return null;
	const label = status ? statusLabel(status, queueIndex, t, waitingRestored) : channelLabel(channel, t);
	return (
		<span
			className={`${status ? "inno-sidebar-activity" : "inno-sidebar-channel-badge"} relative isolate inline-flex h-4 w-4 flex-none items-center justify-center text-inno-text-subtle data-[live=queued]:h-[18px] data-[live=queued]:w-[18px]`}
			data-live={status}
			data-live-restored={status === "waiting_answer" && waitingRestored ? "true" : undefined}
		>
			<SidebarIcon name={name} rank={queueIndex} size={status === "queued" ? 18 : status ? 16 : 14} />
			<span className="sr-only">{label}</span>
		</span>
	);
}

function formatSessionPreview(raw: string | undefined, t: TFunction): string | undefined {
	const trimmed = raw?.trim();
	if (!trimmed) return undefined;
	const questionnaireSummary = formatRestoredQuestionPreview(trimmed);
	if (questionnaireSummary === null) return trimmed;
	return questionnaireSummary
		? t("sidebar.submittedQuestionnaireSummary", { summary: questionnaireSummary, defaultValue: "已提交问卷：{{summary}}" })
		: t("sidebar.submittedQuestionnairePreview", { defaultValue: "已提交问卷" });
}

function SessionPreview({ session, workspace, channel, status, waitingRestored, queueIndex }: SessionIndicatorProps & {
	session: SessionMeta;
	workspace?: SessionWorkspaceBadge;
}) {
	const { t, i18n } = useTranslation();
	const preview = formatSessionPreview(session.preview, t);
	return (
		<div className="font-normal">
			<strong className="block text-base font-semibold leading-[22px]">{session.name}</strong>
			{preview && preview !== session.name.trim() ? <p className="mt-1.5 line-clamp-4 overflow-hidden leading-[19px] text-inno-text-subtle [overflow-wrap:anywhere]">{preview}</p> : null}
			<dl className="mt-3 grid gap-2 border-t border-inno-border pt-3 leading-[18px]">
				{status ? (
					<div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2" data-live={status} data-live-restored={status === "waiting_answer" && waitingRestored ? "true" : undefined}>
						<dt className="flex items-center self-start gap-[7px] text-inno-text-subtle"><SidebarIcon name={status} rank={queueIndex} />{t("sidebar.previewStatus")}</dt>
						<dd>{statusLabel(status, queueIndex, t, waitingRestored)}</dd>
					</div>
				) : null}
				{channel !== "web" ? (
					<div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
						<dt className="flex items-center self-start gap-[7px] text-inno-text-subtle"><SidebarIcon name={channel} />{t("sidebar.previewSource")}</dt>
						<dd>{channelLabel(channel, t)}</dd>
					</div>
				) : null}
				<div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
					<dt className="flex items-center self-start gap-[7px] text-inno-text-subtle"><SidebarIcon name="device" />{t("sidebar.previewClient")}</dt>
					<dd>{t(isDesktopApp() ? "sidebar.desktopClient" : "sidebar.browserClient")}</dd>
				</div>
				<div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
					<dt className="flex items-center self-start gap-[7px] text-inno-text-subtle"><SidebarIcon name="closed" />{t("sidebar.projects")}</dt>
					<dd>{workspace && !workspace.isTemp ? workspace.name : t("sidebar.noWorkspace")}</dd>
				</div>
				<div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
					<dt className="flex items-center self-start gap-[7px] text-inno-text-subtle"><SidebarIcon name="time" />{t("sidebar.previewUpdated")}</dt>
					<dd>{formatFullTime(session.updatedAt, i18n.language)}</dd>
				</div>
			</dl>
		</div>
	);
}

function SessionSubtitle({ text, isWorkspaceBadge }: { text: string; isWorkspaceBadge: boolean }) {
	const { ref, overflowing } = useHorizontalOverflow<HTMLSpanElement>(text);
	return (
		<span
			ref={ref}
			className={`min-w-0 flex-1 overflow-hidden whitespace-nowrap${overflowing ? " inno-session-overflow-fade [mask-image:linear-gradient(to_right,#000_0,#000_calc(100%-24px),transparent_100%)]" : ""}${isWorkspaceBadge ? " inno-sidebar-session-workspace-badge" : ""}`}
			data-overflowing={overflowing ? "true" : undefined}
		>
			{text}
		</span>
	);
}

export const SessionCard = memo(function SessionCard({
	session,
	active,
	opening,
	liveStatus,
	waitingRestored,
	rowMode,
	showWorkspaceBadge,
	queueIndex,
	pinned,
	workspaceBadge,
	editing,
	editingName,
	generating,
	onOpen,
	onStartEdit,
	onEditChange,
	onEditSave,
	onEditCancel,
	onGenerate,
	onArchive,
	onTogglePin,
	onDelete,
	onExport,
	onExportShowcase,
}: {
	session: SessionMeta;
	active: boolean;
	opening: boolean;
	liveStatus?: SessionLiveStatus;
	waitingRestored?: boolean;
	rowMode: SidebarRowMode;
	showWorkspaceBadge: boolean;
	queueIndex?: number;
	pinned: boolean;
	workspaceBadge?: SessionWorkspaceBadge;
	editing: boolean;
	editingName: string;
	generating: boolean;
	onOpen: (session: SessionMeta) => void;
	onStartEdit: (session: SessionMeta) => void;
	onEditChange: (v: string) => void;
	onEditSave: (id: string) => void;
	onEditCancel: () => void;
	onGenerate: (session: SessionMeta) => void;
	onArchive: (session: SessionMeta) => void;
	onTogglePin: (id: string) => void;
	onDelete: (session: SessionMeta) => void;
	onExport: (session: SessionMeta) => void;
	onExportShowcase: (session: SessionMeta) => void;
}) {
	const { t } = useTranslation();
	const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
	const moreButtonRef = useRef<HTMLButtonElement>(null);
	const channel = session.origin ?? session.channels[0] ?? "unknown";
	const workspaceSubtitle = showWorkspaceBadge && workspaceBadge && !workspaceBadge.isTemp ? workspaceBadge.name : null;
	// Active session state uses monochrome ink tokens (--inno-sidebar-title-rest →
	// --inno-sidebar-title-active) plus --inno-sidebar-active pill at steady font-normal (400).
	const titleWeightClass = "font-normal";
	const indicator = <SessionIndicator channel={channel} status={liveStatus} waitingRestored={waitingRestored} queueIndex={queueIndex} />;
	const pinLabel = t(pinned ? "sidebar.unpin" : "sidebar.pin");
	const actionButtonSizeClass = rowMode === "double"
		? "w-[22px] min-h-[22px] [html[data-ui-scale=compact]_&]:w-5 [html[data-ui-scale=compact]_&]:min-h-5"
		: "w-6 min-h-6 [html[data-ui-scale=compact]_&]:w-[22px] [html[data-ui-scale=compact]_&]:min-h-[22px]";
	const timeSlot = (
		<div className="inno-session-time relative min-w-[26px] flex-none whitespace-nowrap text-right text-inno-micro font-normal leading-[18px] tabular-nums text-inno-text-subtle [html[data-ui-scale=compact]_&]:leading-[16px]">
			<span>{formatTime(session.updatedAt, t)}</span>
			{!editing ? (
				<div className="inno-sidebar-session-actions pointer-events-none absolute top-1/2 -right-1 flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition-opacity duration-[var(--inno-dur-ui)] ease-inno-out group-data-[row-mode=double]/scard:h-[18px] group-data-[row-mode=double]/scard:transition-none [html[data-ui-scale=compact]_&]:group-data-[row-mode=double]/scard:h-4">
					{rowMode === "double" ? (
						<Tooltip label={pinLabel} side="top">
							<IconButton
								size="compact"
								className={`inno-sidebar-session-quick-action ${actionButtonSizeClass}`}
								aria-label={pinLabel}
								aria-pressed={pinned}
								onClick={(event) => { event.stopPropagation(); onTogglePin(session.id); }}
							>
								{pinned ? <PinOff size={13} aria-hidden="true" /> : <Pin size={13} aria-hidden="true" />}
							</IconButton>
						</Tooltip>
					) : null}
					<IconButton
						ref={moreButtonRef}
						size="compact"
						className={actionButtonSizeClass}
						aria-label={t("sidebar.sessionActions")}
						aria-haspopup="menu"
						aria-expanded={Boolean(menu)}
						onClick={(event) => {
							event.stopPropagation();
							const anchor = menuPosition(event.currentTarget);
							setMenu((prev) => (prev ? null : anchor));
						}}
					>
						<SidebarIcon name="more" />
					</IconButton>
				</div>
			) : null}
		</div>
	);
	const menuItems: ContextMenuItem[] = menu
		? [
			{
				label: menuLabel(
					generating ? <Spinner size={14} /> : <Sparkles size={14} aria-hidden="true" />,
					t("sidebar.generateTopic"),
				),
				onSelect: () => onGenerate(session),
			},
			{
				label: menuLabel(<Pencil size={14} aria-hidden="true" />, t("sidebar.rename")),
				onSelect: () => onStartEdit(session),
			},
			{
				label: menuLabel(<Download size={14} aria-hidden="true" />, t("sessions.export", "导出为 Markdown")),
				onSelect: () => onExport(session),
			},
			{
				label: menuLabel(<Clapperboard size={14} aria-hidden="true" />, t("sessions.exportShowcase", "导出为回放案例")),
				onSelect: () => onExportShowcase(session),
			},
			{
				label: menuLabel(
					session.archived ? <ArchiveRestore size={14} aria-hidden="true" /> : <Archive size={14} aria-hidden="true" />,
					session.archived ? t("sidebar.unarchive") : t("sidebar.archive"),
				),
				onSelect: () => onArchive(session),
			},
			{
				label: menuLabel(
					pinned ? <PinOff size={14} aria-hidden="true" /> : <Pin size={14} aria-hidden="true" />,
					pinned ? t("sidebar.unpin") : t("sidebar.pin"),
				),
				onSelect: () => onTogglePin(session.id),
			},
			{
				label: menuLabel(<Trash2 size={14} aria-hidden="true" />, t("common.delete")),
				danger: true,
				onSelect: () => onDelete(session),
			},
		]
		: [];
	return (
		<>
			<Tooltip
				hoverable
				disabled={editing || !!menu || opening}
				label={<SessionPreview session={session} workspace={workspaceBadge} channel={channel} status={liveStatus} waitingRestored={waitingRestored} queueIndex={queueIndex} />}
				contentClassName="inno-session-preview inno-stable-scroll [--sidebar-icon-cutout:var(--inno-surface)] block w-[292px] max-h-[var(--radix-tooltip-content-available-height)] overflow-y-auto rounded-[15px] bg-inno-surface p-4 tabular-nums select-text"
				side="right"
				sideOffset={12}
				delayDuration={270}
			>
				<div
					data-session-id={session.id}
					data-active={active ? "true" : undefined}
					aria-current={active || undefined}
					data-row-mode={rowMode}
					data-menu-open={menu ? "true" : undefined}
					aria-busy={opening || undefined}
					className="inno-sidebar-session-card group/scard relative mb-0.5 flex min-h-[var(--session-single-height)] w-full cursor-pointer select-none flex-col justify-center gap-0.5 rounded-lg px-2 py-1.5 text-left transition-colors [contain:layout_style] [html[data-ui-scale=compact]_&]:py-[5px] data-[row-mode=double]:min-h-[var(--session-double-height)] data-[row-mode=double]:py-[5px] [html[data-ui-scale=compact]_&]:data-[row-mode=double]:py-1 [&:is(:hover,:focus-within,[data-menu-open],[data-state$='-open'],[data-active=true])_.inno-sidebar-title]:text-[var(--inno-sidebar-title-active)]"
					role="button"
					tabIndex={0}
					onClick={() => onOpen(session)}
					onKeyDown={(e) => {
						if (e.target !== e.currentTarget) return;
						if (e.key === "Enter" || e.key === " ") {
							e.preventDefault();
							onOpen(session);
						}
					}}
					onContextMenu={(e) => {
						e.preventDefault();
						setMenu({ x: e.clientX, y: e.clientY });
					}}
					{...getLongPressHandlers((x, y) => setMenu({ x, y }))}
				>
					<div className="inno-session-head flex min-w-0 items-center gap-1.5">
						{editing ? (
							<Input
								size="sm"
								className="inno-sidebar-title min-w-0 flex-1 text-inno-caption leading-[18px] text-[var(--inno-sidebar-title-active)] [html[data-ui-scale=compact]_&]:leading-[16px]"
								value={editingName}
								autoFocus
								onClick={(event) => event.stopPropagation()}
								onChange={(event) => onEditChange(event.target.value)}
								onBlur={() => onEditSave(session.id)}
								onKeyDown={(event) => {
									event.stopPropagation();
									if (event.key === "Enter") onEditSave(session.id);
									if (event.key === "Escape") onEditCancel();
								}}
							/>
						) : (
							<SessionTitleOverflowText text={session.name} weightClass={titleWeightClass} />
						)}
						{pinned ? <SidebarIcon name="pin" size={12} /> : null}
						{indicator}
						{rowMode === "single" ? timeSlot : null}
					</div>
					{rowMode === "double" ? (
						<div className="inno-sidebar-session-subrow flex min-h-[18px] min-w-0 items-center gap-1.5 text-xs leading-[18px] text-inno-text-subtle [html[data-ui-scale=compact]_&]:min-h-4 [html[data-ui-scale=compact]_&]:leading-[16px]">
							<SessionSubtitle text={workspaceSubtitle ?? formatSessionPreview(session.preview, t) ?? ""} isWorkspaceBadge={!!workspaceSubtitle} />
							{timeSlot}
						</div>
					) : null}
				</div>
			</Tooltip>
			{menu ? <ContextMenu x={menu.x} y={menu.y} items={menuItems} triggerRef={moreButtonRef} onClose={() => setMenu(null)} /> : null}
		</>
	);
});
