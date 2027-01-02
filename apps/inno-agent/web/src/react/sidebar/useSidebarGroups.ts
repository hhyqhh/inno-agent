import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { DragEndEvent } from "@dnd-kit/react";
import { isSortable } from "@dnd-kit/react/sortable";
import { useTranslation } from "react-i18next";
import type { SessionMeta } from "../../api/sessions.js";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import { DEFAULT_FLAT_SESSION_ROW_HEIGHT, measureFlatSessionRow } from "./VirtualFlatSessionList.js";
import { isReducedMotionPreferred } from "../../utils/reduce-motion.js";
import {
	escapeAttrValue,
	PINNED_SESSIONS_STORAGE_KEY,
	PINNED_WORKSPACES_STORAGE_KEY,
	readCollapsedGroups,
	readCollapsedSections,
	readPinnedSessionIds,
	readPinnedWorkspaceIds,
	readSidebarListMode,
	readSidebarRowMode,
	SIDEBAR_ROW_MODE_CHANGED_EVENT,
	writeSidebarRowMode,
	readWorkspaceCustomOrder,
	readWorkspaceSort,
	SESSIONS_PAGE_SIZE,
	SIDEBAR_LIST_MODE_STORAGE_KEY,
	SIDEBAR_STATE_HYDRATED_EVENT,
	WORKSPACE_CUSTOM_ORDER_STORAGE_KEY,
	WORKSPACE_SORT_STORAGE_KEY,
	writeCollapsedGroups,
	writeCollapsedSections,
	type SessionWorkspaceBadge,
	type SidebarCollapsedSections,
	type SidebarListMode,
	type WorkspaceSort,
	type WsGroup,
} from "./sidebar-prefs.js";

export interface UseSidebarGroupsParams {
	workspaces: WorkspaceMeta[];
	filteredSessions: SessionMeta[];
	isLoading: boolean;
	currentSessionId: string | null;
	activeWorkspaceId: string | null;
	searchQuery: string;
	sessionListScrollRef: RefObject<HTMLDivElement | null>;
}

/**
 * Owns workspace/session grouping, sorting, custom drag-reorder, pinning,
 * collapse persistence, pagination, and auto-scroll reveal for the sidebar.
 */
export function useSidebarGroups({
	workspaces,
	filteredSessions,
	isLoading,
	currentSessionId,
	activeWorkspaceId,
	searchQuery,
	sessionListScrollRef,
}: UseSidebarGroupsParams) {
	const { t } = useTranslation();
	const workspaceFiltering = Boolean(searchQuery);

	const savedCollapsedGroupsRef = useRef<Set<string> | null | undefined>(undefined);
	if (savedCollapsedGroupsRef.current === undefined) {
		savedCollapsedGroupsRef.current = readCollapsedGroups();
	}
	const savedCollapsedSectionsRef = useRef<SidebarCollapsedSections | null>(null);
	if (savedCollapsedSectionsRef.current === null) {
		savedCollapsedSectionsRef.current = readCollapsedSections();
	}

	const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(
		() => savedCollapsedGroupsRef.current ?? new Set(["archived"]),
	);
	const [groupExpansionInitialized, setGroupExpansionInitialized] = useState(savedCollapsedGroupsRef.current !== null);
	const collapsedGroupsBeforeCustomSort = useRef<Set<string> | null>(null);
	const collapsedGroupsBeforePinnedDrag = useRef<Set<string> | null>(null);
	const [workspaceSort, setWorkspaceSort] = useState<WorkspaceSort>(readWorkspaceSort);
	const [customOrder, setCustomOrder] = useState<string[]>(readWorkspaceCustomOrder);
	const [sortMenuOpen, setSortMenuOpen] = useState(false);
	const [projectSectionCollapsed, setProjectSectionCollapsed] = useState(() => savedCollapsedSectionsRef.current!.projects);
	const [pinnedSectionCollapsed, setPinnedSectionCollapsed] = useState(() => savedCollapsedSectionsRef.current!.pinned);
	const [recentSectionCollapsed, setRecentSectionCollapsed] = useState(() => savedCollapsedSectionsRef.current!.recent);
	const [isCustomSorting, setIsCustomSorting] = useState(false);
	const [isDraggingPinned, setIsDraggingPinned] = useState(false);
	const [customOrderDraft, setCustomOrderDraft] = useState<string[]>([]);
	const [pinnedSessionIds, setPinnedSessionIds] = useState<Set<string>>(readPinnedSessionIds);
	const [pinnedWorkspaceIds, setPinnedWorkspaceIds] = useState<string[]>(readPinnedWorkspaceIds);
	const [rowMode, setRowMode] = useState(readSidebarRowMode);
	const changeRowMode = (value: string) => {
		if (value !== "single" && value !== "double") return;
		setRowMode(value);
		writeSidebarRowMode(value);
	};
	const [sidebarListMode, setSidebarListMode] = useState<SidebarListMode>(readSidebarListMode);
	const [hasOpenedFlatSessions, setHasOpenedFlatSessions] = useState(() => readSidebarListMode() === "sessions");
	const [flatCollapsed, setFlatCollapsed] = useState(false);
	const [flatSortByName, setFlatSortByName] = useState(false);
	const [recentVisibleCount, setRecentVisibleCount] = useState(SESSIONS_PAGE_SIZE);
	const [visibleSessionCounts, setVisibleSessionCounts] = useState<Record<string, number>>({});
	const lastRevealedKeyRef = useRef<string | null>(null);
	const hydratedGroupsKeyRef = useRef<string | null>(null);
	const hydratedSectionsKeyRef = useRef<string | null>(null);
	const workspaceBadgeCacheRef = useRef<Map<string, SessionWorkspaceBadge>>(new Map());
	const groupsKey = (ids: Set<string>) => [...ids].sort().join("\0");
	const sectionsKey = (s: { pinned: boolean; projects: boolean; recent: boolean }) => `${s.pinned ? 1 : 0}:${s.projects ? 1 : 0}:${s.recent ? 1 : 0}`;

	useEffect(() => {
		const onHydrated = () => {
			const groups = readCollapsedGroups();
			if (groups !== null) {
				setGroupExpansionInitialized(true);
				hydratedGroupsKeyRef.current = groupsKey(groups);
				setCollapsedGroups(groups);
			}
			const sections = readCollapsedSections();
			hydratedSectionsKeyRef.current = sectionsKey(sections);
			setPinnedSectionCollapsed(sections.pinned);
			setProjectSectionCollapsed(sections.projects);
			setRecentSectionCollapsed(sections.recent);
		};
		window.addEventListener(SIDEBAR_STATE_HYDRATED_EVENT, onHydrated);
		const onRowModeChanged = (event: Event) => {
			const detail = (event as CustomEvent<unknown>).detail;
			if (detail === "single" || detail === "double") setRowMode(detail);
		};
		window.addEventListener(SIDEBAR_ROW_MODE_CHANGED_EVENT, onRowModeChanged);
		return () => {
			window.removeEventListener(SIDEBAR_STATE_HYDRATED_EVENT, onHydrated);
			window.removeEventListener(SIDEBAR_ROW_MODE_CHANGED_EVENT, onRowModeChanged);
		};
	}, []);

	useEffect(() => {
		if (!sortMenuOpen) return;
		const closeOnEscape = (event: KeyboardEvent) => {
			if (event.key === "Escape") setSortMenuOpen(false);
		};
		document.addEventListener("keydown", closeOnEscape);
		return () => document.removeEventListener("keydown", closeOnEscape);
	}, [sortMenuOpen]);

	const tempLabel = t("sidebar.recent");
	const archivedLabel = t("sidebar.archived");
	const { recentSessions, activeFlat, sortRecentSessions, projects, otherGroups, sessionWorkspaceBadges } = useMemo(() => {
		const updatedAt = new Map<SessionMeta, number>();
		const sortSessions = (sessions: SessionMeta[]) => sessions.slice().sort((a, b) => (
			Number(pinnedSessionIds.has(b.id)) - Number(pinnedSessionIds.has(a.id))
		));
		const sortRecentSessions = (sessions: SessionMeta[], byName = false) => sessions.slice().sort((a, b) => {
			const pinnedOrder = Number(pinnedSessionIds.has(b.id)) - Number(pinnedSessionIds.has(a.id));
			if (pinnedOrder !== 0) return pinnedOrder;
			if (byName) return a.name.localeCompare(b.name);
			return (updatedAt.get(b) ?? 0) - (updatedAt.get(a) ?? 0);
		});
		const sessionToWs = new Map<string, WorkspaceMeta>();
		for (const w of workspaces) {
			for (const sid of w.sessionIds ?? []) sessionToWs.set(sid, w);
		}
		const archived: SessionMeta[] = [];
		const recent: SessionMeta[] = [];
		const activeFlat: SessionMeta[] = [];
		const badges = new Map<string, SessionWorkspaceBadge>();
		const byWs = new Map<string, SessionMeta[]>();
		const badgeCache = workspaceBadgeCacheRef.current;
		const getStableBadge = (name: string, isTemp: boolean): SessionWorkspaceBadge => {
			const cacheKey = `${isTemp ? "1" : "0"}:${name}`;
			let cached = badgeCache.get(cacheKey);
			if (!cached) {
				cached = { name, isTemp };
				badgeCache.set(cacheKey, cached);
			}
			return cached;
		};
		for (const s of filteredSessions) {
			const fallbackName = s.id.replace(/\.jsonl$/, "");
			if (!s.hasTopic && (s.name.trim() === s.id || s.name.trim() === fallbackName)) continue;
			const w = sessionToWs.get(s.id);
			badges.set(s.id, !w || w.isTemp ? getStableBadge(tempLabel, true) : getStableBadge(w.name, false));
			if (s.archived) { archived.push(s); continue; }
			updatedAt.set(s, Date.parse(s.updatedAt) || 0);
			activeFlat.push(s);
			if (!w || w.isTemp) { recent.push(s); continue; }
			if (!byWs.has(w.id)) byWs.set(w.id, []);
			byWs.get(w.id)!.push(s);
		}
		const CHANNEL_WS_ORDER = ["channel-feishu", "channel-wechat", "channel-cli"];
		const channelGroups = new Map<string, WsGroup>();
		const sortableGroups: WsGroup[] = [];
		for (const w of workspaces) {
			if (w.isTemp) continue;
			const sessions = byWs.get(w.id) ?? [];
			const isChannel = CHANNEL_WS_ORDER.includes(w.id);
			if (sessions.length === 0 && (isChannel || workspaceFiltering)) continue;
			const latestSessionAt = sessions.reduce((latest, session) => Math.max(latest, updatedAt.get(session) ?? 0), 0);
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
			if (isChannel) channelGroups.set(w.id, g);
			else sortableGroups.push(g);
		}
		const otherGroups: WsGroup[] = [];
		for (const id of CHANNEL_WS_ORDER) {
			const group = channelGroups.get(id);
			if (group) otherGroups.push(group);
		}
		if (archived.length > 0) {
			otherGroups.push({ id: "archived", name: archivedLabel, section: "archived", activityAt: 0, manageable: false, sortable: false, canCreate: false, sessions: sortSessions(archived) });
		}
		return {
			recentSessions: sortRecentSessions(recent),
			activeFlat,
			sortRecentSessions,
			projects: sortableGroups,
			otherGroups,
			sessionWorkspaceBadges: badges,
		};
	}, [workspaces, filteredSessions, workspaceFiltering, tempLabel, archivedLabel, pinnedSessionIds]);

	const flatSessions = useMemo(
		() => sidebarListMode === "sessions" ? sortRecentSessions(activeFlat, flatSortByName) : [],
		[sidebarListMode, sortRecentSessions, activeFlat, flatSortByName],
	);

	// Dragging and pinning workspaces only changes group order, not their sessions.
	const { pinnedGroups, groups } = useMemo(() => {
		const sortableGroups = projects.slice();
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
		return {
			pinnedGroups: orderedPinnedGroups,
			groups: [...sortableGroups.filter((group) => !pinnedIdSet.has(group.id)), ...otherGroups],
		};
	}, [projects, otherGroups, workspaceSort, customOrder, isCustomSorting, customOrderDraft, pinnedWorkspaceIds]);

	const allWorkspaceGroups = useMemo(() => [...pinnedGroups, ...groups], [pinnedGroups, groups]);
	const hasExpandedConversations = (!recentSectionCollapsed && recentSessions.length > 0)
		|| (!pinnedSectionCollapsed && pinnedGroups.some((group) => group.sessions.length > 0 && !collapsedGroups.has(group.id)))
		|| groups.some((group) => group.sessions.length > 0 && !collapsedGroups.has(group.id)
			&& (group.section !== "projects" || !projectSectionCollapsed));

	const toggleAllConversations = useCallback(() => {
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
	}, [allWorkspaceGroups, hasExpandedConversations]);

	// Resolve the initial expansion before children mount. Otherwise every group
	// mounts its cards and measures their titles just to play a spurious collapse.
	if (!groupExpansionInitialized && !isLoading && !workspaceFiltering && allWorkspaceGroups.length > 0) {
		setGroupExpansionInitialized(true);
		setCollapsedGroups(new Set(allWorkspaceGroups.filter((group) => group.id !== activeWorkspaceId).map((group) => group.id)));
	}

	useEffect(() => {
		if (!groupExpansionInitialized || isCustomSorting || isDraggingPinned) return;
		// Skip echoing freshly hydrated server state back to PUT /api/settings/sidebar-state.
		const nextKey = groupsKey(collapsedGroups);
		if (hydratedGroupsKeyRef.current === nextKey) {
			hydratedGroupsKeyRef.current = null;
			return;
		}
		hydratedGroupsKeyRef.current = null;
		writeCollapsedGroups(collapsedGroups);
	}, [collapsedGroups, groupExpansionInitialized, isCustomSorting, isDraggingPinned]);

	useEffect(() => {
		const nextSections = {
			pinned: pinnedSectionCollapsed,
			projects: projectSectionCollapsed,
			recent: recentSectionCollapsed,
		};
		const nextKey = sectionsKey(nextSections);
		if (hydratedSectionsKeyRef.current === nextKey) {
			hydratedSectionsKeyRef.current = null;
			return;
		}
		hydratedSectionsKeyRef.current = null;
		writeCollapsedSections(nextSections);
	}, [pinnedSectionCollapsed, projectSectionCollapsed, recentSectionCollapsed]);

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

	useEffect(() => {
		if (isLoading) return;
		const sessionId = currentSessionId;
		const workspaceId = activeWorkspaceId;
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
					setFlatCollapsed(false);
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
			if (!target) {
				// In virtualized flat sessions view, an off-screen active session is not
				// mounted yet; jump the scroll container near its estimated offset so the
				// windowed list mounts it before the settled pass centers it.
				if (sidebarListMode === "sessions" && sessionId) {
					const flatIndex = ctx.flatSessions.findIndex((session) => session.id === sessionId);
					if (flatIndex >= 0) {
						const card = container.querySelector<HTMLElement>('[data-sidebar-list-view="sessions"] [data-session-id]');
						const rowHeight = measureFlatSessionRow(card) ?? DEFAULT_FLAT_SESSION_ROW_HEIGHT;
						const approxTop = Math.max(
							0,
							flatIndex * rowHeight - Math.max(0, (container.clientHeight - rowHeight) / 2),
						);
						if (typeof container.scrollTo === "function") {
							container.scrollTo({ top: approxTop, behavior: "auto" });
						} else {
							container.scrollTop = approxTop;
						}
					}
				}
				return;
			}
			const containerRect = container.getBoundingClientRect();
			const targetRect = target.getBoundingClientRect();
			const bottomMargin = expanded && !sessionId ? Math.min(120, containerRect.height * 0.25) : 0;
			const comfortablyVisible = containerRect.height > 0
				&& targetRect.height > 0
				&& targetRect.top >= containerRect.top
				&& targetRect.bottom <= containerRect.bottom - bottomMargin;
			if (comfortablyVisible) return;

			const behavior: ScrollBehavior = isReducedMotionPreferred() ? "auto" : "smooth";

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
			settleTimer = window.setTimeout(scrollTargetIntoView, 250);
		}
		return () => {
			if (frameId !== null) window.cancelAnimationFrame(frameId);
			if (settleTimer !== null) window.clearTimeout(settleTimer);
		};
	}, [isLoading, currentSessionId, activeWorkspaceId, sidebarListMode, filteredSessions, workspaces, sessionListScrollRef]);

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
		window.localStorage.setItem(WORKSPACE_SORT_STORAGE_KEY, "custom");
		window.localStorage.setItem(WORKSPACE_CUSTOM_ORDER_STORAGE_KEY, JSON.stringify(nextCustomOrder));
	}, [customOrder, customOrderDraft, pinnedWorkspaceIds]);

	const cancelCustomSort = useCallback(() => {
		setIsCustomSorting(false);
		setCollapsedGroups(new Set(collapsedGroupsBeforeCustomSort.current ?? []));
		collapsedGroupsBeforeCustomSort.current = null;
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

	const togglePinnedWorkspace = useCallback((id: string) => {
		setPinnedWorkspaceIds((current) => {
			const next = current.includes(id) ? current.filter((workspaceId) => workspaceId !== id) : [...current, id];
			try {
				window.localStorage.setItem(PINNED_WORKSPACES_STORAGE_KEY, JSON.stringify(next));
			} catch { /* ignore */ }
			return next;
		});
	}, []);

	const movePinnedWorkspace = useCallback((id: string, targetId: string | undefined) => {
		if (!targetId || id === targetId) return;
		setPinnedWorkspaceIds((current) => {
			const from = current.indexOf(id);
			const to = current.indexOf(targetId);
			if (from < 0 || to < 0) return current;
			const next = [...current];
			next.splice(from, 1);
			next.splice(to, 0, id);
			try {
				window.localStorage.setItem(PINNED_WORKSPACES_STORAGE_KEY, JSON.stringify(next));
			} catch { /* ignore */ }
			return next;
		});
	}, []);

	const beginPinnedWorkspaceDrag = useCallback(() => {
		if (pinnedGroups.length <= 1) return;
		collapsedGroupsBeforePinnedDrag.current = new Set(collapsedGroups);
		setIsDraggingPinned(true);
		setCollapsedGroups((current) => new Set([...current, ...pinnedGroups.map((group) => group.id)]));
	}, [collapsedGroups, pinnedGroups]);

	const finishWorkspaceGroupDrag = useCallback(
		({ operation: { source }, canceled }: DragEndEvent, visibleGroups: WsGroup[], pinned: boolean) => {
			try {
				if (canceled || !isSortable(source) || source.index === source.initialIndex) return;
				const group = visibleGroups[source.initialIndex];
				const target = visibleGroups[source.index];
				if (!group || !target || group.id !== source.id) return;
				if (pinned) movePinnedWorkspace(group.id, target.id);
				else moveCustomWorkspace(group.id, customOrderDraft.indexOf(target.id));
			} finally {
				if (pinned && collapsedGroupsBeforePinnedDrag.current !== null) {
					setCollapsedGroups(new Set(collapsedGroupsBeforePinnedDrag.current));
					collapsedGroupsBeforePinnedDrag.current = null;
					setIsDraggingPinned(false);
				}
			}
		},
		[customOrderDraft, moveCustomWorkspace, movePinnedWorkspace],
	);

	const togglePinnedSession = useCallback((id: string) => {
		setPinnedSessionIds((current) => {
			const next = new Set(current);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			try {
				window.localStorage.setItem(PINNED_SESSIONS_STORAGE_KEY, JSON.stringify([...next]));
			} catch { /* ignore */ }
			return next;
		});
	}, []);

	const unpinSession = useCallback((id: string) => {
		setPinnedSessionIds((current) => {
			if (!current.has(id)) return current;
			const next = new Set(current);
			next.delete(id);
			try {
				window.localStorage.setItem(PINNED_SESSIONS_STORAGE_KEY, JSON.stringify([...next]));
			} catch { /* ignore */ }
			return next;
		});
	}, []);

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

	const changeSidebarListMode = useCallback((mode: SidebarListMode) => {
		if (mode === "sessions" && isCustomSorting) cancelCustomSort();
		if (mode === "sessions") setHasOpenedFlatSessions(true);
		setSidebarListMode(mode);
		try {
			window.localStorage.setItem(SIDEBAR_LIST_MODE_STORAGE_KEY, mode);
		} catch { /* ignore */ }
	}, [cancelCustomSort, isCustomSorting]);

	return {
		workspaceFiltering,
		collapsedGroups,
		workspaceSort,
		sortMenuOpen,
		setSortMenuOpen,
		projectSectionCollapsed,
		setProjectSectionCollapsed,
		pinnedSectionCollapsed,
		setPinnedSectionCollapsed,
		recentSectionCollapsed,
		setRecentSectionCollapsed,
		isCustomSorting,
		isDraggingPinned,
		customOrderDraft,
		pinnedSessionIds,
		pinnedWorkspaceIds,
		sidebarListMode,
		rowMode,
		changeRowMode,
		flatCollapsed,
		setFlatCollapsed,
		flatSortByName,
		setFlatSortByName,
		hasOpenedFlatSessions,
		recentVisibleCount,
		setRecentVisibleCount,
		visibleSessionCounts,
		setVisibleSessionCounts,
		recentSessions,
		pinnedGroups,
		groups,
		allWorkspaceGroups,
		flatSessions,
		sessionWorkspaceBadges,
		hasExpandedConversations,
		toggleAllConversations,
		chooseWorkspaceSort,
		beginCustomSort,
		finishCustomSort,
		cancelCustomSort,
		moveCustomWorkspace,
		togglePinnedWorkspace,
		movePinnedWorkspace,
		beginPinnedWorkspaceDrag,
		finishWorkspaceGroupDrag,
		togglePinnedSession,
		unpinSession,
		toggleGroup,
		changeSidebarListMode,
	};
}
