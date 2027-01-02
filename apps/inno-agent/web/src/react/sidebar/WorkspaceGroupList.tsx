import { Fragment, type ReactNode, type RefObject } from "react";
import { DragDropProvider, type DragEndEvent } from "@dnd-kit/react";
import { useSortable } from "@dnd-kit/react/sortable";
import { motion } from "motion/react";
import { SidebarIcon } from "./SidebarIcon.js";
import { useTranslation } from "react-i18next";
import type { SessionMeta } from "../../api/sessions.js";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import type { AppPage } from "../../stores/app-store.js";
import { useSessionsStore } from "../../stores/sessions-store.js";
import {
	Button,
	Collapsible,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuOptionItem,
	DropdownMenuRadioGroup,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
	IconButton,
	Spinner,
	useUITransition,
} from "../ui/index.js";
import { panelDragSensors } from "../ui/PanelDrag.js";
import { ProjectCreatePopover } from "./SidebarDialogs.js";
import { GroupHeader } from "./SidebarItems.js";
import { VirtualFlatSessionList } from "./VirtualFlatSessionList.js";
import { SESSIONS_PAGE_SIZE, type SidebarListMode, type SidebarRowMode, type WorkspaceSort, type WsGroup } from "./sidebar-prefs.js";

function SortableWorkspaceGroup({ id, index, disabled, className, children }: {
	id: string;
	index: number;
	disabled: boolean;
	className: string;
	children: (handleRef?: (element: Element | null) => void) => ReactNode;
}) {
	const { ref, handleRef } = useSortable({ id, index, disabled });
	return <div ref={ref} className={className}>{children(disabled ? undefined : handleRef)}</div>;
}

export interface WorkspaceGroupListProps {
	page: AppPage;
	isLoading: boolean;
	sidebarListMode: SidebarListMode;
	rowMode: SidebarRowMode;
	hasOpenedFlatSessions: boolean;
	sidebarDndVisible: boolean;
	workspaceFiltering: boolean;
	workspaces: WorkspaceMeta[];
	pinnedGroups: WsGroup[];
	groups: WsGroup[];
	allWorkspaceGroups: WsGroup[];
	recentSessions: SessionMeta[];
	recentVisibleCount: number;
	flatSessions: SessionMeta[];
	flatCollapsed: boolean;
	onToggleFlat: () => void;
	flatSortByName: boolean;
	onFlatSortChange: (byName: boolean) => void;
	scrollContainerRef: RefObject<HTMLDivElement | null>;
	collapsedGroups: Set<string>;
	visibleSessionCounts: Record<string, number>;
	pinnedSectionCollapsed: boolean;
	projectSectionCollapsed: boolean;
	recentSectionCollapsed: boolean;
	workspaceSort: WorkspaceSort;
	sortMenuOpen: boolean;
	isCustomSorting: boolean;
	isDraggingPinned: boolean;
	customOrderDraft: string[];
	pinnedWorkspaceIds: string[];
	renderSession: (session: SessionMeta, showWorkspaceBadge?: boolean) => ReactNode;
	onToggleGroup: (groupId: string) => void;
	onNewChatIn: (workspaceId: string | null) => void;
	onTogglePinnedWorkspace: (workspaceId: string) => void;
	onRenameWorkspace: (group: WsGroup) => void;
	onConfigureWorkspace: (workspace: WorkspaceMeta) => void;
	onDeleteWorkspace: (group: WsGroup) => void;
	onMovePinnedWorkspace: (id: string, targetId: string | undefined) => void;
	onMoveCustomWorkspace: (workspaceId: string, targetIndex: number) => void;
	onBeginPinnedWorkspaceDrag: () => void;
	onFinishWorkspaceGroupDrag: (event: DragEndEvent, visibleGroups: WsGroup[], pinned: boolean) => void;
	onShowMoreGroupSessions: (groupId: string, nextCount: number) => void;
	onTogglePinnedSection: () => void;
	onToggleProjectSection: () => void;
	onToggleRecentSection: () => void;
	onShowMoreRecent: () => void;
	onSortMenuOpenChange: (open: boolean) => void;
	onChooseWorkspaceSort: (sort: Exclude<WorkspaceSort, "custom">) => void;
	onBeginCustomSort: () => void;
	onFinishCustomSort: () => void;
	onCancelCustomSort: () => void;
}

// Collapsible owns the exit animation and unmount timing. Resolve row status
// inside it so closed groups don't build cards on every queue or draft update.
function GroupSessionRows({ sessions, visibleCount, showWorkspaceBadges, renderSession }: {
	sessions: SessionMeta[];
	visibleCount: number;
	showWorkspaceBadges: boolean;
	renderSession: WorkspaceGroupListProps["renderSession"];
}) {
	return sessions.slice(0, visibleCount).map((session) => renderSession(session, showWorkspaceBadges));
}

/**
 * Renders the sidebar's scrollable workspace-grouped view (pinned, projects,
 * recent, channels, archived) and flat sessions view with drag-and-drop sorting.
 */
export function WorkspaceGroupList(props: WorkspaceGroupListProps) {
	const { t } = useTranslation();
	const uiTransition = useUITransition();
	const {
		page,
		isLoading,
		sidebarListMode,
		hasOpenedFlatSessions,
		sidebarDndVisible,
		workspaceFiltering,
		workspaces,
		pinnedGroups,
		groups,
		allWorkspaceGroups,
		recentSessions,
		recentVisibleCount,
		flatSessions,
		flatCollapsed,
		onToggleFlat,
		flatSortByName,
		onFlatSortChange,
		scrollContainerRef,
		collapsedGroups,
		visibleSessionCounts,
		pinnedSectionCollapsed,
		projectSectionCollapsed,
		recentSectionCollapsed,
		workspaceSort,
		sortMenuOpen,
		isCustomSorting,
		isDraggingPinned,
		customOrderDraft,
		pinnedWorkspaceIds,
		renderSession,
		onToggleGroup,
		onNewChatIn,
		onTogglePinnedWorkspace,
		onRenameWorkspace,
		onConfigureWorkspace,
		onDeleteWorkspace,
		onMovePinnedWorkspace,
		onMoveCustomWorkspace,
		onBeginPinnedWorkspaceDrag,
		onFinishWorkspaceGroupDrag,
		onShowMoreGroupSessions,
		onTogglePinnedSection,
		onToggleProjectSection,
		onToggleRecentSection,
		onShowMoreRecent,
		onSortMenuOpenChange,
		onChooseWorkspaceSort,
		onBeginCustomSort,
		onFinishCustomSort,
		onCancelCustomSort,
	} = props;

	if (isLoading) {
		return (
			<div className="flex items-center justify-center py-8">
				<Spinner size={16} className="text-[var(--inno-border-strong)]" />
			</div>
		);
	}

	const renderWorkspaceGroup = (group: WsGroup, isPinned = false, topSpacing = "mt-0.5", showWorkspaceBadges = false, sortIndex?: number) => {
		const isGroupCollapsed = collapsedGroups.has(group.id);
		const customIndex = customOrderDraft.indexOf(group.id);
		const pinnedIndex = pinnedWorkspaceIds.indexOf(group.id);
		const canMoveUp = isPinned ? pinnedIndex > 0 : customIndex > 0;
		const canMoveDown = isPinned
			? pinnedIndex >= 0 && pinnedIndex < pinnedWorkspaceIds.length - 1
			: customIndex >= 0 && customIndex < customOrderDraft.length - 1;
		const visibleCount = visibleSessionCounts[group.id] ?? SESSIONS_PAGE_SIZE;
		const content = (handleRef?: (element: Element | null) => void) => (
			<>
				<GroupHeader
					group={group}
					collapsed={isGroupCollapsed}
					isPinned={isPinned}
					onToggle={() => {
						onToggleGroup(group.id);
						if (!isGroupCollapsed) return;
						const sessions = useSessionsStore.getState();
						if (page === "chat" && sessions.isWelcomeView() && group.section === "projects") {
							sessions.setPreselectedWorkspace(group.id);
						}
					}}
					onNewChat={() => onNewChatIn(group.id)}
					onTogglePin={() => onTogglePinnedWorkspace(group.id)}
					onRename={() => onRenameWorkspace(group)}
					onConfigure={() => {
						const ws = workspaces.find((item) => item.id === group.id);
						if (ws) onConfigureWorkspace(ws);
					}}
					onDelete={() => onDeleteWorkspace(group)}
					reorderMode={isCustomSorting && group.sortable}
					isDraggingPinned={isPinned && isDraggingPinned}
					dragHandleRef={handleRef}
					canMoveUp={canMoveUp}
					canMoveDown={canMoveDown}
					onMoveUp={() => isPinned
						? onMovePinnedWorkspace(group.id, pinnedWorkspaceIds[pinnedIndex - 1])
						: onMoveCustomWorkspace(group.id, customIndex - 1)}
					onMoveDown={() => isPinned
						? onMovePinnedWorkspace(group.id, pinnedWorkspaceIds[pinnedIndex + 1])
						: onMoveCustomWorkspace(group.id, customIndex + 1)}
				/>
				<Collapsible open={!isGroupCollapsed} duration="ui">
					<div className="inno-sidebar-group-sessions relative mt-0.5">
						<GroupSessionRows sessions={group.sessions} visibleCount={visibleCount} showWorkspaceBadges={showWorkspaceBadges} renderSession={renderSession} />
					</div>
					{group.sessions.length > SESSIONS_PAGE_SIZE ? (
						<Button
							variant="ghost"
							size="xs"
							className="inno-sidebar-more ml-0 gap-2.5 pl-[calc(var(--session-guide)-6px)] pr-2 text-xs font-normal leading-[18px] text-inno-text-subtle enabled:hover:text-inno-text [html[data-ui-scale=compact]_&]:leading-[16px] [[data-sidebar-list-view=workspaces]_&]:mb-1.5 [[data-sidebar-list-view=sessions]_&]:gap-1.5 [[data-sidebar-list-view=sessions]_&]:pl-0 aria-[expanded=true]:[&_svg]:rotate-180"
							aria-expanded={visibleCount >= group.sessions.length}
							onClick={() => onShowMoreGroupSessions(group.id, visibleCount >= group.sessions.length ? SESSIONS_PAGE_SIZE : group.sessions.length)}
						>
							<SidebarIcon name="arrow" size={12} />
							{visibleCount >= group.sessions.length ? t("sidebar.showLess") : t("sidebar.expandRemaining", { count: group.sessions.length - visibleCount })}
						</Button>
					) : null}
				</Collapsible>
			</>
		);
		if (sortIndex === undefined) return <div key={group.id} className={topSpacing}>{content()}</div>;
		return (
			<SortableWorkspaceGroup
				key={group.id}
				id={group.id}
				index={sortIndex}
				className={topSpacing}
				disabled={workspaceFiltering || !(isPinned || (isCustomSorting && group.sortable))}
			>
				{content}
			</SortableWorkspaceGroup>
		);
	};

	const workspaceSortControl = isCustomSorting ? (
		<div className="flex shrink-0 items-center gap-0.5">
			<Button variant="ghost" size="xs" shape="pill" className="inno-sidebar-sort-action text-xs font-medium leading-[16px]" onClick={onCancelCustomSort}>
				{t("common.cancel")}
			</Button>
			<Button variant="primary" size="xs" shape="pill" className="inno-sidebar-sort-action text-xs font-medium leading-[16px]" onClick={onFinishCustomSort}>
				{t("common.done")}
			</Button>
		</div>
	) : (
		<DropdownMenu open={sortMenuOpen} onOpenChange={onSortMenuOpenChange}>
			<DropdownMenuTrigger asChild>
				<IconButton size="xs" aria-label={t("sidebar.sortWorkspaces")} title={t("sidebar.sortWorkspaces")}>
					<SidebarIcon name="sort" />
				</IconButton>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" side="bottom" sideOffset={4} aria-label={t("sidebar.sortWorkspaces")} className="inno-workspace-sort-menu min-w-[180px]">
				<DropdownMenuRadioGroup
					value={workspaceSort}
					onValueChange={(value) => {
						if (value === "custom") onBeginCustomSort();
						else onChooseWorkspaceSort(value as Exclude<WorkspaceSort, "custom">);
					}}
				>
					{([
						["recent", t("sidebar.sortRecent")],
						["oldest", t("sidebar.sortOldest")],
						["nameAsc", t("sidebar.sortNameAsc")],
						["nameDesc", t("sidebar.sortNameDesc")],
					] as const).map(([sort, label]) => (
						<DropdownMenuOptionItem key={sort} value={sort} label={label} className="inno-workspace-sort-option min-h-8" />
					))}
					<DropdownMenuSeparator />
					<DropdownMenuOptionItem
						value="custom"
						label={t("sidebar.sortCustom")}
						className="inno-workspace-sort-option min-h-8"
						disabled={workspaceFiltering}
						title={workspaceFiltering ? t("sidebar.sortCustomClearFilter") : undefined}
					/>
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);

	const showWorkspaces = sidebarListMode === "workspaces";
	const projectGroups = showWorkspaces ? groups.filter((group) => group.section === "projects") : [];
	const projectGroupsSortable = sidebarDndVisible && isCustomSorting && !workspaceFiltering && projectGroups.length > 1;
	const pinnedGroupsSortable = sidebarDndVisible && !workspaceFiltering && pinnedGroups.length > 1;

	const projectSection = (
		<section aria-label={t("sidebar.projects")}>
			<div className="inno-sidebar-section-header flex h-7 min-h-7 items-center justify-between pl-2 pr-0 text-xs font-medium text-[var(--inno-text-subtle)] [&_.text-xs]:font-medium [&_.text-xs]:leading-[18px] [html[data-ui-scale=compact]_&_.text-xs]:leading-[16px]">
				<button
					type="button"
					className="flex min-w-0 items-center gap-1 text-left text-xs font-medium text-[var(--inno-text-subtle)] transition-colors hover:text-[var(--inno-text-muted)]"
					aria-expanded={!projectSectionCollapsed}
					onClick={onToggleProjectSection}
				>
					<span className="text-xs">{t("sidebar.projects")}</span>
					<motion.span
						className="inline-flex shrink-0"
						animate={{ rotate: projectSectionCollapsed ? -90 : 0 }}
						transition={uiTransition}
					>
						<SidebarIcon name="arrow" size={12} />
					</motion.span>
				</button>
				<div className="flex shrink-0 items-center gap-0.5">
					<ProjectCreatePopover disabled={isCustomSorting} />
					{workspaceSortControl}
				</div>
			</div>
			<Collapsible open={!projectSectionCollapsed} duration="modal">
				{projectGroupsSortable ? (
					<DragDropProvider sensors={panelDragSensors} onDragEnd={(event) => onFinishWorkspaceGroupDrag(event, projectGroups, false)}>
						<div className="mt-0.5 flex flex-col gap-0.5">
							{projectGroups.map((group, index) => renderWorkspaceGroup(group, false, "mt-0", false, index))}
						</div>
					</DragDropProvider>
				) : (
					<div className="mt-0.5 flex flex-col gap-0.5">
						{projectGroups.map((group) => renderWorkspaceGroup(group, false, "mt-0", false))}
					</div>
				)}
			</Collapsible>
		</section>
	);

	const workspaceSections: Array<{ id: string; node: ReactNode }> = [];
	if (showWorkspaces && pinnedGroups.length > 0) {
		workspaceSections.push({
			id: "pinned",
			node: (
				<section aria-label={t("sidebar.pinnedProjects")}>
					<div className="inno-sidebar-section-header flex h-7 min-h-7 items-center justify-between pl-2 pr-0 text-xs font-medium text-[var(--inno-text-subtle)] [&_.text-xs]:font-medium [&_.text-xs]:leading-[18px] [html[data-ui-scale=compact]_&_.text-xs]:leading-[16px]">
						<button
							type="button"
							className="flex min-w-0 items-center gap-1 text-left text-xs font-medium text-[var(--inno-text-subtle)] transition-colors hover:text-[var(--inno-text-muted)]"
							aria-expanded={!pinnedSectionCollapsed}
							onClick={onTogglePinnedSection}
						>
							<span className="text-xs">{t("sidebar.pinnedProjects")}</span>
							<motion.span
								className="inline-flex shrink-0"
								animate={{ rotate: pinnedSectionCollapsed ? -90 : 0 }}
								transition={uiTransition}
							>
								<SidebarIcon name="arrow" size={12} />
							</motion.span>
						</button>
					</div>
					<Collapsible open={!pinnedSectionCollapsed} duration="modal">
						{pinnedGroupsSortable ? (
							<DragDropProvider sensors={panelDragSensors} onDragStart={onBeginPinnedWorkspaceDrag} onDragEnd={(event) => onFinishWorkspaceGroupDrag(event, pinnedGroups, true)}>
								<div className="mt-0.5 flex flex-col gap-0.5">
									{pinnedGroups.map((group, index) => renderWorkspaceGroup(group, true, "mt-0", false, index))}
								</div>
							</DragDropProvider>
						) : (
							<div className="mt-0.5 flex flex-col gap-0.5">
								{pinnedGroups.map((group) => renderWorkspaceGroup(group, true, "mt-0", false))}
							</div>
						)}
					</Collapsible>
				</section>
			),
		});
	}
	workspaceSections.push({ id: "projects", node: projectSection });
	workspaceSections.push({
		id: "recent",
		node: (
			<section aria-label={t("sidebar.recent")}>
				<div className="inno-sidebar-section-header flex h-7 min-h-7 items-center justify-between pl-2 pr-0 text-xs font-medium text-[var(--inno-text-subtle)] [&_.text-xs]:font-medium [&_.text-xs]:leading-[18px] [html[data-ui-scale=compact]_&_.text-xs]:leading-[16px]">
					{recentSessions.length > 0 ? (
						<button
							type="button"
							className="flex min-w-0 items-center gap-1 text-left text-xs font-medium text-[var(--inno-text-subtle)] transition-colors hover:text-[var(--inno-text-muted)]"
							aria-expanded={!recentSectionCollapsed}
							onClick={onToggleRecentSection}
						>
							<span className="text-xs">{t("sidebar.recent")}</span>
							<motion.span
								className="inline-flex shrink-0"
								animate={{ rotate: recentSectionCollapsed ? -90 : 0 }}
								transition={uiTransition}
							>
								<SidebarIcon name="arrow" size={12} />
							</motion.span>
						</button>
					) : <span className="text-xs">{t("sidebar.recent")}</span>}
					<IconButton
						size="xs"
						title={t("sidebar.newTemporaryChat")}
						aria-label={t("sidebar.newTemporaryChat")}
						onClick={() => onNewChatIn(null)}
					>
						<SidebarIcon name="addChat" />
					</IconButton>
				</div>
				<Collapsible open={!recentSectionCollapsed} duration="modal">
					<div className="mt-0.5">
						<GroupSessionRows sessions={recentSessions} visibleCount={recentVisibleCount} showWorkspaceBadges={false} renderSession={renderSession} />
					</div>
					{recentSessions.length > recentVisibleCount ? (
						<button
							type="button"
							className="inno-sidebar-recent-more mb-1 py-1 pl-2 pr-3 text-left text-xs font-normal leading-[18px] text-[var(--inno-text-subtle)] transition-colors hover:text-[var(--inno-text)] [html[data-ui-scale=compact]_&]:leading-[16px]"
							onClick={onShowMoreRecent}
						>
							{t("sidebar.showMore")}
						</button>
					) : null}
				</Collapsible>
			</section>
		),
	});
	if (showWorkspaces && groups.some((group) => group.section === "channels")) {
		workspaceSections.push({
			id: "channels",
			node: (
				<section aria-label={t("sidebar.channels")}>
					<div className="inno-sidebar-section-header flex h-7 min-h-7 items-center justify-between pl-2 pr-0 text-xs font-medium text-[var(--inno-text-subtle)] [&_.text-xs]:font-medium [&_.text-xs]:leading-[18px] [html[data-ui-scale=compact]_&_.text-xs]:leading-[16px]">
						<span className="text-xs">{t("sidebar.channels")}</span>
					</div>
					<div className="mt-0.5 flex flex-col gap-0.5">
						{groups.filter((group) => group.section === "channels").map((group) => renderWorkspaceGroup(group, false, "mt-0"))}
					</div>
				</section>
			),
		});
	}
	if (showWorkspaces && groups.some((group) => group.section === "archived")) {
		workspaceSections.push({
			id: "archived",
			node: (
				<>
					{groups.filter((group) => group.section === "archived").map((group) => renderWorkspaceGroup(group, false, "mt-0"))}
				</>
			),
		});
	}

	return (
		<>
			<div data-sidebar-list-view="workspaces" hidden={!showWorkspaces}>
				{showWorkspaces && workspaceSections.map((section, index) => (
					<Fragment key={section.id}>
						{index > 0 ? (
							<div
								aria-hidden="true"
								className="mx-2 my-2 h-px bg-[var(--inno-border)]/70"
							/>
						) : null}
						{section.node}
					</Fragment>
				))}
				{showWorkspaces && allWorkspaceGroups.length === 0 && recentSessions.length === 0 ? (
					<div className="inno-sidebar-text px-2 py-8 text-center text-inno-micro leading-[1.35] text-[var(--inno-text-subtle)]">
						{workspaceFiltering ? t("sidebar.noMatch") : t("sidebar.noSessions")}
					</div>
				) : null}
			</div>
			{hasOpenedFlatSessions ? (
				<div data-sidebar-list-view="sessions" hidden={sidebarListMode !== "sessions"}>
					{showWorkspaces ? null : flatSessions.length === 0 && !groups.some((group) => group.section === "archived") ? (
						<div className="inno-sidebar-text px-2 py-8 text-center text-inno-micro leading-[1.35] text-[var(--inno-text-subtle)]">
							{workspaceFiltering ? t("sidebar.noMatch") : t("sidebar.noSessions")}
						</div>
					) : (
						<>
							<div className="inno-sidebar-section-header flex h-7 min-h-7 items-center justify-between pl-2 pr-0 text-[var(--inno-text-subtle)] [&>button]:ml-0 [&>button]:gap-1.5 [&>button]:pl-0 [&_.text-xs]:font-medium [&_.text-xs]:leading-[18px] [html[data-ui-scale=compact]_&_.text-xs]:leading-[16px]">
								<Button variant="ghost" size="xs" aria-expanded={!flatCollapsed} onClick={onToggleFlat}>
									<span className="text-xs">{t("sidebar.recentSessions")}</span>
									<motion.span className="inline-flex" animate={{ rotate: flatCollapsed ? -90 : 0 }} transition={uiTransition}>
										<SidebarIcon name="arrow" size={12} />
									</motion.span>
								</Button>
								<DropdownMenu>
									<DropdownMenuTrigger asChild>
										<IconButton size="xs" aria-label={t("sidebar.sortSessions")} title={t("sidebar.sortSessions")}>
											<SidebarIcon name="sort" />
										</IconButton>
									</DropdownMenuTrigger>
									<DropdownMenuContent align="end" aria-label={t("sidebar.sortSessions")}>
										<DropdownMenuRadioGroup value={flatSortByName ? "name" : "recent"} onValueChange={(value) => onFlatSortChange(value === "name")}>
											<DropdownMenuOptionItem value="recent" label={t("sidebar.sortRecent")} />
											<DropdownMenuOptionItem value="name" label={t("sidebar.sortNameAsc")} />
										</DropdownMenuRadioGroup>
									</DropdownMenuContent>
								</DropdownMenu>
							</div>
							<Collapsible open={!flatCollapsed} duration="ui">
								<VirtualFlatSessionList
									sessions={flatSessions}
									rowMode={props.rowMode}
									active={sidebarListMode === "sessions" && !flatCollapsed}
									scrollContainerRef={scrollContainerRef}
									renderSession={renderSession}
								/>
							</Collapsible>
							{groups.filter((group) => group.section === "archived").map((group) => renderWorkspaceGroup(group, false, "mt-2", true))}
						</>
					)}
				</div>
			) : null}
		</>
	);
}
