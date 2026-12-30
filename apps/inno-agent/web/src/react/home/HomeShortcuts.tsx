import { ChevronDown, ChevronUp } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import { getFriendlySkillDescription, getFriendlySkillName } from "../../i18n/skill-descriptions.js";
import { type ShortcutKey, useHomeShortcutsStore } from "../../stores/home-shortcuts-store.js";
import { useJobsStore } from "../../stores/jobs-store.js";
import { useSessionsStore } from "../../stores/sessions-store.js";
import { useSkillsStore } from "../../stores/skills-store.js";
import type { ScheduledJob } from "../../types/jobs.js";
import { JobFormDialog } from "../jobs/JobFormDialog.js";
import { useJobFormDialog } from "../jobs/useJobFormDialog.js";
import { Button, pushNotice, useViewMotion } from "../ui/index.js";
import {
	HOME_BRIEF_DISPLAY_MODE_CHANGED_EVENT,
	type HomeBriefDisplayMode,
	isHomeBriefDisplayMode,
	readHomeBriefDisplayMode,
	resolveInitialBriefCollapsed,
	writeHomeBriefCollapsed,
} from "./home-brief-prefs.js";
import { HomeShortcutsOrganizer } from "./HomeShortcutsOrganizer.js";
import { AllConversationsView, RecentConversationsCard, buildConversationRows, type ConversationRowData } from "./RecentConversationsCard.js";
import {
	type DeckTransition,
	ReminderQuickActionDialog,
	ReminderStackCard,
	completeReminderWithUndo,
} from "./ReminderStackCard.js";
import {
	type CompletedReminderUndo,
	ReminderTimelineDialog,
	formatReminderWhen,
	sortUpcomingReminders,
} from "./ReminderTimelineDialog.js";
import { ShortcutLibraryDialog } from "./ShortcutLibraryDialog.js";
import { type ShortcutCatalogItem, ShortcutShelf, buildShortcutIcon } from "./ShortcutShelf.js";
import { getSkillStarterPrompt } from "./skill-prompts.js";

export interface HomeShortcutsProps {
	workspaces: WorkspaceMeta[];
	workspacesLoading?: boolean;
	selectedId: string | null;
	disabled?: boolean;
	onSelect: (workspaceId: string) => void;
	onOpenSession: (sessionId: string) => void;
	onPickSkill?: (skillName: string, starterPrompt: string) => void;
	onUsePrompt?: (promptText: string, workspaceId?: string | null) => void;
	onCreate: () => void;
	onEdit: (workspace: WorkspaceMeta) => void;
}

/**
 * Shared dashboard state + slots for both `ChatCenter` (which mounts `organizer`
 * and `brief` in separate `ChatWelcome` slots) and standalone `<HomeShortcuts />`.
 */
export function useHomeDashboard({
	workspaces,
	workspacesLoading = false,
	selectedId,
	disabled = false,
	onSelect,
	onOpenSession,
	onPickSkill,
	onUsePrompt,
	onCreate,
	onEdit,
}: HomeShortcutsProps) {
	const { t, i18n } = useTranslation();
	const [briefPrefs, setBriefPrefs] = useState<{ mode: HomeBriefDisplayMode; collapsed: boolean }>(() => {
		const mode = readHomeBriefDisplayMode();
		return { mode, collapsed: resolveInitialBriefCollapsed(mode) };
	});
	const briefDisplayMode = briefPrefs.mode;
	const briefVisible = briefDisplayMode !== "hidden";
	const briefCollapsed = briefVisible ? briefPrefs.collapsed : true;
	const [organizerOpen, setOrganizerOpen] = useState(false);
	const [libraryOpen, setLibraryOpen] = useState(false);
	const [timelineOpen, setTimelineOpen] = useState(false);
	const [pageDirection, setPageDirection] = useState<"next" | "previous">("next");
	const [shelfPage, setShelfPage] = useState(0);
	const [previewPage, setPreviewPage] = useState(0);
	const [focusedReminderId, setFocusedReminderId] = useState<string | null>(null);
	const [deckTransition, setDeckTransition] = useState<DeckTransition>("none");
	const [completingId, setCompletingId] = useState<string | null>(null);
	const [quickActionReminder, setQuickActionReminder] = useState<ScheduledJob | null>(null);
	const [lastUndo, setLastUndo] = useState<CompletedReminderUndo | null>(null);

	const cards = useHomeShortcutsStore((s) => s.cards);
	const sessions = useSessionsStore((s) => s.sessions);
	const jobsState = useJobsStore(useShallow((s) => ({ jobs: s.jobs, hasLoaded: s.hasLoaded })));
	const skillsState = useSkillsStore(useShallow((s) => ({
		skills: s.skills,
		displayCopies: s.displayCopies,
		hasLoaded: s.hasLoaded,
	})));

	useEffect(() => {
		if (!jobsState.hasLoaded) void useJobsStore.getState().load();
		if (!skillsState.hasLoaded) void useSkillsStore.getState().load();
	}, [jobsState.hasLoaded, skillsState.hasLoaded]);

	useEffect(() => {
		const onModeChanged = (event: Event) => {
			const detail = (event as CustomEvent<unknown>).detail;
			if (!isHomeBriefDisplayMode(detail)) return;
			const nextCollapsed = resolveInitialBriefCollapsed(detail);
			setBriefPrefs({ mode: detail, collapsed: nextCollapsed });
			if (detail === "hidden") {
				setOrganizerOpen(false);
				setDeckTransition("none");
			} else if (nextCollapsed) {
				setDeckTransition("none");
			}
		};
		window.addEventListener(HOME_BRIEF_DISPLAY_MODE_CHANGED_EVENT, onModeChanged);
		return () => window.removeEventListener(HOME_BRIEF_DISPLAY_MODE_CHANGED_EVENT, onModeChanged);
	}, []);

	const setBriefCollapsed = useCallback((next: boolean) => {
		setBriefPrefs((curr) => ({ ...curr, collapsed: next }));
		// Only persist manual toggles in "remember" mode so fixed defaults stay intact.
		if (briefDisplayMode === "remember") {
			writeHomeBriefCollapsed(next);
		}
		if (next) {
			setDeckTransition("none");
		}
	}, [briefDisplayMode]);

	const workspaceById = useMemo(
		() => new Map(workspaces.filter((ws) => !ws.isTemp && !ws.id.startsWith("channel-")).map((ws) => [ws.id, ws])),
		[workspaces],
	);

	const conversationRows = useMemo(
		() => buildConversationRows(sessions, workspaces, i18n.language, t("sidebar.untitled")),
		[i18n.language, sessions, t, workspaces],
	);

	const upcomingReminders = useMemo(
		() => sortUpcomingReminders(jobsState.jobs),
		[jobsState.jobs],
	);

	const catalog = useMemo<ShortcutCatalogItem[]>(() => {
		const list: ShortcutCatalogItem[] = [];

		for (const ws of workspaceById.values()) {
			const meta = ws.purpose?.trim()
				|| (ws.sessionIds?.length
					? t("home.workspaceSessionsCount", { count: ws.sessionIds.length, defaultValue: `${ws.sessionIds.length} 条对话` })
					: ws.relPath);
			const skills = [...(ws.skillNames ?? []), ...(ws.privateSkillNames ?? [])];
			list.push({
				key: `workspace:${ws.id}`,
				label: ws.name,
				kind: "workspace",
				kindLabel: t("home.kindWorkspace", "工作区"),
				meta,
				active: selectedId === ws.id,
				renderIcon: buildShortcutIcon({ kind: "workspace", id: ws.id, label: ws.name, icon: ws.icon, isTemp: ws.isTemp, skills }),
				onActivate: () => onSelect(ws.id),
			});
		}

		for (const skill of skillsState.skills) {
			if (!skill.enabled) continue;
			const copy = skillsState.displayCopies[skill.name];
			const label = getFriendlySkillName(skill.name, i18n.language, copy);
			const description = getFriendlySkillDescription(skill.name, i18n.language, copy) || skill.description || "";
			list.push({
				key: `skill:${skill.name}`,
				label,
				kind: "skill",
				kindLabel: t("home.kindSkill", "技能"),
				meta: description,
				renderIcon: buildShortcutIcon({ kind: "skill", id: skill.name, label, category: skill.category }),
				onActivate: () => {
					const starter = getSkillStarterPrompt(skill.name, i18n.language, skillsState.displayCopies, skill.description);
					onPickSkill?.(skill.name, starter);
				},
			});
		}

		const pinnedChatKeys = new Set(cards.map((c) => c.key).filter((k) => k.startsWith("chat:")));
		const recentForCatalog = conversationRows.filter((row, index) => index < 12 || pinnedChatKeys.has(`chat:${row.session.id}`));
		for (const row of recentForCatalog) {
			const wsLabel = row.workspace?.name ?? t("workspace.tempWorkspaceLabel");
			list.push({
				key: `chat:${row.session.id}`,
				label: row.title,
				kind: "chat",
				kindLabel: t("home.kindChat", "对话"),
				meta: row.timeLabel ? `${wsLabel} · ${row.timeLabel}` : wsLabel,
				renderIcon: buildShortcutIcon({
					kind: "chat",
					id: row.session.id,
					label: row.title,
					artVariant: row.artVariant,
				}),
				onActivate: () => onOpenSession(row.session.id),
			});
		}

		list.push({
			key: "reminders",
			label: t("home.reminders"),
			kind: "reminder",
			kindLabel: t("home.kindReminder", "提醒"),
			meta: upcomingReminders.length > 0
				? t("home.pendingRemindersCount", { count: upcomingReminders.length, defaultValue: `${upcomingReminders.length} 条待办提醒` })
				: t("home.noRemindersEmpty", "暂时没有提醒"),
			renderIcon: buildShortcutIcon({ kind: "reminder", id: "reminders", label: t("home.reminders"), isOverviewReminders: true }),
			onActivate: () => setTimelineOpen(true),
		});

		const pinnedReminderIds = new Set(
			cards
				.filter((c) => c.key.startsWith("reminder:"))
				.map((c) => c.key.slice("reminder:".length)),
		);
		const reminderSeen = new Set<string>();
		for (const job of [...upcomingReminders, ...jobsState.jobs.filter((j) => pinnedReminderIds.has(j.id))]) {
			if (reminderSeen.has(job.id)) continue;
			reminderSeen.add(job.id);
			list.push({
				key: `reminder:${job.id}`,
				label: job.name,
				kind: "reminder",
				kindLabel: t("home.kindReminder", "提醒"),
				meta: formatReminderWhen(job.nextRunAt, i18n.language) || t("home.disabledReminder", "已停用"),
				renderIcon: buildShortcutIcon({ kind: "reminder", id: job.id, label: job.name }),
				onActivate: () => setQuickActionReminder(job),
			});
		}

		return list;
	}, [
		cards,
		conversationRows,
		i18n.language,
		jobsState.jobs,
		onOpenSession,
		onPickSkill,
		onSelect,
		selectedId,
		skillsState.displayCopies,
		skillsState.skills,
		t,
		upcomingReminders,
		workspaceById,
	]);

	const catalogByKey = useMemo(() => new Map(catalog.map((item) => [item.key, item])), [catalog]);

	const pinnedItems = useMemo(
		() => cards.map((card) => catalogByKey.get(card.key)).filter((item): item is ShortcutCatalogItem => Boolean(item)),
		[cards, catalogByKey],
	);

	const pinnedKeys = useMemo(() => new Set(cards.map((card) => card.key)), [cards]);

	const awaitingPinnedSources = useMemo(() => cards.some((card) => {
		if (card.key.startsWith("workspace:")) return workspacesLoading;
		if (card.key.startsWith("reminder:")) return !jobsState.hasLoaded;
		if (card.key.startsWith("skill:")) return !skillsState.hasLoaded;
		return false;
	}), [cards, jobsState.hasLoaded, skillsState.hasLoaded, workspacesLoading]);

	const shelfLoading = pinnedItems.length === 0 && cards.length > 0 && awaitingPinnedSources;
	const shelfTotalPages = Math.max(1, Math.ceil((pinnedItems.length + 1) / 3));
	const safeShelfPage = Math.min(shelfTotalPages - 1, Math.max(0, shelfPage));
	const previewTotalPages = shelfTotalPages;
	const safePreviewPage = Math.min(previewTotalPages - 1, Math.max(0, previewPage));

	const turnShelfPage = useCallback((delta: number) => {
		setPageDirection(delta > 0 ? "next" : "previous");
		setShelfPage((curr) => (curr + delta + shelfTotalPages) % shelfTotalPages);
	}, [shelfTotalPages]);

	const turnPreviewPage = useCallback((delta: number) => {
		setPageDirection(delta > 0 ? "next" : "previous");
		setPreviewPage((curr) => (curr + delta + previewTotalPages) % previewTotalPages);
	}, [previewTotalPages]);

	const handleReorder = useCallback((movedKey: ShortcutKey, toIndex: number) => {
		const resolvedKeys = new Set(pinnedItems.map((item) => item.key));
		const shownCards = cards.filter((card) => resolvedKeys.has(card.key));
		const fromIndex = shownCards.findIndex((card) => card.key === movedKey);
		if (fromIndex < 0 || toIndex < 0 || toIndex >= shownCards.length || fromIndex === toIndex) return;
		const nextShown = [...shownCards];
		const [moved] = nextShown.splice(fromIndex, 1);
		nextShown.splice(toIndex, 0, moved);
		let cursor = 0;
		useHomeShortcutsStore.getState().update(
			cards.map((card) => (resolvedKeys.has(card.key) ? nextShown[cursor++] : card)),
		);
	}, [cards, pinnedItems]);

	const handleRemove = useCallback((item: ShortcutCatalogItem) => {
		const previousCards = [...cards];
		useHomeShortcutsStore.getState().update(cards.filter((card) => card.key !== item.key));
		pushNotice({
			id: "home-shortcut-remove",
			scope: "chat",
			tone: "neutral",
			title: t("home.removedCardNotice", { label: item.label, defaultValue: `已移除「${item.label}」` }),
			duration: 5000,
			action: {
				label: t("common.undo", "撤销"),
				onClick: () => {
					useHomeShortcutsStore.getState().update(previousCards);
				},
			},
		});
	}, [cards, t]);

	const handleAddKeys = useCallback((keys: ShortcutKey[]) => {
		const existing = new Set(cards.map((card) => card.key));
		const additions = keys
			.filter((key) => !existing.has(key))
			.map((key) => ({ key, size: (key === "reminders" ? "wide" : "standard") as "standard" | "wide" }));
		if (additions.length === 0) return;
		const nextCards = [...cards, ...additions];
		useHomeShortcutsStore.getState().update(nextCards);
		const focusPage = Math.floor(pinnedItems.length / 3);
		setShelfPage(focusPage);
		setPreviewPage(focusPage);
	}, [cards, pinnedItems.length]);

	const handleFocusReminder = useCallback((id: string | null, transition: DeckTransition) => {
		setFocusedReminderId(id);
		setDeckTransition(transition);
	}, []);

	const { openNew: openJobNew, openEdit: openJobEdit, dialogProps: jobFormDialogProps } = useJobFormDialog({
		onSaved: (job, mode) => {
			if (mode === "create") {
				handleFocusReminder(job.id, "rise");
			}
		},
	});

	const handleEditItem = useCallback((item: ShortcutCatalogItem) => {
		if (item.key.startsWith("workspace:")) {
			const ws = workspaceById.get(item.key.slice("workspace:".length));
			if (ws) onEdit(ws);
			return;
		}
		if (item.key.startsWith("reminder:")) {
			const job = jobsState.jobs.find((entry) => entry.id === item.key.slice("reminder:".length));
			if (job) openJobEdit(job);
		}
	}, [jobsState.jobs, onEdit, openJobEdit, workspaceById]);

	const handleCompleteReminder = useCallback(async (job: ScheduledJob) => {
		if (completingId) return;
		setCompletingId(job.id);
		try {
			await completeReminderWithUndo({
				job,
				upcoming: upcomingReminders,
				currentFocusedId: focusedReminderId,
				language: i18n.language,
				t,
				onFocusReminder: handleFocusReminder,
				onLastUndo: setLastUndo,
			});
		} catch (err) {
			pushNotice({
				scope: "chat",
				tone: "danger",
				title: i18n.language.startsWith("zh") ? "操作失败" : "Action failed",
				description: err instanceof Error ? err.message : undefined,
			});
		} finally {
			setCompletingId(null);
		}
	}, [completingId, focusedReminderId, handleFocusReminder, i18n.language, t, upcomingReminders]);

	const handleUndoTimelineReminder = useCallback(async (undo: CompletedReminderUndo) => {
		try {
			await useJobsStore.getState().undoCompleteReminder(undo.jobId, undo.snapshot);
			handleFocusReminder(undo.jobId, "prev");
			setLastUndo(null);
		} catch (err) {
			pushNotice({
				scope: "chat",
				tone: "danger",
				title: i18n.language.startsWith("zh") ? "撤销失败" : "Undo failed",
				description: err instanceof Error ? err.message : undefined,
			});
		}
	}, [handleFocusReminder, i18n.language]);

	const handleStartReminderTask = useCallback((job: ScheduledJob) => {
		const prompt = job.prompt?.trim() || job.name;
		if (onUsePrompt) {
			onUsePrompt(prompt, job.workspaceId);
		} else if (job.workspaceId) {
			onSelect(job.workspaceId);
		}
	}, [onSelect, onUsePrompt]);

	const brief = briefVisible ? (
		<>
			<div className="inno-home-divider mb-[15px] mt-[30px] flex flex-none items-center justify-center gap-3.5 text-inno-text-subtle before:h-px before:flex-1 before:bg-[linear-gradient(to_right,transparent,var(--inno-border))] after:h-px after:flex-1 after:bg-[linear-gradient(to_left,transparent,var(--inno-border))] @max-[640px]/welcome:mt-[20px] @max-[640px]/welcome:mb-2.5">
				<Button
					type="button"
					variant="ghost"
					size="xs"
					shape="pill"
					aria-expanded={!briefCollapsed}
					aria-controls="home-brief"
					onClick={() => setBriefCollapsed(!briefCollapsed)}
					className="min-h-0 gap-1 px-2.5 py-[3px] font-normal text-inno-text-subtle"
				>
					{briefCollapsed ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronUp size={13} aria-hidden="true" />}
					<span>
						{briefCollapsed
							? t("home.expandOverview", "显示最近对话与快捷区")
							: t("home.collapseOverview", "收起最近对话与快捷区")}
					</span>
				</Button>
			</div>

			<HomeBrief
				collapsed={briefCollapsed}
				rows={conversationRows}
				onOpenSession={onOpenSession}
				onSelectWorkspace={onSelect}
				onShowAll={() => { if (deckTransition !== "none") setDeckTransition("none"); }}
			>
				<div className="inno-home-brief-right grid min-w-0 grid-rows-[auto_1fr] gap-[19px] @max-[640px]/welcome:gap-3.5 @max-[540px]/welcome:flex @max-[540px]/welcome:flex-col">
					<ShortcutShelf
						items={pinnedItems}
						page={safeShelfPage}
						pageDirection={pageDirection}
						totalPages={shelfTotalPages}
						loading={shelfLoading}
						skeletonCount={Math.min(3, cards.length)}
						disabled={disabled}
						onTurnPage={turnShelfPage}
						onOpenOrganizer={() => {
							setDeckTransition("none");
							setPreviewPage(safeShelfPage);
							setOrganizerOpen(true);
						}}
						onOpenLibrary={() => setLibraryOpen(true)}
					/>

					<ReminderStackCard
						jobs={jobsState.jobs}
						focusedReminderId={focusedReminderId}
						transition={deckTransition}
						completingId={completingId}
						onFocusReminder={handleFocusReminder}
						onSelectReminder={setQuickActionReminder}
						onCompleteReminder={(job) => { void handleCompleteReminder(job); }}
						onOpenTimeline={() => setTimelineOpen(true)}
						onCreateReminder={() => openJobNew(true)}
						onTransitionEnd={() => setDeckTransition("none")}
					/>
				</div>
			</HomeBrief>
		</>
	) : null;

	const organizer = briefVisible && organizerOpen ? (
		<HomeShortcutsOrganizer
			items={pinnedItems}
			previewPage={safePreviewPage}
			pageDirection={pageDirection}
			disabled={disabled}
			onPreviewPageChange={(index) => {
				setPageDirection(index < safePreviewPage ? "previous" : "next");
				setPreviewPage(index);
			}}
			onTurnPreviewPage={turnPreviewPage}
			onReorder={handleReorder}
			onRemove={handleRemove}
			onEditItem={handleEditItem}
			onCreateWorkspace={onCreate}
			onOpenLibrary={() => setLibraryOpen(true)}
			onBack={() => {
				setShelfPage(safePreviewPage);
				setOrganizerOpen(false);
			}}
		/>
	) : null;

	const dialogs = (
		<>
			<ShortcutLibraryDialog
				open={libraryOpen}
				catalog={catalog}
				pinnedKeys={pinnedKeys}
				onClose={() => setLibraryOpen(false)}
				onAddKeys={handleAddKeys}
			/>

			<ReminderTimelineDialog
				open={timelineOpen}
				reminders={upcomingReminders}
				completingId={completingId}
				lastUndo={lastUndo}
				onClose={() => setTimelineOpen(false)}
				onSelectReminder={(job) => {
					handleFocusReminder(job.id, "rise");
					setQuickActionReminder(job);
				}}
				onCompleteReminder={(job) => { void handleCompleteReminder(job); }}
				onUndoComplete={(undo) => { void handleUndoTimelineReminder(undo); }}
				onCreateReminder={() => {
					setTimelineOpen(false);
					openJobNew(true);
				}}
			/>

			<ReminderQuickActionDialog
				job={quickActionReminder}
				completing={Boolean(quickActionReminder && completingId === quickActionReminder.id)}
				onClose={() => setQuickActionReminder(null)}
				onStartTask={handleStartReminderTask}
				onComplete={(job) => { void handleCompleteReminder(job); }}
				onEdit={(job) => openJobEdit(job)}
				onOpenTimeline={() => setTimelineOpen(true)}
			/>

			<JobFormDialog {...jobFormDialogProps} />
		</>
	);

	return {
		briefDisplayMode,
		briefCollapsed,
		organizerOpen: briefVisible && organizerOpen,
		brief,
		organizer,
		dialogs,
	};
}

/** Standalone welcome dashboard entry used by direct unit tests or isolated surfaces. */
export function HomeShortcuts(props: HomeShortcutsProps) {
	const dashboard = useHomeDashboard(props);
	return (
		<>
			{dashboard.organizerOpen && dashboard.organizer ? dashboard.organizer : dashboard.brief}
			{dashboard.dialogs}
		</>
	);
}

// The dashboard hook runs in ChatCenter. Keep local navigation here so opening
// the history does not also render the composer and the rest of the chat.
function HomeBrief({ collapsed, rows, onOpenSession, onSelectWorkspace, onShowAll, children }: {
	collapsed: boolean;
	rows: ConversationRowData[];
	onOpenSession: (id: string) => void;
	onSelectWorkspace: (id: string) => void;
	onShowAll: () => void;
	children: ReactNode;
}) {
	const [showAll, setShowAll] = useState(false);
	const briefRef = useViewMotion(showAll, showAll ? "next" : "previous", showAll ? 1 : 0);
	if (collapsed && showAll) setShowAll(false);
	return (
		<div
			ref={briefRef}
			id="home-brief"
			hidden={collapsed}
			className="inno-stable-scroll -mx-1.5 min-h-0 flex-1 overflow-y-auto pl-1.5 pr-2 pb-5 text-inno-text"
		>
			{showAll ? (
				<AllConversationsView
					rows={rows}
					onBack={() => setShowAll(false)}
					onOpenSession={onOpenSession}
					onSelectWorkspace={onSelectWorkspace}
				/>
			) : (
				<div className="grid grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] gap-7 @max-[640px]/welcome:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] @max-[640px]/welcome:gap-4 @max-[540px]/welcome:flex @max-[540px]/welcome:flex-col @max-[540px]/welcome:gap-5">
					<RecentConversationsCard
						rows={rows}
						onOpenSession={onOpenSession}
						onSelectWorkspace={onSelectWorkspace}
						onShowAll={() => { onShowAll(); setShowAll(true); }}
					/>
					{children}
				</div>
			)}
		</div>
	);
}
