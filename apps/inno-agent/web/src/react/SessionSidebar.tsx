import {
	useUITransition,
	Spinner,
	ContextMenu,
	type ContextMenuItem,
	Button,
	IconButton,
	Input,
	Popover,
	PopoverContent,
	PopoverTrigger,
	DropdownMenu,
	DropdownMenuActionItem,
	Collapsible,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuOptionItem,
	DropdownMenuRadioGroup,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
	Tooltip,
	SegmentedControl,
	ResizeHandle,
	type ResizePoint,
} from "./ui/index.js";
import { Fragment, lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FocusEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useDragDropManager } from "react-dnd";
import { useTranslation } from "react-i18next";
import { motion, AnimatePresence } from "motion/react";
import {
	Plus,
	Check,
	RefreshCw,
	Sparkles,
	Pencil,
	Trash2,
	Archive,
	ArchiveRestore,
	Pin,
	PinOff,
	Download,
	Clapperboard,
	FolderClosed,
	FolderOpen,
	MoreHorizontal,
	Search,
	ArrowUpDown,
	PanelLeftClose,
	ChevronUp,
	ChevronDown,
	SquarePen,
	BookOpen,
	Puzzle,
	UserRound,
	CalendarClock,
	MessageSquare,
	Settings as SettingsIcon,
	Sun,
	Moon,
	Monitor,
	Languages,
} from "lucide-react";
import { appStore, type AppPage } from "../stores/app-store.js";
import { CHAT_ONLY_BP, DESKTOP_SIDEBAR_MIN_WIDTH, getEffectiveWorkspaceWidth, getMaximumSidebarWidth, WORKSPACE_DEFAULT_WIDTH } from "../stores/app-layout.js";
import { chatStore } from "../stores/chat-store.js";
import { sessionsStore } from "../stores/sessions-store.js";
import { workspacesStore } from "../stores/workspaces-store.js";
import { workspaceStore } from "../stores/workspace-store.js";
import { themeStore } from "../stores/theme-store.js";
import { setLocale } from "../i18n/index.js";
import type { WorkspaceMeta } from "../api/workspaces.js";
import { triggerDownload } from "../api/workspace.js";
import { exportSessionShowcase } from "../api/sessions.js";
import type { SessionChannel, SessionMeta } from "../api/sessions.js";
import { useStoreSnapshot, useTitleMarquee } from "./hooks.js";
import { getLongPressHandlers } from "./ui/long-press.js";
import { useSidebarPreview } from "./use-sidebar-preview.js";
import { DesktopWorkbench } from "./DesktopWorkbench.js";
import { WorkspaceConfigurationDialog } from "./home/WorkspaceConfigurationDialog.js";

const SidebarWorkspaceBrowser = lazy(() => import("./WorkspaceBrowser.js").then((module) => ({ default: module.WorkspaceBrowser })));
type SidebarView = "messages" | "files";

export function startNewChat(): void {
	void (async () => {
		await sessionsStore.clearSelection();
		chatStore.clear();
		appStore.setPage("chat");
		appStore.setRightPanelTab("preview");
		appStore.setWorkspaceMode("collapsed");
		if (typeof window !== "undefined" && !window.innoDesktop && window.matchMedia(`(max-width: ${CHAT_ONLY_BP}px)`).matches) {
			appStore.setSidebarCollapsed(true);
		}
	})();
}

interface SessionSidebarProps {
	collapsed: boolean;
	isDesktopWindow: boolean;
	onOpenSearch: () => void;
	onPreviewFile: (minimumWidth: number) => void | Promise<void>;
	onResizingChange?: (resizing: boolean) => void;
	chatContent?: ReactNode;
	workspaceContent?: ReactNode;
}

interface DesktopSidebarPreviewProps {
	label: string;
	panelRef: RefObject<HTMLElement | null>;
	isPreview: boolean;
	isImmediateDismiss: boolean;
	isCollapsing: boolean;
	isCollapseSettled: boolean;
	visible: boolean;
	onCollapseTransitionEnd: (part: "panel" | "chatTrack") => void;
	onPointerEnter: () => void;
	onPointerLeave: () => void;
	onFocusLeave: () => void;
	resizeHandle?: ReactNode;
	children: ReactNode;
}

function DesktopSidebarPreview({
	label,
	panelRef,
	isPreview,
	isImmediateDismiss,
	isCollapsing,
	isCollapseSettled,
	visible,
	onCollapseTransitionEnd,
	onPointerEnter,
	onPointerLeave,
	onFocusLeave,
	resizeHandle,
	children,
}: DesktopSidebarPreviewProps) {
	return (
		<section
			ref={panelRef}
			id="session-sidebar-panel"
			className={`inno-desktop-sidebar-panel${visible ? " is-visible" : ""}${isPreview ? " is-preview" : " is-pinned"}${isImmediateDismiss ? " is-immediate-dismiss" : ""}${isCollapsing ? " is-collapsing" : ""}${isCollapseSettled ? " is-collapse-settled" : ""}`}
			aria-label={label}
			aria-hidden={!visible}
			inert={!visible}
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

const WORKSPACE_SORT_STORAGE_KEY = "inno.sidebarWorkspaceSort";
const WORKSPACE_CUSTOM_ORDER_STORAGE_KEY = "inno.sidebarWorkspaceCustomOrder";
const PINNED_SESSIONS_STORAGE_KEY = "inno.sidebarPinnedSessions";
const PINNED_WORKSPACES_STORAGE_KEY = "inno.sidebarPinnedWorkspaces";
const SIDEBAR_LIST_MODE_STORAGE_KEY = "inno.sidebarListMode";
const SESSIONS_PAGE_SIZE = 5;

type WorkspaceSort = "recent" | "oldest" | "nameAsc" | "nameDesc" | "custom";
type SidebarListMode = "workspaces" | "sessions";

interface SessionWorkspaceBadge {
	name: string;
	isTemp: boolean;
}

function readSidebarListMode(): SidebarListMode {
	if (typeof window === "undefined") return "workspaces";
	try {
		return window.localStorage.getItem(SIDEBAR_LIST_MODE_STORAGE_KEY) === "sessions" ? "sessions" : "workspaces";
	} catch {
		return "workspaces";
	}
}

function escapeAttrValue(value: string): string {
	if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
		return CSS.escape(value);
	}
	return value.replace(/["\\]/g, "\\$&");
}

function readWorkspaceSort(): WorkspaceSort {
	if (typeof window === "undefined") return "recent";
	const saved = window.localStorage.getItem(WORKSPACE_SORT_STORAGE_KEY);
	return saved === "oldest" || saved === "nameAsc" || saved === "nameDesc" || saved === "custom"
		? saved
		: "recent";
}

function readWorkspaceCustomOrder(): string[] {
	if (typeof window === "undefined") return [];
	try {
		const saved = JSON.parse(window.localStorage.getItem(WORKSPACE_CUSTOM_ORDER_STORAGE_KEY) ?? "[]");
		return Array.isArray(saved) ? [...new Set(saved.filter((id): id is string => typeof id === "string"))] : [];
	} catch {
		return [];
	}
}

function readPinnedSessionIds(): Set<string> {
	if (typeof window === "undefined") return new Set();
	try {
		const saved = JSON.parse(window.localStorage.getItem(PINNED_SESSIONS_STORAGE_KEY) ?? "[]");
		return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : []);
	} catch {
		return new Set();
	}
}

function readPinnedWorkspaceIds(): string[] {
	if (typeof window === "undefined") return [];
	try {
		const saved = JSON.parse(window.localStorage.getItem(PINNED_WORKSPACES_STORAGE_KEY) ?? "[]");
		return Array.isArray(saved)
			? [...new Set(saved.filter((id): id is string => typeof id === "string"))]
			: [];
	} catch {
		return [];
	}
}

/* ── helpers ── */

function formatTime(iso: string): string {
	try {
		const date = new Date(iso);
		const now = new Date();
		const isToday = date.toDateString() === now.toDateString();
		if (isToday) {
			return date.toLocaleString("zh-CN", { hour: "2-digit", minute: "2-digit" });
		}
		return date.toLocaleString("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
	} catch {
		return iso;
	}
}

function channelLabel(channel: SessionChannel, t: (key: string) => string): string {
	const labels: Record<string, string> = {
		cli: "CLI",
		web: "Web",
		feishu: "Feishu",
		qq: "QQ",
		wechat: "WeChat",
		unknown: "?",
	};
	// The scheduler badge is user-facing copy (打卡/Check-in), not a brand name —
	// resolve it through i18n like the rest of the UI.
	return channel === "scheduler" ? t("sidebar.channelScheduler") : labels[channel] ?? channel;
}

function channelClass(channel: SessionChannel): string {
	const classes: Record<string, string> = {
		cli: "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]",
		web: "bg-[var(--inno-surface-muted)] text-[var(--inno-text)]",
		feishu: "bg-[var(--inno-success-bg)] text-[var(--inno-success)]",
		scheduler: "bg-[var(--inno-warning-bg)] text-[var(--inno-warning)] ring-1 ring-[var(--inno-warning-border)]/60",
		qq: "bg-cyan-50 text-cyan-600 ring-1 ring-cyan-200/60",
		wechat: "bg-lime-50 text-lime-600 ring-1 ring-lime-200/60",
		unknown: "bg-[var(--inno-surface-muted)] text-[var(--inno-text-subtle)]",
	};
	return classes[channel] ?? classes.unknown;
}

function menuLabel(icon: ReactNode, label: string) {
	return (
		<span className="flex items-center gap-2">
			{icon}
			<span>{label}</span>
		</span>
	);
}

function menuPosition(element: HTMLElement): { x: number; y: number } {
	const rect = element.getBoundingClientRect();
	return { x: rect.left, y: rect.bottom };
}

type TitleMarqueeState = ReturnType<typeof useTitleMarquee<HTMLDivElement>>;

function SessionTitleRow({
	session,
	titleState,
	editing,
	editingName,
	onEditChange,
	onEditSave,
	onEditCancel,
}: {
	session: SessionMeta;
	titleState: TitleMarqueeState;
	editing: boolean;
	editingName: string;
	onEditChange: (value: string) => void;
	onEditSave: () => void;
	onEditCancel: () => void;
}) {
	const {
		titleViewportRef,
		titleMeasureRef,
		titleOverflowing,
		marqueeActive,
		marqueeShift,
		titleMarqueeDuration,
	} = titleState;

	return (
		<div className="flex min-w-0 items-start gap-1.5">
			{editing ? (
				<Input
					size="sm"
					className="inno-sidebar-title min-w-0 flex-1 rounded border border-[var(--inno-border)] bg-[var(--inno-surface)] px-1.5 py-0.5 outline-none"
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
				<div ref={titleViewportRef} className="relative min-w-0 flex-1 overflow-hidden">
					<span
						className={`inno-sidebar-title ${marqueeActive ? "inno-sidebar-title-marquee" : "block overflow-hidden whitespace-nowrap"}${titleOverflowing ? " inno-sidebar-title-fade" : ""} font-medium text-[var(--inno-text)]`}
						style={marqueeActive ? ({
							"--inno-title-shift": `-${marqueeShift}px`,
							"--inno-title-duration": `${titleMarqueeDuration}s`,
						} as CSSProperties) : undefined}
					>
						{session.name}
						{titleOverflowing ? <span aria-hidden="true" className="inno-sidebar-title-marquee-tail" /> : null}
					</span>
					<span ref={titleMeasureRef} aria-hidden="true" className="pointer-events-none invisible absolute left-0 top-0 -z-10 w-max whitespace-nowrap">
						{session.name}
					</span>
				</div>
			)}
			<span className="inno-sidebar-meta shrink-0 pt-0.5 tabular-nums text-[var(--inno-text-subtle)]">{formatTime(session.updatedAt)}</span>
		</div>
	);
}

/* ── Workspace group definition ── */

interface WsGroup {
	id: string;
	name: string;
	section: "recent" | "projects" | "channels" | "archived";
	/** Latest visible conversation activity; 0 means the workspace has no visible conversations. */
	activityAt: number;
	/** Whether rename/delete actions are offered (false for temp + archived bucket). */
	manageable: boolean;
	/** Whether the group participates in automatic and custom workspace ordering. */
	sortable: boolean;
	/** Whether a new chat can be started directly in this workspace (false for synthetic groups). */
	canCreate: boolean;
	sessions: SessionMeta[];
}

/* ── Group header component ── */

function GroupHeader({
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
	dragging,
	canMoveUp,
	canMoveDown,
	onDragStart,
	onDragOver,
	onDragEnd,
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
	dragging: boolean;
	canMoveUp: boolean;
	canMoveDown: boolean;
	onDragStart: () => void;
	onDragOver: () => void;
	onDragEnd: () => void;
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
		...(group.manageable
			? [
				{ label: menuLabel(<SettingsIcon size={14} aria-hidden="true" />, t("home.editWorkspace")), onSelect: onConfigure },
				{ label: menuLabel(<Pencil size={14} aria-hidden="true" />, t("sidebar.renameWorkspace")), onSelect: onStartEdit },
				{ label: menuLabel(<Trash2 size={14} aria-hidden="true" />, t("sidebar.deleteWorkspace")), danger: true, onSelect: onDelete },
			]
			: []),
	];
	const canDrag = reorderMode || isPinned;
	const compactGroup = group.section === "projects" || group.section === "channels" || group.section === "archived";
	const actionLayout = compactGroup
		? `inno-sidebar-workspace-actions--compact${hovered || reorderMode ? " inno-sidebar-workspace-actions--compact-flow" : ""}`
		: "absolute top-1/2 -translate-y-1/2";
	const actionVisibility = reorderMode
		? "pointer-events-auto opacity-100"
		: group.section === "projects"
			? "pointer-events-none opacity-0 group-hover/wsh:pointer-events-auto group-hover/wsh:opacity-100 group-focus-visible/wsh:pointer-events-auto group-focus-visible/wsh:opacity-100 max-md:pointer-events-auto max-md:opacity-100"
			: "pointer-events-none opacity-0 group-hover/wsh:pointer-events-auto group-hover/wsh:opacity-100 group-focus-within/wsh:pointer-events-auto group-focus-within/wsh:opacity-100 max-md:pointer-events-auto max-md:opacity-100";
	return (
		<div
			data-workspace-id={group.id}
			draggable={canDrag}
			onDragStart={(e) => {
				if (!canDrag) return;
				e.dataTransfer.effectAllowed = "move";
				e.dataTransfer.setData("text/plain", group.id);
				onDragStart();
			}}
			onDragOver={(e) => {
				if (!canDrag) return;
				e.preventDefault();
				e.dataTransfer.dropEffect = "move";
				onDragOver();
			}}
			onDragEnd={onDragEnd}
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
			className={`inno-sidebar-workspace-header group/wsh relative flex w-full items-center gap-1 rounded-lg px-2 ${compactGroup ? "inno-sidebar-workspace-header--compact" : "py-2"} transition-opacity ${canDrag ? "cursor-grab active:cursor-grabbing" : ""} ${dragging ? "opacity-45" : ""}`}
		>
			<button
				className="inno-sidebar-workspace-button flex min-w-0 flex-1 items-center gap-2 text-[12px] font-medium text-[var(--inno-text-subtle)] transition-colors hover:text-[var(--inno-text)]"
				aria-label={t(collapsed ? "sidebar.expand" : "sidebar.collapse")}
				aria-expanded={!collapsed}
				onClick={() => {
					if (reorderMode) return;
					onToggle();
				}}
			>
				{collapsed
						? <FolderClosed size={14} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
						: <FolderOpen size={14} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />}
				<div ref={titleState.titleViewportRef} className="inno-sidebar-workspace-title-viewport relative flex min-w-0 flex-1 items-center overflow-hidden">
					{editing ? (
						<Input
							size="sm"
							className="inno-sidebar-title min-w-0 flex-1 rounded border border-[var(--inno-border)] bg-[var(--inno-surface)] px-1 py-0.5 text-[11px] normal-case text-[var(--inno-text)] outline-none"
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
							className={`inno-sidebar-title block min-w-0 overflow-hidden whitespace-nowrap text-ellipsis${hovered && titleState.titleOverflowing ? " inno-sidebar-title-fade" : ""}${group.section === "projects" && collapsed ? " inno-sidebar-workspace-title--collapsed" : ""} font-medium text-[var(--inno-text-subtle)]`}
						>
							{group.name}
						</span>
					)}
					<span ref={titleState.titleMeasureRef} aria-hidden="true" className="inno-sidebar-title pointer-events-none invisible absolute left-0 top-0 -z-10 w-max whitespace-nowrap font-medium">
						{group.name}
					</span>
				</div>
			</button>
			<div className="inno-sidebar-workspace-trailing relative flex shrink-0 items-center">
				<div className={`inno-sidebar-workspace-actions ${actionLayout} z-10 flex shrink-0 items-center gap-1 transition-opacity ${actionVisibility}`}>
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
				</div>
			</div>
			{menu ? createPortal(
				<ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />,
				document.body,
			) : null}
		</div>
	);
}

/* ── Session card ── */

type SessionLiveStatus = "running" | "completed" | "queued" | "waiting_answer" | "pending_takeover";

function SessionLiveBadge({ status, queueIndex, runtimeActive }: { status: SessionLiveStatus; queueIndex?: number; runtimeActive: boolean }) {
	const { t } = useTranslation();
	const dot = <span className={`h-1.5 w-1.5 rounded-full bg-current${runtimeActive ? " inno-sidebar-live-dot" : ""}`} aria-hidden="true" />;
	if (status === "running" || status === "completed") {
		return (
			<span className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium leading-none text-[var(--inno-success)] transition-opacity duration-150 group-hover/card:opacity-0 max-md:opacity-100">
				{dot}
				<span>{t(status === "running" ? "sidebar.statusRunning" : "sidebar.statusCompleted")}</span>
			</span>
		);
	}
	if (status === "waiting_answer") {
		return (
			<span className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium leading-none text-[var(--inno-warning)] transition-opacity duration-150 group-hover/card:opacity-0 max-md:opacity-100">
				{dot}
				<span>{t("sidebar.statusWaitingAnswer")}</span>
			</span>
		);
	}
	if (status === "queued") {
		return (
			<span className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium leading-none text-[var(--inno-accent)] transition-opacity duration-150 group-hover/card:opacity-0 max-md:opacity-100">
				{dot}
				<span>{queueIndex && queueIndex > 1 ? t("sidebar.statusQueuedPos", { pos: queueIndex }) : t("sidebar.statusQueued")}</span>
			</span>
		);
	}
	return (
		<span className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium leading-none text-[var(--inno-warning)] transition-opacity duration-150 group-hover/card:opacity-0 max-md:opacity-100">
			{dot}
			<span>{t("sidebar.statusPendingSend")}</span>
		</span>
	);
}

const SessionCard = memo(function SessionCard({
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
	const titleState = useTitleMarquee<HTMLDivElement>(session.name, hovered);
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
			className={`inno-sidebar-session-card group/card relative mb-0.5 w-full cursor-pointer select-none rounded-lg border px-2.5 py-1.5 text-left transition-all duration-150 ${cardBorderClass}`}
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
				titleState={titleState}
				editing={editing}
				editingName={editingName}
				onEditChange={onEditChange}
				onEditSave={() => onEditSave(session.id)}
				onEditCancel={onEditCancel}
			/>

			{/* Subtitle row: workspace badge (flat list) or preview (workspace list) + channel/actions */}
			<div className="mt-1 flex min-w-0 items-center justify-between gap-1">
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
					<div className={`inno-sidebar-meta min-w-0 flex-1 truncate text-[var(--inno-text-subtle)]${hovered ? " inno-sidebar-session-preview-fade" : ""}`}>
						{session.preview || null}
					</div>
				)}
				<div className="inno-sidebar-session-actions-container relative flex h-4 min-w-[2.25rem] shrink-0 items-center justify-end max-md:h-auto">
					{liveStatus ? (
						<SessionLiveBadge status={liveStatus} queueIndex={queueIndex} runtimeActive={highlightActiveSurface} />
					) : (
						<span className={`rounded px-1.5 py-px text-[9px] font-medium leading-none transition-opacity duration-150 group-hover/card:opacity-0 max-md:opacity-100 ${channelClass(titleChannel)}`}>
							{channelLabel(titleChannel, t)}
						</span>
					)}
					{interactive ? (
						<div className="inno-sidebar-session-actions pointer-events-none absolute right-0 flex items-center gap-0.5 opacity-0 group-hover/card:pointer-events-auto group-hover/card:opacity-100 max-md:static max-md:pointer-events-auto max-md:opacity-100">
							{opening ? <Spinner size={12} className="text-[var(--inno-border-strong)]" /> : null}
							<IconButton
								size="compact"
								className="max-md:hidden"
								aria-label={session.archived ? t("sidebar.unarchive") : t("sidebar.archive")}
								title={session.archived ? t("sidebar.unarchive") : t("sidebar.archive")}
								onClick={(event) => { event.stopPropagation(); onArchive(session); }}
							>
								{session.archived ? <ArchiveRestore size={12} /> : <Archive size={12} />}
							</IconButton>
							<IconButton
								size="compact"
								className="max-md:hidden"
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
			{menu ? createPortal(
				<ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />,
				document.body,
			) : null}
		</div>
	);
});


/* ── Workbench nav item ── */

function NavItem({
	icon,
	label,
	active,
	onClick,
}: {
	icon: ReactNode;
	label: string;
	active: boolean;
	onClick: () => void;
}) {
	return (
		<Button
			variant="ghost"
			size="sm"
			className="inno-sidebar-nav-button"
			aria-current={active ? "page" : undefined}
			onClick={onClick}
		>
			<span className="shrink-0 text-[var(--inno-text-muted)]">{icon}</span>
			<span className="min-w-0 truncate text-sm">{label}</span>
		</Button>
	);
}

/* ── Bottom user menu (theme / language / settings) ── */

function SidebarUserMenu({ compact = false }: { compact?: boolean }) {
	const { t, i18n } = useTranslation();
	const [open, setOpen] = useState(false);
	const theme = useStoreSnapshot(themeStore, () => themeStore.preference);

	return (
		<DropdownMenu open={open} onOpenChange={setOpen}>
			<DropdownMenuTrigger asChild>
				<Button
					variant="ghost"
					size="sm"
					className={`inno-sidebar-user-trigger${compact ? " inno-sidebar-user-trigger--compact" : ""}${open ? " is-open" : ""}`}
					aria-label={compact ? t("nav.settings") : undefined}
				>
					<span className="flex h-7 w-7 shrink-0 select-none items-center justify-center rounded-full border border-[var(--inno-border)] bg-[var(--inno-surface)] text-[10px] font-semibold text-[var(--inno-text)]">IA</span>
					{!compact ? <>
						<span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--inno-text)]">Inno Agent</span>
						<SettingsIcon size={14} className="shrink-0 text-[var(--inno-text-subtle)]" />
					</> : null}
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent side={compact ? "right" : "top"} align={compact ? "end" : "start"} sideOffset={6} aria-label={t("nav.settings")} className="inno-sidebar-user-menu">
				<DropdownMenuLabel>{t("nav.theme")}</DropdownMenuLabel>
				<DropdownMenuRadioGroup value={theme} onValueChange={(value) => void themeStore.save(value as "light" | "dark" | "system")}>
					{(["light", "dark", "system"] as const).map((id) => (
						<DropdownMenuOptionItem
							key={id}
							value={id}
							icon={id === "system" ? <Monitor size={14} /> : id === "light" ? <Sun size={14} /> : <Moon size={14} />}
							label={t(`settings.themeOptions.${id}`)}
							className="inno-sidebar-user-menu-option"
							onSelect={(event) => event.preventDefault()}
						/>
					))}
				</DropdownMenuRadioGroup>
				<DropdownMenuLabel>{t("nav.language")}</DropdownMenuLabel>
				<DropdownMenuRadioGroup value={i18n.language} onValueChange={(value) => setLocale(value as "zh-CN" | "en")}>
					{(["zh-CN", "en"] as const).map((lng) => (
						<DropdownMenuOptionItem
							key={lng}
							value={lng}
							icon={<Languages size={14} />}
							label={t(`settings.languageOptions.${lng}`)}
							className="inno-sidebar-user-menu-option"
							onSelect={(event) => event.preventDefault()}
						/>
					))}
				</DropdownMenuRadioGroup>
				<DropdownMenuSeparator />
				<DropdownMenuActionItem
					icon={<SettingsIcon size={14} />}
					label={t("nav.settings")}
					className="inno-sidebar-user-menu-option"
					onSelect={() => appStore.openSettings("general")}
				/>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/* ── Main sidebar ── */

export function SessionSidebar({ collapsed, isDesktopWindow, onOpenSearch, onPreviewFile, onResizingChange, chatContent, workspaceContent }: SessionSidebarProps) {
	const uiTransition = useUITransition();
	const panelTransition = useUITransition("modal");
	const dndManager = useDragDropManager();
	const { t } = useTranslation();
	const [sidebarView, setSidebarView] = useState<SidebarView>("messages");
	const [previewView, setPreviewView] = useState<SidebarView>("messages");
	const [hasOpenedFiles, setHasOpenedFiles] = useState(false);
	const [editingId, setEditingId] = useState<string | null>(null);
	const [editingName, setEditingName] = useState("");
	const [generatingId, setGeneratingId] = useState<string | null>(null);
	const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set(["archived"]));
	const groupExpansionInitialized = useRef(false);
	const collapsedGroupsBeforeCustomSort = useRef<Set<string> | null>(null);
	const [editingWsId, setEditingWsId] = useState<string | null>(null);
	const [configuringWorkspace, setConfiguringWorkspace] = useState<WorkspaceMeta | null>(null);
	const [editingWsName, setEditingWsName] = useState("");
	const [workspaceSort, setWorkspaceSort] = useState<WorkspaceSort>(readWorkspaceSort);
	const [customOrder, setCustomOrder] = useState<string[]>(readWorkspaceCustomOrder);
	const [sortMenuOpen, setSortMenuOpen] = useState(false);
	const [projectSectionCollapsed, setProjectSectionCollapsed] = useState(false);
	const [pinnedSectionCollapsed, setPinnedSectionCollapsed] = useState(false);
	const [projectCreateOpen, setProjectCreateOpen] = useState(false);
	const [projectName, setProjectName] = useState("");
	const [projectCreating, setProjectCreating] = useState(false);
	const [projectCreateError, setProjectCreateError] = useState("");
	const [isCustomSorting, setIsCustomSorting] = useState(false);
	const [customOrderDraft, setCustomOrderDraft] = useState<string[]>([]);
	const [draggingWorkspaceId, setDraggingWorkspaceId] = useState<string | null>(null);
	const [pinnedSessionIds, setPinnedSessionIds] = useState<Set<string>>(readPinnedSessionIds);
	const [pinnedWorkspaceIds, setPinnedWorkspaceIds] = useState<string[]>(readPinnedWorkspaceIds);
	const [sidebarListMode, setSidebarListMode] = useState<SidebarListMode>(readSidebarListMode);
	const [hasOpenedFlatSessions, setHasOpenedFlatSessions] = useState(() => readSidebarListMode() === "sessions");
	const [recentSectionCollapsed, setRecentSectionCollapsed] = useState(false);
	const [recentVisibleCount, setRecentVisibleCount] = useState(SESSIONS_PAGE_SIZE);
	const [visibleSessionCounts, setVisibleSessionCounts] = useState<Record<string, number>>({});
	const [sessionListScrolled, setSessionListScrolled] = useState(false);
	const sessionListScrollRef = useRef<HTMLDivElement | null>(null);
	const lastRevealedKeyRef = useRef<string | null>(null);

	const state = useStoreSnapshot(sessionsStore, () => ({
		sessions: sessionsStore.sessions,
		currentSessionId: sessionsStore.currentSessionId,
		isLoading: sessionsStore.isLoading,
		openingSessionId: sessionsStore.openingSessionId,
		isWelcome: sessionsStore.isWelcomeView,
		channelFilter: sessionsStore.channelFilter,
		searchQuery: sessionsStore.searchQuery,
		filteredSessions: sessionsStore.filteredSessions,
	}));
	const chatLive = useStoreSnapshot(chatStore, () => ({
		chatQueue: chatStore.chatQueue,
		completedSessions: chatStore.backgroundCompletedSessionIds,
		isSending: chatStore.isSending,
		pendingQuestionSessionId: chatStore.pendingQuestion?.sessionId ?? null,
		pendingPermissionSessionId: chatStore.pendingPermission?.sessionId ?? null,
		queueBlocker: chatStore.queueBlocker,
	}));
	useEffect(() => {
		if (!chatLive.isSending && chatLive.chatQueue.length === 0 && !chatLive.queueBlocker) return;
		const timer = setInterval(() => {
			void chatStore.refreshQueue();
		}, 2_500);
		return () => clearInterval(timer);
	}, [chatLive.isSending, chatLive.chatQueue.length, chatLive.queueBlocker]);
	const wsState = useStoreSnapshot(workspacesStore, () => ({
		list: workspacesStore.workspaces,
	}));
	const wsActive = useStoreSnapshot(workspaceStore, () => ({
		activeWorkspaceId: workspaceStore.activeWorkspaceId,
		activeSurface: workspaceStore.activeSurface,
	}));
	const layout = useStoreSnapshot(appStore, () => ({ page: appStore.page, sidebarWidth: appStore.sidebarWidth, workspaceMode: appStore.workspaceMode, workspaceWidth: appStore.workspaceWidth }));
	const { page } = layout;
	const desktopRailRef = useRef<HTMLElement>(null);
	const desktopPanelRef = useRef<HTMLElement>(null);
	const sidebarResizingRef = useRef(false);
	const previousCollapsed = useRef(collapsed);
	const previousPage = useRef(page);
	const immediateDismissFrameRef = useRef<number | null>(null);
	const collapseTransitionEndsRef = useRef({ panel: false, chatTrack: false });
	const [isCollapsing, setIsCollapsing] = useState(false);
	const [suppressSidebarFade, setSuppressSidebarFade] = useState(false);
	const [isImmediateSidebarDismiss, setIsImmediateSidebarDismiss] = useState(false);
	useLayoutEffect(() => {
		if (collapsed && !isDesktopWindow) setSessionListScrolled(false);
	}, [collapsed, isDesktopWindow]);
	const keepPreviewForFocus = useCallback(() => {
		const activeElement = document.activeElement;
		if (desktopRailRef.current?.contains(activeElement) || desktopPanelRef.current?.contains(activeElement)) return true;
		const activeMenu = activeElement instanceof HTMLElement ? activeElement.closest<HTMLElement>("[role='menu']") : null;
		return Boolean(activeMenu);
	}, []);
	const sidebarPreviewEnabled = isDesktopWindow && (collapsed || page !== "chat");
	const preview = useSidebarPreview(sidebarPreviewEnabled, keepPreviewForFocus);
	const railExpanded = page === "chat" || preview.previewOpen;
	// Page-only checks left collapsed chat previews locked to the committed panel.
	// Both preview entry points use a temporary view without changing that selection.
	const visibleSidebarView = sidebarPreviewEnabled && preview.previewOpen ? previewView : sidebarView;
	const desktopPanelVisible = ((!collapsed || isCollapsing) && page === "chat") || preview.previewOpen;
	const desktopPanelPreview = page !== "chat"
		|| (collapsed && !isCollapsing && (!suppressSidebarFade || preview.previewOpen));
	const occupiedWorkspaceWidth = page === "chat" && (layout.workspaceMode === "half" || layout.workspaceMode === "quarter")
		? getEffectiveWorkspaceWidth(layout.workspaceWidth, layout.workspaceMode) : 0;
	const maximumSidebarWidth = getMaximumSidebarWidth(typeof window === "undefined" ? 1440 : window.innerWidth, occupiedWorkspaceWidth, desktopPanelPreview);
	const schedulePreviewPointerClose = useCallback(() => {
		if (!sidebarResizingRef.current) preview.schedulePointerClose();
	}, [preview.schedulePointerClose]);
	const startSidebarResize = useCallback(() => {
		sidebarResizingRef.current = true;
		onResizingChange?.(true);
		preview.cancelClose();
	}, [onResizingChange, preview.cancelClose]);
	const finishSidebarResize = useCallback((point: ResizePoint | null) => {
		sidebarResizingRef.current = false;
		onResizingChange?.(false);
		if (!point) return;
		const containsPointer = [desktopPanelRef.current, desktopRailRef.current].some((element) => {
			const rect = element?.getBoundingClientRect();
			return rect && point.clientX >= rect.left && point.clientX <= rect.right && point.clientY >= rect.top && point.clientY <= rect.bottom;
		});
		if (!containsPointer) preview.schedulePointerClose();
	}, [onResizingChange, preview.schedulePointerClose]);
	const resizeSidebar = useCallback((width: number) => appStore.setSidebarWidth(width), []);
	const handleCollapseTransitionEnd = useCallback((part: "panel" | "chatTrack") => {
		if (!collapsed || !isCollapsing || page !== "chat") return;
		const ended = { ...collapseTransitionEndsRef.current, [part]: true };
		collapseTransitionEndsRef.current = ended;
		if (ended.panel && ended.chatTrack) setIsCollapsing(false);
	}, [collapsed, isCollapsing, page]);

	useLayoutEffect(() => {
		const wasCollapsed = previousCollapsed.current;
		const wasChatPage = previousPage.current === "chat";
		const returningToChat = !wasChatPage && page === "chat";
		previousCollapsed.current = collapsed;
		previousPage.current = page;
		if (returningToChat) {
			setSuppressSidebarFade(collapsed && !preview.previewOpen);
		}
		if (immediateDismissFrameRef.current !== null) {
			window.cancelAnimationFrame(immediateDismissFrameRef.current);
			immediateDismissFrameRef.current = null;
		}

		if (wasChatPage && page !== "chat" && !collapsed) {
			setIsImmediateSidebarDismiss(true);
			immediateDismissFrameRef.current = window.requestAnimationFrame(() => {
				immediateDismissFrameRef.current = window.requestAnimationFrame(() => {
					immediateDismissFrameRef.current = null;
					setIsImmediateSidebarDismiss(false);
				});
			});
		} else {
			setIsImmediateSidebarDismiss(false);
		}

		if (collapsed && !wasCollapsed && page === "chat") {
			collapseTransitionEndsRef.current = { panel: false, chatTrack: false };
			setIsCollapsing(true);
			setSuppressSidebarFade(true);
		} else {
			collapseTransitionEndsRef.current = { panel: false, chatTrack: false };
			setIsCollapsing(false);
			if (!collapsed || page !== "chat") setSuppressSidebarFade(false);
		}
	}, [collapsed, page, preview.previewOpen]);

	useEffect(() => {
		if (preview.previewOpen) setSuppressSidebarFade(false);
	}, [preview.previewOpen]);

	useEffect(() => () => {
		if (immediateDismissFrameRef.current !== null) window.cancelAnimationFrame(immediateDismissFrameRef.current);
	}, []);

	const workspaceFiltering = Boolean(state.searchQuery || state.channelFilter);

	useEffect(() => {
		if (!sortMenuOpen) return;
		const closeOnEscape = (event: KeyboardEvent) => {
			if (event.key === "Escape") setSortMenuOpen(false);
		};
		document.addEventListener("keydown", closeOnEscape);
		return () => document.removeEventListener("keydown", closeOnEscape);
	}, [sortMenuOpen]);

	// Keep temporary/unassigned conversations in a Temporary Chats list. Named
	// workspaces remain workspace groups, with channel and archived groups below.
	const { recentSessions, pinnedGroups, groups, flatSessions, sessionWorkspaceBadges } = useMemo(() => {
		const sortSessions = (sessions: SessionMeta[]) => sessions.slice().sort((a, b) => (
			Number(pinnedSessionIds.has(b.id)) - Number(pinnedSessionIds.has(a.id))
		));
		const sortRecentSessions = (sessions: SessionMeta[]) => sessions.slice().sort((a, b) => {
			const pinnedOrder = Number(pinnedSessionIds.has(b.id)) - Number(pinnedSessionIds.has(a.id));
			if (pinnedOrder !== 0) return pinnedOrder;
			return (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0);
		});
		const sessionToWs = new Map<string, WorkspaceMeta>();
		for (const w of wsState.list) {
			for (const sid of w.sessionIds ?? []) sessionToWs.set(sid, w);
		}
		const archived: SessionMeta[] = [];
		const recent: SessionMeta[] = [];
		const activeFlat: SessionMeta[] = [];
		const badges = new Map<string, SessionWorkspaceBadge>();
		const byWs = new Map<string, SessionMeta[]>();
		const tempLabel = t("sidebar.recent");
		for (const s of state.filteredSessions) {
			// Empty sessions fall back to their timestamp-based file id as a name.
			// Keep them out of the sidebar until a real title is available.
			const fallbackName = s.id.replace(/\.jsonl$/, "");
			if (!s.hasTopic && (s.name.trim() === s.id || s.name.trim() === fallbackName)) continue;
			const w = sessionToWs.get(s.id);
			badges.set(s.id, !w || w.isTemp ? { name: tempLabel, isTemp: true } : { name: w.name, isTemp: false });
			if (s.archived) { archived.push(s); continue; }
			activeFlat.push(s);
			if (!w || w.isTemp) { recent.push(s); continue; }
			if (!byWs.has(w.id)) byWs.set(w.id, []);
			byWs.get(w.id)!.push(s);
		}
		const visibleRecentSessions = sortRecentSessions(recent);
		const visibleFlatSessions = sortRecentSessions(activeFlat);
		const result: WsGroup[] = [];
		// User workspaces come first, followed by channel and archived groups.
		const CHANNEL_WS_ORDER = ["channel-feishu", "channel-wechat", "channel-cli"];
		const channelGroups = new Map<string, WsGroup>();
		const sortableGroups: WsGroup[] = [];
		// When a search/filter is active, only show groups that have matching
		// sessions so the list narrows as expected.
		const filtering = !!state.searchQuery || !!state.channelFilter;
		for (const w of wsState.list) {
			if (w.isTemp) continue;
			const sessions = byWs.get(w.id) ?? [];
			const isChannel = CHANNEL_WS_ORDER.includes(w.id);
			// Channel workspaces are synthetic/auto-managed — hide them when they
			// have no sessions. Named workspaces always show,
			// even with zero sessions, so they stay visible and deletable after
			// their last session is removed (unless a filter is narrowing the list).
			if (sessions.length === 0 && (isChannel || filtering)) continue;
			const latestSessionAt = sessions.reduce((latest, session) => {
				const timestamp = Date.parse(session.updatedAt);
				return Number.isFinite(timestamp) ? Math.max(latest, timestamp) : latest;
			}, 0);
			const g: WsGroup = {
				id: w.id,
				name: w.name,
				section: isChannel ? "channels" : "projects",
				activityAt: latestSessionAt,
				manageable: !isChannel,
				sortable: !isChannel,
				canCreate: true,
				sessions: sortSessions(sessions),
			};
			if (isChannel) {
				channelGroups.set(w.id, g);
			} else {
				sortableGroups.push(g);
			}
		}
		const activeCustomOrder = isCustomSorting ? customOrderDraft : customOrder;
		if ((workspaceSort === "recent" || workspaceSort === "oldest") && !isCustomSorting) {
			const direction = workspaceSort === "recent" ? -1 : 1;
			sortableGroups.sort((a, b) => {
				if (a.activityAt === 0 && b.activityAt !== 0) return 1;
				if (b.activityAt === 0 && a.activityAt !== 0) return -1;
				return direction * (a.activityAt - b.activityAt);
			});
		} else if ((workspaceSort === "nameAsc" || workspaceSort === "nameDesc") && !isCustomSorting) {
			const direction = workspaceSort === "nameAsc" ? 1 : -1;
			sortableGroups.sort((a, b) => direction * a.name.localeCompare(b.name));
		} else if (workspaceSort === "custom" || isCustomSorting) {
			const positions = new Map(activeCustomOrder.map((id, index) => [id, index]));
			sortableGroups.sort((a, b) => {
				const aPos = positions.get(a.id);
				const bPos = positions.get(b.id);
				if (aPos === undefined && bPos === undefined) return 0;
				if (aPos === undefined) return -1;
				if (bPos === undefined) return 1;
				return aPos - bPos;
			});
		}
		const groupsById = new Map(sortableGroups.map((group) => [group.id, group]));
		const pinnedIdSet = new Set(pinnedWorkspaceIds);
		const orderedPinnedGroups = pinnedWorkspaceIds.flatMap((id) => {
			const group = groupsById.get(id);
			return group ? [group] : [];
		});
		result.push(...sortableGroups.filter((group) => !pinnedIdSet.has(group.id)));
		// Channel workspaces in fixed order.
		for (const id of CHANNEL_WS_ORDER) {
			const g = channelGroups.get(id);
			if (g) result.push(g);
		}
		if (archived.length > 0) {
			result.push({ id: "archived", name: t("sidebar.archived"), section: "archived", activityAt: 0, manageable: false, sortable: false, canCreate: false, sessions: sortSessions(archived) });
		}
		return {
			recentSessions: visibleRecentSessions,
			pinnedGroups: orderedPinnedGroups,
			groups: result,
			flatSessions: visibleFlatSessions,
			sessionWorkspaceBadges: badges,
		};
	}, [wsState.list, state.filteredSessions, state.searchQuery, state.channelFilter, t, workspaceSort, customOrder, isCustomSorting, customOrderDraft, pinnedSessionIds, pinnedWorkspaceIds]);

	const allWorkspaceGroups = [...pinnedGroups, ...groups];
	const hasExpandedConversations = (!recentSectionCollapsed && recentSessions.length > 0)
		|| (!pinnedSectionCollapsed && pinnedGroups.some((group) => group.sessions.length > 0 && !collapsedGroups.has(group.id)))
		|| groups.some((group) => group.sessions.length > 0 && !collapsedGroups.has(group.id)
			&& (group.section !== "projects" || !projectSectionCollapsed));
	const toggleAllConversations = () => {
		setRecentSectionCollapsed(hasExpandedConversations);
		if (hasExpandedConversations) {
			setCollapsedGroups((current) => new Set([...current, ...allWorkspaceGroups.map((group) => group.id)]));
			setVisibleSessionCounts({});
			setRecentVisibleCount(SESSIONS_PAGE_SIZE);
			return;
		}

		setPinnedSectionCollapsed(false);
		setProjectSectionCollapsed(false);
		setCollapsedGroups((current) => {
			const next = new Set(current);
			for (const group of allWorkspaceGroups) {
				if (group.sessions.length > 0) next.delete(group.id);
			}
			return next;
		});
	};

	useLayoutEffect(() => {
		if (groupExpansionInitialized.current || state.isLoading || workspaceFiltering || allWorkspaceGroups.length === 0) return;
		groupExpansionInitialized.current = true;
		setCollapsedGroups(new Set(allWorkspaceGroups.filter((group) => group.id !== wsActive.activeWorkspaceId).map((group) => group.id)));
	}, [allWorkspaceGroups.length, state.isLoading, workspaceFiltering, wsActive.activeWorkspaceId]);

	const latestRevealContextRef = useRef({
		pinnedGroups,
		groups,
		recentSessions,
		flatSessions,
		collapsedGroups,
		pinnedSectionCollapsed,
		projectSectionCollapsed,
		recentSectionCollapsed,
		visibleSessionCounts,
		recentVisibleCount,
	});
	latestRevealContextRef.current = {
		pinnedGroups,
		groups,
		recentSessions,
		flatSessions,
		collapsedGroups,
		pinnedSectionCollapsed,
		projectSectionCollapsed,
		recentSectionCollapsed,
		visibleSessionCounts,
		recentVisibleCount,
	};

	// Auto-expand collapsed sections/groups/pagination and scroll the active
	// session or workspace into view whenever the active target or view mode changes.
	useEffect(() => {
		if (state.isLoading) return;
		const sessionId = state.currentSessionId;
		const workspaceId = wsActive.activeWorkspaceId;
		if (!sessionId && !workspaceId) return;

		const revealKey = `${sidebarListMode}:${sessionId ?? ""}:${workspaceId ?? ""}`;
		if (lastRevealedKeyRef.current === revealKey) return;

		const ctx = latestRevealContextRef.current;
		let foundTarget = false;
		let expanded = false;
		let targetSelector: string | null = null;

		if (sidebarListMode === "sessions") {
			if (sessionId) {
				const archivedGroup = ctx.groups.find((group) => group.section === "archived");
				const archivedIndex = archivedGroup?.sessions.findIndex((session) => session.id === sessionId) ?? -1;
				if (archivedGroup && archivedIndex >= 0) {
					foundTarget = true;
					targetSelector = `[data-session-id="${escapeAttrValue(sessionId)}"]`;
					if (ctx.collapsedGroups.has(archivedGroup.id)) {
						expanded = true;
						setCollapsedGroups((current) => {
							if (!current.has(archivedGroup.id)) return current;
							const next = new Set(current);
							next.delete(archivedGroup.id);
							return next;
						});
					}
					const currentVisible = ctx.visibleSessionCounts[archivedGroup.id] ?? SESSIONS_PAGE_SIZE;
					if (archivedIndex >= currentVisible) {
						expanded = true;
						const nextVisible = Math.ceil((archivedIndex + 1) / SESSIONS_PAGE_SIZE) * SESSIONS_PAGE_SIZE;
						setVisibleSessionCounts((current) => ({ ...current, [archivedGroup.id]: Math.max(current[archivedGroup.id] ?? SESSIONS_PAGE_SIZE, nextVisible) }));
					}
				} else if (ctx.flatSessions.some((session) => session.id === sessionId)) {
					foundTarget = true;
					targetSelector = `[data-session-id="${escapeAttrValue(sessionId)}"]`;
				}
			}
		} else {
			if (sessionId) {
				const recentIndex = ctx.recentSessions.findIndex((session) => session.id === sessionId);
				if (recentIndex >= 0) {
					foundTarget = true;
					targetSelector = `[data-session-id="${escapeAttrValue(sessionId)}"]`;
					if (ctx.recentSectionCollapsed) {
						expanded = true;
						setRecentSectionCollapsed(false);
					}
					if (recentIndex >= ctx.recentVisibleCount) {
						expanded = true;
						const nextVisible = Math.ceil((recentIndex + 1) / SESSIONS_PAGE_SIZE) * SESSIONS_PAGE_SIZE;
						setRecentVisibleCount((current) => Math.max(current, nextVisible));
					}
				} else {
					const pinnedGroup = ctx.pinnedGroups.find((group) => group.sessions.some((session) => session.id === sessionId));
					const otherGroup = pinnedGroup ? undefined : ctx.groups.find((group) => group.sessions.some((session) => session.id === sessionId));
					const ownerGroup = pinnedGroup ?? otherGroup;
					if (ownerGroup) {
						foundTarget = true;
						targetSelector = `[data-session-id="${escapeAttrValue(sessionId)}"]`;
						if (pinnedGroup && ctx.pinnedSectionCollapsed) {
							expanded = true;
							setPinnedSectionCollapsed(false);
						} else if (otherGroup?.section === "projects" && ctx.projectSectionCollapsed) {
							expanded = true;
							setProjectSectionCollapsed(false);
						}
						if (ctx.collapsedGroups.has(ownerGroup.id)) {
							expanded = true;
							setCollapsedGroups((current) => {
								if (!current.has(ownerGroup.id)) return current;
								const next = new Set(current);
								next.delete(ownerGroup.id);
								return next;
							});
						}
						const sessionIndex = ownerGroup.sessions.findIndex((session) => session.id === sessionId);
						const currentVisible = ctx.visibleSessionCounts[ownerGroup.id] ?? SESSIONS_PAGE_SIZE;
						if (sessionIndex >= currentVisible) {
							expanded = true;
							const nextVisible = Math.ceil((sessionIndex + 1) / SESSIONS_PAGE_SIZE) * SESSIONS_PAGE_SIZE;
							setVisibleSessionCounts((current) => ({ ...current, [ownerGroup.id]: Math.max(current[ownerGroup.id] ?? SESSIONS_PAGE_SIZE, nextVisible) }));
						}
					}
				}
			}

			if (!foundTarget && workspaceId) {
				const pinnedGroup = ctx.pinnedGroups.find((group) => group.id === workspaceId);
				const otherGroup = pinnedGroup ? undefined : ctx.groups.find((group) => group.id === workspaceId);
				const targetGroup = pinnedGroup ?? otherGroup;
				if (targetGroup) {
					foundTarget = true;
					targetSelector = `[data-workspace-id="${escapeAttrValue(targetGroup.id)}"]`;
					if (pinnedGroup && ctx.pinnedSectionCollapsed) {
						expanded = true;
						setPinnedSectionCollapsed(false);
					} else if (otherGroup?.section === "projects" && ctx.projectSectionCollapsed) {
						expanded = true;
						setProjectSectionCollapsed(false);
					}
					if (ctx.collapsedGroups.has(targetGroup.id)) {
						expanded = true;
						setCollapsedGroups((current) => {
							if (!current.has(targetGroup.id)) return current;
							const next = new Set(current);
							next.delete(targetGroup.id);
							return next;
						});
					}
				}
			}
		}

		if (!foundTarget || !targetSelector) return;
		lastRevealedKeyRef.current = revealKey;

		const scrollTargetIntoView = () => {
			const container = sessionListScrollRef.current;
			if (!container) return;
			const target = container.querySelector<HTMLElement>(`[data-sidebar-list-view="${sidebarListMode}"] ${targetSelector}`);
			if (!target) return;
			const containerRect = container.getBoundingClientRect();
			const targetRect = target.getBoundingClientRect();
			const bottomMargin = expanded && !sessionId ? Math.min(120, containerRect.height * 0.25) : 0;
			const comfortablyVisible = containerRect.height > 0
				&& targetRect.height > 0
				&& targetRect.top >= containerRect.top
				&& targetRect.bottom <= containerRect.bottom - bottomMargin;
			if (comfortablyVisible) return;

			const reducedMotion = typeof window !== "undefined"
				&& typeof window.matchMedia === "function"
				&& window.matchMedia("(prefers-reduced-motion: reduce)").matches;
			const behavior: ScrollBehavior = reducedMotion ? "auto" : "smooth";

			// Center the target in the sidebar scroll viewport; if remaining content
			// below is too short to center, clamp cleanly to the bottom.
			if (containerRect.height > 0 && targetRect.height > 0 && typeof container.scrollTo === "function") {
				const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
				const targetCenterInContainer = container.scrollTop + (targetRect.top - containerRect.top) + targetRect.height / 2;
				const desiredScrollTop = targetCenterInContainer - containerRect.height / 2;
				const clampedScrollTop = Math.min(maxScrollTop, Math.max(0, desiredScrollTop));
				container.scrollTo({ top: clampedScrollTop, behavior });
			} else if (typeof target.scrollIntoView === "function") {
				target.scrollIntoView({ block: "center", behavior });
			}
		};

		let frameId: number | null = null;
		let settleTimer: number | null = null;
		if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
			frameId = window.requestAnimationFrame(() => {
				frameId = null;
				scrollTargetIntoView();
			});
		} else {
			scrollTargetIntoView();
		}
		if (expanded && typeof window !== "undefined") {
			// Re-check after Collapsible finishes its 0fr -> 1fr grid animation.
			settleTimer = window.setTimeout(scrollTargetIntoView, 250);
		}
		return () => {
			if (frameId !== null) window.cancelAnimationFrame(frameId);
			if (settleTimer !== null) window.clearTimeout(settleTimer);
		};
	}, [state.isLoading, state.currentSessionId, wsActive.activeWorkspaceId, sidebarListMode, state.filteredSessions, wsState.list]);

	const sortableGroupIds = useMemo(() => groups.filter((group) => group.sortable).map((group) => group.id), [groups]);

	const chooseWorkspaceSort = useCallback((sort: Exclude<WorkspaceSort, "custom">) => {
		setWorkspaceSort(sort);
		setIsCustomSorting(false);
		setSortMenuOpen(false);
		window.localStorage.setItem(WORKSPACE_SORT_STORAGE_KEY, sort);
	}, []);

	const beginCustomSort = useCallback(() => {
		setCustomOrderDraft(sortableGroupIds);
		collapsedGroupsBeforeCustomSort.current = new Set(collapsedGroups);
		setCollapsedGroups(new Set(groups.map((group) => group.id)));
		setDraggingWorkspaceId(null);
		setIsCustomSorting(true);
		setSortMenuOpen(false);
	}, [collapsedGroups, groups, sortableGroupIds]);

	const finishCustomSort = useCallback(() => {
		const nextCustomOrder = customOrder.slice();
		const pinned = new Set(pinnedWorkspaceIds);
		let cursor = 0;
		for (let index = 0; index < nextCustomOrder.length && cursor < customOrderDraft.length; index++) {
			if (!pinned.has(nextCustomOrder[index])) nextCustomOrder[index] = customOrderDraft[cursor++];
		}
		nextCustomOrder.push(...customOrderDraft.slice(cursor));
		setCustomOrder(nextCustomOrder);
		setWorkspaceSort("custom");
		setIsCustomSorting(false);
		setCollapsedGroups(new Set(collapsedGroupsBeforeCustomSort.current ?? []));
		collapsedGroupsBeforeCustomSort.current = null;
		setDraggingWorkspaceId(null);
		window.localStorage.setItem(WORKSPACE_SORT_STORAGE_KEY, "custom");
		window.localStorage.setItem(WORKSPACE_CUSTOM_ORDER_STORAGE_KEY, JSON.stringify(nextCustomOrder));
	}, [customOrder, customOrderDraft, pinnedWorkspaceIds]);

	const cancelCustomSort = useCallback(() => {
		setIsCustomSorting(false);
		setCollapsedGroups(new Set(collapsedGroupsBeforeCustomSort.current ?? []));
		collapsedGroupsBeforeCustomSort.current = null;
		setDraggingWorkspaceId(null);
		setCustomOrderDraft([]);
	}, []);

	const moveCustomWorkspace = useCallback((workspaceId: string, targetIndex: number) => {
		setCustomOrderDraft((current) => {
			const fromIndex = current.indexOf(workspaceId);
			if (fromIndex < 0 || targetIndex < 0 || targetIndex >= current.length || fromIndex === targetIndex) return current;
			const next = [...current];
			next.splice(fromIndex, 1);
			next.splice(targetIndex, 0, workspaceId);
			return next;
		});
	}, []);

	const moveDraggedWorkspaceBefore = useCallback((targetId: string) => {
		if (!draggingWorkspaceId || draggingWorkspaceId === targetId) return;
		setCustomOrderDraft((current) => {
			const fromIndex = current.indexOf(draggingWorkspaceId);
			const targetIndex = current.indexOf(targetId);
			if (fromIndex < 0 || targetIndex < 0) return current;
			const next = [...current];
			next.splice(fromIndex, 1);
			next.splice(targetIndex, 0, draggingWorkspaceId);
			return next;
		});
	}, [draggingWorkspaceId]);

	const togglePinnedWorkspace = useCallback((id: string) => {
		setPinnedWorkspaceIds((current) => {
			const next = current.includes(id) ? current.filter((workspaceId) => workspaceId !== id) : [...current, id];
			try {
				window.localStorage.setItem(PINNED_WORKSPACES_STORAGE_KEY, JSON.stringify(next));
			} catch {
				// Pinning is a local UI preference; keep the in-memory state if storage is unavailable.
			}
			return next;
		});
	}, []);

	const movePinnedWorkspace = useCallback((id: string, offset: number) => {
		setPinnedWorkspaceIds((current) => {
			const from = current.indexOf(id);
			const to = from + offset;
			if (from < 0 || to < 0 || to >= current.length) return current;
			const next = [...current];
			[next[from], next[to]] = [next[to], next[from]];
			try {
				window.localStorage.setItem(PINNED_WORKSPACES_STORAGE_KEY, JSON.stringify(next));
			} catch {
				// Keep the in-memory order if storage is unavailable.
			}
			return next;
		});
	}, []);

	const moveDraggedPinnedWorkspaceBefore = useCallback((targetId: string) => {
		if (!draggingWorkspaceId || draggingWorkspaceId === targetId || workspaceFiltering) return;
		setPinnedWorkspaceIds((current) => {
			const from = current.indexOf(draggingWorkspaceId);
			if (from < 0 || !current.includes(targetId)) return current;
			const next = [...current];
			next.splice(from, 1);
			next.splice(next.indexOf(targetId), 0, draggingWorkspaceId);
			if (next.every((id, index) => id === current[index])) return current;
			try {
				window.localStorage.setItem(PINNED_WORKSPACES_STORAGE_KEY, JSON.stringify(next));
			} catch {
				// Keep the in-memory order if storage is unavailable.
			}
			return next;
		});
	}, [draggingWorkspaceId, workspaceFiltering]);

	// Page navigation at narrow widths: the sidebar is an overlay drawer there,
	// so dismiss it once the destination page is shown.
	const navigateTo = useCallback((page: AppPage) => {
		if (page !== "chat") preview.closePreview();
		appStore.setPage(page);
		if (!isDesktopWindow && typeof window !== "undefined" && window.matchMedia(`(max-width: ${CHAT_ONLY_BP}px)`).matches) {
			appStore.setSidebarCollapsed(true);
		}
	}, [isDesktopWindow, preview.closePreview]);
	const selectSidebarView = useCallback((view: SidebarView) => {
		setSidebarView(view);
		setPreviewView(view);
		if (view === "files") setHasOpenedFiles(true);
		navigateTo("chat");
	}, [navigateTo]);
	const previewSidebarView = useCallback((view: SidebarView) => {
		setPreviewView(view);
		if (view === "files") setHasOpenedFiles(true);
	}, []);
	const openSidebarFile = useCallback((minimumWidth: number) => {
		setSidebarView("files");
		navigateTo("chat");
		return onPreviewFile(minimumWidth);
	}, [navigateTo, onPreviewFile]);

	const togglePinned = useCallback((id: string) => {
		setPinnedSessionIds((current) => {
			const next = new Set(current);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			try {
				window.localStorage.setItem(PINNED_SESSIONS_STORAGE_KEY, JSON.stringify([...next]));
			} catch {
				// Pinning is a local UI preference; keep the in-memory state if storage is unavailable.
			}
			return next;
		});
	}, []);

	// Start a new chat pre-bound to this workspace without auto-opening the
	// right file panel or collapsing the desktop session sidebar.
	const newChatIn = useCallback((workspaceId: string | null) => {
		appStore.setPage("chat");
		sessionsStore.beginNewSessionIn(workspaceId);
		const previewWorkspaceId = workspaceId ?? workspacesStore.workspaces.find((workspace) => workspace.isTemp)?.id ?? null;
		void workspaceStore.setActiveWorkspace(previewWorkspaceId);
		// Only narrow browser layouts render the sidebar as a scrim overlay drawer.
		if (!isDesktopWindow && typeof window !== "undefined" && window.matchMedia(`(max-width: ${CHAT_ONLY_BP}px)`).matches) {
			appStore.setSidebarCollapsed(true);
		}
	}, [isDesktopWindow]);

	// Open a session without auto-opening the right file panel or collapsing
	// the desktop session sidebar at narrow window widths.
	const openSession = useCallback((session: SessionMeta) => {
		appStore.setPage("chat");
		// Only narrow browser layouts render the sidebar as a scrim overlay drawer.
		if (!isDesktopWindow && typeof window !== "undefined" && window.matchMedia(`(max-width: ${CHAT_ONLY_BP}px)`).matches) {
			appStore.setSidebarCollapsed(true);
		}
		void sessionsStore.openSession(session.id);
	}, [isDesktopWindow]);

	const saveName = useCallback(
		(id: string) => {
			const name = editingName.trim();
			if (!name) {
				setEditingId(null);
				return;
			}
			void sessionsStore.renameSession(id, name);
			setEditingId(null);
		},
		[editingName],
	);

	const startSessionRename = useCallback((session: SessionMeta) => {
		setEditingId(session.id);
		setEditingName(session.name);
	}, []);
	const cancelSessionRename = useCallback(() => setEditingId(null), []);

	const generateName = useCallback((session: SessionMeta) => {
		setGeneratingId(session.id);
		void sessionsStore.generateSessionName(session.id).finally(() => setGeneratingId(null));
	}, []);

	const handleArchive = useCallback((session: SessionMeta) => {
		if (session.archived) {
			void sessionsStore.unarchiveSession(session.id);
		} else {
			void sessionsStore.archiveSession(session.id);
		}
	}, []);

	const handleExport = useCallback((session: SessionMeta) => {
		// Hits the backend export endpoint, which streams a `text/markdown`
		// attachment built from the session's merged messages. The browser
		// follows the Content-Disposition header to name the file.
		triggerDownload(`/api/sessions/${encodeURIComponent(session.id)}/export.md`);
	}, []);

	const handleExportShowcase = useCallback((session: SessionMeta) => {
		void (async () => {
			try {
				const result = await exportSessionShowcase(session.id);
				window.alert(t("sessions.exportShowcaseDone", { title: result.title, dir: result.casesDir }));
			} catch (err) {
				window.alert(t("sessions.exportShowcaseFailed", { message: err instanceof Error ? err.message : String(err) }));
			}
		})();
	}, [t]);

	const handleDelete = useCallback((session: SessionMeta) => {
		const confirmed = typeof window === "undefined" ? true : window.confirm(t("sidebar.confirmDeleteSession", { name: session.name }));
		if (!confirmed) return;
		setPinnedSessionIds((current) => {
			if (!current.has(session.id)) return current;
			const next = new Set(current);
			next.delete(session.id);
			try {
				window.localStorage.setItem(PINNED_SESSIONS_STORAGE_KEY, JSON.stringify([...next]));
			} catch {
				// The session is still removed from the in-memory pin list.
			}
			return next;
		});
		void sessionsStore.deleteSession(session.id);
	}, [t]);

	const toggleGroup = useCallback((key: string) => {
		const collapsing = !collapsedGroups.has(key);
		setCollapsedGroups((prev) => {
			const next = new Set(prev);
			if (next.has(key)) next.delete(key);
			else next.add(key);
			return next;
		});
		if (collapsing) {
			setVisibleSessionCounts((current) => {
				if (!(key in current)) return current;
				const next = { ...current };
				delete next[key];
				return next;
			});
		}
	}, [collapsedGroups]);

	const saveWsName = useCallback((id: string) => {
		const name = editingWsName.trim();
		setEditingWsId(null);
		if (!name) return;
		void workspacesStore.rename(id, name);
	}, [editingWsName]);

	const handleDeleteWorkspace = useCallback((group: WsGroup) => {
		const detail = group.sessions.length > 0
			? t("sidebar.deleteWsWithSessions", { count: group.sessions.length })
			: t("sidebar.deleteWsEmpty");
		const confirmed = typeof window === "undefined" ? true : window.confirm(
			t("sidebar.confirmDeleteWorkspace", { name: group.name, detail }),
		);
		if (!confirmed) return;
		if (pinnedWorkspaceIds.includes(group.id)) togglePinnedWorkspace(group.id);
		void (async () => {
			await workspacesStore.remove(group.id);
			await Promise.all([workspacesStore.load(), sessionsStore.refresh()]);
		})();
	}, [pinnedWorkspaceIds, t, togglePinnedWorkspace]);

	const changeSidebarListMode = useCallback((mode: SidebarListMode) => {
		if (mode === "sessions" && isCustomSorting) cancelCustomSort();
		if (mode === "sessions") setHasOpenedFlatSessions(true);
		setSidebarListMode(mode);
		try {
			window.localStorage.setItem(SIDEBAR_LIST_MODE_STORAGE_KEY, mode);
		} catch {
			// View mode is a local UI preference.
		}
	}, [cancelCustomSort, isCustomSorting]);

	const recentVisibleSessions = useMemo(
		() => recentSessions.slice(0, recentVisibleCount),
		[recentSessions, recentVisibleCount],
	);

	// Pass stable actions to the memoized cards so a stream or selection
	// update only re-renders cards whose visible state actually changed.
	const renderSession = (session: SessionMeta, showWorkspaceBadge = false) => {
		const queueIndex = chatLive.chatQueue.findIndex((item) => item.sessionId === session.id);
		const queueItem = queueIndex >= 0 ? chatLive.chatQueue[queueIndex] : undefined;
		const isCurrent = state.currentSessionId === session.id;
		const isCompleted = !isCurrent && chatLive.completedSessions.has(session.id);
		let liveStatus: SessionLiveStatus | undefined;
		if (
			queueItem?.questionPending
			|| (isCurrent && (chatLive.pendingQuestionSessionId === session.id || chatLive.pendingPermissionSessionId === session.id))
			|| (!isCurrent && session.hasPendingQuestion && !isCompleted)
		) {
			liveStatus = "waiting_answer";
		} else if (queueItem?.status === "running") {
			liveStatus = "running";
		} else if (queueItem?.status === "queued") {
			liveStatus = "queued";
		} else if (isCurrent && chatLive.isSending) {
			liveStatus = "running";
		} else if (typeof chatStore.hasPendingBlockedSend === "function" && chatStore.hasPendingBlockedSend(session.id)) {
			liveStatus = "pending_takeover";
		} else if (isCompleted) {
			liveStatus = "completed";
		}
		const isRuntimeActive = Boolean(queueItem) || (isCurrent && chatLive.isSending);
		return (
			<SessionCard
				key={session.id}
				session={session}
				active={isCurrent}
				opening={state.openingSessionId === session.id}
				liveStatus={liveStatus}
				highlightActiveSurface={isRuntimeActive}
				queueIndex={queueIndex >= 0 ? queueIndex + 1 : undefined}
				pinned={pinnedSessionIds.has(session.id)}
				workspaceBadge={showWorkspaceBadge ? sessionWorkspaceBadges.get(session.id) : undefined}
				editing={editingId === session.id}
				editingName={editingId === session.id ? editingName : ""}
				generating={generatingId === session.id}
				onOpen={openSession}
				onStartEdit={startSessionRename}
				onEditChange={setEditingName}
				onEditSave={saveName}
				onEditCancel={cancelSessionRename}
				onGenerate={generateName}
				onArchive={handleArchive}
				onTogglePin={togglePinned}
				onDelete={handleDelete}
				onExport={handleExport}
				onExportShowcase={handleExportShowcase}
		/>
		);
	};

	const renderWorkspaceGroup = (group: WsGroup, isPinned = false, topSpacing = "mt-0.5", showWorkspaceBadges = false) => {
		const isGroupCollapsed = collapsedGroups.has(group.id);
		const customIndex = customOrderDraft.indexOf(group.id);
		const pinnedIndex = pinnedWorkspaceIds.indexOf(group.id);
		const canMoveUp = isPinned ? pinnedIndex > 0 : customIndex > 0;
		const canMoveDown = isPinned
			? pinnedIndex >= 0 && pinnedIndex < pinnedWorkspaceIds.length - 1
			: customIndex >= 0 && customIndex < customOrderDraft.length - 1;
		const visibleCount = visibleSessionCounts[group.id] ?? SESSIONS_PAGE_SIZE;
		return (
			<div key={group.id} className={topSpacing}>
				<GroupHeader
					group={group}
					collapsed={isGroupCollapsed}
					isPinned={isPinned}
					onToggle={() => {
						toggleGroup(group.id);
						// Only the welcome draft follows sidebar expansion. Open conversations use their active workspace for the header and files.
						if (!isGroupCollapsed) return;
						if (page === "chat" && sessionsStore.isWelcomeView && group.section === "projects") {
							sessionsStore.setPreselectedWorkspace(group.id);
						}
					}}
					onNewChat={() => newChatIn(group.id)}
					onTogglePin={() => togglePinnedWorkspace(group.id)}
					editing={editingWsId === group.id}
					editingName={editingWsName}
					onStartEdit={() => { setEditingWsId(group.id); setEditingWsName(group.name); }}
					onEditChange={setEditingWsName}
					onEditSave={() => saveWsName(group.id)}
					onEditCancel={() => setEditingWsId(null)}
					onConfigure={() => {
						const ws = wsState.list.find((item) => item.id === group.id);
						if (ws) setConfiguringWorkspace(ws);
					}}
					onDelete={() => handleDeleteWorkspace(group)}
					reorderMode={isCustomSorting && group.sortable}
					dragging={draggingWorkspaceId === group.id}
					canMoveUp={canMoveUp}
					canMoveDown={canMoveDown}
					onDragStart={() => setDraggingWorkspaceId(group.id)}
					onDragOver={() => isPinned
						? moveDraggedPinnedWorkspaceBefore(group.id)
						: moveDraggedWorkspaceBefore(group.id)}
					onDragEnd={() => setDraggingWorkspaceId(null)}
					onMoveUp={() => isPinned
						? movePinnedWorkspace(group.id, -1)
						: moveCustomWorkspace(group.id, customIndex - 1)}
					onMoveDown={() => isPinned
						? movePinnedWorkspace(group.id, 1)
						: moveCustomWorkspace(group.id, customIndex + 1)}
				/>
				<Collapsible open={!isGroupCollapsed} duration="ui">
					{group.sessions.slice(0, visibleCount).map((session) => renderSession(session, showWorkspaceBadges))}
					{group.section === "projects" && group.sessions.length > visibleCount ? (
						<button
							type="button"
							className="pl-1.5 pr-3.5 py-1 text-left text-xs text-[var(--inno-text-subtle)] transition-colors hover:text-[var(--inno-text)]"
							onClick={() => setVisibleSessionCounts((current) => ({
								...current,
								[group.id]: Math.min(group.sessions.length, visibleCount + SESSIONS_PAGE_SIZE),
							}))}
						>
							{t("sidebar.showMore")}
						</button>
					) : null}
				</Collapsible>
			</div>
		);
	};

	const viewModeToggleLabel = t(sidebarListMode === "workspaces" ? "sidebar.switchToSessions" : "sidebar.switchToWorkspaces");
	const viewModeToggleControl = (
		<IconButton
			size="xs"
			aria-label={viewModeToggleLabel}
			title={viewModeToggleLabel}
			onClick={() => changeSidebarListMode(sidebarListMode === "workspaces" ? "sessions" : "workspaces")}
		>
			{sidebarListMode === "workspaces" ? <FolderClosed size={14} /> : <MessageSquare size={14} />}
		</IconButton>
	);

	const workspaceSortControl = isCustomSorting ? (
		<div className="flex shrink-0 items-center gap-0.5">
			<Button variant="ghost" size="xs" className="inno-sidebar-meta" onClick={cancelCustomSort}>
				{t("common.cancel")}
			</Button>
			<Button variant="primary" size="xs" className="inno-sidebar-meta" onClick={finishCustomSort}>
				{t("common.done")}
			</Button>
		</div>
	) : (
		<DropdownMenu open={sortMenuOpen} onOpenChange={setSortMenuOpen}>
			<DropdownMenuTrigger asChild>
				<IconButton size="xs" aria-label={t("sidebar.sortWorkspaces")} title={t("sidebar.sortWorkspaces")}>
					<ArrowUpDown size={13} />
				</IconButton>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" side="bottom" sideOffset={4} aria-label={t("sidebar.sortWorkspaces")} className="inno-workspace-sort-menu">
				<DropdownMenuRadioGroup
					value={workspaceSort}
					onValueChange={(value) => {
						if (value === "custom") beginCustomSort();
						else chooseWorkspaceSort(value as Exclude<WorkspaceSort, "custom">);
					}}
				>
					{([
						["recent", t("sidebar.sortRecent")],
						["oldest", t("sidebar.sortOldest")],
						["nameAsc", t("sidebar.sortNameAsc")],
						["nameDesc", t("sidebar.sortNameDesc")],
					] as const).map(([sort, label]) => (
						<DropdownMenuOptionItem key={sort} value={sort} label={label} className="inno-workspace-sort-option" />
					))}
					<DropdownMenuSeparator />
					<DropdownMenuOptionItem
						value="custom"
						label={t("sidebar.sortCustom")}
						className="inno-workspace-sort-option"
						disabled={workspaceFiltering}
						title={workspaceFiltering ? t("sidebar.sortCustomClearFilter") : undefined}
					/>
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);

	const projectCreateControl = (
		<Popover
			open={projectCreateOpen}
			onOpenChange={(open) => {
				setProjectCreateOpen(open);
				if (open) setProjectCreateError("");
			}}
		>
			<PopoverTrigger asChild title={t("sidebar.newProject")}>
				<IconButton size="xs" aria-label={t("sidebar.newProject")} disabled={isCustomSorting}>
					<Plus size={13} />
				</IconButton>
			</PopoverTrigger>
			<PopoverContent align="end" side="bottom" sideOffset={4} className="inno-sidebar-project-create-popover">
				<form
					className="inno-workspace-create-form"
					onSubmit={(event) => {
						event.preventDefault();
						const name = projectName.trim();
						if (!name || projectCreating) return;
						setProjectCreating(true);
						setProjectCreateError("");
						void workspacesStore.create({ name, isTemp: false }).then(() => {
							setProjectName("");
							setProjectCreateOpen(false);
						}).catch((error: unknown) => {
							setProjectCreateError(error instanceof Error ? error.message : t("sidebar.createProjectFailed"));
						}).finally(() => setProjectCreating(false));
					}}
				>
					<div className="inno-workspace-menu-heading">{t("sidebar.newProject")}</div>
					<div className="inno-workspace-create-row">
						<Input
							size="sm"
							autoFocus
							value={projectName}
							placeholder={t("sidebar.newProjectPlaceholder")}
							aria-label={t("sidebar.newProjectPlaceholder")}
							className="inno-workspace-search-input"
							onChange={(event) => setProjectName(event.target.value)}
						/>
						<button
							type="submit"
							className="inno-workspace-create-submit"
							disabled={!projectName.trim() || projectCreating}
							aria-label={t("sidebar.newProject")}
						>
							{projectCreating ? <Spinner size={14} /> : <Check size={14} />}
						</button>
					</div>
					{projectCreateError ? <div className="inno-sidebar-project-create-error" role="alert">{projectCreateError}</div> : null}
					<button
						type="button"
						className="inno-workspace-menu-back"
						onClick={() => {
							setProjectCreateOpen(false);
							setProjectName("");
							setProjectCreateError("");
						}}
					>
						<span>{t("common.cancel")}</span>
					</button>
				</form>
			</PopoverContent>
		</Popover>
	);

	const projectGroups = groups.filter((group) => group.section === "projects");
	const compactNewChatSectionSpacing = isDesktopWindow;
	const projectSection = (
			<section aria-label={t("sidebar.projects")}>
			<div className="flex h-8 min-h-8 items-center justify-between pl-1.5 pr-3.5 text-sm font-medium text-[var(--inno-text-muted)]">
				<button
					type="button"
					className="flex min-w-0 items-center gap-1.5 text-left text-sm font-medium text-[var(--inno-text-muted)] transition-colors hover:text-[var(--inno-text)]"
					aria-expanded={!projectSectionCollapsed}
					onClick={() => setProjectSectionCollapsed((value) => !value)}
				>
					<span className="text-sm">{t("sidebar.projects")}</span>
					<motion.span
						className="inline-flex shrink-0"
						animate={{ rotate: projectSectionCollapsed ? -90 : 0 }}
						transition={uiTransition}
					>
						<ChevronDown size={14} aria-hidden="true" />
					</motion.span>
				</button>
				<div className="flex shrink-0 items-center gap-0.5">
					{projectCreateControl}
					{workspaceSortControl}
				</div>
			</div>
			<Collapsible open={!projectSectionCollapsed} duration="modal">
				<div className="mt-0.5 flex flex-col">
					{projectGroups.map((group) => renderWorkspaceGroup(group, false, "mt-0"))}
				</div>
			</Collapsible>
		</section>
	);

	/* The desktop window chrome owns both Electron toggle states; the browser
	   keeps its existing header control while the rail is expanded. */

	if (collapsed && !isDesktopWindow) {
		return (
			<aside id="session-sidebar" className="relative h-full w-0 overflow-visible" />
		);
	}

	/* ── Simple Mode sidebar (P7): minimal recent list + explicit mode switch ── */


	/* ── Expanded sidebar ── */

	const sidebarContent = (
		<>
			{/* Header */}
			<div className={`inno-sidebar-header px-3 pt-2.5 ${compactNewChatSectionSpacing ? "pb-1" : "pb-2.5"}`}>
				<div className="flex items-center justify-between gap-2">
					<div className="flex items-center gap-2 min-w-0">
						{!isDesktopWindow ? (
							<div className="flex h-7 w-7 shrink-0 select-none items-center justify-center rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface)] text-[10px] font-semibold text-[var(--inno-text)] shadow-sm">
								IA
							</div>
						) : null}
						<div className="min-w-0">
							<h1 className="truncate text-base font-semibold tracking-tight text-[var(--inno-text)]">
								Inno Agent
							</h1>
						</div>
					</div>
					<div className="flex items-center gap-1">
						<IconButton
							size="xs"
							title={t("globalSearch.open")}
							aria-label={t("globalSearch.open")}
							onClick={onOpenSearch}
						>
							<Search size={14} />
						</IconButton>
						{viewModeToggleControl}
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<IconButton size="xs" title={t("sidebar.actions")} aria-label={t("sidebar.actions")}>
									<MoreHorizontal size={14} aria-hidden="true" />
								</IconButton>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end">
								<DropdownMenuActionItem
									icon={<RefreshCw size={14} />}
									label={t("common.refresh")}
									onSelect={() => void sessionsStore.load()}
								/>
								<DropdownMenuActionItem
									icon={hasExpandedConversations ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
									label={t(hasExpandedConversations ? "sidebar.collapseAllConversations" : "sidebar.expandAllConversations")}
									disabled={sidebarListMode !== "workspaces" || isCustomSorting}
									onSelect={toggleAllConversations}
								/>
							</DropdownMenuContent>
						</DropdownMenu>
						{!isDesktopWindow ? (
							<IconButton
								size="xs"
								title={t("sidebar.collapse")}
								aria-label={t("sidebar.collapse")}
								onClick={() => appStore.setSidebarCollapsed(true)}
							>
								<PanelLeftClose size={14} />
							</IconButton>
						) : null}
					</div>
				</div>
			</div>

			{/* New chat stays in the Chat panel; desktop destinations live in the icon rail. */}
			<nav className={`space-y-0.5 px-2 ${compactNewChatSectionSpacing ? "pt-1 pb-1" : "py-1.5"}`}>
				<NavItem
					icon={<SquarePen size={16} />}
					label={t("nav.newChat")}
					// New chat is an action, not a persistent destination. The chat
					// page remains the active destination for real sessions below.
					active={false}
					onClick={startNewChat}
				/>
				{!isDesktopWindow ? <>
					<div className="px-3.5 pb-1 pt-3 text-[11px] text-[var(--inno-text-subtle)]">{t("nav.workbench")}</div>
					<NavItem icon={<BookOpen size={16} />} label={t("nav.notebook")} active={page === "notebook"} onClick={() => navigateTo("notebook")} />
					<NavItem icon={<Puzzle size={16} />} label={t("nav.skills")} active={page === "skills"} onClick={() => navigateTo("skills")} />
					<NavItem icon={<UserRound size={16} />} label={t("nav.learner")} active={page === "learner"} onClick={() => navigateTo("learner")} />
					<NavItem icon={<CalendarClock size={16} />} label={t("nav.jobs")} active={page === "jobs"} onClick={() => navigateTo("jobs")} />
				</> : null}
			</nav>

			{/* Session list */}
			<div className="relative flex-1 min-h-0">
				{sessionListScrolled ? (
					<div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 z-20 h-px bg-[var(--inno-border)]" />
				) : null}
				<div
					ref={sessionListScrollRef}
					className="h-full overflow-y-auto pl-[5px] pr-1 pb-[var(--inno-scroll-bottom-fade-size)] sidebar-scroll inno-scroll-bottom-fade"
					onScroll={(event) => setSessionListScrolled(event.currentTarget.scrollTop > 0)}
				>
				{state.isLoading ? (
					<div className="flex items-center justify-center py-8">
						<Spinner size={16} className="text-[var(--inno-border-strong)]" />
					</div>
				) : (
					<>
						<div data-sidebar-list-view="workspaces" hidden={sidebarListMode !== "workspaces"}>
							{([
								pinnedGroups.length > 0 ? (
									<section key="pinned" aria-label={t("sidebar.pinnedProjects")}>
										<div className="flex h-8 min-h-8 items-center justify-between pl-1.5 pr-3.5 text-sm font-medium text-[var(--inno-text-muted)]">
											<button
												type="button"
												className="flex min-w-0 items-center gap-1.5 text-left text-sm font-medium text-[var(--inno-text-muted)] transition-colors hover:text-[var(--inno-text)]"
												aria-expanded={!pinnedSectionCollapsed}
												onClick={() => setPinnedSectionCollapsed((value) => !value)}
											>
												<span className="text-sm">{t("sidebar.pinnedProjects")}</span>
												<motion.span
													className="inline-flex shrink-0"
													animate={{ rotate: pinnedSectionCollapsed ? -90 : 0 }}
													transition={uiTransition}
												>
													<ChevronDown size={14} aria-hidden="true" />
												</motion.span>
											</button>
										</div>
										<Collapsible open={!pinnedSectionCollapsed} duration="modal">
											<div className="mt-0.5 flex flex-col">
												{pinnedGroups.map((group) => renderWorkspaceGroup(group, true, "mt-0"))}
											</div>
										</Collapsible>
									</section>
								) : null,
								<Fragment key="projects">{projectSection}</Fragment>,
								<section key="recent" aria-label={t("sidebar.recent")}>
									<div className="flex h-8 min-h-8 items-center justify-between pl-1.5 pr-3.5 text-sm font-medium text-[var(--inno-text-muted)]">
										{recentSessions.length > 0 ? (
											<button
												type="button"
												className="flex min-w-0 items-center gap-1.5 text-left text-sm font-medium text-[var(--inno-text-muted)] transition-colors hover:text-[var(--inno-text)]"
												aria-expanded={!recentSectionCollapsed}
												onClick={() => {
													setRecentSectionCollapsed((currentCollapsed) => {
														const nextCollapsed = !currentCollapsed;
														if (nextCollapsed) setRecentVisibleCount(SESSIONS_PAGE_SIZE);
														return nextCollapsed;
													});
												}}
											>
												<span className="text-sm">{t("sidebar.recent")}</span>
												<motion.span
													className="inline-flex shrink-0"
													animate={{ rotate: recentSectionCollapsed ? -90 : 0 }}
													transition={uiTransition}
												>
													<ChevronDown size={14} aria-hidden="true" />
												</motion.span>
											</button>
										) : <span>{t("sidebar.recent")}</span>}
										<IconButton
											size="xs"
											title={t("sidebar.newTemporaryChat")}
											aria-label={t("sidebar.newTemporaryChat")}
											onClick={() => newChatIn(null)}
										>
											<Plus size={13} aria-hidden="true" />
										</IconButton>
									</div>
									<Collapsible open={!recentSectionCollapsed} duration="modal">
										<div className="mt-0.5">{recentVisibleSessions.map((session) => renderSession(session))}</div>
										{recentSessions.length > recentVisibleCount ? (
											<button
												type="button"
												className="mb-1 pl-1.5 pr-3.5 py-1 text-left text-xs text-[var(--inno-text-subtle)] transition-colors hover:text-[var(--inno-text)]"
												onClick={() => setRecentVisibleCount((count) => Math.min(recentSessions.length, count + SESSIONS_PAGE_SIZE))}
											>
												{t("sidebar.showMore")}
											</button>
										) : null}
									</Collapsible>
								</section>,
								groups.some((group) => group.section === "channels") ? (
									<section key="channels" aria-label={t("sidebar.channels")}>
										<div className="flex h-8 min-h-8 items-center justify-between pl-1.5 pr-3.5 text-sm font-medium text-[var(--inno-text-muted)]">
											<span className="text-sm">{t("sidebar.channels")}</span>
										</div>
										<div className="mt-0.5">
											{groups.filter((group) => group.section === "channels").map((group) => renderWorkspaceGroup(group, false, "mt-0"))}
										</div>
									</section>
								) : null,
								groups.some((group) => group.section === "archived") ? (
									<Fragment key="archived">
										{groups.filter((group) => group.section === "archived").map((group) => renderWorkspaceGroup(group, false, "mt-0"))}
									</Fragment>
								) : null,
							] as ReactNode[])
								.filter(Boolean)
								.map((section, index) => (
									<Fragment key={index}>
										{index > 0 ? (
											<div
												aria-hidden="true"
												className="mx-[11px] my-1.5 h-px bg-[var(--inno-border)]"
											/>
										) : null}
										{section}
									</Fragment>
								))}
							{allWorkspaceGroups.length === 0 && recentSessions.length === 0 ? (
								<div className="inno-sidebar-text px-2 py-8 text-center text-[var(--inno-text-subtle)]">
									{workspaceFiltering ? t("sidebar.noMatch") : t("sidebar.noSessions")}
								</div>
							) : null}
						</div>
						{hasOpenedFlatSessions ? (
							<div data-sidebar-list-view="sessions" hidden={sidebarListMode !== "sessions"}>
								{flatSessions.length === 0 && !groups.some((group) => group.section === "archived") ? (
									<div className="inno-sidebar-text px-2 py-8 text-center text-[var(--inno-text-subtle)]">
										{state.searchQuery || state.channelFilter ? t("sidebar.noMatch") : t("sidebar.noSessions")}
									</div>
								) : (
									<>
										<div className="mt-0.5 flex flex-col">
											{flatSessions.map((session) => renderSession(session, true))}
										</div>
										{groups.filter((group) => group.section === "archived").map((group) => renderWorkspaceGroup(group, false, "mt-2", true))}
									</>
								)}
							</div>
						) : null}
					</>
				)}
				</div>
			</div>

			{/* Footer: user menu (theme / language / settings) */}
			{!isDesktopWindow ? (
				<div className="border-t border-[var(--inno-border)] p-2">
					<SidebarUserMenu />
				</div>
			) : null}

			{configuringWorkspace ? (
				<WorkspaceConfigurationDialog
					workspace={configuringWorkspace}
					workspaces={wsState.list}
					onClose={() => setConfiguringWorkspace(null)}
					onSaved={() => setConfiguringWorkspace(null)}
				/>
			) : null}
		</>
	);

	if (isDesktopWindow) {
		const desktopRail = (
			<div className="inno-desktop-sidebar-rail">
				<nav ref={desktopRailRef} className="inno-desktop-sidebar-rail-nav" aria-label={t("nav.primary")}>
					<div
						className="inno-desktop-sidebar-segment"
						onPointerEnter={preview.openPreview}
						onPointerLeave={schedulePreviewPointerClose}
						onFocusCapture={preview.openPreview}
						onBlurCapture={preview.scheduleClose}
					>
						<SegmentedControl<SidebarView>
							variant="rail"
							orientation="vertical"
							collapsed={!railExpanded}
							value={visibleSidebarView}
							ariaLabel={t("nav.sidebarViews")}
							onValueChange={selectSidebarView}
							onValuePreview={sidebarPreviewEnabled ? previewSidebarView : undefined}
							items={[
								{ value: "messages", label: <MessageSquare size={18} />, ariaLabel: t("nav.chat") },
								{ value: "files", label: <FolderClosed size={18} />, ariaLabel: t("nav.files") },
							]}
						/>
					</div>
					{([
						["notebook", t("nav.notebook"), <BookOpen size={17} />],
						["skills", t("nav.skills"), <Puzzle size={17} />],
						["learner", t("nav.learner"), <UserRound size={17} />],
						["jobs", t("nav.jobs"), <CalendarClock size={17} />],
					] as const).map(([destination, label, icon]) => (
						<Tooltip key={destination} label={label} side="right" sideOffset={8}>
							<button
								type="button"
								className="inno-desktop-sidebar-rail-button"
								aria-label={label}
								aria-current={page === destination ? "page" : undefined}
								onPointerEnter={schedulePreviewPointerClose}
								onFocus={preview.scheduleClose}
								onClick={() => navigateTo(destination)}
							>
								{icon}
							</button>
						</Tooltip>
					))}
				</nav>
				<div className="inno-desktop-sidebar-rail-account">
					<SidebarUserMenu compact />
				</div>
			</div>
		);
		const sidebarPreview = (
			<DesktopSidebarPreview
				panelRef={desktopPanelRef}
				label={t(visibleSidebarView === "files" ? "nav.files" : "nav.chat")}
				isPreview={desktopPanelPreview}
				isImmediateDismiss={isImmediateSidebarDismiss}
				isCollapsing={isCollapsing}
				isCollapseSettled={suppressSidebarFade && collapsed && page === "chat" && !isCollapsing && !preview.previewOpen}
				visible={desktopPanelVisible}
				onCollapseTransitionEnd={handleCollapseTransitionEnd}
				onPointerEnter={preview.cancelClose}
				onPointerLeave={schedulePreviewPointerClose}
				onFocusLeave={preview.scheduleClose}
				resizeHandle={desktopPanelVisible && !isCollapsing ? (
					<ResizeHandle
						value={layout.sidebarWidth}
						min={DESKTOP_SIDEBAR_MIN_WIDTH}
						max={maximumSidebarWidth}
						onValueChange={resizeSidebar}
						onResizeStart={startSidebarResize}
						onResizeEnd={finishSidebarResize}
						aria-label={t("sidebar.resize")}
						aria-controls="session-sidebar-panel"
					/>
				) : null}
			>
				<div className="inno-sidebar-view" hidden={visibleSidebarView !== "messages"}>
					{sidebarContent}
				</div>
				{hasOpenedFiles ? (
					<div className="inno-sidebar-view" hidden={visibleSidebarView !== "files"}>
						<Suspense fallback={<div className="flex h-full items-center justify-center"><Spinner size={18} /></div>}>
							<SidebarWorkspaceBrowser variant="sidebar" dndManager={dndManager} onPreviewFile={openSidebarFile} />
						</Suspense>
					</div>
				) : null}
			</DesktopSidebarPreview>
		);

		return (
			<>
				<aside
					id="session-sidebar"
					className={`inno-desktop-sidebar${collapsed ? " is-collapsed" : " is-expanded"}`}
						onPointerLeave={schedulePreviewPointerClose}
					onKeyDown={(event) => preview.handleKeyDown(event.nativeEvent)}
				>
					{desktopRail}
					{sidebarPreview}
				</aside>
				{chatContent ? (
					<div
						className={`inno-desktop-chat-shell inno-desktop-panel-surface ${collapsed ? "is-collapsed" : "is-expanded"}`}
						onTransitionEnd={(event) => {
							if (event.target === event.currentTarget && event.propertyName === "grid-template-columns") {
								handleCollapseTransitionEnd("chatTrack");
							}
						}}
					>
						<section
							id="session-sidebar-history"
							className="inno-desktop-chat-history"
							aria-label={t("nav.chat")}
							aria-hidden="true"
							inert
						/>
						<DesktopWorkbench mode={layout.workspaceMode} workspaceWidth={layout.workspaceWidth} conversationActive={wsActive.activeSurface === "conversation" && Boolean(state.currentSessionId) && !state.isWelcome} chatContent={chatContent} workspaceContent={workspaceContent} />
					</div>
				) : null}
			</>
		);
	}

	return (
		<aside id="session-sidebar" className="inno-sidebar-scope flex h-full min-h-0 flex-col overflow-hidden border-r border-[var(--inno-border)] bg-[var(--inno-sidebar-bg)]">
			{sidebarContent}
		</aside>
	);
}
