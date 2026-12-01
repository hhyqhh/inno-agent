import { DragDropProvider, type DragEndEvent } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { History, Plus, RefreshCw, RotateCcw } from "lucide-react";
import { learnerStore } from "../stores/learner-store.js";
import type { GoalType } from "../types/learner.js";
import { useStoreSnapshot } from "./hooks.js";
import {
	Button,
	IconButton,
	Skeleton,
	WORKBENCH_PAGE_ACTIONS_CLASS,
	WORKBENCH_PAGE_CONTAINER_CLASS,
	WORKBENCH_PAGE_SCROLL_CLASS,
	WORKBENCH_PAGE_TOPBAR_CLASS,
} from "./ui/index.js";
import { formatDate, splitProfileSummary } from "./learner/profile-utils.js";
import { LearnerKpiStrip, MasteryCard, TodayFocusCard } from "./learner/OverviewStrip.js";
import {
	learnerMainPanelIds,
	learnerSidePanelIds,
	readLearnerMainOrder,
	readLearnerSideOrder,
	saveLearnerMainOrder,
	saveLearnerSideOrder,
	type LearnerMainPanelId,
	type LearnerPanelId,
	type LearnerSidePanelId,
} from "./learner/learner-panel-layout.js";
import { panelDragSensors } from "./ui/PanelDrag.js";
import { KnowledgeCard } from "./learner/KnowledgeCard.js";
import { GoalsCard, NewGoalDialog } from "./learner/GoalsCard.js";
import { BioCard, MisconceptionsCard, PreferencesCard } from "./learner/ProfileSidebarCards.js";
import { RecentRecordsDialog } from "./learner/RecentRecordsDialog.js";

function SortablePanel({ id, index, children }: {
	id: LearnerPanelId;
	index: number;
	children: ReactNode;
}) {
	const { ref, isDragging } = useSortable({ id, index, data: { wholeCard: true } });
	return (
		<div
			ref={ref}
			data-learner-panel={id}
			data-dragging={isDragging || undefined}
			className={`min-w-0 rounded-xl transition-shadow ${
				isDragging
					? "relative z-20 cursor-grabbing shadow-xl ring-2 ring-[var(--inno-accent)]"
					: ""
			}`}
		>
			{children}
		</div>
	);
}

export function LearnerProfilePanel() {
	const { t } = useTranslation();
	const state = useStoreSnapshot(learnerStore, () => ({
		profile: learnerStore.profile,
		isLoading: learnerStore.isLoading,
		isSaving: learnerStore.isSaving,
		error: learnerStore.error,
	}));

	const [selectedDomain, setSelectedDomain] = useState<string | null>(null);
	const [expandedConceptId, setExpandedConceptId] = useState<string | null>(null);
	const [expandedMisconceptionId, setExpandedMisconceptionId] = useState<string | null>(null);
	const [showGoalDialog, setShowGoalDialog] = useState(false);
	const [showRecordsDialog, setShowRecordsDialog] = useState(false);
	const [mainOrder, setMainOrder] = useState(readLearnerMainOrder);
	const [sideOrder, setSideOrder] = useState(readLearnerSideOrder);

	const isDefaultOrder =
		mainOrder.every((id, index) => id === learnerMainPanelIds[index]) &&
		sideOrder.every((id, index) => id === learnerSidePanelIds[index]);

	function updateMainOrder(next: LearnerMainPanelId[]) {
		setMainOrder(next);
		saveLearnerMainOrder(next);
	}

	function updateSideOrder(next: LearnerSidePanelId[]) {
		setSideOrder(next);
		saveLearnerSideOrder(next);
	}

	function resetPanelOrder() {
		updateMainOrder([...learnerMainPanelIds]);
		updateSideOrder([...learnerSidePanelIds]);
	}

	function reorderColumn<T extends LearnerPanelId>(
		order: T[],
		update: (next: T[]) => void,
	) {
		return ({ operation: { source }, canceled }: DragEndEvent) => {
			if (canceled || !isSortable(source)) return;
			const { initialIndex, index } = source;
			if (initialIndex === index || order[initialIndex] !== source.id || !order[index]) return;
			const next = [...order];
			const [moved] = next.splice(initialIndex, 1);
			next.splice(index, 0, moved);
			update(next);
		};
	}

	useEffect(() => {
		void learnerStore.load();
	}, []);

	const { bio, records, rawRecordLines } = useMemo(
		() => splitProfileSummary(state.profile?.profile_summary ?? ""),
		[state.profile?.profile_summary],
	);

	function scrollToSelector(selector: string) {
		requestAnimationFrame(() => {
			document.querySelector<HTMLElement>(selector)?.scrollIntoView({ behavior: "smooth", block: "center" });
		});
	}

	function handleJumpPanel(panel: "knowledge" | "goals" | "misconceptions") {
		scrollToSelector(`[data-learner-panel="${panel}"]`);
	}

	function handleFocusConcept(conceptId: string) {
		setSelectedDomain(null);
		setExpandedConceptId(conceptId);
		scrollToSelector(`[data-concept-id="${CSS.escape(conceptId)}"]`);
	}

	function handleFocusMisconception(misconceptionId: string) {
		setExpandedMisconceptionId(misconceptionId);
		scrollToSelector(`[data-misconception-id="${CSS.escape(misconceptionId)}"]`);
	}

	async function handleAddGoal(input: {
		title: string;
		type: GoalType;
		priority: number;
		success_criteria: string[];
	}) {
		await learnerStore.addGoal({
			title: input.title,
			type: input.type,
			status: "active",
			priority: input.priority,
			success_criteria: input.success_criteria,
		});
	}

	const profile = state.profile;
	const mainPanels: Record<LearnerMainPanelId, ReactNode> | null = profile ? {
		knowledge: (
			<KnowledgeCard knowledge={profile.knowledge_states} selectedDomain={selectedDomain}
				onClearDomain={() => setSelectedDomain(null)} expandedId={expandedConceptId}
				onToggleExpand={(id) => setExpandedConceptId((prev) => prev === id ? null : id)} />
		),
		goals: <GoalsCard goals={profile.goals} />,
		misconceptions: (
			<MisconceptionsCard
				items={profile.misconceptions}
				expandedId={expandedMisconceptionId}
				onToggleExpand={(id) => setExpandedMisconceptionId((prev) => (prev === id ? null : id))}
			/>
		),
	} : null;

	const sidePanels: Record<LearnerSidePanelId, ReactNode> | null = profile ? {
		summary: (
			<BioCard bio={bio} rawRecordLines={rawRecordLines} isSaving={state.isSaving} />
		),
		preferences: (
			<PreferencesCard preferences={profile.preferences} isSaving={state.isSaving} />
		),
	} : null;

	return (
		<div className={WORKBENCH_PAGE_SCROLL_CLASS}>
			<div className={WORKBENCH_PAGE_CONTAINER_CLASS}>
				<header className={WORKBENCH_PAGE_TOPBAR_CLASS}>
					<div className="flex flex-wrap items-baseline gap-3">
						<h1 className="py-1.5 text-base font-semibold text-[var(--inno-text)]">
							{t("profile.title")}
						</h1>
						{state.profile ? (
							<span className="text-xs text-[var(--inno-text-subtle)]">
								{t("profile.version", {
									version: state.profile.version,
									updated: formatDate(state.profile.updated_at),
								})}
							</span>
						) : null}
					</div>
					<div className={WORKBENCH_PAGE_ACTIONS_CLASS}>
						{state.profile && !isDefaultOrder ? (
							<Button variant="ghost" size="sm" shape="pill" onClick={resetPanelOrder}>
								<RotateCcw size={14} />
								{t("profile.resetPanelOrder")}
							</Button>
						) : null}
						<IconButton
							size="sm"
							shape="pill"
							aria-label={t("profile.refresh")}
							title={t("profile.refresh")}
							onClick={() => void learnerStore.load()}
						>
							<RefreshCw size={15} />
						</IconButton>
						<Button
							variant="secondary"
							size="sm"
							shape="pill"
							onClick={() => setShowRecordsDialog(true)}
						>
							<History size={14} />
							<span>最近记录</span>
							{records.length > 0 ? (
								<span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--inno-surface-muted)] px-1 text-xs leading-none tabular-nums text-[var(--inno-text-muted)]">
									{records.length}
								</span>
							) : null}
						</Button>
						<Button
							variant="primary"
							size="sm"
							shape="pill"
							onClick={() => setShowGoalDialog(true)}
						>
							<Plus size={14} />
							<span>{t("profile.goals.addNew")}</span>
						</Button>
					</div>
				</header>

				{state.isLoading && !state.profile ? (
					<div className="space-y-5" role="status" aria-busy="true">
						<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
							{Array.from({ length: 4 }).map((_, index) => (
								<div key={index} className="space-y-2.5 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-4">
									<Skeleton className="h-3 w-20" />
									<Skeleton className="h-6 w-16" />
									<Skeleton className="h-3 w-24" />
								</div>
							))}
						</div>
						<div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
							<div className="space-y-3 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-4 lg:col-span-7">
								<Skeleton className="h-4 w-28" />
								<Skeleton className="h-14 w-full rounded-lg" />
								<Skeleton className="h-14 w-full rounded-lg" />
							</div>
							<div className="space-y-3 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-4 lg:col-span-5">
								<Skeleton className="h-4 w-24" />
								<Skeleton className="h-10 w-full rounded-lg" />
								<Skeleton className="h-10 w-5/6 rounded-lg" />
							</div>
						</div>
					</div>
				) : null}

				{state.error ? (
					<div className="rounded-lg bg-[var(--inno-danger-bg)] px-3.5 py-2.5 text-sm text-[var(--inno-danger)]">
						{state.error}
					</div>
				) : null}

				{profile && mainPanels && sidePanels ? (
					<>
						<LearnerKpiStrip
							knowledge={profile.knowledge_states}
							goals={profile.goals}
							misconceptions={profile.misconceptions}
							onJumpPanel={handleJumpPanel}
						/>

						<div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
							<div className="lg:col-span-7 flex flex-col [&>section]:flex-1">
								<MasteryCard
									knowledge={profile.knowledge_states}
									selectedDomain={selectedDomain}
									onToggleDomain={setSelectedDomain}
								/>
							</div>
							<div className="lg:col-span-5 flex flex-col [&>section]:flex-1">
								<TodayFocusCard
									knowledge={profile.knowledge_states}
									goals={profile.goals}
									misconceptions={profile.misconceptions}
									onFocusConcept={handleFocusConcept}
									onFocusMisconception={handleFocusMisconception}
								/>
							</div>
						</div>

						<div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
							<div className="lg:col-span-7 flex flex-col gap-5">
								<DragDropProvider sensors={panelDragSensors} onDragEnd={reorderColumn(mainOrder, updateMainOrder)}>
									{mainOrder.map((id, index) => (
										<SortablePanel key={id} id={id} index={index}>
											{mainPanels[id]}
										</SortablePanel>
									))}
								</DragDropProvider>
							</div>
							<div className="lg:col-span-5 flex flex-col gap-5">
								<DragDropProvider sensors={panelDragSensors} onDragEnd={reorderColumn(sideOrder, updateSideOrder)}>
									{sideOrder.map((id, index) => (
										<SortablePanel key={id} id={id} index={index}>
											{sidePanels[id]}
										</SortablePanel>
									))}
								</DragDropProvider>
							</div>
						</div>
					</>
				) : null}

				{showGoalDialog ? (
					<NewGoalDialog
						onClose={() => setShowGoalDialog(false)}
						onSubmit={handleAddGoal}
					/>
				) : null}

				{showRecordsDialog ? (
					<RecentRecordsDialog
						records={records}
						onClose={() => setShowRecordsDialog(false)}
					/>
				) : null}
			</div>
		</div>
	);
}
