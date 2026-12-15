import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ArrowRight, Check, ChevronRight, Clock, Ellipsis, FolderPlus, Link2, MessageSquare, Plus, Search, X } from "lucide-react";
import { DragDropProvider } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import type { SessionMeta } from "../../api/sessions.js";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import { homeShortcutsStore, type ShortcutCard, type ShortcutKey } from "../../stores/home-shortcuts-store.js";
import { jobsStore } from "../../stores/jobs-store.js";
import { appStore } from "../../stores/app-store.js";
import { sessionsStore } from "../../stores/sessions-store.js";
import type { ScheduledJob } from "../../types/jobs.js";
import { isLiveLayoutResizing, useStoreSnapshot } from "../hooks.js";
import { Button, Dialog, IconButton, Input, MenuOption, Popover, PopoverContent, PopoverTrigger, SegmentedControl, Select, SelectContent, SelectOption, SelectTrigger, SelectValue, Tooltip, useScrollEdgeFade } from "../ui/index.js";
import { panelDragSensors } from "../ui/PanelDrag.js";
import { moveShortcut } from "./shortcut-layout.js";

const reminderPrefix = "reminder:";
const workspacePrefix = "workspace:";

/** Crafted layered folder glyph styled via theme tokens in home.css (replaces boxed outline folder). */
function WorkspaceFolderIcon({ size = 20 }: { size?: number }) {
	const gradientId = useId();
	return (
		<svg className="inno-home-folder-svg" width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
			<defs>
				<linearGradient id={gradientId} x1="12" y1="7" x2="12" y2="20" gradientUnits="userSpaceOnUse">
					<stop offset="0%" stopColor="var(--inno-home-folder-top)" />
					<stop offset="100%" stopColor="var(--inno-home-folder-bot)" />
				</linearGradient>
			</defs>
			<path
				d="M3 6.6C3 5.44 3.94 4.5 5.1 4.5h3.95c.62 0 1.21.28 1.6.76l1.05 1.29H18.9c1.16 0 2.1.94 2.1 2.1v1.85H3V6.6Z"
				fill="var(--inno-home-folder-back)"
			/>
			<rect
				x="2.5"
				y="7.8"
				width="19"
				height="12.2"
				rx="2.6"
				fill={`url(#${gradientId})`}
				stroke="var(--inno-home-folder-stroke)"
				strokeWidth="0.75"
			/>
			<path
				d="M4.8 8.65h14.4"
				stroke="var(--inno-home-folder-edge)"
				strokeWidth="0.9"
				strokeLinecap="round"
			/>
		</svg>
	);
}

function SortableShortcut({ card, index, disabled, kind, selected, children }: {
	card: ShortcutCard;
	index: number;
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
		<article ref={ref} className="inno-home-card" data-shortcut={card.key} data-size={card.size}
			data-kind={kind} data-dragging={isDragging || undefined} aria-current={selected || undefined}>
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
	const cards = useStoreSnapshot(homeShortcutsStore, () => homeShortcutsStore.cards);
	const jobsState = useStoreSnapshot(jobsStore, () => ({ jobs: jobsStore.jobs, hasLoaded: jobsStore.hasLoaded }));
	const jobs = jobsState.jobs;
	const jobsLoading = !jobsState.hasLoaded;
	const sessions = useStoreSnapshot(sessionsStore, () => sessionsStore.sessions);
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
		void jobsStore.load();
		const refresh = () => { if (!document.hidden) void jobsStore.load(); };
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
		homeShortcutsStore.update(cards.map((card) => shown.has(card.key) ? next[index++] : card));
	}

	function openJobs(id?: string | null) {
		jobsStore.requestReminderEditor(id);
		appStore.setPage("jobs");
	}

	const dateFormat = useMemo(() => new Intl.DateTimeFormat(i18n.language, { month: "short", day: "numeric" }), [i18n.language]);
	const timeFormat = useMemo(() => new Intl.DateTimeFormat(i18n.language, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }), [i18n.language]);
	const today = new Date();
	const end = new Date(today.getFullYear(), today.getMonth(), today.getDate() + (range === "today" ? 1 : 7));
	const upcoming = reminders.filter((job) => job.enabled && job.nextRunAt && +new Date(job.nextRunAt) < +end)
		.sort((a, b) => +new Date(a.nextRunAt!) - +new Date(b.nextRunAt!)).slice(0, 3);

	const clock = (value?: string) => {
		const date = value ? new Date(value) : undefined;
		return date && Number.isFinite(+date) ? <time dateTime={value} className="inno-home-time"><span>{dateFormat.format(date)}</span><span>{timeFormat.format(date)}</span></time> : null;
	};

	const shortTime = (value?: string) => {
		const date = value ? new Date(value) : undefined;
		if (!date || !Number.isFinite(+date)) return null;
		const sameDay = date.getFullYear() === today.getFullYear()
			&& date.getMonth() === today.getMonth()
			&& date.getDate() === today.getDate();
		return <time dateTime={value} className="inno-home-session-time">{sameDay ? timeFormat.format(date) : dateFormat.format(date)}</time>;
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

	return <section className="inno-home-shortcuts" aria-label={t("home.shortcuts")}>
		<header className="inno-home-shortcuts-header">
			<div className="inno-home-shortcuts-title">
				<h2 className="text-xs font-medium tracking-wide text-[var(--inno-text-subtle)]">{t("home.shortcuts")}</h2>
				{arranged.length > 0 ? <span className="inno-home-shortcuts-count">{arranged.length}</span> : null}
			</div>
			<div className="inno-home-shortcuts-actions">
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
		<div className="inno-home-board inno-scroll-edge-fade" data-columns={columns} data-has-cards={arranged.length > 0 ? "true" : undefined} aria-busy={hasPending || undefined} ref={board}>
			{arranged.map((card, index) => {
				if (isCardPending(card)) {
					return <article key={card.key} className="inno-home-card inno-home-card-skeleton" data-size={card.size} data-skeleton="true" aria-hidden="true">
						<div className="inno-home-card-skeleton-header">
							<span className="inno-home-card-skeleton-icon inno-skeleton" />
							<span className="inno-home-card-skeleton-title inno-skeleton" />
						</div>
						<span className="inno-home-card-skeleton-meta inno-skeleton" />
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
				const cardHit = <Button variant="ghost" className={`inno-home-card-hit${hasSessionAction ? " has-session-action" : ""}`} onClick={() => workspace ? onSelect(workspace.id) : openJobs(reminder!.id)} disabled={disabled && Boolean(workspace)}>
					<span className="inno-home-card-title">
						<span className="inno-home-card-icon" data-kind={workspace ? "workspace" : "reminder"} aria-hidden="true">
							{workspace ? <WorkspaceFolderIcon /> : <Clock size={16} strokeWidth={1.5} />}
						</span>
						<strong className="inno-home-card-name">{title}</strong>
					</span>
					{workspace ? <>
						{workspacePurpose ? <span className="inno-home-card-note">{workspacePurpose}</span> : null}
						{showMetaText ? <span className="inno-home-card-meta">{metaParts}</span>
							: !latestSession && !workspacePurpose && !showWideDetails ? <span className="inno-home-card-placeholder">{t("home.noSessions")}</span> : null}
					</> : <span className="inno-home-card-meta">{reminder?.enabled ? clock(reminder.nextRunAt) ?? t("home.noReminders") : t("common.disabled")}</span>}
				</Button>;
				return <SortableShortcut key={card.key} card={card} index={index} disabled={hasPending}
					kind={workspace ? "workspace" : "reminder"} selected={selected}>
					{(dragging) => <>
					<div className="inno-home-card-menu flex items-center">
						<Popover open={openMenu === card.key} onOpenChange={(open) => setOpenMenu(open ? card.key : undefined)}>
							<PopoverTrigger asChild><IconButton size="xs" aria-label={t("home.cardOptions", { name: title })} data-card-menu={card.key} data-card-control><Ellipsis size={14} aria-hidden="true" /></IconButton></PopoverTrigger>
							<PopoverContent align="end" side="bottom" sideOffset={4} className="inno-home-card-popover">
								{workspace || reminder ? <Button variant="ghost" size="xs" onClick={() => { setOpenMenu(undefined); workspace ? onEdit(workspace) : openJobs(reminder!.id); }}>{t(workspace ? "home.editWorkspace" : "home.editReminder")}</Button> : null}
								<div className="inno-home-options-row"><span>{t("home.width")}</span>
									<SegmentedControl<ShortcutCard["size"]> shape="pill" size="compact" value={card.size} ariaLabel={t("home.width")} items={[{ value: "standard", label: t("home.standard") }, { value: "wide", label: t("home.wide") }]}
										onValueChange={(size) => { setOpenMenu(undefined); homeShortcutsStore.update(cards.map((item) => item.key === card.key ? { ...item, size } : item)); }} />
								</div>
								<div className="inno-home-options-row"><span>{t("home.order")}</span><div className="flex">
									<IconButton size="xs" aria-label={t("home.moveBack")} disabled={!back} onClick={() => { setOpenMenu(undefined); if (back) reorder(back, card.key); }}><ArrowLeft size={14} /></IconButton>
									<IconButton size="xs" aria-label={t("home.moveForward")} disabled={!forward} onClick={() => { setOpenMenu(undefined); if (forward) reorder(forward, card.key); }}><ArrowRight size={14} /></IconButton>
								</div></div>
								<Button variant="ghost" size="xs" className="text-[var(--inno-danger)]" onClick={() => { setOpenMenu(undefined); homeShortcutsStore.update(cards.filter((item) => item.key !== card.key)); addButton.current?.focus(); }}><X size={14} />{t("home.remove")}</Button>
							</PopoverContent>
						</Popover>
					</div>
					{workspace || reminder ? <>
						<div className={showWideDetails ? "inno-home-wide" : "inno-home-card-main"}>
							<div className="inno-home-card-body">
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
							{showWideDetails && workspace ? <div data-card-control className="inno-home-card-details">
								{workspaceSkills.slice(0, 2).map((name) => (
									<Button key={name} variant="ghost" size="xs" className="inno-home-detail-chip" onClick={() => onEdit(workspace)}>
										<span className="inno-home-detail-slash" aria-hidden="true">/</span>
										<span>{name}</span>
									</Button>
								))}
								{linked.slice(0, 2).map((item) => (
									<Button key={item.id} variant="ghost" size="xs" className="inno-home-detail-chip" disabled={disabled} onClick={() => onSelect(item.id)}>
										<Link2 size={11} strokeWidth={1.6} className="inno-home-detail-icon" aria-hidden="true" />
										<span>{item.name}</span>
									</Button>
								))}
							</div> : null}
						</div>
						{workspace && latestSession ? (
							<button
								type="button"
								data-card-control
								className="inno-home-card-session-btn"
								disabled={disabled}
								onClick={() => onOpenSession?.(latestSession.id)}
							>
								<MessageSquare size={12} strokeWidth={1.5} aria-hidden="true" />
								<span className="inno-home-card-session-title">{latestSession.name || latestSession.preview}</span>
								{shortTime(latestSession.updatedAt)}
								<ChevronRight size={12} strokeWidth={1.6} className="inno-home-session-arrow" aria-hidden="true" />
							</button>
						) : null}
					</> : <>
						<div className="inno-home-overview-header" data-card-control>
							<span className="inno-home-card-title">
								<span className="inno-home-card-icon" data-kind="reminder" aria-hidden="true"><Clock size={16} strokeWidth={1.5} /></span>
								<strong className="inno-home-card-name">{title}</strong>
							</span>
							<Select value={range} onValueChange={setRange}>
								<SelectTrigger aria-label={t("home.reminderRange")} className="inno-home-range"><SelectValue /></SelectTrigger>
								<SelectContent><SelectOption value="today" label={t("home.today")} /><SelectOption value="week" label={t("home.nextWeek")} /></SelectContent>
							</Select>
						</div>
						<div className="inno-home-reminder-list">
							{upcoming.length ? upcoming.map((job) => <Button variant="ghost" size="xs" key={job.id} className="inno-home-reminder-row" onClick={() => openJobs(job.id)}><span>{job.name}</span>{clock(job.nextRunAt)}</Button>) : <p className="text-xs text-[var(--inno-text-muted)] px-2 py-1">{t("home.noReminders")}</p>}
						</div>
						<footer className="inno-home-reminder-footer" data-card-control>
							<Button variant="ghost" size="xs" onClick={() => openJobs()}>{t("home.allReminders")}</Button>
							<Button variant="ghost" size="xs" onClick={() => openJobs(null)}><Plus size={14} />{t("home.newReminder")}</Button>
						</footer>
					</>}
					</>}
				</SortableShortcut>;
			})}
			{showAddSlot ? <button type="button" className="inno-home-add-slot" aria-label={t("home.emptyAction")} disabled={disabled} onClick={() => { setQuery(""); setPicker(true); }}>
				<Plus size={14} aria-hidden="true" />
				<span aria-hidden="true">{t("home.addCard")}</span>
			</button> : null}
			{!arranged.length ? <button type="button" className="inno-home-empty" disabled={disabled} onClick={() => { setQuery(""); setPicker(true); }}>
				<span className="inno-home-empty-icon" aria-hidden="true"><Plus size={15} /></span>
				<span className="inno-home-empty-text">{t("home.empty")}</span>
				<span className="inno-home-empty-action">{t("home.emptyAction")}</span>
			</button> : null}
		</div>
		</DragDropProvider>
		{picker ? <Dialog label={t("home.addCard")} className="inno-confirm-dialog inno-home-dialog inno-home-picker-dialog" onClose={() => setPicker(false)}>
			<div className="inno-home-picker-top">
				<header className="inno-home-picker-header">
					<h2 className="text-base font-semibold tracking-tight">{t("home.addCard")}</h2>
					<IconButton size="xs" aria-label={t("common.close")} onClick={() => setPicker(false)}><X size={15} /></IconButton>
				</header>
				<div className="inno-home-picker-search">
					<div className="relative">
						<Search size={14} className="inno-ui-input-leading-adornment" aria-hidden="true" />
						<Input
							className="inno-home-picker-search-input"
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
								className="inno-home-picker-clear"
								aria-label={t("globalSearch.clear")}
								onClick={() => setQuery("")}
							>
								<X size={13} aria-hidden="true" />
							</IconButton>
						) : null}
					</div>
				</div>
			</div>
			<div ref={pickerList} className="inno-home-picker-list">
				{pickerGroups.length ? pickerGroups.map((group) => (
					<div key={group.id} className="inno-home-picker-group">
						<div className="inno-home-picker-group-label">
							<span>{group.heading}</span>
							<span className="inno-home-picker-group-count">{group.items.length}</span>
						</div>
						<div className="inno-home-picker-items">
							{group.items.map((item) => {
								const added = cards.some((card) => card.key === item.key);
								return <MenuOption key={item.key} className="inno-home-picker-item" data-added={added || undefined} disabled={added}
									onClick={() => homeShortcutsStore.add(item.key)}>
									<span className="inno-home-picker-icon" data-kind={item.kind} aria-hidden="true">
										{item.kind === "workspace" ? <WorkspaceFolderIcon size={20} /> : <Clock size={16} strokeWidth={1.5} />}
									</span>
									<span className="inno-home-picker-copy">
										<span className="inno-home-picker-label">{item.label}</span>
										{item.meta ? <span className="inno-home-picker-meta">{item.meta}</span> : null}
									</span>
									{added ? <span className="inno-home-picker-badge"><Check size={12} strokeWidth={2.2} aria-hidden="true" />{t("home.added")}</span>
										: <span className="inno-home-picker-add" aria-hidden="true"><Plus size={13} strokeWidth={2} />{t("common.add")}</span>}
								</MenuOption>;
							})}
						</div>
					</div>
				)) : <p className="inno-home-picker-empty text-sm text-[var(--inno-text-muted)]">{t("home.noMatches")}</p>}
			</div>
			<footer className="inno-home-dialog-footer inno-home-picker-footer">
				<span className="inno-home-picker-footer-meta">
					<span>{t("home.shortcuts")}</span>
					<span className="inno-home-shortcuts-count">{arranged.length}</span>
				</span>
				<Button variant="secondary" size="sm" shape="pill" onClick={() => setPicker(false)}>{t("common.done")}</Button>
			</footer>
		</Dialog> : null}
	</section>;
}
