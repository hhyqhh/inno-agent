import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ArrowRight, Check, ChevronRight, Clock, Ellipsis, FolderPlus, Link2, MessageSquare, Plus, Search, X } from "lucide-react";
import { DragDropProvider } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import type { SessionMeta } from "../../api/sessions.js";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import { useShallow } from "zustand/react/shallow";
import { useHomeShortcutsStore, type ShortcutCard, type ShortcutKey } from "../../stores/home-shortcuts-store.js";
import { useJobsStore } from "../../stores/jobs-store.js";
import { useAppStore } from "../../stores/app-store.js";
import { useSessionsStore } from "../../stores/sessions-store.js";
import type { ScheduledJob } from "../../types/jobs.js";
import { isLiveLayoutResizing } from "../hooks.js";
import { Button, cn, Dialog, IconButton, Input, MenuOption, Popover, PopoverContent, PopoverTrigger, SegmentedControl, Select, SelectContent, SelectOption, SelectTrigger, SelectValue, Tooltip, useScrollEdgeFade } from "../ui/index.js";
import { panelDragSensors } from "../ui/PanelDrag.js";
import { WorkspaceFolderIcon } from "./WorkspaceFolderIcon.js";
import { moveShortcut } from "./shortcut-layout.js";

const reminderPrefix = "reminder:";
const workspacePrefix = "workspace:";

const HOME_CARD_BASE =
	"inno-home-card group/card [--inno-home-card-content-top:14px] relative flex flex-col min-h-[108px] min-w-0 [contain:layout_style] border rounded-xl select-none [-webkit-touch-callout:none] transition-[background-color,border-color,box-shadow] duration-[var(--inno-dur-ui)] ease-inno-out motion-reduce:transition-none";

const HOME_COUNT_BADGE =
	"inno-home-shortcuts-count inline-flex items-center justify-center min-w-[18px] h-[18px] px-[5px] rounded-full bg-inno-surface-muted text-inno-text-subtle text-inno-micro tabular-nums leading-none";

const HOME_DETAIL_CHIP =
	"inno-home-detail-chip justify-start max-w-full min-h-[24px] px-[9px] py-0 gap-1 border border-[var(--inno-home-chip-border)] rounded-[6px] bg-[var(--inno-home-chip-bg)] text-xs font-normal text-inno-text-muted enabled:hover:border-inno-border-strong enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text [&>span]:overflow-hidden [&>span]:text-ellipsis [&>span]:whitespace-nowrap";

function SortableShortcut({ card, index, columns, disabled, kind, selected, children }: {
	card: ShortcutCard;
	index: number;
	columns: number;
	disabled: boolean;
	kind: "workspace" | "reminder";
	selected: boolean;
	children: (dragging: boolean) => ReactNode;
}) {
	const { ref, isDragging } = useSortable({
		id: card.key,
		index,
		disabled,
		data: { wholeCard: true },
	});
	return (
		<article
			ref={ref}
			className={cn(
				HOME_CARD_BASE,
				card.size === "wide" && columns > 1 && "col-span-2",
				isDragging
					? "cursor-grabbing z-20 border-inno-accent bg-inno-surface shadow-[0_12px_28px_color-mix(in_srgb,var(--inno-text)_16%,transparent),0_0_0_2px_color-mix(in_srgb,var(--inno-accent)_35%,transparent)] transition-none"
					: selected
						? "border-[color-mix(in_srgb,var(--inno-accent)_34%,var(--inno-border))] bg-[color-mix(in_srgb,var(--inno-accent)_4%,var(--inno-surface))] shadow-[0_1px_2px_color-mix(in_srgb,var(--inno-text)_3%,transparent)] hover:border-[color-mix(in_srgb,var(--inno-accent)_48%,var(--inno-border))] hover:bg-[color-mix(in_srgb,var(--inno-accent)_5%,var(--inno-surface))] hover:shadow-[0_4px_14px_color-mix(in_srgb,var(--inno-text)_5%,transparent)]"
						: "border-[color-mix(in_srgb,var(--inno-text)_9%,transparent)] bg-inno-surface shadow-[0_1px_1px_color-mix(in_srgb,var(--inno-text)_2.5%,transparent),0_2px_6px_color-mix(in_srgb,var(--inno-text)_2%,transparent)] hover:border-inno-border-strong hover:bg-inno-surface hover:shadow-[0_2px_4px_color-mix(in_srgb,var(--inno-text)_4%,transparent),0_8px_20px_color-mix(in_srgb,var(--inno-text)_4.5%,transparent)]",
			)}
			data-shortcut={card.key}
			data-size={card.size}
			data-kind={kind}
			data-dragging={isDragging || undefined}
			aria-current={selected || undefined}
		>
			{children(isDragging)}
		</article>
	);
}

export function HomeShortcuts({ workspaces, workspacesLoading = false, selectedId, onSelect, onOpenSession, onCreate, onEdit, disabled }: {
	workspaces: WorkspaceMeta[];
	workspacesLoading?: boolean;
	selectedId: string | null;
	onSelect: (id: string) => void;
	onOpenSession?: (sessionId: string) => void;
	onCreate: () => void;
	onEdit: (workspace: WorkspaceMeta) => void;
	disabled?: boolean;
}) {
	const { t, i18n } = useTranslation();
	const cards = useHomeShortcutsStore((s) => s.cards);
	const jobsState = useJobsStore(useShallow((s) => ({ jobs: s.jobs, hasLoaded: s.hasLoaded })));
	const jobs = jobsState.jobs;
	const jobsLoading = !jobsState.hasLoaded;
	const sessions = useSessionsStore((s) => s.sessions);
	const [picker, setPicker] = useState(false);
	const [openMenu, setOpenMenu] = useState<ShortcutKey>();
	const [query, setQuery] = useState("");
	const [range, setRange] = useState("week");
	const [columns, setColumns] = useState(3);
	const columnsRef = useRef(3);
	const pendingFlipRectsRef = useRef<Map<string, DOMRect> | null>(null);
	const activeFlipAnimationsRef = useRef<Set<Animation>>(new Set());
	const board = useRef<HTMLDivElement>(null);
	useScrollEdgeFade(board);
	const pickerList = useRef<HTMLDivElement>(null);
	const pendingFocus = useRef<ShortcutKey | undefined>(undefined);
	const addButton = useRef<HTMLButtonElement>(null);

	const visibleWorkspaces = useMemo(
		() => workspaces.filter((item) => !item.isTemp && !item.id.startsWith("channel-")),
		[workspaces],
	);
	const reminders = useMemo(
		() => jobs.filter((job) => job.taskType === "push_reminder" || job.taskType === "check_in_reminder"),
		[jobs],
	);
	const workspaceByKey = useMemo(
		() => new Map<string, WorkspaceMeta>(visibleWorkspaces.map((item) => [workspacePrefix + item.id, item])),
		[visibleWorkspaces],
	);
	const reminderByKey = useMemo(
		() => new Map<string, ScheduledJob>(reminders.map((item) => [reminderPrefix + item.id, item])),
		[reminders],
	);
	const latestSessionByWorkspace = useMemo(() => {
		const sessionById = new Map<string, SessionMeta>(sessions.map((item) => [item.id, item]));
		const map = new Map<string, SessionMeta>();
		for (const ws of visibleWorkspaces) {
			let latest: SessionMeta | undefined;
			for (const sid of ws.sessionIds ?? []) {
				const session = sessionById.get(sid);
				if (!session || session.archived) continue;
				if (!latest || +new Date(session.updatedAt) > +new Date(latest.updatedAt)) latest = session;
			}
			if (latest) map.set(ws.id, latest);
		}
		return map;
	}, [sessions, visibleWorkspaces]);
	// Cold start reads pinned card keys synchronously from localStorage while workspaces/jobs load
	// asynchronously; keep unresolved pinned cards as skeletons until their source finishes loading
	// so the board does not flash the empty state.
	const isCardPending = (card: ShortcutCard) =>
		(card.key.startsWith(workspacePrefix) && workspacesLoading && !workspaceByKey.has(card.key))
		|| (card.key.startsWith(reminderPrefix) && jobsLoading && !reminderByKey.has(card.key));
	const arranged = cards.filter((card) =>
		card.key === "reminders" || workspaceByKey.has(card.key) || reminderByKey.has(card.key) || isCardPending(card));
	const hasPending = arranged.some(isCardPending);
	const usedSlots = arranged.reduce((sum, card) => sum + (columns > 1 && card.size === "wide" ? 2 : 1), 0);
	const showAddSlot = arranged.length > 0 && !hasPending && columns > 1 && usedSlots % columns !== 0;

	useEffect(() => {
		void useJobsStore.getState().load();
		const refresh = () => { if (!document.hidden) void useJobsStore.getState().load(); };
		const timer = window.setInterval(refresh, 30_000);
		window.addEventListener("focus", refresh);
		return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); };
	}, []);

	useLayoutEffect(() => {
		const element = board.current;
		if (!element) return;
		const target = element;
		let settleTimer = 0;
		const computeColumns = (width: number) => (width < 360 ? 1 : width < 550 ? 2 : 3);
		const flipSelector = "[data-shortcut], .inno-home-add-slot";
		const flipKeyOf = (el: HTMLElement) => el.dataset.shortcut ?? "__add-slot__";
		function cancelActiveFlipAnimations() {
			for (const anim of activeFlipAnimationsRef.current) {
				anim.cancel();
			}
			activeFlipAnimationsRef.current.clear();
		}
		// Snapshot card rects right before a column-count change so the post-render
		// layout effect can run a single compositor-only FLIP transform transition.
		function captureFlipPositions() {
			if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return;
			if (target.querySelector("[data-dragging]")) return;
			const rects = new Map<string, DOMRect>();
			for (const item of target.querySelectorAll<HTMLElement>(flipSelector)) {
				rects.set(flipKeyOf(item), item.getBoundingClientRect());
			}
			cancelActiveFlipAnimations();
			pendingFlipRectsRef.current = rects.size > 0 ? rects : null;
		}
		function commitColumns(next: number, animate: boolean) {
			if (next === columnsRef.current) return;
			if (animate) captureFlipPositions();
			columnsRef.current = next;
			setColumns(next);
		}
		function applyWidth(width: number, animate = true) {
			if (!width) return;
			const next = computeColumns(width);
			if (settleTimer) {
				window.clearTimeout(settleTimer);
				settleTimer = 0;
			}
			// Defer column state updates while the window is actively resizing or expanding so
			// DragDropProvider and card sortables do not reconcile mid-drag (e.g. 60ms+ hitch on shrink).
			if (isLiveLayoutResizing() || target.closest(".app-layout[data-window-expanding]")) {
				settleTimer = window.setTimeout(() => {
					settleTimer = 0;
					if (target.isConnected && target.clientWidth) {
						commitColumns(computeColumns(target.clientWidth), animate);
					}
				}, 140);
				return;
			}
			commitColumns(next, animate);
		}
		applyWidth(element.clientWidth, false);
		if (typeof ResizeObserver !== "function") {
			const onResize = () => applyWidth(element.clientWidth, true);
			window.addEventListener("resize", onResize);
			return () => {
				if (settleTimer) window.clearTimeout(settleTimer);
				cancelActiveFlipAnimations();
				window.removeEventListener("resize", onResize);
			};
		}
		// Read contentRect from the observer entry to avoid forced synchronous reflows during window resize.
		const observer = new ResizeObserver((entries) => {
			const entryWidth = entries[0]?.contentRect.width;
			applyWidth(entryWidth || element.clientWidth, true);
		});
		observer.observe(element);
		return () => {
			if (settleTimer) window.clearTimeout(settleTimer);
			cancelActiveFlipAnimations();
			observer.disconnect();
		};
	}, []);

	useLayoutEffect(() => {
		const previousRects = pendingFlipRectsRef.current;
		pendingFlipRectsRef.current = null;
		const element = board.current;
		if (!previousRects || !element) return;
		const moves: Array<{ item: HTMLElement; dx: number; dy: number }> = [];
		// Batch all getBoundingClientRect reads before starting animations to avoid layout thrashing.
		for (const item of element.querySelectorAll<HTMLElement>("[data-shortcut], .inno-home-add-slot")) {
			if (item.hasAttribute("data-dragging") || typeof item.animate !== "function") continue;
			const key = item.dataset.shortcut ?? "__add-slot__";
			const prev = previousRects.get(key);
			if (!prev) continue;
			const next = item.getBoundingClientRect();
			const dx = prev.left - next.left;
			const dy = prev.top - next.top;
			if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
			moves.push({ item, dx, dy });
		}
		for (const { item, dx, dy } of moves) {
			const anim = item.animate(
				[
					{ transform: `translate3d(${dx}px, ${dy}px, 0)` },
					{ transform: "translate3d(0, 0, 0)" },
				],
				{
					duration: 220,
					easing: "cubic-bezier(0.23, 1, 0.32, 1)",
				},
			);
			if (!anim) continue;
			activeFlipAnimationsRef.current.add(anim);
			const cleanup = () => { activeFlipAnimationsRef.current.delete(anim); };
			anim.onfinish = cleanup;
			anim.oncancel = cleanup;
		}
	}, [columns]);

	useLayoutEffect(() => {
		if (picker && pickerList.current) pickerList.current.scrollTop = 0;
	}, [picker]);

	useLayoutEffect(() => {
		if (!pendingFocus.current) return;
		const key = pendingFocus.current;
		pendingFocus.current = undefined;
		Array.from(board.current?.querySelectorAll<HTMLElement>("[data-card-menu]") ?? [])
			.find((element) => element.dataset.cardMenu === key)?.focus();
	}, [cards]);

	function reorder(next: ShortcutCard[], focus?: ShortcutKey) {
		const shown = new Set(next.map((card) => card.key));
		let index = 0;
		pendingFocus.current = focus;
		useHomeShortcutsStore.getState().update(cards.map((card) => shown.has(card.key) ? next[index++] : card));
	}

	function openJobs(id?: string | null) {
		useJobsStore.getState().requestReminderEditor(id);
		useAppStore.getState().setPage("jobs");
	}

	const dateFormat = useMemo(() => new Intl.DateTimeFormat(i18n.language, { month: "short", day: "numeric" }), [i18n.language]);
	const timeFormat = useMemo(() => new Intl.DateTimeFormat(i18n.language, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }), [i18n.language]);
	const today = new Date();
	const end = new Date(today.getFullYear(), today.getMonth(), today.getDate() + (range === "today" ? 1 : 7));
	const upcoming = reminders.filter((job) => job.enabled && job.nextRunAt && +new Date(job.nextRunAt) < +end)
		.sort((a, b) => +new Date(a.nextRunAt!) - +new Date(b.nextRunAt!)).slice(0, 3);

	const clock = (value?: string, variant: "meta" | "row" = "meta") => {
		const date = value ? new Date(value) : undefined;
		return date && Number.isFinite(+date) ? (
			<time
				dateTime={value}
				className={cn(
					"inno-home-time inline-grid grid-cols-[auto_5ch] gap-1.5 tabular-nums whitespace-nowrap",
					variant === "meta" ? "text-start" : "text-end text-inno-text-muted",
				)}
			>
				<span>{dateFormat.format(date)}</span>
				<span>{timeFormat.format(date)}</span>
			</time>
		) : null;
	};

	const shortTime = (value?: string) => {
		const date = value ? new Date(value) : undefined;
		if (!date || !Number.isFinite(+date)) return null;
		const sameDay = date.getFullYear() === today.getFullYear()
			&& date.getMonth() === today.getMonth()
			&& date.getDate() === today.getDate();
		return <time dateTime={value} className="inno-home-session-time flex-none text-inno-micro tabular-nums opacity-85 whitespace-nowrap">{sameDay ? timeFormat.format(date) : dateFormat.format(date)}</time>;
	};

	const normalizedQuery = query.trim().toLowerCase();
	const matchesQuery = (label: string, meta = "") =>
		!normalizedQuery || label.toLowerCase().includes(normalizedQuery) || meta.toLowerCase().includes(normalizedQuery);
	const pickerGroups = [
		{
			id: "overview",
			heading: t("home.groupOverview"),
			items: [{ key: "reminders" as const, label: t("home.upcoming"), meta: "", kind: "reminder" as const }]
				.filter((item) => matchesQuery(item.label, item.meta)),
		},
		{
			id: "workspaces",
			heading: t("home.groupWorkspaces"),
			items: visibleWorkspaces
				.map((workspace) => {
					const skillCount = new Set([...(workspace.skillNames ?? []), ...(workspace.privateSkillNames ?? [])]).size;
					const linkCount = workspace.linkedWorkspaceIds?.filter((id) => workspaceByKey.has(workspacePrefix + id)).length ?? 0;
					const summary = workspace.purpose?.trim() || [
						skillCount ? t("home.skillCount", { count: skillCount }) : "",
						linkCount ? t("home.linkCount", { count: linkCount }) : "",
					].filter(Boolean).join(" · ");
					return { key: `workspace:${workspace.id}` as const, label: workspace.name, meta: summary, kind: "workspace" as const };
				})
				.filter((item) => matchesQuery(item.label, item.meta)),
		},
		{
			id: "reminders",
			heading: t("home.groupReminders"),
			items: reminders
				.map((job) => ({
					key: `reminder:${job.id}` as const,
					label: job.name,
					meta: job.enabled ? "" : t("common.disabled"),
					kind: "reminder" as const,
				}))
				.filter((item) => matchesQuery(item.label, item.meta)),
		},
	].filter((group) => group.items.length > 0);

	return <section className="inno-home-shortcuts flex flex-auto flex-col min-h-0 mt-7" aria-label={t("home.shortcuts")}>
		<header className="inno-home-shortcuts-header flex flex-none flex-wrap items-center justify-between gap-2 mb-2.5">
			<div className="inno-home-shortcuts-title inline-flex items-center gap-1.5">
				<h2 className="text-xs font-medium tracking-wide text-[var(--inno-text-subtle)]">{t("home.shortcuts")}</h2>
				{arranged.length > 0 ? <span className={HOME_COUNT_BADGE}>{arranged.length}</span> : null}
			</div>
			<div className="inno-home-shortcuts-actions inline-flex items-center flex-wrap gap-1">
				<Button variant="ghost" size="xs" onClick={onCreate} disabled={disabled}><FolderPlus size={14} />{t("workspace.newWorkspace")}</Button>
				<Button ref={addButton} variant="ghost" size="xs" onClick={() => { setQuery(""); setPicker(true); }} disabled={disabled}><Plus size={14} />{t("home.addCard")}</Button>
			</div>
		</header>
		<DragDropProvider sensors={panelDragSensors}
			onDragEnd={({ operation: { source }, canceled }) => {
				if (canceled || !isSortable(source) || arranged[source.initialIndex]?.key !== source.id) return;
				const { initialIndex, index } = source;
				if (initialIndex === index || !arranged[index]) return;
				const next = [...arranged];
				const [moved] = next.splice(initialIndex, 1);
				next.splice(index, 0, moved);
				reorder(next);
			}}>
		<div
			className={cn(
				"inno-home-board inno-scroll-edge-fade flex-[0_1_auto] min-h-0 grid auto-rows-max content-start gap-2.5 -mx-1 pt-0.5 px-1 pb-[var(--inno-scroll-bottom-fade-size)] overflow-x-hidden overflow-y-auto overscroll-contain [scrollbar-width:thin] [scrollbar-color:var(--inno-scrollbar-thumb)_transparent] [scrollbar-gutter:stable] [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar]:h-2 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:border-2 [&::-webkit-scrollbar-thumb]:border-transparent [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-[var(--inno-scrollbar-thumb)] [&::-webkit-scrollbar-thumb]:bg-clip-padding hover:[&::-webkit-scrollbar-thumb]:bg-[var(--inno-scrollbar-thumb-hover)] hover:[&::-webkit-scrollbar-thumb]:bg-clip-padding",
				columns === 1 ? "grid-cols-1" : columns === 2 ? "grid-cols-2" : "grid-cols-3",
				arranged.length > 0 && "grid-flow-dense pt-1 gap-y-3",
			)}
			data-columns={columns}
			data-has-cards={arranged.length > 0 ? "true" : undefined}
			aria-busy={hasPending || undefined}
			ref={board}
		>
			{arranged.map((card, index) => {
				if (isCardPending(card)) {
					return <article
						key={card.key}
						className={cn(
							HOME_CARD_BASE,
							"inno-home-card-skeleton border-[color-mix(in_srgb,var(--inno-text)_9%,transparent)] bg-inno-surface shadow-[0_1px_1px_color-mix(in_srgb,var(--inno-text)_2.5%,transparent),0_2px_6px_color-mix(in_srgb,var(--inno-text)_2%,transparent)] px-3.5 py-3 gap-3 pointer-events-none",
							card.size === "wide" && columns > 1 && "col-span-2",
						)}
						data-size={card.size}
						data-skeleton="true"
						aria-hidden="true"
					>
						<div className="inno-home-card-skeleton-header flex items-center gap-2">
							<span className="inno-home-card-skeleton-icon inno-skeleton block w-6 h-6 flex-none rounded-[6px]" />
							<span className="inno-home-card-skeleton-title inno-skeleton block w-[56%] h-[14px] rounded" />
						</div>
						<span className="inno-home-card-skeleton-meta inno-skeleton block w-[38%] h-3 rounded" />
					</article>;
				}
				const workspace = workspaceByKey.get(card.key);
				const reminder = reminderByKey.get(card.key);
				const title = workspace?.name ?? reminder?.name ?? t("home.upcoming");
				const linked = workspace?.linkedWorkspaceIds?.flatMap((id) => workspaceByKey.get(workspacePrefix + id) ?? []) ?? [];
				const workspaceSkills = workspace
					? [...new Set([...(workspace.skillNames ?? []), ...(workspace.privateSkillNames ?? [])])]
					: [];
				const latestSession = workspace ? latestSessionByWorkspace.get(workspace.id) : undefined;
				const metaParts = workspace ? [
					workspaceSkills.length ? t("home.skillCount", { count: workspaceSkills.length }) : "",
					linked.length ? t("home.linkCount", { count: linked.length }) : "",
				].filter(Boolean).join(" · ") : "";
				const back = moveShortcut(arranged, index, index - 1, columns);
				const forward = moveShortcut(arranged, index, index + 1, columns);
				const selected = Boolean(workspace?.id && workspace.id === selectedId);
				const workspacePurpose = workspace?.purpose?.trim() || "";
				const showWideDetails = Boolean(workspace && card.size === "wide" && (linked.length || workspaceSkills.length));
				const hasSessionAction = Boolean(workspace && latestSession);
				const showMetaText = Boolean(metaParts && !(showWideDetails && workspacePurpose));
				const cardHit = <Button
					variant="ghost"
					className={cn(
						"inno-home-card-hit flex-[1_0_auto] flex-col items-stretch justify-start gap-[7px] min-w-0 h-auto px-3.5 pt-[var(--inno-home-card-content-top)] border-0 rounded-[11px] bg-transparent text-start whitespace-normal enabled:hover:bg-transparent",
						hasSessionAction ? "has-session-action pb-2.5" : "pb-3",
					)}
					onClick={() => workspace ? onSelect(workspace.id) : openJobs(reminder!.id)}
					disabled={disabled && Boolean(workspace)}
				>
					<span className="inno-home-card-title flex items-center gap-2 min-w-0">
						<span
							className={cn(
								"inno-home-card-icon inline-flex flex-none items-center justify-center w-5 h-5 bg-transparent transition-colors duration-[var(--inno-dur-ui)] ease-inno-out",
								workspace && selected ? "text-inno-accent" : "text-inno-text-muted",
							)}
							data-kind={workspace ? "workspace" : "reminder"}
							aria-hidden="true"
						>
							{workspace ? <WorkspaceFolderIcon /> : <Clock size={16} strokeWidth={1.5} />}
						</span>
						<strong className="inno-home-card-name line-clamp-2 text-inno-caption font-medium leading-[1.35] text-inno-text whitespace-normal [overflow-wrap:anywhere]">{title}</strong>
					</span>
					{workspace ? <>
						{workspacePurpose ? <span className="inno-home-card-note line-clamp-2 [overflow-wrap:anywhere] text-xs font-normal leading-[1.48] text-inno-text-subtle">{workspacePurpose}</span> : null}
						{showMetaText ? <span className="inno-home-card-meta text-xs font-normal leading-[1.3] text-inno-text-subtle [overflow-wrap:anywhere] empty:hidden">{metaParts}</span>
							: !latestSession && !workspacePurpose && !showWideDetails ? <span className="inno-home-card-placeholder text-xs font-normal leading-[1.3] text-inno-text-subtle [overflow-wrap:anywhere]">{t("home.noSessions")}</span> : null}
					</> : <span className="inno-home-card-meta text-xs font-normal leading-[1.3] text-inno-text-subtle [overflow-wrap:anywhere] empty:hidden">{reminder?.enabled ? clock(reminder.nextRunAt, "meta") ?? t("home.noReminders") : t("common.disabled")}</span>}
				</Button>;
				return <SortableShortcut key={card.key} card={card} index={index} columns={columns} disabled={hasPending}
					kind={workspace ? "workspace" : "reminder"} selected={selected}>
					{(dragging) => <>
					<div className={cn(
						"inno-home-card-menu absolute top-2 end-2 z-[1] flex items-center rounded-lg opacity-0 pointer-events-none transition-opacity duration-[var(--inno-dur-fast)] ease-inno-out motion-reduce:transition-none group-hover/card:opacity-100 group-hover/card:pointer-events-auto group-has-[:focus-visible]/card:opacity-100 group-has-[:focus-visible]/card:pointer-events-auto has-[[aria-expanded=true]]:opacity-100 has-[[aria-expanded=true]]:pointer-events-auto [@media(hover:none)]:opacity-100 [@media(hover:none)]:pointer-events-auto",
						(dragging || openMenu === card.key) && "opacity-100 pointer-events-auto",
					)}>
						<Popover open={openMenu === card.key} onOpenChange={(open) => setOpenMenu(open ? card.key : undefined)}>
							<PopoverTrigger asChild><IconButton size="xs" aria-label={t("home.cardOptions", { name: title })} data-card-menu={card.key} data-card-control><Ellipsis size={14} aria-hidden="true" /></IconButton></PopoverTrigger>
							<PopoverContent align="end" side="bottom" sideOffset={4} className="inno-home-card-popover grid gap-1 p-1.5 min-w-[176px] [&>button]:justify-start">
								{workspace || reminder ? <Button variant="ghost" size="xs" onClick={() => { setOpenMenu(undefined); workspace ? onEdit(workspace) : openJobs(reminder!.id); }}>{t(workspace ? "home.editWorkspace" : "home.editReminder")}</Button> : null}
								<div className="inno-home-options-row flex items-center justify-between gap-2 px-1.5 text-xs text-inno-text-muted"><span>{t("home.width")}</span>
									<SegmentedControl<ShortcutCard["size"]> shape="pill" size="compact" value={card.size} ariaLabel={t("home.width")} items={[{ value: "standard", label: t("home.standard") }, { value: "wide", label: t("home.wide") }]}
										onValueChange={(size) => { setOpenMenu(undefined); useHomeShortcutsStore.getState().update(cards.map((item) => item.key === card.key ? { ...item, size } : item)); }} />
								</div>
								<div className="inno-home-options-row flex items-center justify-between gap-2 px-1.5 text-xs text-inno-text-muted"><span>{t("home.order")}</span><div className="flex">
									<IconButton size="xs" aria-label={t("home.moveBack")} disabled={!back} onClick={() => { setOpenMenu(undefined); if (back) reorder(back, card.key); }}><ArrowLeft size={14} /></IconButton>
									<IconButton size="xs" aria-label={t("home.moveForward")} disabled={!forward} onClick={() => { setOpenMenu(undefined); if (forward) reorder(forward, card.key); }}><ArrowRight size={14} /></IconButton>
								</div></div>
								<Button variant="ghost" size="xs" className="border-t border-inno-border pt-1 text-[var(--inno-danger)]" onClick={() => { setOpenMenu(undefined); useHomeShortcutsStore.getState().update(cards.filter((item) => item.key !== card.key)); addButton.current?.focus(); }}><X size={14} />{t("home.remove")}</Button>
							</PopoverContent>
						</Popover>
					</div>
					{workspace || reminder ? <>
						<div className={showWideDetails
							? cn("inno-home-wide grid flex-1 min-w-0", columns === 1 ? "grid-cols-[minmax(0,1fr)]" : "grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]")
							: "inno-home-card-main flex flex-1 min-w-0"
						}>
							<div className="inno-home-card-body flex flex-1 flex-col min-w-0">
								{workspace && workspacePurpose ? (
									<Tooltip
										label={workspace.name}
										description={workspacePurpose}
										side="top"
										sideOffset={8}
										open={dragging || openMenu === card.key ? false : undefined}
									>
										{cardHit}
									</Tooltip>
								) : cardHit}
							</div>
							{showWideDetails && workspace ? <div
								data-card-control
								className={cn(
									"inno-home-card-details flex flex-row flex-wrap content-center items-center gap-1.5 min-w-0",
									columns === 1
										? "mt-0 mx-3.5 mb-3 px-0 pt-2.5 border-s-0 border-t border-[var(--inno-home-card-divider)]"
										: "my-3.5 px-3.5 border-s border-[var(--inno-home-card-divider)]",
								)}
							>
								{workspaceSkills.slice(0, 2).map((name) => (
									<Button key={name} variant="ghost" size="xs" className={HOME_DETAIL_CHIP} onClick={() => onEdit(workspace)}>
										<span className="inno-home-detail-slash flex-none font-[ui-monospace,SFMono-Regular,Menlo,monospace] text-inno-micro opacity-85" aria-hidden="true">/</span>
										<span>{name}</span>
									</Button>
								))}
								{linked.slice(0, 2).map((item) => (
									<Button key={item.id} variant="ghost" size="xs" className={HOME_DETAIL_CHIP} disabled={disabled} onClick={() => onSelect(item.id)}>
										<Link2 size={11} strokeWidth={1.6} className="inno-home-detail-icon flex-none opacity-65" aria-hidden="true" />
										<span>{item.name}</span>
									</Button>
								))}
							</div> : null}
						</div>
						{workspace && latestSession ? (
							<button
								type="button"
								data-card-control
								className="inno-home-card-session-btn group/session flex flex-none items-center gap-1.5 w-full min-w-0 m-0 py-2 px-3.5 border-0 border-t border-[var(--inno-home-card-divider)] rounded-b-[11px] bg-[var(--inno-home-footer-bg)] text-inno-text-subtle text-xs font-normal leading-[1.3] text-start cursor-pointer transition-[background-color,color] duration-[var(--inno-dur-fast)] ease-inno-out enabled:hover:bg-[var(--inno-home-footer-hover)] enabled:hover:text-inno-text focus-visible:outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--inno-accent)] disabled:cursor-not-allowed disabled:opacity-[0.56] [&>svg]:flex-none [&>svg]:opacity-[0.62]"
								disabled={disabled}
								onClick={() => onOpenSession?.(latestSession.id)}
							>
								<MessageSquare size={12} strokeWidth={1.5} aria-hidden="true" />
								<span className="inno-home-card-session-title flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{latestSession.name || latestSession.preview}</span>
								{shortTime(latestSession.updatedAt)}
								<ChevronRight
									size={12}
									strokeWidth={1.6}
									className={cn(
										"inno-home-session-arrow opacity-45! transition-[opacity,transform] duration-[var(--inno-dur-fast)] ease-inno-out motion-reduce:transition-none group-focus-visible/session:opacity-[0.92]! group-focus-visible/session:[transform:translateX(2px)] motion-reduce:group-focus-visible/session:[transform:none]",
										!disabled && "group-hover/session:opacity-[0.92]! group-hover/session:[transform:translateX(2px)] motion-reduce:group-hover/session:[transform:none]",
									)}
									aria-hidden="true"
								/>
							</button>
						) : null}
					</> : <>
						<div className={cn(
							"inno-home-overview-header flex items-center justify-between pt-[var(--inno-home-card-content-top)] px-3 pb-1 gap-1.5",
							card.size === "standard" && "flex-wrap gap-y-1",
						)} data-card-control>
							<span className={cn(
								"inno-home-card-title flex items-center gap-2 min-w-0",
								card.size === "standard" && "flex-[1_0_100%]",
							)}>
								<span className="inno-home-card-icon inline-flex flex-none items-center justify-center w-5 h-5 bg-transparent text-inno-text-muted transition-colors duration-[var(--inno-dur-ui)] ease-inno-out" data-kind="reminder" aria-hidden="true"><Clock size={16} strokeWidth={1.5} /></span>
								<strong className="inno-home-card-name line-clamp-2 text-inno-caption font-medium leading-[1.35] text-inno-text whitespace-normal [overflow-wrap:anywhere]">{title}</strong>
							</span>
							<Select value={range} onValueChange={setRange}>
								<SelectTrigger
									aria-label={t("home.reminderRange")}
									className={cn(
										"inno-home-range flex-none min-h-[28px] py-0.5 px-1.5 gap-1 border-transparent rounded-[6px] bg-transparent text-xs leading-[1.2] text-inno-text-muted whitespace-nowrap",
										card.size === "standard" && "-ms-1.5",
									)}
								>
									<SelectValue />
								</SelectTrigger>
								<SelectContent><SelectOption value="today" label={t("home.today")} /><SelectOption value="week" label={t("home.nextWeek")} /></SelectContent>
							</Select>
						</div>
						<div className="inno-home-reminder-list grid gap-0.5 px-1.5">
							{upcoming.length ? upcoming.map((job) => <Button variant="ghost" size="xs" key={job.id} className="inno-home-reminder-row flex justify-between gap-1.5 w-full [&>span]:overflow-hidden [&>span]:text-ellipsis [&>span]:whitespace-nowrap" onClick={() => openJobs(job.id)}><span>{job.name}</span>{clock(job.nextRunAt, "row")}</Button>) : <p className="text-xs text-[var(--inno-text-muted)] px-2 py-1">{t("home.noReminders")}</p>}
						</div>
						<footer className="inno-home-reminder-footer flex items-center justify-between gap-2 mt-auto pt-1 px-1.5 pb-1.5 flex-wrap text-inno-accent" data-card-control>
							<Button variant="ghost" size="xs" onClick={() => openJobs()}>{t("home.allReminders")}</Button>
							<Button variant="ghost" size="xs" onClick={() => openJobs(null)}><Plus size={14} />{t("home.newReminder")}</Button>
						</footer>
					</>}
					</>}
				</SortableShortcut>;
			})}
			{showAddSlot ? <button type="button" className="inno-home-add-slot flex flex-col items-center justify-center gap-1 min-h-[108px] p-3 border border-dashed border-[color-mix(in_srgb,var(--inno-border-strong)_72%,transparent)] rounded-xl bg-transparent text-inno-text-subtle text-xs cursor-pointer transition-[border-color,background-color,color] duration-[var(--inno-dur-ui)] ease-inno-out enabled:hover:border-inno-border-strong enabled:hover:bg-[var(--inno-home-footer-bg)] enabled:hover:text-inno-text-muted focus-visible:outline-none focus-visible:border-inno-accent focus-visible:shadow-inno-ring disabled:cursor-not-allowed disabled:opacity-[0.52]" aria-label={t("home.emptyAction")} disabled={disabled} onClick={() => { setQuery(""); setPicker(true); }}>
				<Plus size={14} aria-hidden="true" />
				<span aria-hidden="true">{t("home.addCard")}</span>
			</button> : null}
			{!arranged.length ? <button type="button" className="inno-home-empty group/empty col-span-full flex flex-col items-center justify-center gap-1 w-full min-h-[84px] p-4 border border-dashed border-inno-border rounded-xl bg-[color-mix(in_srgb,var(--inno-surface-muted)_35%,transparent)] text-inno-text-muted text-center cursor-pointer transition-[background-color,border-color,color] duration-[var(--inno-dur-ui)] ease-inno-out enabled:hover:border-inno-border-strong enabled:hover:bg-[color-mix(in_srgb,var(--inno-surface-muted)_65%,transparent)] focus-visible:outline-none focus-visible:border-inno-accent focus-visible:shadow-inno-ring disabled:cursor-not-allowed disabled:opacity-[0.56]" disabled={disabled} onClick={() => { setQuery(""); setPicker(true); }}>
				<span className={cn(
					"inno-home-empty-icon inline-flex items-center justify-center w-6 h-6 mb-0.5 rounded-full bg-inno-surface-muted text-inno-text-subtle transition-[background-color,color] duration-[var(--inno-dur-ui)] ease-inno-out",
					!disabled && "group-hover/empty:bg-inno-accent-soft group-hover/empty:text-inno-accent",
				)} aria-hidden="true"><Plus size={15} /></span>
				<span className="inno-home-empty-text text-inno-caption font-medium text-inno-text-muted">{t("home.empty")}</span>
				<span className={cn("inno-home-empty-action text-xs text-inno-text-subtle", !disabled && "group-hover/empty:text-inno-accent")}>{t("home.emptyAction")}</span>
			</button> : null}
		</div>
		</DragDropProvider>
		{picker ? <Dialog label={t("home.addCard")} className="inno-confirm-dialog inno-home-dialog inno-home-picker-dialog flex flex-col w-[min(468px,calc(100vw-24px))] max-h-[85dvh] overflow-hidden border border-[color-mix(in_srgb,var(--inno-text)_10%,transparent)] rounded-[14px] bg-inno-bg text-inno-text shadow-inno-panel" onClose={() => setPicker(false)}>
			<div className="inno-home-picker-top flex-none flex flex-col gap-2.5 px-4 pt-4 pb-3.5 border-b border-[color-mix(in_srgb,var(--inno-border)_78%,transparent)]">
				<header className="inno-home-picker-header flex items-center justify-between gap-2">
					<h2 className="text-base font-semibold tracking-tight">{t("home.addCard")}</h2>
					<IconButton size="xs" aria-label={t("common.close")} onClick={() => setPicker(false)}><X size={15} /></IconButton>
				</header>
				<div className="inno-home-picker-search flex-none">
					<div className="relative">
						<Search size={14} className="inno-ui-input-leading-adornment pointer-events-none absolute left-2 top-1/2 z-[1] -translate-y-1/2 text-inno-text-subtle" aria-hidden="true" />
						<Input
							className="inno-home-picker-search-input h-9 border-transparent rounded-[9px] bg-[color-mix(in_srgb,var(--inno-surface-muted)_82%,transparent)] text-inno-caption enabled:hover:border-[color-mix(in_srgb,var(--inno-border-strong)_62%,transparent)] focus:border-[color-mix(in_srgb,var(--inno-border-strong)_88%,transparent)] focus-visible:border-[color-mix(in_srgb,var(--inno-border-strong)_88%,transparent)] focus:bg-[color-mix(in_srgb,var(--inno-surface-muted)_64%,var(--inno-surface))]"
							hasLeadingAdornment
							hasTrailingAdornment={Boolean(query)}
							data-autofocus
							autoFocus
							value={query}
							aria-label={t("home.searchCards")}
							placeholder={t("home.searchCards")}
							onChange={(event) => setQuery(event.target.value)}
						/>
						{query ? (
							<IconButton
								size="compact"
								className="inno-home-picker-clear absolute inset-y-0 end-1.5 my-auto inline-flex items-center justify-center w-[22px] h-[22px] border-0 rounded-[6px] bg-transparent text-inno-text-subtle cursor-pointer transition-[background-color,color] duration-[var(--inno-dur-fast)] ease-inno-out enabled:hover:bg-[color-mix(in_srgb,var(--inno-text)_8%,transparent)] enabled:hover:text-inno-text"
								aria-label={t("globalSearch.clear")}
								onClick={() => setQuery("")}
							>
								<X size={13} aria-hidden="true" />
							</IconButton>
						) : null}
					</div>
				</div>
			</div>
			<div ref={pickerList} className="inno-home-picker-list flex-auto min-h-[160px] max-h-[min(460px,60dvh)] overflow-y-auto [overflow-anchor:none] overscroll-contain pt-2.5 px-2.5 pb-3 flex flex-col gap-3 [scrollbar-width:thin] [scrollbar-color:var(--inno-scrollbar-thumb)_transparent] [scrollbar-gutter:stable] [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:border-2 [&::-webkit-scrollbar-thumb]:border-transparent [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-[var(--inno-scrollbar-thumb)] [&::-webkit-scrollbar-thumb]:bg-clip-padding hover:[&::-webkit-scrollbar-thumb]:bg-[var(--inno-scrollbar-thumb-hover)] hover:[&::-webkit-scrollbar-thumb]:bg-clip-padding">
				{pickerGroups.length ? pickerGroups.map((group) => (
					<div key={group.id} className="inno-home-picker-group flex-none flex flex-col gap-1">
						<div className="inno-home-picker-group-label flex items-center justify-between gap-2 pt-0.5 px-2.5 pb-1 text-inno-micro font-medium tracking-[0.02em] text-inno-text-subtle">
							<span>{group.heading}</span>
							<span className="inno-home-picker-group-count tabular-nums opacity-85">{group.items.length}</span>
						</div>
						<div className="inno-home-picker-items flex flex-col gap-0.5">
							{group.items.map((item) => {
								const added = cards.some((card) => card.key === item.key);
								return <MenuOption
									key={item.key}
									className={cn(
										"inno-home-picker-item group/picker flex items-center justify-start gap-2.5 w-full min-h-[40px] py-1.5 px-2.5 rounded-[9px] text-start",
										added && "disabled:opacity-100 disabled:cursor-default",
									)}
									data-added={added || undefined}
									disabled={added}
									onClick={() => useHomeShortcutsStore.getState().add(item.key)}
								>
									<span className="inno-home-picker-icon inline-flex flex-none items-center justify-center w-[22px] h-[22px] bg-transparent text-inno-text-muted" data-kind={item.kind} aria-hidden="true">
										{item.kind === "workspace" ? <WorkspaceFolderIcon size={20} /> : <Clock size={16} strokeWidth={1.5} />}
									</span>
									<span className="inno-home-picker-copy flex-1 min-w-0 flex flex-col gap-0.5">
										<span className={cn(
											"inno-home-picker-label overflow-hidden text-ellipsis whitespace-nowrap text-inno-caption font-medium leading-[1.3]",
											added ? "text-inno-text-muted" : "text-inno-text",
										)}>{item.label}</span>
										{item.meta ? <span className="inno-home-picker-meta overflow-hidden text-ellipsis whitespace-nowrap text-xs leading-[1.3] text-inno-text-subtle">{item.meta}</span> : null}
									</span>
									{added ? <span className="inno-home-picker-badge flex-none inline-flex items-center gap-1 h-[26px] px-2 rounded-[7px] bg-transparent text-inno-text-subtle text-xs font-normal"><Check size={12} strokeWidth={2.2} aria-hidden="true" />{t("home.added")}</span>
										: <span className="inno-home-picker-add flex-none inline-flex items-center gap-[3px] h-[26px] px-2.5 border border-transparent rounded-[7px] bg-inno-surface-muted text-xs font-medium text-inno-text transition-[border-color,background-color,color] duration-[var(--inno-dur-fast)] ease-inno-out group-hover/picker:border-[color-mix(in_srgb,var(--inno-accent)_32%,transparent)] group-hover/picker:bg-inno-accent-soft group-hover/picker:text-inno-accent group-focus-visible/picker:border-[color-mix(in_srgb,var(--inno-accent)_32%,transparent)] group-focus-visible/picker:bg-inno-accent-soft group-focus-visible/picker:text-inno-accent" aria-hidden="true"><Plus size={13} strokeWidth={2} />{t("common.add")}</span>}
								</MenuOption>;
							})}
						</div>
					</div>
				)) : <p className="inno-home-picker-empty py-9 px-4 text-center text-sm text-[var(--inno-text-muted)]">{t("home.noMatches")}</p>}
			</div>
			<footer className="inno-home-dialog-footer inno-home-picker-footer flex flex-none flex-wrap items-center justify-between gap-2 py-[11px] px-4 border-t border-[color-mix(in_srgb,var(--inno-border)_78%,transparent)] bg-[color-mix(in_srgb,var(--inno-surface-muted)_38%,var(--inno-surface))] dark:bg-[color-mix(in_srgb,var(--inno-background)_38%,var(--inno-surface))]">
				<span className="inno-home-picker-footer-meta inline-flex items-center gap-1.5 text-xs text-inno-text-subtle">
					<span>{t("home.shortcuts")}</span>
					<span className={HOME_COUNT_BADGE}>{arranged.length}</span>
				</span>
				<Button variant="secondary" size="sm" shape="pill" onClick={() => setPicker(false)}>{t("common.done")}</Button>
			</footer>
		</Dialog> : null}
	</section>;
}
