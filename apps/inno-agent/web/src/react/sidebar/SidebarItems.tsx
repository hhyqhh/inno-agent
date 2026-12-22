import { PanelDragHandle } from "../ui/PanelDrag.js";
import { memo, useState, type CSSProperties, type FocusEvent, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import {
	Archive,
	ArchiveRestore,
	ChevronDown,
	ChevronUp,
	Clapperboard,
	Download,
	FolderClosed,
	FolderOpen,
	MessageSquare,
	MoreHorizontal,
	Pencil,
	Pin,
	PinOff,
	Plus,
	Settings as SettingsIcon,
	Sparkles,
	Trash2,
} from "lucide-react";
import type { SessionMeta } from "../../api/sessions.js";
import { useHorizontalOverflow, useTitleMarquee } from "../hooks.js";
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
	channelClass,
	channelLabel,
	formatFullTime,
	formatTime,
	menuPosition,
	type SessionLiveStatus,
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
				if (event.target === event.currentTarget && event.animationName === "inno-sidebar-expand-reveal") onExpandAnimationEnd?.();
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

type TitleMarqueeState = ReturnType<typeof useTitleMarquee<HTMLDivElement>>;

function SessionTitleRow({
	session,
	active,
	titleState,
	editing,
	editingName,
	onEditChange,
	onEditSave,
	onEditCancel,
}: {
	session: SessionMeta;
	active: boolean;
	titleState: TitleMarqueeState;
	editing: boolean;
	editingName: string;
	onEditChange: (value: string) => void;
	onEditSave: () => void;
	onEditCancel: () => void;
}) {
	const { t, i18n } = useTranslation();
	const {
		titleViewportRef,
		titleMeasureRef,
		titleOverflowing,
		marqueeActive,
		marqueeShift,
		titleMarqueeDuration,
	} = titleState;
	const relativeTime = formatTime(session.updatedAt, t);
	const fullTime = formatFullTime(session.updatedAt, i18n.language);
	const titleWeightClass = active ? "font-medium" : "font-normal";

	return (
		<div className="flex min-w-0 items-center gap-2.5">
			{editing ? (
				<Input
					size="sm"
					className={`inno-sidebar-title min-w-0 flex-1 rounded border border-[var(--inno-border)] bg-[var(--inno-surface)] px-1.5 py-0.5 ${titleWeightClass} outline-none`}
					value={editingName}
					autoFocus
					onClick={(event) => event.stopPropagation()}
					onChange={(event) => onEditChange(event.target.value)}
					onBlur={onEditSave}
					onKeyDown={(event) => {
						event.stopPropagation();
						if (event.key === "Enter") onEditSave();
						if (event.key === "Escape") onEditCancel();
					}}
				/>
			) : (
				<div
					ref={titleViewportRef}
					className={`relative min-w-0 flex-1 overflow-hidden${titleOverflowing ? (marqueeActive ? " inno-sidebar-title-fade--marquee" : " inno-sidebar-title-fade") : ""}`}
				>
					<span
						className={`inno-sidebar-title ${marqueeActive ? "inno-sidebar-title-marquee" : "block overflow-hidden whitespace-nowrap"} ${titleWeightClass} text-[var(--inno-text)]`}
						style={marqueeActive ? ({
							"--inno-title-shift": `-${marqueeShift}px`,
							"--inno-title-duration": `${titleMarqueeDuration}s`,
						} as CSSProperties) : undefined}
					>
						{session.name}
						{titleOverflowing ? <span aria-hidden="true" className="inno-sidebar-title-marquee-tail" /> : null}
					</span>
					{/* Match visible title font-size and font-weight so overflow measurement is exact. */}
					<span ref={titleMeasureRef} aria-hidden="true" className={`inno-sidebar-title pointer-events-none invisible absolute left-0 top-0 -z-10 w-max whitespace-nowrap ${titleWeightClass}`}>
						{session.name}
					</span>
				</div>
			)}
			<Tooltip label={fullTime} side="top" align="end">
				<span className="inno-sidebar-meta shrink-0 tabular-nums text-[var(--inno-text-subtle)]">{relativeTime}</span>
			</Tooltip>
		</div>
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
	const titleState = useTitleMarquee<HTMLDivElement>(group.name, false);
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
		...(group.manageable && window.innoDesktop?.openWorkspaceFolder
			? [{
				label: menuLabel(<FolderOpen size={14} aria-hidden="true" />, t("workspace.openFolder")),
				onSelect: () => { void window.innoDesktop?.openWorkspaceFolder?.(group.id); },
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
		: group.section === "projects"
			? "pointer-events-none opacity-0 group-hover/wsh:pointer-events-auto group-hover/wsh:opacity-100 group-focus-visible/wsh:pointer-events-auto group-focus-visible/wsh:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100"
			: "pointer-events-none opacity-0 group-hover/wsh:pointer-events-auto group-hover/wsh:opacity-100 group-focus-within/wsh:pointer-events-auto group-focus-within/wsh:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100";
	return (
		<div
			data-workspace-id={group.id}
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
			className={`inno-sidebar-workspace-header group/wsh relative flex w-full items-center gap-1 rounded-lg pl-1.5 pr-1 ${compactGroup ? "inno-sidebar-workspace-header--compact" : "py-2"} transition-opacity`}
		>
			<button
				data-panel-drag-activator={dragHandleRef ? true : undefined}
				className={`inno-sidebar-workspace-button flex min-w-0 flex-1 items-center gap-2 text-[length:var(--inno-sidebar-workspace-font-size)] font-medium text-[var(--inno-text-muted)] transition-colors hover:text-[var(--inno-text)] ${dragHandleRef ? "cursor-grab active:cursor-grabbing" : ""}`}
				aria-label={t(collapsed ? "sidebar.expand" : "sidebar.collapse")}
				aria-expanded={!collapsed}
				onClick={() => {
					if (reorderMode) return;
					onToggle();
				}}
			>
				{collapsed
					? <FolderClosed size={14} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
					: <FolderOpen size={14} className="shrink-0 text-[var(--inno-text-muted)]" aria-hidden="true" />}
				<div
					ref={titleState.titleViewportRef}
					className={`inno-sidebar-workspace-title-viewport relative flex min-w-0 flex-1 items-center overflow-hidden${!editing && titleState.titleOverflowing ? " inno-sidebar-title-fade" : ""}`}
				>
					{editing ? (
						<Input
							size="sm"
							className="inno-sidebar-workspace-title min-w-0 flex-1 rounded border border-[var(--inno-border)] bg-[var(--inno-surface)] px-1 py-0.5 text-[length:var(--inno-font-size-micro)] normal-case text-[var(--inno-text)] outline-none"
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
							className={`inno-sidebar-workspace-title block min-w-0 overflow-hidden whitespace-nowrap font-medium ${group.section === "projects" && collapsed ? "inno-sidebar-workspace-title--collapsed" : "text-[var(--inno-text-muted)]"}`}
						>
							{group.name}
						</span>
					)}
					<span ref={titleState.titleMeasureRef} aria-hidden="true" className="inno-sidebar-workspace-title pointer-events-none invisible absolute left-0 top-0 -z-10 w-max whitespace-nowrap font-medium">
						{group.name}
					</span>
				</div>
			</button>
			{/* Keep PanelDragHandle inside actions so pinned handles appear only on hover/drag and stay aligned on the right edge. */}
			<div className="inno-sidebar-workspace-trailing relative flex shrink-0 items-center">
				<div className={`inno-sidebar-workspace-actions ${actionLayout} z-10 flex shrink-0 items-center gap-0.5 transition-opacity ${actionVisibility}`}>
					{group.canCreate ? (
						<IconButton
							size="compact"
							className="inno-sidebar-workspace-action"
							aria-label={t("sidebar.newChatInWorkspace")}
							title={t("sidebar.newChatInWorkspace")}
							onClick={(event) => { event.stopPropagation(); onNewChat(); }}
						>
							<Plus size={13} />
						</IconButton>
					) : null}
					{group.sortable ? (
						<IconButton
							size="compact"
							className="inno-sidebar-workspace-action"
							aria-label={t(isPinned ? "sidebar.unpinWorkspace" : "sidebar.pinWorkspace")}
							title={t(isPinned ? "sidebar.unpinWorkspace" : "sidebar.pinWorkspace")}
							aria-pressed={isPinned}
							onClick={(event) => { event.stopPropagation(); onTogglePin(); }}
						>
							{isPinned ? <PinOff size={13} /> : <Pin size={13} />}
						</IconButton>
					) : null}
					{menuItems.length > 0 ? (
						<IconButton
							size="compact"
							className="inno-sidebar-workspace-action"
							aria-label={t("sidebar.workspaceActions")}
							title={t("sidebar.workspaceActions")}
							onClick={(event) => { event.stopPropagation(); setMenu(menuPosition(event.currentTarget)); }}
						>
							<MoreHorizontal size={14} />
						</IconButton>
					) : null}
					{reorderMode ? (
						<div className="relative z-[1] flex items-center gap-0.5">
							<IconButton
								size="compact"
								className="inno-sidebar-workspace-move"
								aria-label={t("sidebar.moveWorkspaceUp")}
								disabled={!canMoveUp}
								title={t("sidebar.moveWorkspaceUp")}
								onClick={(e) => { e.stopPropagation(); onMoveUp(); }}
							>
								<ChevronUp size={12} />
							</IconButton>
							<IconButton
								size="compact"
								className="inno-sidebar-workspace-move"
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
				<ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />
			) : null}
		</div>
	);
}

function SessionLiveBadge({ status, queueIndex, runtimeActive }: { status: SessionLiveStatus; queueIndex?: number; runtimeActive: boolean }) {
	const { t } = useTranslation();
	const dot = <span className={`h-1.5 w-1.5 rounded-full bg-current${runtimeActive ? " inno-sidebar-live-dot" : ""}`} aria-hidden="true" />;
	if (status === "running" || status === "completed") {
		return (
			<span className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[length:var(--inno-font-size-2xs)] font-medium leading-none text-[var(--inno-success)] transition-opacity duration-150 group-hover/card:opacity-0 max-md:opacity-100">
				{dot}
				<span>{t(status === "running" ? "sidebar.statusRunning" : "sidebar.statusCompleted")}</span>
			</span>
		);
	}
	if (status === "waiting_answer") {
		return (
			<span className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[length:var(--inno-font-size-2xs)] font-medium leading-none text-[var(--inno-warning)] transition-opacity duration-150 group-hover/card:opacity-0 max-md:opacity-100">
				{dot}
				<span>{t("sidebar.statusWaitingAnswer")}</span>
			</span>
		);
	}
	if (status === "queued") {
		return (
			<span className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[length:var(--inno-font-size-2xs)] font-medium leading-none text-[var(--inno-accent)] transition-opacity duration-150 group-hover/card:opacity-0 max-md:opacity-100">
				{dot}
				<span>{queueIndex && queueIndex > 1 ? t("sidebar.statusQueuedPos", { pos: queueIndex }) : t("sidebar.statusQueued")}</span>
			</span>
		);
	}
	return (
		<span className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[length:var(--inno-font-size-2xs)] font-medium leading-none text-[var(--inno-warning)] transition-opacity duration-150 group-hover/card:opacity-0 max-md:opacity-100">
			{dot}
			<span>{t("sidebar.statusPendingSend")}</span>
		</span>
	);
}

export const SessionCard = memo(function SessionCard({
	session,
	active,
	opening,
	liveStatus,
	highlightActiveSurface = false,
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
	highlightActiveSurface?: boolean;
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
	const [hovered, setHovered] = useState(false);
	const interactive = hovered || opening || menu !== null;
	const titleChannel = session.origin ?? session.channels[0] ?? "unknown";
	const showChannelBadge = titleChannel !== "web";
	const titleState = useTitleMarquee<HTMLDivElement>(session.name, hovered);
	const previewOverflow = useHorizontalOverflow<HTMLDivElement>(session.preview || "");
	const menuItems: ContextMenuItem[] = [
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
	];
	const cardBorderClass = active
		? "border-transparent bg-[var(--inno-sidebar-active)] shadow-none"
		: highlightActiveSurface
			? "border-[var(--inno-border)] bg-[var(--inno-surface)] hover:bg-[var(--inno-surface-muted)]"
			: "border-transparent hover:bg-[var(--inno-surface-muted)]";
	return (
		<div
			data-session-id={session.id}
			data-active={active ? "true" : undefined}
			className={`inno-sidebar-session-card group/card relative mb-0.5 w-full cursor-pointer select-none rounded-lg border pl-2 pr-1 py-[5px] text-left transition-all duration-150 ${cardBorderClass}`}
			role="button"
			tabIndex={0}
			onMouseEnter={() => setHovered(true)}
			onMouseLeave={() => setHovered(false)}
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
			<SessionTitleRow
				session={session}
				active={active}
				titleState={titleState}
				editing={editing}
				editingName={editingName}
				onEditChange={onEditChange}
				onEditSave={() => onEditSave(session.id)}
				onEditCancel={onEditCancel}
			/>

			<div className="inno-sidebar-session-subrow mt-0.5 flex min-w-0 items-center justify-between gap-1">
				{workspaceBadge ? (
					<div className="flex min-w-0 flex-1 items-center">
						<span
							title={workspaceBadge.name}
							className="inno-sidebar-session-workspace-badge inno-sidebar-text text-[var(--inno-text-subtle)]"
						>
							{workspaceBadge.isTemp
								? <MessageSquare size={11} className="shrink-0" aria-hidden="true" />
								: <FolderClosed size={11} className="shrink-0" aria-hidden="true" />}
							<span className="truncate">{workspaceBadge.name}</span>
						</span>
					</div>
				) : (
					<div
						ref={previewOverflow.ref}
						className={`inno-sidebar-meta min-w-0 flex-1 overflow-hidden whitespace-nowrap text-[var(--inno-text-subtle)]${previewOverflow.overflowing ? " inno-sidebar-title-fade" : ""}`}
					>
						{session.preview || null}
					</div>
				)}
				<div className={`inno-sidebar-session-actions-container relative flex h-4 ${liveStatus || showChannelBadge ? "min-w-[2.25rem]" : "min-w-0"} shrink-0 items-center justify-end [@media(hover:none)]:h-auto`}>
					{liveStatus ? (
						<SessionLiveBadge status={liveStatus} queueIndex={queueIndex} runtimeActive={highlightActiveSurface} />
					) : showChannelBadge ? (
						<span className={`inno-sidebar-channel-badge rounded px-1.5 py-0.5 font-medium transition-opacity duration-150 group-hover/card:opacity-0 [@media(hover:none)]:opacity-100 ${channelClass(titleChannel)}`}>
							{channelLabel(titleChannel, t)}
						</span>
					) : null}
					{interactive ? (
						<div className="inno-sidebar-session-actions pointer-events-none absolute right-0 flex items-center gap-0.5 opacity-0 group-hover/card:pointer-events-auto group-hover/card:opacity-100 [@media(hover:none)]:static [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
							{opening ? <Spinner size={12} className="text-[var(--inno-border-strong)]" /> : null}
							<IconButton
								size="compact"
								className="[@media(hover:none)]:hidden"
								aria-label={session.archived ? t("sidebar.unarchive") : t("sidebar.archive")}
								title={session.archived ? t("sidebar.unarchive") : t("sidebar.archive")}
								onClick={(event) => { event.stopPropagation(); onArchive(session); }}
							>
								{session.archived ? <ArchiveRestore size={12} /> : <Archive size={12} />}
							</IconButton>
							<IconButton
								size="compact"
								className="[@media(hover:none)]:hidden"
								aria-pressed={pinned}
								aria-label={pinned ? t("sidebar.unpin") : t("sidebar.pin")}
								title={pinned ? t("sidebar.unpin") : t("sidebar.pin")}
								onClick={(event) => { event.stopPropagation(); onTogglePin(session.id); }}
							>
								{pinned ? <PinOff size={12} /> : <Pin size={12} />}
							</IconButton>
							<IconButton
								size="compact"
								aria-label={t("sidebar.sessionActions")}
								title={t("sidebar.sessionActions")}
								onClick={(event) => { event.stopPropagation(); setMenu(menuPosition(event.currentTarget)); }}
							>
								<MoreHorizontal size={14} />
							</IconButton>
						</div>
					) : null}
				</div>
			</div>
			{menu ? (
				<ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />
			) : null}
		</div>
	);
});
