import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { History, Plus, RefreshCw } from "lucide-react";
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
	workbenchPageTabClass,
} from "./ui/index.js";
import { formatDate, isReviewDue, splitProfileSummary } from "./learner/profile-utils.js";
import { LearnerKpiStrip, TodayFocusCard, type LearnerKpiAction } from "./learner/OverviewStrip.js";
import { KnowledgeCard } from "./learner/KnowledgeCard.js";
import { GoalsCard, NewGoalDialog } from "./learner/GoalsCard.js";
import { BioCard, MisconceptionsCard, PreferencesCard } from "./learner/ProfileSidebarCards.js";
import { RecentRecordsDialog } from "./learner/RecentRecordsDialog.js";

type LearnerTab = "today" | "profile";

export function LearnerProfilePanel() {
	const { t } = useTranslation();
	const state = useStoreSnapshot(learnerStore, () => ({
		profile: learnerStore.profile,
		isLoading: learnerStore.isLoading,
		isSaving: learnerStore.isSaving,
		error: learnerStore.error,
	}));

	const [activeTab, setActiveTab] = useState<LearnerTab>("today");
	const [selectedDomain, setSelectedDomain] = useState<string | null>(null);
	const [expandedConceptId, setExpandedConceptId] = useState<string | null>(null);
	const [expandedMisconceptionId, setExpandedMisconceptionId] = useState<string | null>(null);
	const [showGoalDialog, setShowGoalDialog] = useState(false);
	const [showRecordsDialog, setShowRecordsDialog] = useState(false);

	useEffect(() => {
		void learnerStore.load();
	}, []);

	const { bio, records, rawRecordLines } = useMemo(
		() => splitProfileSummary(state.profile?.profile_summary ?? ""),
		[state.profile?.profile_summary],
	);

	const profile = state.profile;

	const todayTaskCount = useMemo(() => {
		if (!profile) return 0;
		const due = profile.knowledge_states.filter((k) => isReviewDue(k.review_due_at)).length;
		const pitfalls = profile.misconceptions.filter(
			(m) => m.status === "active" || m.status === "repairing",
		).length;
		return due + pitfalls;
	}, [profile]);

	function scrollToSelector(selector: string) {
		requestAnimationFrame(() => {
			document
				.querySelector<HTMLElement>(selector)
				?.scrollIntoView({ behavior: "smooth", block: "center" });
		});
	}

	function handleKpiAction(action: LearnerKpiAction) {
		if (action === "knowledge") {
			setActiveTab("profile");
			scrollToSelector('[data-learner-section="knowledge"]');
			return;
		}
		setActiveTab("today");
		if (action === "review") {
			scrollToSelector('[data-learner-section="today-focus"]');
		} else if (action === "misconceptions") {
			scrollToSelector('[data-learner-section="misconceptions"]');
		} else if (action === "goals") {
			scrollToSelector('[data-learner-section="goals"]');
		}
	}

	function handleInspectConcept(conceptId: string) {
		setSelectedDomain(null);
		setExpandedConceptId(conceptId);
		setActiveTab("profile");
		scrollToSelector(`[data-concept-id="${CSS.escape(conceptId)}"]`);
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

	return (
		<div className={WORKBENCH_PAGE_SCROLL_CLASS}>
			<div className={WORKBENCH_PAGE_CONTAINER_CLASS}>
				{/* Topbar aligned with SkillsPanel / JobsPanel: lightweight text-base tabs + right action group */}
				<header className={WORKBENCH_PAGE_TOPBAR_CLASS}>
					<div className="flex flex-wrap items-center gap-6">
						<div role="tablist" aria-label={t("profile.title")} className="flex items-center gap-6">
							<button
								id="learner-tab-today"
								type="button"
								role="tab"
								aria-selected={activeTab === "today"}
								aria-controls="learner-tabpanel-today"
								onClick={() => setActiveTab("today")}
								className={workbenchPageTabClass(activeTab === "today")}
							>
								{todayTaskCount > 0
									? `${t("profile.tabs.today")} ${todayTaskCount}`
									: t("profile.tabs.today")}
							</button>
							<button
								id="learner-tab-profile"
								type="button"
								role="tab"
								aria-selected={activeTab === "profile"}
								aria-controls="learner-tabpanel-profile"
								onClick={() => setActiveTab("profile")}
								className={workbenchPageTabClass(activeTab === "profile")}
							>
								{profile && profile.knowledge_states.length > 0
									? `${t("profile.tabs.profile")} ${profile.knowledge_states.length}`
									: t("profile.tabs.profile")}
							</button>
						</div>
						{profile ? (
							<span className="hidden text-xs text-[var(--inno-text-subtle)] sm:inline">
								{t("profile.version", {
									version: profile.version,
									updated: formatDate(profile.updated_at),
								})}
							</span>
						) : null}
					</div>

					<div className={WORKBENCH_PAGE_ACTIONS_CLASS}>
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
							<span>{t("profile.recentRecords")}</span>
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

				{state.isLoading && !profile ? (
					<div className="space-y-5" role="status" aria-busy="true">
						<div className="grid grid-cols-2 gap-3 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-4 lg:grid-cols-4">
							{Array.from({ length: 4 }).map((_, index) => (
								<div key={index} className="space-y-2">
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

				{profile ? (
					activeTab === "today" ? (
						<div
							id="learner-tabpanel-today"
							role="tabpanel"
							aria-labelledby="learner-tab-today"
							className="space-y-5"
						>
							<LearnerKpiStrip
								knowledge={profile.knowledge_states}
								goals={profile.goals}
								misconceptions={profile.misconceptions}
								onAction={handleKpiAction}
							/>

							<div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
								<div className="space-y-5 lg:col-span-7">
									<TodayFocusCard
										knowledge={profile.knowledge_states}
										onInspectConcept={handleInspectConcept}
									/>
									<MisconceptionsCard
										items={profile.misconceptions}
										knowledge={profile.knowledge_states}
										expandedId={expandedMisconceptionId}
										onToggleExpand={(id) =>
											setExpandedMisconceptionId((prev) => (prev === id ? null : id))
										}
									/>
								</div>
								<div className="space-y-5 lg:col-span-5">
									<GoalsCard
										goals={profile.goals}
										onCreateNew={() => setShowGoalDialog(true)}
									/>
								</div>
							</div>
						</div>
					) : (
						<div
							id="learner-tabpanel-profile"
							role="tabpanel"
							aria-labelledby="learner-tab-profile"
							className="space-y-5"
						>
							<KnowledgeCard
								knowledge={profile.knowledge_states}
								selectedDomain={selectedDomain}
								onSelectDomain={setSelectedDomain}
								expandedId={expandedConceptId}
								onToggleExpand={(id) =>
									setExpandedConceptId((prev) => (prev === id ? null : id))
								}
							/>

							<div className="grid grid-cols-1 items-stretch gap-5 lg:grid-cols-12">
								<div className="flex flex-col lg:col-span-5 [&>section]:flex-1">
									<BioCard bio={bio} rawRecordLines={rawRecordLines} isSaving={state.isSaving} />
								</div>
								<div className="flex flex-col lg:col-span-7 [&>section]:flex-1">
									<PreferencesCard preferences={profile.preferences} isSaving={state.isSaving} />
								</div>
							</div>
						</div>
					)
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
